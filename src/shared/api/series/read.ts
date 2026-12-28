// What Google has of a series: its rule, its days, the ones changed one by one.
import { toAppError } from "@/shared/api/bridge";
import { alreadyGone, api, eventsPath, getEvent, one } from "@/shared/api/event-requests";
import { isFrom, type Write } from "@/shared/api/changes";
import { type FullEvent, instant, type RawEvent } from "@/shared/api/google-events";
import { fetchAllPages, type Page, readFresh } from "@/shared/api/pages";
import { splitRef } from "@/shared/api/ref";
import type { EventDraft, EventTime } from "@/shared/api/types";
import { afterEarlierWrites, changesOf, earlierWritesDone, type Split } from "@/shared/api/write-queue";
import { addDays, toDateKey } from "@/shared/lib/date";
import { countBeyondRule, daysInCount, isEndedByCount, parseRecurrence, rdateInstants } from "@/shared/lib/rrule";
import { daysOfRule, leftOutOf } from "./left-out";
import { wallInstant } from "@/shared/api/event-time";

/** series recurrence rule and when the series starts: both are stored on the master event, occurrences don't have them */
export type SeriesInfo = { recurrence: string[]; start: EventTime | null };

export const loadSeries = async (calendarId: string, recurringEventId: string): Promise<SeriesInfo> => {
  const master = await getEvent(calendarId, recurringEventId);
  return { recurrence: master.recurrence ?? [], start: master.start ?? null };
};

/** The series of a day opened on screen. After "This and following" the old days stay there until Google is read: such a
 *  day is of the new series by now, and the old one ends before it */
export const loadSeriesOf = async (day: Day): Promise<SeriesInfo> => {
  const calendarId = calendarOf(day);
  const series = day.recurringEventId as string;
  await earlierWritesDone(series);
  for (const made of seriesMadeOf(calendarId, series)) await earlierWritesDone(made);
  const now = await splitOf(day)?.find(day.originalStart as EventTime);
  return loadSeries(calendarId, now?.recurringEventId ?? series);
};

/** Where the occurrences of the series' rule were planned, deleted ones too: they count in COUNT. A date added to the
 *  series (RDATE) does not, unless the rule has that day itself */
export const ruleOccurrences = async (calendarId: string, master: FullEvent, zone: string): Promise<Date[]> => {
  const isOfRule = daysOfRule(master, zone);
  const isAllDay = Boolean((master.start as EventTime).date);
  const dates = rdateInstants(master.recurrence as string[], zone).filter((at) => !isOfRule(isAllDay ? { date: toDateKey(at) } : { dateTime: at.toISOString() }, false));
  const added = new Set(dates.map(Number));
  const starts: Date[] = [];
  let pageToken: string | undefined;
  do {
    const page = await api<Page<RawEvent>>(calendarId, "GET", `${one(master.id)}/instances`, {
      showDeleted: "true",
      maxResults: "2500",
      ...(pageToken ? { pageToken } : {}),
    });
    page.items?.forEach((e) => {
      // Stryker disable next-line OptionalChaining: occurrences are asked for only of a series whose start was read
      const at = instant(e.originalStartTime ?? e.start, master.start?.timeZone ?? page.timeZone ?? zone);
      if (at && !added.has(at.getTime())) starts.push(at);
    });
    pageToken = page.nextPageToken;
  } while (pageToken);
  return starts;
};

/** How many occurrences the rule had before a day. The days it leaves out (EXDATE) count in COUNT too, and Google gives no
 *  occurrence there, unless the day was deleted as well. A first day the rule does not have does not count
 *  @param starts from ruleOccurrences */
export const countBeforeDay = (starts: Date[], master: FullEvent, zone: string, day: Date): number => {
  const days = new Set([...starts, ...leftOutOf(master, zone).ofRule.map((at) => instant(at, zone))].map(Number));
  const start = wallInstant(master.start, zone) as Date;
  const { rule } = parseRecurrence(master.recurrence as string[], start, zone);
  if (rule && isEndedByCount(rule) && daysInCount(rule, start) > rule.end.count) days.delete(Number(instant(master.start, zone)));
  return [...days].filter((at) => at < day.getTime()).length;
};

/** a rule Google gives no occurrence of, every day of it excluded, ends before any day */
export const NO_OCCURRENCE = new Date(-8.64e15);

export const lastOf = (starts: Date[]): Date => (starts.length ? new Date(Math.max(...starts.map(Number))) : NO_OCCURRENCE);

export const countFromGoogle = (master: FullEvent, zone: string): boolean => {
  const start = instant(master.start, zone);
  // Stryker disable next-line ArrayDeclaration: a line that is no rule has no count, like no lines
  return Boolean(start) && countBeyondRule(master.recurrence ?? [], start as Date, Boolean((master.start as EventTime).date), zone);
};

/** The last occurrence of a counted rule this app cannot follow, by Google; undefined for any other series */
export const lastFromGoogle = async (calendarId: string, master: FullEvent, zone: string): Promise<Date | undefined> =>
  countFromGoogle(master, zone) ? lastOf(await ruleOccurrences(calendarId, master, zone)) : undefined;

export const changedDaysFrom = async (calendarId: string, master: FullEvent, split: Date, zone: string): Promise<FullEvent[]> => {
  if (!master.iCalUID) return [];
  const { account, googleId } = splitRef(calendarId);
  const items = await fetchAllPages<FullEvent>(account, eventsPath(googleId), { iCalUID: master.iCalUID, showDeleted: "true" }, readFresh);
  return items.filter((e) => e.recurringEventId === master.id && Number(instant(e.originalStartTime, zone)) >= split.getTime());
};

export const occurrenceAt = async (calendarId: string, seriesId: string, at: Date, query?: Record<string, string>): Promise<FullEvent | undefined> => {
  const near = (days: number) => addDays(at, days).toISOString();
  const page = await api<Page<FullEvent>>(calendarId, "GET", `${one(seriesId)}/instances`, { timeMin: near(-2), timeMax: near(2), ...query });
  return page.items?.find((e) => Number(instant(e.originalStartTime, page.timeZone)) === at.getTime());
};

export const unlessGone = (e: unknown): undefined => {
  if (!alreadyGone(toAppError(e))) throw e;
};

/** undefined: the series is gone, or the account was invited to one occurrence alone and does not see the series */
export const seriesIfSeen = (calendarId: string, seriesId: string): Promise<FullEvent | undefined> =>
  getEvent(calendarId, seriesId).catch(unlessGone);

/** The opened day after a save that changed the whole series or may have. It is the day the series starts with; Google
 *  gives the days of a series moved to another time new ids, and refuses a change or a deletion by the old one */
export const openedDayNow = async (draft: EventDraft): Promise<FullEvent | undefined> => {
  if (!draft.answersBack || !draft.recurringEventId) return undefined;
  const calendarId = draft.originalCalendarId ?? draft.calendarId;
  const series = await seriesIfSeen(calendarId, draft.recurringEventId);
  return series && occurrenceAt(calendarId, series.id, instant(series.start) as Date, { showDeleted: "true" });
};

/** The day of a series this app has just made, planned there at a time, after what was done to that series since: moved
 *  whole, it is planned at another time; split again, it is in the series made last */
export const dayAfterChanges = async (
  calendarId: string, series: string, planned: EventTime, dayAt: (planned: EventTime) => Promise<FullEvent | undefined>,
): Promise<FullEvent | undefined> => {
  let place = planned;
  for (const change of changesOf<FullEvent>(calendarId, series)) {
    if (!("find" in change)) {
      const moved = change.placeOf(place);
      if (!moved) return undefined;
      place = moved;
    } else if (isFrom(change.from, { id: series, planned: place })) {
      const day = await change.find(place);
      if (day) return day;
    }
  }
  return dayAt(place);
};

export type Day = Pick<EventDraft, "id" | "calendarId" | "originalCalendarId" | "recurringEventId" | "originalStart">;
const calendarOf = (day: Day): string => day.originalCalendarId ?? day.calendarId;

/** Where this app split the series of a day on screen at the day or before it. A series is split again only before the last
 *  split: the first one that took the day has it. Whether the day is from before its series was moved whole cannot be told
 *  by its time */
const splitOf = (day: Day): Split<FullEvent> | undefined =>
  changesOf<FullEvent>(calendarOf(day), day.recurringEventId as string)
    .find((change): change is Split<FullEvent> => "find" in change && isFrom(change.from, { id: day.id as string, planned: day.originalStart }));

/** the series made out of this one by its splits, and out of those */
const seriesMadeOf = (calendarId: string, series: string): string[] =>
  // Stryker disable next-line ArrayDeclaration: the text Stryker puts in is no series, so nothing is waited for by it
  changesOf(calendarId, series).flatMap((change) => ("find" in change ? [change.into, ...seriesMadeOf(calendarId, change.into)] : []));

/** Changes the day where it is now; the one of the old series goes from the screen. A day still on screen from before this app
 *  split its series is a day of the new series, or of one made of that, with another id. It is looked for after the earlier
 *  writes of them all: they may move it, and Google may have done so before its answer comes. A series waits only for the ones made out of it,
 *  so no two wait for each other */
export const onDayNow = async <D extends Day, T>(write: Write, shown: D, change: (now: D) => Promise<T>): Promise<T> => {
  const split = splitOf(shown);
  if (!split) return change(shown);
  const calendarId = calendarOf(shown);
  const planned = shown.originalStart as EventTime;
  const afterWritesBut = (waited: string[]): Promise<T> => {
    // a series waited for may have been split meanwhile
    const next = [split.into, ...seriesMadeOf(calendarId, split.into)].find((series) => !waited.includes(series));
    return next ? afterEarlierWrites(next, () => afterWritesBut([...waited, next])) : changeFound();
  };
  const changeFound = async (): Promise<T> => {
    const found = await split.find(planned);
    if (!found) return change(shown);
    const result = await change({ ...shown, id: found.id, recurringEventId: found.recurringEventId, originalStart: found.originalStartTime });
    write.goes({ calendarId, id: shown.id as string });
    return result;
  };
  // Stryker disable next-line ArrayDeclaration: the text Stryker puts in is no series
  return afterWritesBut([]);
};

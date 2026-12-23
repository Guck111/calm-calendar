// What every window reads the same way: which calendars it shows and their events in a range.
// The main window and the small ones (widget, tray agenda, quick add) keep their own state on top of it.
import { firstFailure, isTransient, pauseOf, toAppError } from "./bridge";
import { listEvents, type AllCalendars } from "./calendar";
import { pageBatch, readAndRemember, savedAnswerHelps } from "./pages";
import { splitRef } from "./ref";
import { listSavedPart, savedAt } from "./saved-parts";
import type { AppError, Calendar, CalendarEvent } from "./types";
import type { DateRange } from "@/shared/lib/date";
import { feedCalendar, type Feed } from "@/shared/lib/feeds";
import { mergeSharedMeetings } from "@/shared/lib/shared-meetings";

/** Google's calendars in account order, then the holiday calendar of the country from settings, then .ics subscriptions */
export const composeCalendars = (google: Calendar[], holiday: Calendar | null, feeds: Feed[]): Calendar[] => [
  ...google,
  ...(holiday ? [holiday] : []),
  ...feeds.map(feedCalendar),
];

/** missing: accounts that failed for a while with no earlier calendars to show */
export type ListedCalendars = { calendars: Calendar[]; cachedAt: Partial<Record<string, number>>; missing?: string[] };

export const NOTHING_LISTED: ListedCalendars = { calendars: [], cachedAt: {} };

export const changeEvents = (answers: CalendarAnswers, change: (events: CalendarEvent[]) => CalendarEvent[]): CalendarAnswers =>
  Object.fromEntries(Object.entries(answers as Record<string, CalendarRange>).map(([id, a]) => [id, { ...a, events: change(a.events) }]));

/** the answers of the calendars left after a sign-out; no account: a sign-out of all */
export const withoutAnswersOf = (answers: CalendarAnswers, account: string | void): CalendarAnswers =>
  Object.fromEntries(Object.entries(answers).filter(([id]) => account && splitRef(id).account !== account));

export const withoutAccount = ({ calendars, cachedAt }: ListedCalendars, account: string): ListedCalendars => ({
  calendars: calendars.filter((c) => c.account !== account),
  cachedAt: { ...cachedAt, [account]: undefined },
});

/** An account that failed temporarily keeps its previous calendars and the age of their saved copy */
export const keepTemporarilyFailed = (
  previous: ListedCalendars, accounts: string[], loaded: Pick<AllCalendars, "calendars" | "cachedAt" | "temporarilyFailed">,
): ListedCalendars => {
  const failed = loaded.temporarilyFailed ?? [];
  if (!failed.length) return { calendars: loaded.calendars, cachedAt: loaded.cachedAt ?? {} };
  const source = (account: string) => (failed.includes(account) ? previous : loaded);
  return {
    missing: failed.filter((account) => !previous.calendars.some((c) => c.account === account)),
    calendars: accounts.flatMap((account) => source(account).calendars.filter((c) => c.account === account)),
    cachedAt: Object.fromEntries(accounts.map((account) => [account, source(account).cachedAt?.[account]])),
  };
};

/** Events of a calendar as Google gave them, before the copies of one meeting are put together, for the whole range */
export type CalendarRange = {
  range: DateRange;
  events: CalendarEvent[];
  /** when Google was asked, ms; absent for a saved copy and for an answer that may be out of date */
  at?: number;
  /** the same, whatever became of the answer since: how old what is shown is */
  asked?: number;
  /** Google refused it for good: there are no events */
  refused?: AppError;
};
/** the last answer of each calendar */
export type CalendarAnswers = Partial<Record<string, CalendarRange>>;

export type LoadedEvents = {
  /** what Google gave last for each calendar shown */
  answers?: CalendarAnswers;
  /** the age of the oldest saved copy shown, by account */
  cachedAt?: Partial<Record<string, number>>;
  events: CalendarEvent[];
  /** names of the calendars that failed to load */
  failed: string[];
  /** names of the calendars that failed to load for a reason that passes by itself */
  temporarilyFailed?: string[];
  /** the same calendars by id */
  waiting?: string[];
  /** they only wait for the end of a pause: the first ends in this many ms */
  retryIn?: number;
  /** no calendar answered, and the events were loaded earlier */
  error?: AppError;
  /** sign-in expired in some account, the others loaded */
  lost: boolean;
};

export const canWrite = (c: Pick<Calendar, "accessRole">): boolean => c.accessRole === "owner" || c.accessRole === "writer";

/** A meeting several accounts were invited to comes once: the copy that can be edited, if there is one */
export const oneCopyPerMeeting = (events: CalendarEvent[], calendars: Calendar[]): CalendarEvent[] =>
  mergeSharedMeetings(
    events,
    new Set(calendars.filter(canWrite).map((c) => c.id)),
    new Set(calendars.filter((c) => c.owned).map((c) => c.id)),
  );

/** Google gave an answer at this moment, less than maxAge ms ago; one from the future was given before the clock was set back */
export const isRecent = (at: number | undefined, maxAge: number): boolean => {
  const age = Date.now() - (at ?? NaN);
  return age >= 0 && age < maxAge;
};

export const covers = (loaded: DateRange, range: DateRange): boolean => loaded.start <= range.start && loaded.end >= range.end;

export const isIn = ({ start, end }: DateRange) => (e: Pick<CalendarEvent, "start" | "end">): boolean => e.start < end && (e.end > start || e.start >= start);

/** the calendar gave its events for the whole period */
export const hasEventsFor = (answer: CalendarRange | undefined, range: DateRange): boolean =>
  answer !== undefined && !answer.refused && covers(answer.range, range);

/** the part of a calendar's answer for the period; an answer that does not cover it whole gives nothing */
const partFor = (answer: CalendarRange, range: DateRange): CalendarEvent[] => {
  if (!covers(answer.range, range)) return [];
  return covers(range, answer.range) ? answer.events : answer.events.filter(isIn(range));
};

/** the events of the period from the answers of the calendars; a meeting several accounts were invited to comes once */
export const eventsFor = (answers: CalendarAnswers, calendars: Calendar[], range: DateRange): CalendarEvent[] =>
  oneCopyPerMeeting(calendars.map(({ id }) => answers[id]).flatMap((a) => (a ? partFor(a, range) : [])), calendars);

export type Reading = {
  /** a longer period to ask for, so that the next steps need no request */
  read?: DateRange;
  /** calendars whose earlier answer is new enough: they are not asked */
  fresh?: string[];
  /** a day of the range: when no saved answer is for the whole range, those for a part of it with this day are better than none */
  needed?: Date;
};

/** Events of the calendars in the range; a meeting several accounts were invited to comes once.
 *  A calendar that failed for a while keeps the events of its earlier answer if they are for the whole range.
 *  An error only if no calendar answered (offline, sign-in expired) and nothing was kept */
export const loadEvents = async (
  calendars: Calendar[], range: DateRange, earlier: CalendarAnswers = {}, { read = range, fresh, needed }: Reading = {},
): Promise<LoadedEvents> => {
  const pages = pageBatch();
  const at = Date.now();
  const savedParts = new Map<string, CalendarRange>();
  const answerOf = async ({ id, account }: Calendar): Promise<CalendarRange> => {
    const known = fresh?.includes(id) ? earlier[id] : undefined;
    if (known?.refused) throw known.refused;
    if (known) return known;
    // a saved copy may know nothing of the changes Google has taken since, the events on screen have them
    const orShown = (saved: CalendarRange, offline: boolean): CalendarRange => {
      const shown = earlier[id];
      if (!shown || !hasEventsFor(shown, range)) return saved;
      if (shown.asked !== undefined) pages.shown(account, shown.asked, offline);
      return { ...shown, at: undefined };
    };
    try {
      return { range: read, events: await listEvents(id, read, readAndRemember), at, asked: at };
    } catch (e) {
      if (!savedAnswerHelps(e)) throw e;
      const offline = toAppError(e).kind === "network";
      const newest = savedAt(id, range);
      if (newest !== undefined) {
        // the newest saved copy may be of the period itself alone
        const saved = savedAt(id, read) === newest ? read : range;
        return orShown({ range: saved, events: await pages.whole((page) => listEvents(id, saved, page), toAppError(e)), asked: newest }, offline);
      }
      const part = needed && (await pages.whole((page) => listSavedPart(id, range, needed, page), toAppError(e)));
      if (!part) throw e;
      if (covers(part.range, range)) return orShown(part, offline);
      savedParts.set(id, part);
      throw e;
    }
  };
  const results = await Promise.allSettled(calendars.map(answerOf));
  const errorByCalendar = results.map((r) => (r.status === "rejected" ? toAppError(r.reason) : null));
  const errors = errorByCalendar.filter((e) => e !== null);
  const kept = calendars.map(({ id }, i): CalendarRange | undefined => {
    const result = results[i];
    if (result.status === "fulfilled") return result.value;
    const error = toAppError(result.reason);
    if (fresh?.includes(id) && earlier[id]) return earlier[id];
    // kept to be shown, but not new any more
    if (isTransient(error)) {
      const known = earlier[id] ?? savedParts.get(id);
      return known && { ...known, at: undefined };
    }
    // an expired sign-in may be renewed at any moment
    return error.kind === "not_signed_in" ? undefined : { range: read, events: [], at, refused: error };
  });
  const answers = Object.fromEntries(calendars.flatMap(({ id }, i) => (kept[i] ? [[id, kept[i]]] : [])));
  const nothingAnswered = calendars.length > 0 && errors.length === calendars.length;
  if (nothingAnswered && !savedParts.size && !Object.values(answers).some((a) => hasEventsFor(a, range))) throw firstFailure(errors);
  const waiting = calendars.filter((_, i) => errorByCalendar[i] !== null && isTransient(errorByCalendar[i]));
  return {
    ...pages.ageByAccount(),
    answers,
    events: eventsFor(answers, calendars, range),
    ...(nothingAnswered ? { error: firstFailure(errors) } : {}),
    failed: calendars.filter((_, i) => errorByCalendar[i] !== null).map((c) => c.name),
    ...(waiting.length ? { temporarilyFailed: waiting.map((c) => c.name), waiting: waiting.map((c) => c.id), retryIn: pauseOf(errors) } : {}),
    lost: errors.some((e) => e.kind === "not_signed_in"),
  };
};

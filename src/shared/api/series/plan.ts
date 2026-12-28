// "This and following", calculated without a request: where a series splits, what the new one gets, what stays of the old one.
import { knownZone, parseTime, wallInstant } from "@/shared/api/event-time";
import { changedFields, draftToBody, draftZone, type FullEvent, instant, organizesIt, type RawEvent, sameTime } from "@/shared/api/google-events";
import {
  addressOf,
  type Answer,
  answered,
  answerOf,
  answersOf,
  differs,
  guestsNowIn,
  keptInGoogle,
  openedGuests,
  withoutAnswer,
} from "@/shared/api/guest-lists";
import { splitRef } from "@/shared/api/ref";
import { dayOfSamePeriod, withoutDeleted } from "./hidden-days";
import { addedDatesOf, asExcluded, isDayOf, leftOutOf } from "./left-out";
import type { AppError, Attendee, CalendarEvent, DayAnswers, EventDraft, EventTime } from "@/shared/api/types";
import { t } from "@/shared/i18n";
import { addCalendarDays, combineDateTime, daysBetween, fromDateKey, toDateKey, toTimeKey } from "@/shared/lib/date";
import {
  buildRecurrence,
  endOf,
  excludedTimes,
  filterRDates,
  followStart,
  keepsDays,
  lowerCount,
  nthOccurrence,
  occurrenceOn,
  occurrencePlace,
  parseRecurrence,
  type Recurrence,
  type Rule,
  type RuleEnd,
  sameDays,
  sameEnd,
  truncateBefore,
  withExcluded,
  withWeekStart,
} from "@/shared/lib/rrule";
import { fromZoned, wallClock } from "@/shared/lib/tz";

/** When a series occurrence is scheduled by the rule (originalStart), even if it was moved to another time;
 *  for a regular event — its start. "This and following" is counted from it, as when deleting in Google */
export const occurrenceStart = (e: Pick<CalendarEvent, "start" | "originalStart" | "timeZone">): Date =>
  instant(e.originalStart, e.timeZone) ?? e.start;

export const readableWallInstant = (time: EventTime | undefined, zone: string): Date | null =>
  Number.isNaN(instant(time, zone)?.getTime()) ? null : wallInstant(time, zone);

/** event start by its time zone clock (not an instant) */
const draftStart = (d: EventDraft): Date =>
  d.allDay ? fromDateKey(d.startDate) : combineDateTime(d.startDate, d.startTime);

export const sameLines = (a: string[], b: string[]) => a.join("\n") === b.join("\n");

/** the rule in the form was changed (if the series rule didn't load, editing is impossible) */
export const recurrenceEdited = (d: EventDraft): boolean =>
  d.originalRecurrence !== undefined && (d.recurrenceChosen || !sameLines(d.recurrence, d.originalRecurrence));

// Stryker disable next-line Regex: no other line of a recurrence holds "RRULE:" inside it
export const ruleLines = (lines: string[]) => lines.filter((line) => /^RRULE:/i.test(line));

export const hasCount = (lines: string[]) => {
  const rules = ruleLines(lines);
  return rules.length === 1 && /(?:^RRULE:|;)COUNT=\d+(?:;|$)/i.test(rules[0]);
};

export const seriesZone = (draft: EventDraft, master: Pick<RawEvent, "start">): string =>
  knownZone(master.start?.timeZone) ?? knownZone(draft.originalStart?.timeZone) ?? draft.originalTimes?.zone ?? draftZone(draft);

/** Where "This and following" from this occurrence splits the series; null — it is the first one, so the whole series
 *  changes. A date that is missing or cannot be read stops the change: the split would leave both series or erase the wrong part */
export const splitPoint = (draft: EventDraft, master: Pick<RawEvent, "start">, zone: string): Date | null => {
  const at = instant(draft.originalStart, zone);
  const first = instant(master.start, zone);
  if (!at || !first || Number.isNaN(at.getTime()) || Number.isNaN(first.getTime())) {
    throw { kind: "other", message: t.scope.unreadableDate } satisfies AppError;
  }
  return at > first && !draft.answersBack ? at : null;
};

/** The occurrence comes after the series' first one by its place in the series, wherever it was moved, as
 *  planFollowing tells them: "This and following" from it starts a new series */
export const laterOccurrence = (draft: EventDraft, seriesStart: EventTime | null): boolean => {
  const zone = seriesZone(draft, { start: seriesStart ?? undefined });
  const at = instant(draft.originalStart, zone);
  const first = instant(seriesStart ?? undefined, zone);
  return Boolean(at && first && at > first && !draft.answersBack);
};

export const seriesRule = (d: EventDraft): Recurrence & { start: Date } => {
  const zone = seriesZone(d, {});
  const start = recurrenceEdited(d) ? null : readableWallInstant(d.originalStart, zone);
  return start
    ? { ...parseRecurrence(d.recurrence, start, zone), start }
    : { ...parseRecurrence(d.recurrence, draftStart(d), draftZone(d)), start: draftStart(d) };
};

export const draftRule = (d: EventDraft): ReturnType<typeof seriesRule> => {
  const { rule, extra, start: from } = seriesRule(d);
  const start = draftStart(d);
  return { rule: rule && followStart(rule, from, start), extra, start };
};

/** The rule chosen in the form. An untouched rule of a moved occurrence is shown on its new day ("every Tuesday" of a
 *  Wednesday series): choosing what is shown leaves it untouched, choosing Wednesday does not */
export const withChosenRecurrence = (d: EventDraft): EventDraft => {
  if (!d.originalRecurrence) return d;
  const untouched = { ...d, recurrence: d.originalRecurrence, recurrenceChosen: false };
  const { rule, extra, start } = draftRule(untouched);
  if (!rule) return d;
  const isShown = (r: Rule) => sameLines(d.recurrence, buildRecurrence(r, extra, start, d.allDay, draftZone(d)));
  return isShown(rule) || isShown(withWeekStart(rule)) ? untouched : { ...d, recurrenceChosen: true };
};

/** of lines that have one, see hasCount */
const countOf = (lines: string[]): number => Number((/COUNT=(\d+)/i.exec(ruleLines(lines)[0]) as RegExpExecArray)[1]);

/** For a form with an edited repeat. The end the series got at Google after the form was opened, as from a deletion of "This and following", when the form
 *  did not touch the end: it is the newer choice */
export const newEnd = (draft: EventDraft, master: Pick<RawEvent, "start" | "recurrence">): RuleEnd | undefined => {
  const zone = seriesZone(draft, master);
  const start = wallInstant(master.start, zone) as Date;
  const opened = endOf(draft.originalRecurrence as string[], start, zone);
  // Stryker disable next-line ArrayDeclaration: a line that is no rule has no end, like no lines
  const now = endOf(master.recurrence ?? [], start, zone);
  return sameEnd(endOf(draft.recurrence, draftStart(draft), draftZone(draft)), opened) && !sameEnd(now, opened) ? now : undefined;
};

/** The rule of the form. The dates added to the series and taken off it are Google's: the form has no field for them */
const editedRecurrence = (draft: EventDraft, master: RawEvent, countBefore: number): string[] => {
  const lines = ruleLines(draft.recurrence);
  if (!lines.length) return draft.recurrence;
  // Stryker disable next-line ArrayDeclaration: the text Stryker puts in is a line of no use, dropped by the app's reader
  const extra = (master.recurrence ?? []).filter((line) => !ruleLines([line]).length);
  const [end, to] = [newEnd(draft, master), draftStart(draft)];
  const { rule } = parseRecurrence(lines, to, draftZone(draft));
  if (!rule || !end) return [...lines, ...extra];
  // Stryker disable next-line ConditionalExpression: an end by a date takes no notice of a number
  const left: RuleEnd = end.kind === "count" ? { ...end, count: Math.max(1, end.count - countBefore) } : end;
  return buildRecurrence({ ...rule, end: left }, extra, to, draft.allDay, draftZone(draft));
};

/** The form has other days of the repeat than the series has once it is moved: another end alone changes no day */
const hasOtherDays = (draft: EventDraft, master: RawEvent, zone: string): boolean => {
  if (!recurrenceEdited(draft)) return false;
  const [from, to] = [wallInstant(draft.originalStart, zone) as Date, draftStart(draft)];
  // Stryker disable next-line ArrayDeclaration: a line that is no recurrence has no rule, like no lines
  const old = parseRecurrence(master.recurrence ?? [], from, zone).rule;
  const { rule } = parseRecurrence(draft.recurrence, to, draftZone(draft));
  return !(old && rule && sameDays(rule, followStart(old, from, to)));
};

/** Rule for occurrences "from this one on". If the rule wasn't edited, it follows the new start
 *  ("every Wednesday" → "every Thursday"), and the occurrence count is reduced by those already passed */
export const followingRecurrence = (draft: EventDraft, master: RawEvent, countBefore: number): string[] => {
  const original = master.recurrence ?? [];
  const zone = draftZone(draft);
  const originalZone = seriesZone(draft, master);
  if (recurrenceEdited(draft)) return editedRecurrence(draft, master, countBefore);
  // a save that changed the whole series may have moved its first day, the opened one
  const from = wallInstant(draft.answersBack ? master.start : draft.originalStart, originalZone) ?? draftStart(draft);
  const to = draftStart(draft);
  const { rule, extra } = parseRecurrence(original, from, originalZone);
  // from a date added after the last day of a rule ended by a count only the added dates are left
  if (hasCount(original) && countOf(original) <= countBefore) return ["RRULE:FREQ=DAILY;COUNT=1", ...extra];
  if (!rule) return lowerCount(original, countBefore);
  let next = followStart(rule, from, to);
  if (next.end.kind === "count") next = { ...next, end: { kind: "count", count: next.end.count - countBefore } };
  return buildRecurrence(next, extra, to, draft.allDay, zone);
};

/** master event fields that carry over to the new series: attendees, video meeting, reminders… */
const COPIED = [
  "summary",
  "description",
  "location",
  "colorId",
  "attachments",
  "attendees",
  "reminders",
  "conferenceData",
  "visibility",
  "transparency",
  "guestsCanInviteOthers",
  "guestsCanModify",
  "guestsCanSeeOtherGuests",
  "anyoneCanAddSelf",
  "source",
  "extendedProperties",
];

/** mayBeBack: days deleted from the series that may be in it again */
export type FollowingPlan =
  /** editing from the first occurrence means editing the whole series; placeOf: only when its days move */
  | { kind: "series"; patch: Record<string, unknown>; days: DayAnswers[]; placeOf?: PlaceInNew; mayBeBack: EventTime[] }
  /** otherwise a new series from this occurrence, and the old one ends before it */
  | { kind: "split"; create: Record<string, unknown>; truncate: { recurrence: string[] }; days: CarriedDay[]; placeOf: PlaceInNew; mayBeBack: EventTime[] };

/** where a day of the old series is in the new one, by its place in the old; null: the new one has no such day */
type PlaceInNew = (original: EventTime) => EventTime | null;

/** original: its place in the new series; id: the day in the old one */
export type CarriedDay = { original: EventTime; patch: Record<string, unknown>; id: string };

/** what a copied field is when Google leaves it out of an event: empty or its default */
const LEFT_OUT: Record<string, unknown> = {
  summary: "",
  description: "",
  location: "",
  colorId: null,
  attachments: [],
  attendees: [],
  conferenceData: null,
  visibility: "default",
  transparency: "opaque",
  guestsCanInviteOthers: true,
  guestsCanModify: false,
  guestsCanSeeOtherGuests: true,
  anyoneCanAddSelf: false,
  source: null,
};

const fieldOf = (e: FullEvent, key: string): unknown => (key in e ? e[key] : LEFT_OUT[key]);

type Mine = (a: Attendee) => boolean;

const organizerIn = (master: FullEvent): string | undefined => (master.organizer?.self ? master.organizer.email : undefined);

/** the calendar's own guests, by address in any case: the one Google marks in the series, as the form sends guests
 *  without the mark, the calendar when it organizes the series, and the account, which in a team calendar or another
 *  person's calendar is a guest Google does not mark */
const mineIn = (calendarId: string, master: FullEvent): Mine => {
  const emails = [splitRef(calendarId).account, master.attendees?.find((a) => a.self)?.email, organizerIn(master)].map((email) => email?.toLowerCase());
  return (a) => emails.includes(addressOf(a));
};

/** the answers of the calendar's own guests to an event, by address */
const ownAnswers = (e: FullEvent, mine: Mine): Map<string, Answer> =>
  new Map((e.attendees ?? []).filter(mine).map((a) => [addressOf(a), answerOf(a)]));

/** the guests without their answers; an own guest keeps its answer, or takes the one `answers` has for its address */
const withoutGuestAnswers = (attendees: Attendee[], mine: Mine, answers?: Map<string, Answer>): Attendee[] =>
  attendees.map((a) => (mine(a) ? answered(a, answers) : withoutAnswer(a)));

const organizerSide = (key: string, value: unknown, mine: Mine): unknown => (key === "attendees" ? withoutGuestAnswers(value as Attendee[], mine) : value);

/** a guest of the opened day only has no answer to the series, which asks it, but the series' organizer has accepted it */
const newToSeries = (master: FullEvent, opened: Attendee[]): [string, Answer][] => {
  const organizer = organizerIn(master)?.toLowerCase();
  return opened.map((a) => [addressOf(a), addressOf(a) === organizer ? { responseStatus: "accepted" } : {}]);
};

const askedAgain = (fields: Record<string, unknown>, mine: Mine): Record<string, unknown> =>
  fields.attendees ? { ...fields, attendees: withoutGuestAnswers(fields.attendees as Attendee[], mine) } : fields;

const ownOnDay = (day: FullEvent, master: FullEvent, key: string, mine: Mine): boolean =>
  JSON.stringify(organizerSide(key, fieldOf(day, key), mine)) !== JSON.stringify(organizerSide(key, fieldOf(master, key), mine));

/** the new series' guests: who among them are the calendar's own and, when the guests were edited in the form, the
 *  form's list and the new series' one */
type NewGuests = { mine: Mine; edited?: { form: Attendee[]; newSeries: Attendee[] } };

const addresses = (guests: Attendee[]): string => JSON.stringify(guests.map(addressOf));

const answeredOtherwise = (own: Map<string, Answer>, onDay: Attendee[], newSeries: Attendee[]): boolean => {
  const inNewSeries = answersOf(newSeries);
  return onDay.some((a) => {
    const answer = own.get(addressOf(a));
    return answer && differs(answer, inNewSeries.get(addressOf(a)));
  });
};

/** with the guests edited in the form a day gets its guest list, with the answers of the calendar's own guests to that
 *  day, when the list differs from the new series' one or one of the calendar's own guests answered the day otherwise */
const guestsOnDay = (day: FullEvent, mine: Mine, onDay: Attendee[], newSeries: Attendee[]): Record<string, unknown> => {
  const own = ownAnswers(day, mine);
  const otherGuests = addresses(onDay) !== addresses(newSeries);
  return answeredOtherwise(own, onDay, newSeries) || otherGuests ? { attendees: withoutGuestAnswers(onDay, mine, own) } : {};
};

/** Google gives every day of a series a guest added to the series or changed there, with its answer: a day such a
 *  guest answered otherwise is read again after the change and gets that guest's answer back */
const answeredOtherDays = (days: FullEvent[], master: FullEvent, sent?: Attendee[]): DayAnswers[] => {
  if (!sent) return [];
  const before = answersOf(master.attendees ?? []);
  const given = sent.filter((a) => !before.has(addressOf(a)) || differs(before.get(addressOf(a)), answerOf(a)));
  return days.flatMap((d) => {
    const onDay = answersOf(d.attendees ?? []);
    const replaced = given.filter((a) => onDay.has(addressOf(a)) && differs(onDay.get(addressOf(a)), answerOf(a)));
    if (d.status === "cancelled" || !replaced.length) return [];
    const guests = replaced.map((a) => ({ email: a.email, ...onDay.get(addressOf(a)) }));
    return [{ id: d.id, guests, series: replaced.map((a) => ({ email: a.email, ...answerOf(a) })) }];
  });
};

/** the opened day's list is the one a save of that day alone gives it, as the form showed that day's guests; a later
 *  day takes the new series' list */
const splitDayGuests = (draft: EventDraft, form: Attendee[], day: FullEvent): Attendee[] =>
  guestsNowIn(draft, keptInGoogle(draft, { attendees: form }, day.attendees), day.attendees).attendees;

const A_DAY = 24 * 60 * 60 * 1000;

/** an all-day day is counted by the calendar, not the clock: a day the clocks change is no shorter than the others.
 *  Without its end an all-day event lasts a day, and a timed one has no length to compare */
const lengthOf = (e: Pick<RawEvent, "start" | "end">, zone: string): number | undefined => {
  // Stryker disable next-line OptionalChaining: Google gives an event with an end a start too, and both are read only then
  const at = (time: EventTime | undefined) => (time?.date ? Date.parse(time.date) : Number(instant(time, zone)));
  if (e.end) return at(e.end) - at(e.start);
  // Stryker disable next-line OptionalChaining: a split is refused before it gets here when the series has no start
  return e.start?.date ? A_DAY : undefined;
};

/** The rules of the old series and of the new one. A rule that keeps its days keeps a changed day on its date; one
 *  whose days move with the start takes it to the occurrence at its place in the new series. Without them, with
 *  other days chosen in the form or a rule this app cannot follow, see placesInNew. "Every day" whose start
 *  changed its date with the time zone alone goes by place too: all its dates are other ones there */
type Rules = { old: Rule; oldStart: Date; next: Rule; keepsDays: boolean };

const isEveryDay = ({ freq, days }: Rule): boolean => freq === "DAILY" || days.length === 7;

const seriesRules = (draft: EventDraft, master: FullEvent, recurrence: string[], to: Date, zone: string): Rules | undefined => {
  if (hasOtherDays(draft, master, zone)) return undefined;
  const oldStart = wallInstant(master.start, zone) as Date;
  // Stryker disable next-line ArrayDeclaration: a line that is no rule parses as no rule, like no lines
  const old = parseRecurrence(master.recurrence ?? [], oldStart, zone).rule;
  const next = parseRecurrence(recurrence, to, draftZone(draft)).rule;
  // the date of the opened day in the new zone: when the zone alone changed it, or nothing did
  const onSameDay = toDateKey(to) === toDateKey(wallInstant(draft.originalStart, draftZone(draft)) as Date);
  return old && next ? { old, oldStart, next, keepsDays: !(onSameDay && isEveryDay(next)) && keepsDays(old, oldStart, next, to) } : undefined;
};

const placesInNew = (draft: EventDraft, timed: EventDraft, master: FullEvent, recurrence: string[], zone: string): PlaceInNew => {
  const from = wallInstant(draft.originalStart, zone) as Date;
  const to = draftStart(timed);
  const rules = seriesRules(timed, master, recurrence, to, zone);
  const isAddedDate = addedDatesOf(master, zone);
  const { start } = draftToBody(timed);
  const newRule = parseRecurrence(recurrence, to, draftZone(timed)).rule;
  /** With other days chosen in the form, or a rule this app cannot follow, a day keeps its date. When the new rule has no
   *  day there it goes as many days as the start did */
  const onSameDate = (day: Date): Date => (!newRule || isDayOf(newRule, to, day) ? day : addCalendarDays(day, daysBetween(from, to)));
  return (original) => {
    if (Number(instant(original, zone)) === Number(instant(draft.originalStart, zone))) return start;
    if (isAddedDate(original)) return original;
    const day = wallInstant(original, zone) as Date;
    const inPeriod = rules && dayOfSamePeriod(rules.next, from, to, day);
    const place = rules && occurrencePlace(rules.old, rules.oldStart, from, day);
    // Stryker disable next-line ConditionalExpression: no place is no index of the occurrences either, so none comes back
    if (place === null) return null;
    const byPlace = ({ next, keepsDays: isOnItsDate }: Rules, n: number) => (isOnItsDate ? occurrenceOn(next, to, day) : nthOccurrence(next, to, n));
    const byRule = () => (rules ? byPlace(rules, place as number) : onSameDate(day));
    const at = inPeriod === undefined ? byRule() : inPeriod;
    if (!at) return null;
    const date = toDateKey(at);
    return timed.allDay ? { date } : { dateTime: fromZoned(date, timed.startTime, draftZone(timed)).toISOString() };
  };
};

export const isMovedFrom = (from: EventTime | undefined, timed: EventDraft, zone: string): boolean =>
  !sameTime(draftToBody(timed).start, { timeZone: zone, ...from });

const deletedOf = (days: FullEvent[]): EventTime[] => days.flatMap((d) => (d.status === "cancelled" ? [d.originalStartTime as EventTime] : []));

/** The recurrence of the series with its deleted days as lines of it: a split sent again needs them, and Google may have
 *  cut the series meanwhile and forgotten them */
export const withDeletedDays = (master: FullEvent, days: FullEvent[], zone: string): string[] => {
  const lines = master.recurrence as string[];
  // where a guest may have taken a day off their own calendar alone, it is not known to be deleted
  const deleted = organizesIt(master) ? deletedOf(days) : [];
  return deleted.length ? withExcluded(lines, [...excludedTimes(lines, zone), ...deleted.map((day) => asExcluded(day, zone))], zone) : lines;
};

const carriedDays = (
  draft: EventDraft,
  master: FullEvent,
  changed: Record<string, unknown>,
  days: FullEvent[],
  split: Date,
  zone: string,
  placeOf: PlaceInNew,
  guests: NewGuests,
): CarriedDay[] =>
  days.flatMap((d): CarriedDay[] => {
    if (d.status === "cancelled") return [];
    const original = d.originalStartTime as EventTime;
    const onNew = placeOf(original);
    if (!onNew) return [];
    const splitDay = Number(instant(original, zone)) === split.getTime();
    const own = COPIED.filter(
      (k) => (k in d || k in LEFT_OUT) && !(k in changed) && ownOnDay(d, master, k, guests.mine),
    );
    const ownTime =
      !(splitDay && "start" in changed) &&
      (Number(instant(d.start, zone)) !== Number(instant(original, zone)) || lengthOf(d, zone) !== (lengthOf(master, zone) ?? lengthOf(d, zone)));
    const patch = {
      ...Object.fromEntries(own.map((k) => [k, organizerSide(k, fieldOf(d, k), guests.mine)])),
      ...(guests.edited
        ? guestsOnDay(d, guests.mine, splitDay ? splitDayGuests(draft, guests.edited.form, d) : guests.edited.newSeries, guests.edited.newSeries)
        : {}),
      ...(ownTime ? { start: d.start, end: d.end } : {}),
    };
    return Object.keys(patch).length ? [{ original: onNew, patch, id: d.id }] : [];
  });

const atSeriesTime = (draft: EventDraft, master: FullEvent, zone: string): EventDraft => {
  const day = wallInstant(draft.originalStart, zone) as Date;
  const start = parseTime(master.start, zone) as NonNullable<ReturnType<typeof parseTime>>;
  const end = instant(master.end, zone);
  if (!end) return draft;
  const startDate = toDateKey(day);
  const length = end.getTime() - start.date.getTime();
  if (start.allDay) return { ...draft, allDay: true, startDate, endDate: toDateKey(addCalendarDays(day, daysBetween(start.date, end) - 1)) };
  const startTime = toTimeKey(wallClock(start.date, zone));
  const ends = wallClock(new Date(fromZoned(startDate, startTime, zone).getTime() + length), zone);
  return {
    ...draft,
    allDay: false,
    timeZone: zone,
    endTimeZone: knownZone((master.end as EventTime).timeZone) ?? zone,
    originalTimes: undefined,
    startDate,
    startTime,
    endDate: toDateKey(ends),
    endTime: toTimeKey(ends),
  };
};

/** last — the start of the series' last occurrence by Google, for a counted rule this app cannot follow */
export const planFollowing = (
  draft: EventDraft, master: FullEvent, countBefore: number, changedDays: FullEvent[] = [], last?: Date,
): FollowingPlan => {
  const zone = seriesZone(draft, master);
  const split = splitPoint(draft, master, zone);
  const changed = changedFields(draftToBody(draft), draft.baseline);
  const timed = "start" in changed ? draft : atSeriesTime(draft, master, zone);
  const recurrence = followingRecurrence(timed, master, countBefore);
  const answers = new Map([...newToSeries(master, openedGuests(draft)), ...answersOf(master.attendees ?? [])]);
  const now = guestsNowIn(draft, changed, master.attendees, answers);
  const mine = mineIn(draft.calendarId, master);
  const { start, end } = draftToBody(timed);
  const lastDay = endOf(recurrence, draftStart(timed), draftZone(timed));
  const opened = split ? draft.originalStart : master.start;
  // the series was given an end meanwhile, before the day it is to start on now
  if (lastDay?.kind === "until" && lastDay.date < timed.startDate && toDateKey(wallInstant(opened, zone) as Date) <= lastDay.date) {
    throw { kind: "series_changed", message: t.errors.dayNotInSeries } satisfies AppError;
  }
  const saveWithoutDeleted = (from: EventTime) => {
    // Stryker disable next-line ArrayDeclaration: a line that is no recurrence has no rule, like no lines
    const old = { start: master.start as EventTime, recurrence: master.recurrence ?? [], zone };
    const isMoved = "start" in changed && !sameTime(start, { timeZone: zone, ...from });
    // a guest may have taken a day off their own calendar alone: for the others it is there
    const isOwn = organizesIt(master);
    const cancelled = deletedOf(changedDays);
    // a start that is not sent stays as Google has it, to the second
    const newStart = split || "start" in changed ? start : from;
    const known = withoutDeleted(
      { old, from, next: { start: newStart, recurrence, zone: draftZone(timed) }, isEdited: hasOtherDays(timed, master, zone) },
      // Stryker disable next-line ArrayDeclaration: the text Stryker puts in is no time of a day
      leftOutOf(master, zone, isOwn ? cancelled : [], split ?? undefined),
      // Stryker disable next-line ArrayDeclaration: the text Stryker puts in is no time of a day
      isMoved ? [from] : [],
    );
    return isOwn ? known : { ...known, mayBeBack: [...known.mayBeBack, ...cancelled] };
  };
  if (!split) {
    const days = answeredOtherDays(changedDays, master, now.attendees);
    if (!recurrenceEdited(draft) && !("start" in changed)) return { kind: "series", patch: now, days, mayBeBack: [] };
    // after a save whose answer was lost the series may start at the new time already
    const { recurrence: lines, mayBeBack } = saveWithoutDeleted(master.start as EventTime);
    return { kind: "series", patch: { ...now, recurrence: lines }, days, mayBeBack, placeOf: (original) => placesInNew(draft, timed, master, recurrence, zone)(original) };
  }
  const { recurrence: lines, mayBeBack } = saveWithoutDeleted(draft.originalStart as EventTime);
  const body = { ...now, start, end, recurrence: lines };
  // Stryker disable next-line MethodExpression: a field the series lacks would be undefined, which a request leaves out
  const copied = Object.fromEntries(COPIED.filter((k) => k in master).map((k) => [k, master[k]]));
  // the new series also keeps the master event's foreign hidden fields, not only travel time
  const props = body.extendedProperties
    ? {
        extendedProperties: {
          ...master.extendedProperties,
          private: { ...master.extendedProperties?.private, ...body.extendedProperties.private },
        },
      }
    : {};
  const create = askedAgain(
    // Stryker disable next-line StringLiteral: filterRDates takes any part but "before" as the following one
    { ...copied, ...body, ...props, recurrence: filterRDates(body.recurrence, split, "following", zone) },
    mine,
  );
  const edited = changed.attendees && { form: changed.attendees, newSeries: create.attendees as Attendee[] };
  const guests = { mine, edited };
  const placeOf = placesInNew(draft, timed, master, recurrence, zone);
  return {
    kind: "split",
    create,
    truncate: { recurrence: trimBefore(master, split, zone, last) },
    days: carriedDays(draft, master, changed, changedDays, split, zone, placeOf, guests),
    placeOf,
    mayBeBack,
  };
};

/** Nothing of the series is left from this time on: it was cut before it */
export const noOccurrenceFrom = (master: FullEvent, at: Date, zone: string, last?: Date): boolean => {
  // Stryker disable next-line ArrayDeclaration: a series without lines is never cut: a line that is no rule differs from the cut one, so the answer is no either way
  const lines = master.recurrence ?? [];
  return lines.length > 0 && sameLines(trimBefore(master, at, zone, last), lines);
};

export const trimBefore = (master: FullEvent, at: Date, zone: string, last?: Date): string[] =>
  truncateBefore(master.recurrence ?? [], at, Boolean((master.start as EventTime).date), zone, instant(master.start, zone) ?? undefined, last);

// Which days a changed series is saved without: the ones the person deleted, and only when it is certain which they are now.
import { wallInstant } from "@/shared/api/event-time";
import { instant } from "@/shared/api/google-events";
import type { EventTime } from "@/shared/api/types";
import { addCalendarDays, daysBetween, toDateKey } from "@/shared/lib/date";
import { isRuleDay, keepRDates, parseRecurrence, rdateInstants, type Rule, withExcluded } from "@/shared/lib/rrule";
import { fromZonedParts, sameZone } from "@/shared/lib/tz";
import { asExcluded, isDayOf, type LeftOut } from "./left-out";

type Series = { start: EventTime; recurrence: string[]; zone: string };
/** from: the day the change starts at, by its place in the old series; isEdited: the form has other days of the repeat, whatever its end */
export type SeriesChange = { old: Series; from: EventTime; next: Series; isEdited: boolean };

type Doubt = "the app cannot read the rule" | "the zone moved the days" | "no one day of the new series stands for it";
/** kept: its old time, where no other meeting can be */
type Counterpart = { day: EventTime } | { gone: true } | { unsure: Doubt; kept?: EventTime };

const GONE = { gone: true } as const;
const periodOf = ({ freq }: Rule, day: Date): string | undefined => {
  if (freq === "MONTHLY") return toDateKey(day).slice(0, 7);
  return freq === "YEARLY" ? toDateKey(day).slice(0, 4) : undefined;
};

/** A rule by months or years has one day in each. The day of the new rule in the same month or year; null: none there;
 *  undefined: the rule goes by days or weeks, or the series starts in another month or year now */
export const dayOfSamePeriod = (next: Rule, from: Date, to: Date, day: Date): Date | null | undefined => {
  const period = periodOf(next, day);
  if (!period || periodOf(next, from) !== periodOf(next, to)) return undefined;
  const first = next.freq === "MONTHLY" ? new Date(day.getFullYear(), day.getMonth(), 1) : new Date(day.getFullYear(), to.getMonth(), 1);
  for (let d = first; d.getMonth() === first.getMonth(); d = addCalendarDays(d, 1)) if (isRuleDay(next, to, d)) return isDayOf(next, to, d) ? d : null;
  return null;
};

/** A rule with one day in each of its periods moves all its days alike: up to how many days that can be told for. A week
 *  later is the same date for every week, and another one for every second week */
const farthestMove = ({ freq, days, interval }: Rule): number => {
  if (freq === "DAILY") return interval - 1;
  if (days.length !== 1) return 0;
  return interval > 1 ? 7 : 6;
};
const clockOf = (d: Date): string => [d.getHours(), d.getMinutes(), d.getSeconds()].join(":");

/** The day of the new series a deleted day of the old one is now. A living meeting is never hidden, so in any doubt the
 *  answer is "unsure": then the deleted day may come back. Certain are:
 *  - the same moment, in a series that is not moved;
 *  - the same date: the old series had no other meeting on it;
 *  - the same month or year of a rule that has one day in it;
 *  - as many days away as the start was moved, a week at most, for a rule with one day in a period */
export const counterpartIn = ({ old, from, next, isEdited }: SeriesChange) => {
  const [first, to] = [wallInstant(from, old.zone) as Date, wallInstant(next.start, next.zone) as Date];
  const isAllDay = Boolean(next.start.date);
  const isSameKind = isAllDay === Boolean(from.date);
  const isSameMoment = isSameKind && Number(instant(from, old.zone)) === Number(instant(next.start));
  const isSameZone = isAllDay || Boolean(from.date) || sameZone(old.zone, next.zone);
  const isSameClock = isSameKind && isSameZone && clockOf(first) === clockOf(to);
  const oldRule = parseRecurrence(old.recurrence, wallInstant(old.start, old.zone) as Date, old.zone).rule;
  const { rule } = parseRecurrence(next.recurrence, to, next.zone);
  const isRead = Boolean(oldRule && rule);
  const moved = daysBetween(first, to);
  const on = (d: Date): Counterpart => ({
    day: isAllDay ? { date: toDateKey(d) } : { dateTime: fromZonedParts(d.getFullYear(), d.getMonth() + 1, d.getDate(), to.getHours(), to.getMinutes(), to.getSeconds(), next.zone).toISOString() },
  });
  const byDate = (rule: Rule, day: Date): Counterpart => {
    const inPeriod = isEdited ? undefined : dayOfSamePeriod(rule, first, to, day);
    if (inPeriod !== undefined) return inPeriod ? on(inPeriod) : GONE;
    // in the other zone the whole series may be a date later or earlier. The first day tells it: the clocks of the two
    // zones may change on other dates, and a day found by its moment could be the next one
    const date = isSameMoment ? addCalendarDays(day, moved) : day;
    if (isDayOf(rule, to, date)) return on(date);
    // Stryker disable next-line EqualityOperator: the first day of the new series is a day of it, found above
    const isBeforeStart = daysBetween(to, date) < 0;
    if (isBeforeStart || isRuleDay(rule, to, date)) return GONE;
    // other days were chosen for the same first day: this one is not among them
    if (isEdited && moved === 0) return GONE;
    if (isEdited || Math.abs(moved) > farthestMove(rule)) return { unsure: "no one day of the new series stands for it" };
    const taken = addCalendarDays(day, moved);
    return isDayOf(rule, to, taken) ? on(taken) : GONE;
  };
  const counterpart = (deleted: EventTime): Counterpart => {
    if (isSameMoment && isSameZone && !isEdited) return { day: deleted };
    if (!rule || !isRead) return { unsure: "the app cannot read the rule", ...(isSameClock ? { kept: deleted } : {}) };
    if (!isSameZone && !isSameMoment && moved !== 0) return { unsure: "the zone moved the days" };
    return byDate(rule, wallInstant(deleted, old.zone) as Date);
  };
  return { isRead, counterpart };
};

/** The recurrence of the new series without the deleted days, and the ones that may come back. Google forgets the
 *  deletions of a series given another time or rule (checked live), and a new series has none. Named in the same request
 *  (EXDATE), they are never there in between, and no guest hears of them. A deleted date added to the series is taken off it
 *  @param movedAway the old time of the first day, when this save gives it another: it may be a date added to the series */
export const withoutDeleted = (change: SeriesChange, { all, ofRule }: LeftOut, movedAway: EventTime[]): { recurrence: string[]; mayBeBack: EventTime[] } => {
  const { old, next } = change;
  // the form took the repeat off
  if (!next.recurrence.length) return { recurrence: [], mayBeBack: [] };
  const at = (day: EventTime) => Number(instant(day, old.zone));
  const off = new Set([...all, ...movedAway].map(at));
  const lines = keepRDates(next.recurrence, (date) => !off.has(Number(date)), old.zone);
  // what is there whatever was deleted: the meeting saved in the form, and the dates added to the series
  const there = new Set([at(next.start), ...rdateInstants(lines, old.zone).map(Number)]);
  const { isRead, counterpart } = counterpartIn(change);
  const found = (isRead ? ofRule : all).map((deleted) => ({ deleted, now: counterpart(deleted) }));
  const hidden = found.flatMap(({ now }) => ("day" in now ? now.day : (now as { kept?: EventTime }).kept) ?? []);
  return {
    recurrence: withExcluded(lines, hidden.filter((day) => !there.has(at(day))).map((day) => asExcluded(day, old.zone)), next.zone),
    mayBeBack: found.flatMap(({ deleted, now }) => ("unsure" in now ? [deleted] : [])),
  };
};

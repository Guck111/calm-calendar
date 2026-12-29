// The days deleted from a series when it is changed. A deleted day is a date: it stays deleted on the same date, or the app
// does not touch it and names it.
import { wallInstant } from "@/shared/api/event-time";
import { type FullEvent, instant, organizesIt } from "@/shared/api/google-events";
import type { EventTime } from "@/shared/api/types";
import { daysBetween, toDateKey, toTimeKey } from "@/shared/lib/date";
import { type ExcludedTime, excludedTimes, isRuleDay, parseRecurrence, rdateInstants, withExcluded, withoutExcluded } from "@/shared/lib/rrule";
import { fromZonedParts, sameZone } from "@/shared/lib/tz";
import { atTimeOf } from "./left-out";

export type SeriesChange = {
  /** the series as Google has it, and its zone */
  master: FullEvent; zone: string;
  /** the day the change starts at, where Google plans it, and where it starts now */
  from: EventTime; start: EventTime; startZone: string;
  /** the repeat was changed in the form */
  isEdited: boolean;
};

const asExcluded = (day: EventTime, zone: string): ExcludedTime =>
  (day.date ? { date: day.date } : { dateTime: (instant(day, zone) as Date).toISOString() });

const hasSeveralADay = (lines: string[]): boolean => lines.some((line) => /BY(HOUR|MINUTE|SECOND)=|=(HOUR|MINUTE|SECOND)LY/i.test(line));

/** The rule with the deleted days as lines of it */
export const withDeleted = (lines: string[], deleted: EventTime[], zone: string): string[] =>
  (deleted.length ? withExcluded(lines, [...excludedTimes(lines, zone), ...deleted.map((day) => asExcluded(day, zone))], zone) : lines);

/** Google forgets the deletions of a series given another time or rule (checked live), and a new series has none. Named in
 *  the rule by the same request (EXDATE), the days are never there in between, and no guest hears of them.
 *  - Nothing moved, the first day is at its moment and at the clock of the series: the same moments are left out.
 *  - The first day keeps its date, and the zone is the same: so does every other day, and on the date of a deleted one the
 *    series had no other meeting. That date is left out, at the new time.
 *  - Another first day or zone, someone else's series (a guest may have taken a day off their own calendar alone), dates
 *    added to it or several times a day: which day the deleted one is now would be a guess, so none is left out.
 *  @param lines the rule of the changed series
 *  @param cancelled the days Google has as deleted, from the first changed day on
 *  @returns mayBeBack: the deleted days that may be there again */
export const withoutDeleted = (
  { master, zone, from, start, startZone, isEdited }: SeriesChange, lines: string[], cancelled: EventTime[],
): { recurrence: string[]; mayBeBack: EventTime[] } => {
  // the form took the repeat off
  if (!lines.length) return { recurrence: [], mayBeBack: [] };
  const at = (day: EventTime) => Number(instant(day, zone));
  const [first, to] = [wallInstant(from, zone) as Date, wallInstant(start, startZone) as Date];
  // Stryker disable next-line ArrayDeclaration: a line that is no recurrence leaves out no day, like no lines
  const old = master.recurrence ?? [];
  const isOwn = organizesIt(master);
  const isSameZone = Boolean(from.date ?? start.date) || sameZone(zone, startZone);
  // a line, or a deletion, at another time is left from an earlier time of the series and takes nothing out
  const added = new Set(rdateInstants(old, zone).map(Number));
  const isSeveral = hasSeveralADay(old);
  const isAtItsTime = atTimeOf(master, zone);
  const isLeftOut = (day: EventTime) => isSeveral || isAtItsTime(day) || added.has(at(day));
  // a date added to the series keeps its time, before the new first day too
  const isAddedElsewhere = (day: EventTime) => added.has(at(day)) && at(day) !== at(from);
  // the first day of the changed series is the meeting saved in the form. In another zone a later meeting may have its date
  const firstMoment = Math.max(at(from), Number(instant(start, startZone)));
  const isAfterFirst = (day: EventTime) => daysBetween(to, wallInstant(day, zone) as Date) > 0 || (!isSameZone && at(day) > firstMoment);
  const deleted = [...excludedTimes(old, zone), ...cancelled]
    .filter((day) => isLeftOut(day) && at(day) >= at(from) && (isAfterFirst(day) || isAddedElsewhere(day)));
  const { rule } = parseRecurrence(lines, to, startZone);
  // other days of the repeat may have the meeting on another date: the 2nd of a month is its first Monday
  const isElsewhere = (day: EventTime) => isEdited && !(rule && isRuleDay(rule, to, wallInstant(day, zone) as Date));

  // the other days take the clock of the first one: it may be an added date, or a day the clocks skip the series' time
  const clockOf = (time: EventTime, of: string) => (time.date ? null : toTimeKey(wallInstant(time, of) as Date));
  if (isSameZone && at(from) === at(start) && clockOf(start, startZone) === clockOf(master.start as EventTime, zone)) {
    // the meeting saved in the form is there, though another device left it out meanwhile
    const isOther = (day: EventTime) => at(day) !== at(start);
    const excluded = [...excludedTimes(old, zone).filter(isOther), ...(isOwn ? cancelled.filter(isOther) : [])];
    return {
      recurrence: withExcluded(lines, excluded.map((day) => asExcluded(day, zone)), zone),
      mayBeBack: isOwn ? deleted.filter(isElsewhere) : cancelled.filter(isOther),
    };
  }
  const isOnItsDate = isOwn && isSameZone && daysBetween(first, to) === 0 && !added.size && !isSeveral;
  if (!isOnItsDate) return { recurrence: withoutExcluded(lines), mayBeBack: deleted };
  const atNewTime = (deletedDay: EventTime): ExcludedTime => {
    const day = wallInstant(deletedDay, zone) as Date;
    if (start.date) return { date: toDateKey(day) };
    return { dateTime: fromZonedParts(day.getFullYear(), day.getMonth() + 1, day.getDate(), to.getHours(), to.getMinutes(), to.getSeconds(), startZone).toISOString() };
  };
  return { recurrence: withExcluded(lines, deleted.map(atNewTime), startZone), mayBeBack: deleted.filter(isElsewhere) };
};

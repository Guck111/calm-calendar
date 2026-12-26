// Recurrence rules of an .ics file. Supported are those found in real files (Google, Outlook, timetables, sports):
// FREQ DAILY/WEEKLY/MONTHLY/YEARLY with INTERVAL, COUNT, UNTIL, BYDAY (and "2nd Tuesday"), BYMONTHDAY, BYMONTH.
// A rule with anything else (BYSETPOS…) shows only the first event of the series — better one correct than many wrong.
import { localTimeZone } from "@/shared/lib/date";
import { zoneOffset } from "@/shared/lib/tz";
import { ruleDays, type Steps } from "./rule-days";
import { DAY_MS, dayNumber, type IcsTime, onDay, parseTime, timeAt, toInstant, wallStamp } from "./time";

type Freq = "DAILY" | "WEEKLY" | "MONTHLY" | "YEARLY";
const WEEKDAY_CODES = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];

export type IcsRule = {
  freq: Freq;
  interval: number;
  count?: number;
  until?: IcsTime;
  byDay: { n?: number; wd: number }[];
  byMonthDay: number[];
  byMonth: number[];
  /** week start day for INTERVAL with WEEKLY, 0 — Sunday */
  wkst: number;
};

/** more than any calendar has days: a longer interval gives the same, the first period alone */
const MAX_INTERVAL = 1e7;

const numbers = (v: string | undefined, max: number): number[] | null => {
  if (!v) return [];
  const out = v.split(",").map(Number);
  return out.every((n) => Number.isInteger(n) && n !== 0 && Math.abs(n) <= max) ? out : null;
};

/** null — a rule with something we can't expand */
export const parseRule = (value: string): IcsRule | null => {
  const parts = new Map<string, string>();
  for (const p of value.replace(/^RRULE:/i, "").split(";")) {
    const [k, v] = p.split("=");
    if (k && v !== undefined) parts.set(k.toUpperCase(), v.toUpperCase());
  }
  const known = new Set(["FREQ", "INTERVAL", "COUNT", "UNTIL", "BYDAY", "BYMONTHDAY", "BYMONTH", "WKST"]);
  if ([...parts.keys()].some((k) => !known.has(k))) return null;
  const freq = parts.get("FREQ") as Freq;
  if (!["DAILY", "WEEKLY", "MONTHLY", "YEARLY"].includes(freq)) return null;
  const interval = Number(parts.get("INTERVAL") ?? 1);
  if (!Number.isInteger(interval) || interval < 1) return null;
  const count = parts.has("COUNT") ? Number(parts.get("COUNT")) : undefined;
  if (count !== undefined && (!Number.isInteger(count) || count < 1)) return null;
  const untilPart = parts.get("UNTIL");
  const until = untilPart === undefined ? undefined : parseTime(untilPart);
  if (until === null) return null;
  const byDay: IcsRule["byDay"] = [];
  for (const tok of parts.get("BYDAY")?.split(",") ?? []) {
    const m = /^([+-]?\d{1,2})?(SU|MO|TU|WE|TH|FR|SA)$/.exec(tok);
    if (!m) return null;
    const n = m[1] ? Number(m[1]) : undefined;
    if (n === 0) return null;
    byDay.push({ ...(n ? { n } : {}), wd: WEEKDAY_CODES.indexOf(m[2]) });
  }
  const byMonthDay = numbers(parts.get("BYMONTHDAY"), 31);
  const byMonth = numbers(parts.get("BYMONTH"), 12);
  if (!byMonthDay || !byMonth || byMonth.some((n) => n <= -1)) return null;
  const wkst = WEEKDAY_CODES.indexOf(parts.get("WKST") ?? "MO");
  if (wkst < 0) return null;
  return { freq, interval: Math.min(interval, MAX_INTERVAL), ...(count ? { count } : {}), ...(until ? { until } : {}), byDay, byMonthDay, byMonth, wkst };
};

/** UNTIL by the event clock: time without Z is in the event time zone, a date without time for a timed event — until the end of the day */
const untilTime = (until: IcsTime, first: IcsTime): IcsTime => {
  const clock = { zone: first.zone, utc: first.utc, customZone: first.customZone };
  if (until.time) return until.utc ? until : { ...until, ...clock };
  return first.time ? { ...until, time: { h: 23, mi: 59, s: 59 }, ...clock } : until;
};

/** The clock of the event has this time on this day: it was not skipped as clocks went forward */
const isThere = (time: IcsTime): boolean =>
  !time.time || wallStamp(timeAt(time, toInstant(time))) === wallStamp(time);

/** the shortest change of a clock and back takes an hour less than a week: Gaza, October 2040 */
const BLOCK_DAYS = 5;
const BLOCKS = 60;
const partOf = (day: number): number => Math.floor(day / (BLOCKS * BLOCK_DAYS));
/** before the first zones by law every place had one time of its own */
const FIRST_PART = partOf(dayNumber(1840, 1, 1));
/** a file with hundreds of old zones may not take the computer for long: its steps end first */
const PART_STEPS = 5_000;
/** By zone and part of the calendar, the days on which its clock may have been changed. Finding a time in its zone is a
 *  hundred times the rest of the work for a day, and the series of a file share a few zones */
const changeDays = new Map<string, Map<number, Set<number>>>();

const readChangeDays = (zone: string, part: number): Set<number> => {
  const offsetAt = (day: number): number => zoneOffset(zone, new Date(day * DAY_MS));
  const isChanged = (from: number, to: number): boolean => offsetAt(from) !== offsetAt(to);
  return new Set(
    Array.from({ length: BLOCKS }, (_, i) => (part * BLOCKS + i) * BLOCK_DAYS)
      // the midnight is of Greenwich: with a day more on each side it is before and after the day in any zone
      .filter((block) => isChanged(block - 1, block + BLOCK_DAYS + 1))
      .flatMap((block) => Array.from({ length: BLOCK_DAYS }, (_, i) => block + i))
      .filter((day) => isChanged(day - 1, day + 2)),
  );
};

/** Tells the days on which the clock may skip a time: an earlier day that is none of them is counted without a look at the clock */
const mayBeSkipped = (first: IcsTime, steps: Steps): ((day: number) => boolean) => {
  // these are quick to ask; the first two are always there
  if (!first.time || first.utc || first.customZone) return () => true;
  // most series are never asked: to find the zone of the computer takes longer than their days of a week
  let zone: string | undefined;
  return (day) => {
    // Stryker disable next-line MethodExpression,LogicalOperator: the letters only have to be of one kind; asked again, the zone is the same
    zone ??= (first.zone ?? localTimeZone()).toLowerCase();
    const parts = changeDays.get(zone) ?? new Map<number, Set<number>>();
    changeDays.set(zone, parts);
    const part = Math.max(partOf(day), FIRST_PART);
    const known = parts.get(part);
    if (known) return known.has(day);
    steps.zones = (steps.zones ?? 0) + PART_STEPS;
    const days = readChangeDays(zone, part);
    parts.set(part, days);
    return days.has(day);
  };
};

/** The starts from the day `earliest` to `lastDay`, without the first one; ends early when the steps run out. undefined: an
 *  earlier day that only counts */
export function* ruleStarts(first: IcsTime, rule: IcsRule, earliest: number, lastDay: number, steps: Steps): Iterable<IcsTime | undefined> {
  const start = dayNumber(first.y, first.mo, first.d);
  // a day has one start at most: a COUNT of at least as many as there are days does not end the series before the last one
  const count = rule.count ?? Infinity;
  const from = count <= lastDay - start ? start + 1 : Math.max(start + 1, earliest);
  const until = rule.until ? toInstant(untilTime(rule.until, first)) : null;
  // the days before the first needed one only count toward COUNT
  const isDoubtful = mayBeSkipped(first, steps);
  let produced = 1;
  if (produced >= count) return;
  for (const day of ruleDays(rule, start, from, lastDay, steps)) {
    if (steps.left-- <= 0) return;
    let shown: IcsTime | undefined;
    if (day >= earliest || isDoubtful(day)) {
      const time = onDay(first, day);
      if (!isThere(time)) continue;
      if (until && toInstant(time) > until) return;
      if (day >= earliest) shown = time;
    }
    yield shown;
    if (++produced >= count) return;
  }
}

// Recurrence rules of an .ics file. Supported are those found in real files (Google, Outlook, timetables, sports):
// FREQ DAILY/WEEKLY/MONTHLY/YEARLY with INTERVAL, COUNT, UNTIL, BYDAY (and "2nd Tuesday"), BYMONTHDAY, BYMONTH.
// A rule with anything else (BYSETPOS…) shows only the first event of the series — better one correct than many wrong.
import { ruleDays, type Steps } from "./rule-days";
import { dayNumber, type IcsTime, onDay, parseTime, timeAt, toInstant, wallStamp } from "./time";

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

/** Clocks go forward at night, so the days of a later hour are counted without a look at the clock: finding a time in its
 *  zone is a hundred times the rest of the work for a day. The few days a known zone left out whole (Samoa, 30 December 2011) or
 *  changed later (Casey in Antarctica) then count toward COUNT. A zone described in the file may change at any hour */
const NIGHT_ENDS = 4;

/** The clock of the event has this time on this day: it was not skipped as clocks went forward */
const isThere = (time: IcsTime): boolean =>
  !time.time || wallStamp(timeAt(time, toInstant(time))) === wallStamp(time);

const BLOCK_DAYS = 14;

/** Tells the days near no change of the clock, two weeks at a time: a time at night is there on each of them. No zone changes
 *  its clock and changes it back within that */
const quietDays = (first: IcsTime): ((day: number) => boolean) => {
  const offsetAt = (day: number): number => {
    const noon = { ...onDay(first, day), time: { h: 12, mi: 0, s: 0 } };
    return wallStamp(noon) - toInstant(noon).getTime();
  };
  let known: { block: number; isQuiet: boolean } | undefined;
  return (day) => {
    const block = Math.floor(day / BLOCK_DAYS);
    if (known?.block !== block) known = { block, isQuiet: offsetAt(block * BLOCK_DAYS - 1) === offsetAt((block + 1) * BLOCK_DAYS) };
    return known.isQuiet;
  };
};

/** The starts from the day `earliest` to `lastDay`, without the first one; ends early when the steps run out */
export function* ruleStarts(first: IcsTime, rule: IcsRule, earliest: number, lastDay: number, steps: Steps): Iterable<IcsTime> {
  const start = dayNumber(first.y, first.mo, first.d);
  // a day has one start at most: a COUNT of at least as many as there are days does not end the series before the last one
  const count = rule.count ?? Infinity;
  const from = count <= lastDay - start ? start + 1 : Math.max(start + 1, earliest);
  const until = rule.until ? toInstant(untilTime(rule.until, first)) : null;
  // the days before the first needed one only count toward COUNT
  const isQuiet = first.time && first.time.h < NIGHT_ENDS ? quietDays(first) : () => true;
  const isCounted = (day: number): boolean => !first.customZone && isQuiet(day);
  let produced = 1;
  if (produced >= count) return;
  for (const day of ruleDays(rule, start, from, lastDay, steps)) {
    if (steps.left-- <= 0) return;
    if (day >= earliest || !isCounted(day)) {
      const time = onDay(first, day);
      if (!isThere(time)) continue;
      if (until && toInstant(time) > until) return;
      if (day >= earliest) yield time;
    }
    if (++produced >= count) return;
  }
}

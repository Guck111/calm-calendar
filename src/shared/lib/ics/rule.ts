// Recurrence rules of an .ics file. Supported are those found in real files (Google, Outlook, timetables, sports):
// FREQ DAILY/WEEKLY/MONTHLY/YEARLY with INTERVAL, COUNT, UNTIL, BYDAY (and "2nd Tuesday"), BYMONTHDAY, BYMONTH.
// A rule with anything else (BYSETPOS…) shows only the first event of the series — better one correct than many wrong.
import { dayNumber, daysInMonth, daysInYear, fromDayNumber, type IcsTime, onDay, parseTime, timeAt, toInstant, wallStamp } from "./time";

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
  return { freq, interval, ...(count ? { count } : {}), ...(until ? { until } : {}), byDay, byMonthDay, byMonth, wkst };
};

/** the day (day number) matches the rule; start — day number of the series start */
const matches = (rule: IcsRule, start: number, day: number): boolean => {
  const s = fromDayNumber(start);
  const c = fromDayNumber(day);
  switch (rule.freq) {
    case "DAILY":
      if ((day - start) % rule.interval !== 0) return false;
      break;
    case "WEEKLY": {
      const weekStart = (n: number) => n - ((fromDayNumber(n).wd - rule.wkst + 7) % 7);
      if (Math.round((weekStart(day) - weekStart(start)) / 7) % rule.interval !== 0) return false;
      break;
    }
    case "MONTHLY":
      if (((c.y - s.y) * 12 + c.mo - s.mo) % rule.interval !== 0) return false;
      break;
    case "YEARLY":
      if ((c.y - s.y) % rule.interval !== 0) return false;
      break;
  }
  const hasDay = rule.byDay.length > 0;
  const hasMonthDay = rule.byMonthDay.length > 0;
  // month
  if (rule.byMonth.length) {
    if (!rule.byMonth.includes(c.mo)) return false;
  } else if (rule.freq === "YEARLY" && !hasDay && !hasMonthDay) {
    if (c.mo !== s.mo) return false;
  }
  // day of month
  if (hasMonthDay) {
    const dim = daysInMonth(c.y, c.mo);
    if (!rule.byMonthDay.some((n) => (n >= 1 ? n : dim + n + 1) === c.d)) return false;
  } else if ((rule.freq === "MONTHLY" || rule.freq === "YEARLY") && !hasDay) {
    if (c.d !== s.d) return false;
  }
  // weekday, with a number — within the month (or the year for YEARLY without BYMONTH)
  if (hasDay) {
    const inYear = rule.freq === "YEARLY" && !rule.byMonth.length;
    const ok = rule.byDay.some(({ n, wd }) => {
      if (wd !== c.wd) return false;
      if (!n || rule.freq === "DAILY" || rule.freq === "WEEKLY") return true;
      const index = inYear ? day - dayNumber(c.y, 1, 1) : c.d - 1;
      const total = inYear ? daysInYear(c.y) : daysInMonth(c.y, c.mo);
      return n >= 1 ? Math.floor(index / 7) + 1 === n : Math.floor((total - 1 - index) / 7) + 1 === -n;
    });
    if (!ok) return false;
  } else if (rule.freq === "WEEKLY" && c.wd !== s.wd) {
    return false;
  }
  return true;
};

/** UNTIL by the event clock: time without Z is in the event time zone, a date without time for a timed event — until the end of the day */
const untilTime = (until: IcsTime, first: IcsTime): IcsTime => {
  const clock = { zone: first.zone, utc: first.utc, customZone: first.customZone };
  if (until.time) return until.utc ? until : { ...until, ...clock };
  return first.time ? { ...until, time: { h: 23, mi: 59, s: 59 }, ...clock } : until;
};

export function* ruleStarts(first: IcsTime, rule: IcsRule, earliest: number, lastDay: number): Iterable<IcsTime> {
  const start = dayNumber(first.y, first.mo, first.d);
  const from = rule.count ? start + 1 : Math.max(start + 1, earliest);
  const until = rule.until ? toInstant(untilTime(rule.until, first)) : null;
  let produced = 1;
  for (let day = from; day <= lastDay && produced < (rule.count ?? Infinity); day++) {
    if (!matches(rule, start, day)) continue;
    const time = onDay(first, day);
    if ((time.time && !time.utc) || until) {
      const at = toInstant(time);
      if (time.time && !time.utc && wallStamp(timeAt(time, at)) !== wallStamp(time)) continue;
      if (until && at > until) break;
    }
    produced++;
    if (day >= earliest) yield time;
  }
}

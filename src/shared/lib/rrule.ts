// Event recurrence rule (RRULE from RFC 5545) to the extent the form supports:
// every day, week, month or year with an interval, weekdays, "2nd Tuesday of the month",
// end by date or by occurrence count. A more complex rule stays as is and isn't edited.
import { t, weekStart } from "@/shared/i18n";
import { dateFormat } from "./date-format";
import { addCalendarDays, addDays, daysBetween, fromDateKey, minutesOfDay, startOfDay, startOfWeek, toDateKey } from "./date";
import { formatList } from "./own-words";
import { parseTime as parseIcsTime, toInstant } from "./ics/time";
import { fromWallClock, fromZonedParts, wallClock } from "./tz";

export type Freq = "DAILY" | "WEEKLY" | "MONTHLY" | "YEARLY";
export const FREQS: Freq[] = ["DAILY", "WEEKLY", "MONTHLY", "YEARLY"];

/** weekday codes in Date.getDay() order: 0 — Sunday */
export const WEEKDAYS = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"] as const;
export type Weekday = (typeof WEEKDAYS)[number];

export type RuleEnd = { kind: "never" } | { kind: "until"; date: string } | { kind: "count"; count: number };

export type Rule = {
  freq: Freq;
  interval: number;
  /** WEEKLY: weekdays (no BYDAY in the rule — the start day) */
  days: Weekday[];
  weekStartsOn?: Weekday;
  /** MONTHLY: nth weekday of the month, 1…4 or −1 — the last; without it — the same day of month as the start */
  nth?: number;
  end: RuleEnd;
};

type Counted = Rule & { end: { kind: "count"; count: number } };
export const isEndedByCount = (rule: Rule): rule is Counted => rule.end.kind === "count";

/** Parsed recurrence list from Google: the rule (null — we can't edit it) and other lines (EXDATE, RDATE) */
export type Recurrence = { rule: Rule | null; extra: string[] };

const BUSINESS: Weekday[] = ["MO", "TU", "WE", "TH", "FR"];

export const weekdayOf = (d: Date): Weekday => WEEKDAYS[d.getDay()];

const daysInMonth = (d: Date): number => new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();

/** which occurrence of this weekday in the month: 1…5 */
const nthOf = (d: Date): number => Math.ceil(d.getDate() / 7);
export const isLastWeekday = (d: Date): boolean => d.getDate() + 7 > daysInMonth(d);

/** nth weekday for a "monthly" rule: the fifth doesn't always exist, so it becomes "last" */
export const monthlyNth = (d: Date): number => (nthOf(d) > 4 ? -1 : nthOf(d));

const pad = (n: number, w = 2) => String(n).padStart(w, "0");

const secondOf = (d: Date): number => minutesOfDay(d) * 60 + d.getSeconds();

/** UNTIL from the rule → last day of occurrences by the event clock, inclusive.
 *  For timed events UNTIL is exact: 8:59:59 with a 9:00 start means "until yesterday".
 *  start — event clock (see wallClock), zone — event time zone; without it — the system time zone */
export const parseUntil = (value: string, start: Date, zone?: string): string | null => {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/.exec(value);
  if (!m) return null;
  const [, y, mo, d, h, mi, s, z] = m;
  if (h === undefined) return `${y}-${mo}-${d}`;
  const utc = new Date(Date.UTC(+y, +mo - 1, +d, +h, +mi, +s));
  const until = z ? (zone ? wallClock(utc, zone) : utc) : new Date(+y, +mo - 1, +d, +h, +mi, +s);
  const day = toDateKey(until);
  const last = fromDateKey(day);
  // the clocks may skip the time of the series on that day: its meeting is later then
  const isAfterEnd = z && zone
    ? fromZonedParts(last.getFullYear(), last.getMonth() + 1, last.getDate(), start.getHours(), start.getMinutes(), start.getSeconds(), zone) > utc
    : secondOf(start) > secondOf(until);
  return isAfterEnd ? toDateKey(addCalendarDays(last, -1)) : day;
};

/** UTC as 20261104T090000Z */
export const utcStamp = (d: Date): string =>
  `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;

const dateStamp = (key: string): string => key.replaceAll("-", "");

/** UNTIL for the rule: for all-day events — a date, for timed events — end of day
 *  by the event time zone clock (without a time zone — the system one) in UTC */
const formatUntil = (dateKey: string, allDay: boolean, zone?: string): string => {
  if (allDay) return dateStamp(dateKey);
  const day = fromDateKey(dateKey);
  if (zone) return utcStamp(fromZonedParts(day.getFullYear(), day.getMonth() + 1, day.getDate(), 23, 59, 59, zone));
  return utcStamp(new Date(day.getFullYear(), day.getMonth(), day.getDate(), 23, 59, 59));
};

const isRRule = (line: string) => /^RRULE:/i.test(line);

const endsBefore = (line: string, split: Date, allDay: boolean): boolean => {
  const until = String(/[:;]UNTIL=([^;]+)/i.exec(line)?.[1]);
  return allDay
    ? until.length === 8 && until < dateStamp(toDateKey(split))
    : until.endsWith("Z") && until < utcStamp(split);
};

const parseRule = (line: string, start: Date, zone?: string): Rule | null => {
  const parts = new Map<string, string>();
  for (const part of line.slice(6).split(";")) {
    const [k, v] = part.split("=");
    if (!k || v === undefined || parts.has(k.toUpperCase())) return null;
    parts.set(k.toUpperCase(), v.toUpperCase());
  }
  const allowed = new Set(["FREQ", "INTERVAL", "BYDAY", "BYMONTHDAY", "BYMONTH", "COUNT", "UNTIL", "WKST"]);
  if ([...parts.keys()].some((k) => !allowed.has(k))) return null;

  const freq = parts.get("FREQ") as Freq;
  if (!FREQS.includes(freq)) return null;
  const interval = parts.has("INTERVAL") ? Number(parts.get("INTERVAL")) : 1;
  if (!Number.isInteger(interval) || interval < 1) return null;

  let end: RuleEnd = { kind: "never" };
  const count = parts.get("COUNT");
  const until = parts.get("UNTIL");
  if (count && until) return null;
  if (count) {
    const n = Number(count);
    if (!Number.isInteger(n) || n < 1) return null;
    end = { kind: "count", count: n };
  }
  if (until) {
    const date = parseUntil(until, start, zone);
    if (!date) return null;
    end = { kind: "until", date };
  }

  // days of month and months are allowed only if they match the start: then they change nothing
  const monthDay = parts.get("BYMONTHDAY");
  if (monthDay && (!["MONTHLY", "YEARLY"].includes(freq) || Number(monthDay) !== start.getDate())) return null;
  const month = parts.get("BYMONTH");
  if (month && (freq !== "YEARLY" || Number(month) !== start.getMonth() + 1)) return null;

  const tokens = parts.get("BYDAY")?.split(",") ?? [];
  const byDay = tokens.map((tok) => /^([+-]?\d)?(SU|MO|TU|WE|TH|FR|SA)$/.exec(tok));
  if (byDay.some((m) => !m)) return null;

  const wkst = parts.get("WKST") as Weekday | undefined;
  if (wkst !== undefined && !WEEKDAYS.includes(wkst)) return null;
  const rule: Rule = { freq, interval, days: [], end, ...(wkst === undefined ? {} : { weekStartsOn: wkst }) };
  if (freq === "WEEKLY") {
    if (byDay.some((m) => m?.[1])) return null;
    const days = new Set(byDay.map((m) => m?.[2] as Weekday));
    rule.days = days.size ? WEEKDAYS.filter((d) => days.has(d)) : [weekdayOf(start)];
    return rule;
  }
  if (freq === "MONTHLY" && byDay.length) {
    const [m] = byDay;
    const nth = Number(m?.[1]);
    if (byDay.length !== 1 || monthDay || m?.[2] !== weekdayOf(start)) return null;
    if (!(nth === -1 ? isLastWeekday(start) : nth >= 1 && nth <= 4 && nthOf(start) === nth)) return null;
    rule.nth = nth;
    return rule;
  }
  return byDay.length ? null : rule;
};

/** start — event start by its clock (see wallClock), zone — event time zone */
export const parseRecurrence = (lines: string[], start: Date, zone?: string): Recurrence => {
  const rules = lines.filter(isRRule);
  const extra = lines.filter((l) => !isRRule(l));
  // EXRULE is deprecated, but if it shows up, the rule isn't ours
  if (rules.length !== 1 || extra.some((l) => /^EXRULE:/i.test(l))) return { rule: null, extra };
  return { rule: parseRule(rules[0], start, zone), extra };
};

const dayOrder = (d: Weekday) => (WEEKDAYS.indexOf(d) + 6) % 7;

export const formatRule = (rule: Rule, start: Date, allDay: boolean, zone?: string): string => {
  const parts = [`FREQ=${rule.freq}`];
  if (rule.interval > 1) parts.push(`INTERVAL=${rule.interval}`);
  if (rule.freq === "WEEKLY") {
    const days = rule.days.length ? rule.days : [weekdayOf(start)];
    parts.push(`BYDAY=${[...days].sort((a, b) => dayOrder(a) - dayOrder(b)).join(",")}`);
  }
  if (rule.freq === "MONTHLY" && rule.nth) parts.push(`BYDAY=${rule.nth}${weekdayOf(start)}`);
  if (rule.end.kind === "count") parts.push(`COUNT=${rule.end.count}`);
  if (rule.end.kind === "until") parts.push(`UNTIL=${formatUntil(rule.end.date, allDay, zone)}`);
  if (rule.weekStartsOn) parts.push(`WKST=${rule.weekStartsOn}`);
  return `RRULE:${parts.join(";")}`;
};

export const buildRecurrence = (rule: Rule | null, extra: string[], start: Date, allDay: boolean, zone?: string): string[] =>
  rule ? [formatRule(rule, start, allDay, zone), ...extra] : [];

/** Recurrence presets for the event start */
export type PresetId = "daily" | "weekdays" | "weekly" | "monthly" | "monthlyNth" | "yearly";
export const PRESETS: PresetId[] = ["daily", "weekdays", "weekly", "monthly", "monthlyNth", "yearly"];

export const presetRule = (id: PresetId, start: Date): Rule => {
  const never: RuleEnd = { kind: "never" };
  switch (id) {
    case "daily":
      return { freq: "DAILY", interval: 1, days: [], end: never };
    case "weekdays":
      return { freq: "WEEKLY", interval: 1, days: [...BUSINESS], end: never };
    case "weekly":
      return { freq: "WEEKLY", interval: 1, days: [weekdayOf(start)], end: never };
    case "monthly":
      return { freq: "MONTHLY", interval: 1, days: [], end: never };
    case "monthlyNth":
      return { freq: "MONTHLY", interval: 1, days: [], nth: monthlyNth(start), end: never };
    case "yearly":
      return { freq: "YEARLY", interval: 1, days: [], end: never };
  }
};

export const withWeekStart = (rule: Rule): Rule => {
  const first = WEEKDAYS[weekStart()];
  return { ...rule, weekStartsOn: rule.freq === "WEEKLY" && rule.interval > 1 && first !== "MO" ? first : undefined };
};

const sameRule = (a: Rule, b: Rule): boolean =>
  a.freq === b.freq &&
  a.interval === b.interval &&
  (a.nth ?? 0) === (b.nth ?? 0) &&
  a.days.join() === b.days.join() &&
  JSON.stringify(a.end) === JSON.stringify(b.end);

/** which preset matches the rule; null — a custom rule */
export const presetOf = (rule: Rule, start: Date): PresetId | null =>
  PRESETS.find((id) => sameRule(presetRule(id, start), rule)) ?? null;

/** The event start was moved: "every Wednesday" becomes "every Thursday", "2nd Tuesday" — the new day */
export const followStart = (rule: Rule, from: Date, to: Date): Rule => {
  if (rule.freq === "WEEKLY" && rule.days.length === 1 && rule.days[0] === weekdayOf(from)) {
    return { ...rule, days: [weekdayOf(to)] };
  }
  if (rule.freq === "MONTHLY" && rule.nth) {
    return { ...rule, nth: rule.nth === -1 && isLastWeekday(to) ? -1 : monthlyNth(to) };
  }
  return rule;
};

type DateValue = { value: string; at: Date | null; allDay: boolean };
const dateLine = (name: "RDATE" | "EXDATE", line: string, zone?: string): { header: string; values: DateValue[] } | null => {
  const property = new RegExp(`^(${name}(?:;[^:]*)?):(.*)`, "i").exec(line);
  if (!property) return null;
  const [, header, values] = property;
  const tzid = /;TZID=(?:"([^"]+)"|([^;]+))/i.exec(header);
  // Stryker disable next-line StringLiteral: a TZID the time zone data does not know reads as no TZID, the floating time
  const params = { TZID: tzid?.[1] ?? tzid?.[2] ?? zone ?? "" };
  return {
    header,
    values: values.split(",").map((value) => {
      const time = parseIcsTime(value.split("/")[0].toUpperCase(), params);
      return { value, at: time ? toInstant(time) : null, allDay: !time?.time };
    }),
  };
};

/** RDATE lines may contain several dates on both sides of the series boundary. */
export const filterRDates = (
  lines: string[], split: Date, part: "before" | "following", zone?: string,
): string[] =>
  lines.flatMap((line) => {
    const rdates = dateLine("RDATE", line, zone);
    if (!rdates) return [line];
    const kept = rdates.values
      // An unrecognized value is kept on the original series.
      .filter(({ at }) => (at ? (at < split) === (part === "before") : part === "before"))
      .map(({ value }) => value);
    return kept.length ? [`${rdates.header}:${kept.join(",")}`] : [];
  });

export const rdateInstants = (lines: string[], zone?: string): Date[] =>
  lines.flatMap((line) => dateLine("RDATE", line, zone)?.values.flatMap(({ at }) => (at ? [at] : [])) ?? []);

/** a day taken out of a series by its rule, not deleted: a date, or a moment for one with a time */
export type ExcludedTime = { date: string } | { dateTime: string };

export const withoutExcluded = (lines: string[]): string[] => lines.filter((line) => !line.toUpperCase().startsWith("EXDATE"));

/** The days the EXDATE lines take out of the series */
export const excludedTimes = (lines: string[], zone?: string): ExcludedTime[] =>
  lines.flatMap((line) => dateLine("EXDATE", line, zone)?.values.flatMap(({ at, allDay }): ExcludedTime[] =>
    (!at ? [] : [allDay ? { date: toDateKey(at) } : { dateTime: at.toISOString() }])) ?? []);

const wallStamp = (d: Date): string => `${dateStamp(toDateKey(d))}T${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;

/** The recurrence with these days taken out, instead of the ones its EXDATE lines took out
 *  https://developers.google.com/workspace/calendar/api/concepts/events-calendars#recurrence_rule */
export const withExcluded = (lines: string[], days: ExcludedTime[], zone: string): string[] => {
  const line = (header: string, values: string[]) => (values.length ? [`${header}:${[...new Set(values)].join(",")}`] : []);
  const moments = days.flatMap((day) => ("dateTime" in day ? [new Date(day.dateTime)] : []));
  // a time in UTC takes no TZID: https://datatracker.ietf.org/doc/html/rfc5545#section-3.2.19. The second of two equal
  // times, as the clock goes back, can be told in UTC alone
  const isInUtc = (at: Date) => zone === "UTC" || fromWallClock(wallClock(at, zone), zone).getTime() !== at.getTime();
  return [
    ...withoutExcluded(lines),
    ...line("EXDATE;VALUE=DATE", days.flatMap((day) => ("date" in day ? [dateStamp(day.date)] : []))),
    ...line(`EXDATE;TZID=${zone}`, moments.filter((at) => !isInUtc(at)).map((at) => wallStamp(wallClock(at, zone)))),
    ...line("EXDATE", moments.filter(isInUtc).map(utcStamp)),
  ];
};

export const lowerCount = (lines: string[], by: number): string[] =>
  lines.map((line) =>
    isRRule(line) ? line.replace(/([:;]COUNT=)(\d+)/i, (_, key: string, n: string) => `${key}${Math.max(1, Number(n) - by)}`) : line,
  );

const isCounted = (line: string) => /[:;]COUNT=/i.test(line);

/** All-day days are local midnights already: the series zone does not move them */
const seriesClock = (d: Date, allDay: boolean, zone?: string): Date => addDays(zone && !allDay ? wallClock(d, zone) : d, 0);

/** A rule ended by a count that this app cannot follow: where it ends, only Google can tell */
export const countBeyondRule = (lines: string[], start: Date, allDay: boolean, zone?: string): boolean =>
  lines.some((line) => isRRule(line) && isCounted(line) && !parseRule(line, seriesClock(start, allDay, zone), zone));

/** A rule ended by a count whose last occurrence comes before split; start — the series start, an instant;
 *  last — the start of its last occurrence by Google, for a rule this app cannot follow */
const countEndsBefore = (line: string, split: Date, allDay: boolean, start?: Date, zone?: string, last?: Date): boolean => {
  if (!start) return false;
  const rule = parseRule(line, seriesClock(start, allDay, zone), zone);
  if (!rule) return isCounted(line) && (last ?? split) < split;
  const clock = (d: Date) => seriesClock(d, allDay, zone);
  // the clocks may skip the time of the series on the day of the split: it is the first of the later ones all the same
  const isEarlier = (d: Date) => !zone || allDay || fromWallClock(d, zone) < split;
  // Stryker disable next-line ConditionalExpression: a rule with no count has no count to reach
  return isEndedByCount(rule) && occurrences(rule, clock(start), clock(split)).filter(isEarlier).length === daysInCount(rule, clock(start));
};

/** Rule ending right before the split occurrence: that's how a series is trimmed for "this and following".
 *  start — the series start: without it a rule ended by a count is always ended by a date instead */
export const truncateBefore = (lines: string[], split: Date, allDay: boolean, zone?: string, start?: Date, last?: Date): string[] =>
  filterRDates(lines, split, "before", zone).map((line) => {
    if (!isRRule(line) || endsBefore(line, split, allDay) || countEndsBefore(line, split, allDay, start, zone, last)) return line;
    const kept = line
      .slice(6)
      .split(";")
      .filter((p) => !/^(COUNT|UNTIL)=/i.test(p));
    const until = allDay ? dateStamp(toDateKey(addCalendarDays(split, -1))) : utcStamp(new Date(split.getTime() - 1000));
    return `RRULE:${[...kept, `UNTIL=${until}`].join(";")}`;
  });

const monthsBetween = (a: Date, b: Date) => (b.getFullYear() - a.getFullYear()) * 12 + b.getMonth() - a.getMonth();

/** Whether a day matches the rule (ignoring the end). */
const matches = (rule: Rule, start: Date, day: Date): boolean => {
  const sameMonthDay = day.getDate() === start.getDate();
  switch (rule.freq) {
    case "DAILY":
      return daysBetween(start, day) % rule.interval === 0;
    case "WEEKLY": {
      const firstDay = WEEKDAYS.indexOf(rule.weekStartsOn ?? "MO");
      const week = (d: Date) => addCalendarDays(d, -((d.getDay() - firstDay + 7) % 7));
      const weeks = Math.round(daysBetween(week(start), week(day)) / 7);
      return weeks % rule.interval === 0 && rule.days.includes(weekdayOf(day));
    }
    case "MONTHLY": {
      if (monthsBetween(start, day) % rule.interval !== 0) return false;
      if (!rule.nth) return sameMonthDay;
      if (weekdayOf(day) !== weekdayOf(start)) return false;
      return rule.nth === -1 ? isLastWeekday(day) : nthOf(day) === rule.nth;
    }
    case "YEARLY":
      return (
        (day.getFullYear() - start.getFullYear()) % rule.interval === 0 &&
        day.getMonth() === start.getMonth() &&
        sameMonthDay
      );
  }
};

/** Whether the rule goes by this day, wherever it starts and ends */
export const isRuleDay = (rule: Rule, start: Date, day: Date): boolean => matches(rule, start, startOfDay(day));

/** How many days a series ended by a count has. Google shows a first day the rule does not have and does not count it
 *  (checked live) */
export const daysInCount = (rule: Counted, start: Date): number =>
  rule.end.count + (matches(rule, start, startOfDay(start)) ? 0 : 1);

/** Occurrence starts before before (exclusive). Needed by sample data and tests */
export const occurrences = (rule: Rule, start: Date, before: Date, limit = 1000): Date[] => {
  const out: Date[] = [];
  const last = rule.end.kind === "until" ? addDays(fromDateKey(rule.end.date), 1) : before;
  const max = isEndedByCount(rule) ? daysInCount(rule, start) : limit;
  for (let day = startOfDay(start); day < before && day < last && out.length < max; day = addDays(day, 1)) {
    if (day.getTime() !== startOfDay(start).getTime() && !matches(rule, start, day)) continue;
    const at = new Date(day.getFullYear(), day.getMonth(), day.getDate(), start.getHours(), start.getMinutes(), start.getSeconds());
    if (at < before) out.push(at);
  }
  return out;
};

/** The place of `day` counted from `from`, which is place 0 even as a date added to the series: one more than the
 *  occurrences of the rule between them; null — `day` is no occurrence of the rule */
export const occurrencePlace = (rule: Rule, start: Date, from: Date, day: Date): number | null => {
  if (startOfDay(day).getTime() === startOfDay(from).getTime()) return 0;
  if (!matches(rule, start, startOfDay(day))) return null;
  let place = 1;
  for (let d = addCalendarDays(from, 1); d < startOfDay(day); d = addCalendarDays(d, 1)) if (matches(rule, start, d)) place++;
  return place;
};

/** The occurrence at this place of the rule, 0 — the start, within a century; null — the rule ends before it */
export const nthOccurrence = (rule: Rule, start: Date, place: number): Date | null =>
  occurrences(rule, start, new Date(start.getFullYear() + 100, 0, 1), place + 1)[place] ?? null;

/** The occurrence on `day`, after the start; null — none there */
export const occurrenceOn = (rule: Rule, start: Date, day: Date): Date | null => {
  const place = startOfDay(day) > startOfDay(start) ? occurrencePlace(rule, start, start, day) : null;
  // Stryker disable next-line ConditionalExpression: no place is no index of the occurrences either, so none comes back
  return place === null ? null : nthOccurrence(rule, start, place);
};

/** Whether the rule started at `to` keeps the days it had from `oldStart`: its first occurrence after the new start is
 *  one of the old rule, and a monthly rule keeps its place of the weekday. Otherwise its days move with the start,
 *  also when "the last Friday" becomes "the 4th Friday", which often falls on the same day */
export const keepsDays = (old: Rule, oldStart: Date, next: Rule, to: Date): boolean => {
  const after = nthOccurrence(next, to, 1);
  return old.nth === next.nth && after !== null && matches(old, oldStart, startOfDay(after));
};

// labels in the UI language

const weekdayName = (d: Weekday, style: "short" | "long"): string => {
  const ref = startOfWeek(new Date(2026, 0, 7));
  const day = addDays(ref, (WEEKDAYS.indexOf(d) - ref.getDay() + 7) % 7);
  return dateFormat({ weekday: style }).format(day);
};

/** weekdays in the region's week order */
export const orderedWeekdays = (): Weekday[] =>
  Array.from({ length: 7 }, (_, i) => WEEKDAYS[(weekStart() + i) % 7]);

export const weekdayLabel = (d: Weekday): string => weekdayName(d, "short");
export const weekdayLongName = (d: Weekday): string => weekdayName(d, "long");

const formatDate = (key: string, withYear: boolean): string =>
  dateFormat({ day: "numeric", month: "long", ...(withYear ? { year: "numeric" } : {}) })
    .format(fromDateKey(key))
    .replace(/\s*г\.$/, "");

/** «Раз в 2 недели, по пн и ср, до 31 декабря 2026» */
export const describeRule = (rule: Rule | null, start: Date): string => {
  const r = t.repeat;
  if (!rule) return r.special;
  const parts: string[] = [];
  const businessDays = rule.freq === "WEEKLY" && rule.interval === 1 && rule.days.join() === BUSINESS.join();
  if (businessDays) parts.push(r.weekdays);
  else {
    parts.push(r.every(rule.freq, rule.interval));
    if (rule.freq === "WEEKLY") {
      const order = orderedWeekdays();
      const days = [...rule.days].sort((a, b) => order.indexOf(a) - order.indexOf(b));
      parts.push(r.onDays(formatList(days.map((d) => weekdayName(d, "short")), { type: "conjunction", style: "short" })));
    }
    if (rule.freq === "MONTHLY") {
      parts.push(
        rule.nth
          ? r.onNth(rule.nth, start.getDay(), weekdayName(weekdayOf(start), "long"))
          : r.onMonthDay(start.getDate()),
      );
    }
    if (rule.freq === "YEARLY") parts.push(r.onDate(formatDate(toDateKey(start), false)));
  }
  if (rule.end.kind === "until") parts.push(r.untilDate(formatDate(rule.end.date, true)));
  if (rule.end.kind === "count") parts.push(r.times(rule.end.count));
  return parts.join(r.sep);
};

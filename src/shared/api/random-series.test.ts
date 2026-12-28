// Series of many kinds changed in the ways the form allows, over a Google that lays out rules by itself, apart from the
// app's code: no meeting nobody deleted is ever hidden, and no deleted day is back unless the save says so
import { beforeEach, expect, it, vi } from "vitest";
import { saveEditedEvent } from "./event-save";
import { bodyBaseline, instant, type RawEvent } from "./google-events";
import { calendarRef } from "./ref";
import type { EventDraft, EventTime } from "./types";
import { forgetMovesOfOthers } from "./write-queue";
import { toDateKey } from "@/shared/lib/date";
import { fromZoned } from "@/shared/lib/tz";

const googleRequest = vi.hoisted(() => vi.fn());
vi.mock("./bridge", async (original) => ({ ...(await original<typeof import("./bridge")>()), googleRequest }));
beforeEach(() => googleRequest.mockReset());

/** a day as "2026-11-02", the clock as "08:00": days are counted in UTC here, no zone of a computer is in it */
const DAY = 86_400_000;
const day = (n: number): string => new Date(n * DAY).toISOString().slice(0, 10);
const number = (date: string): number => Date.parse(date) / DAY;
const CODES = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];
const weekday = (date: string): number => new Date(date).getUTCDay();
const [monthOf, dateOf] = [(date: string) => Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1, (date: string) => Number(date.slice(8))];
const daysInMonth = (date: string) => new Date(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)), 0)).getUTCDate();
const monday = (date: string) => number(date) - ((weekday(date) + 6) % 7);

type Parts = Record<string, string>;
const partsOf = (line: string): Parts => Object.fromEntries(line.replace("RRULE:", "").split(";").map((part) => part.split("=")));

/** RFC 5545, section 3.3.10, for the rules of KINDS */
const isDay = (p: Parts, start: string, date: string): boolean => {
  const every = Number(p.INTERVAL ?? 1);
  const byDay = p.BYDAY?.split(",");
  const isListed = !byDay || byDay.some((code) => {
    const [, place, name] = /^(-?\d)?(..)$/.exec(code) as RegExpExecArray;
    if (CODES[weekday(date)] !== name) return false;
    if (!place) return true;
    return Number(place) > 0 ? Math.ceil(dateOf(date) / 7) === Number(place) : dateOf(date) + 7 > daysInMonth(date);
  });
  const monthDays = p.BYMONTHDAY?.split(",").map(Number);
  const months = monthOf(date) - monthOf(start);
  if (p.FREQ === "DAILY") return (number(date) - number(start)) % every === 0 && isListed;
  if (p.FREQ === "WEEKLY") return ((monday(date) - monday(start)) / 7) % every === 0 && (byDay ? isListed : weekday(date) === weekday(start));
  if (p.FREQ === "MONTHLY") return months % every === 0 && isListed && (monthDays ? monthDays.includes(dateOf(date)) : Boolean(byDay) || dateOf(date) === dateOf(start));
  return months % (12 * every) === 0 && dateOf(date) === dateOf(start);
};

const ZONES = ["Europe/Warsaw", "UTC", "America/New_York", "Asia/Tokyo", "Europe/London"];
/** how many days of a series are laid out: a yearly one of 29 February has its second day in eight years */
const REACH: Record<string, number> = { DAILY: 200, WEEKLY: 200, MONTHLY: 450, YEARLY: 3300 };
/** without a clock its events are whole days */
type Series = { start: string; clock: string; zone: string; lines: string[] };
/** the values of a line by the clock of the series, "2026-11-04 08:00", or a date alone */
const values = (lines: string[], name: string, { zone }: Series): string[] =>
  lines.filter((line) => line.startsWith(name)).flatMap((line) => {
    const [head, list] = [line.slice(0, line.lastIndexOf(":")), line.slice(line.lastIndexOf(":") + 1)];
    const written = /TZID=([^;:]+)/.exec(head)?.[1] ?? zone;
    return list.split(",").map((value) => {
      const date = `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}`;
      const time = `${value.slice(9, 11)}:${value.slice(11, 13)}`;
      if (!value.includes("T")) return date;
      const from = value.endsWith("Z") ? "UTC" : written;
      return from === zone ? `${date} ${time}` : wall(fromZoned(date, time, from), zone);
    });
  });
const clocks = new Map(ZONES.map((zone) => [zone, new Intl.DateTimeFormat("sv-SE", { timeZone: zone, dateStyle: "short", timeStyle: "short" })]));
const wall = (at: Date, zone: string): string => (clocks.get(zone) as Intl.DateTimeFormat).format(at);
/** the meetings Google shows, by the clock of the series: "2026-11-04 08:00", or the date alone */
const layOut = (series: Series): string[] => {
  const { start, clock, lines } = series;
  const at = (date: string) => (clock ? `${date} ${clock}` : date);
  const rule = lines.find((line) => line.startsWith("RRULE"));
  const p = rule ? partsOf(rule) : undefined;
  const last = day(number(start) + REACH[p?.FREQ ?? "DAILY"]);
  const until = p?.UNTIL ? values([`X:${p.UNTIL}`], "X", series)[0] : `${last} 99`;
  const found = [at(start)];
  let left = Number(p?.COUNT ?? Infinity) - (p && isDay(p, start, start) ? 1 : 0);
  for (let n = number(start) + 1; p && n <= number(last) && left > 0; n++) {
    if (!isDay(p, start, day(n))) continue;
    if (at(day(n)) <= until) found.push(at(day(n)));
    left--;
  }
  const excluded = values(lines, "EXDATE", series);
  return [...new Set([...found, ...values(lines, "RDATE", series)])].filter((time) => !excluded.includes(time)).sort();
};

/** period: that many days, a month or a year with one meeting in each. When all of them move, a day is told by its period */
type Kind = { rule: string; start: string; period?: number | "month" | "year"; isRead: boolean };
const KINDS: Kind[] = [
  // over the weeks in March when America has changed its clocks and Europe has not
  { rule: "DAILY", start: "2027-03-08", isRead: true },
  { rule: "DAILY;INTERVAL=3", start: "2026-11-02", period: 3, isRead: true },
  ...["DAILY", "WEEKLY;BYDAY=MO,TU,WE,TH,FR", "WEEKLY;BYDAY=MO,TH", "WEEKLY;INTERVAL=2;BYDAY=MO,WE"].map((rule) => ({ rule, start: "2026-11-02", isRead: true })),
  ...["WEEKLY;BYDAY=MO", "WEEKLY"].map((rule) => ({ rule, start: "2026-11-02", period: 7, isRead: true })),
  { rule: "WEEKLY;INTERVAL=2;BYDAY=MO", start: "2026-11-02", period: 14, isRead: true },
  ...["2026-11-02", "2027-01-28", "2027-01-29", "2027-01-30", "2027-01-31"].map((start) => ({ rule: "MONTHLY", start, period: "month" as const, isRead: true })),
  { rule: "MONTHLY;BYDAY=2TU", start: "2026-11-10", period: "month", isRead: true },
  { rule: "MONTHLY;BYDAY=-1FR", start: "2026-11-27", period: "month", isRead: true },
  { rule: "YEARLY", start: "2026-11-02", period: "year", isRead: true },
  { rule: "YEARLY", start: "2028-02-29", period: "year", isRead: true },
  { rule: "DAILY;BYDAY=MO,TU,WE,TH,FR", start: "2026-11-02", isRead: false },
  { rule: "MONTHLY;BYMONTHDAY=1,15", start: "2026-11-01", isRead: false },
  { rule: "MONTHLY;BYDAY=1MO,3MO", start: "2026-11-02", isRead: false },
];

const random = (seed: number) => {
  let state = 1000 + seed * 7919;
  const below = (n: number) => (state = (state * 48271) % 2147483647) % n;
  return { below, pick: <T>(list: T[]): T => list[below(list.length)] };
};
const stamp = (at: string) => at.replaceAll("-", "").replace(" ", "T").replace(/:(\d\d)$/, "$100");
const later = (clock: string, minutes: number) => new Date(Date.parse(`2026-01-01T${clock}:00Z`) + minutes * 60_000).toISOString().slice(11, 16);
const timeOf = (at: string, zone: string): EventTime => (at.length === 10 ? { date: at } : { dateTime: fromZoned(at.slice(0, 10), at.slice(11), zone).toISOString(), timeZone: zone });

type Sent = { method: string; path: string; body: RawEvent };
/** a day changed on its own: its place in the series, and its own time when it has one */
type Changed = { at: string; time?: string };
type Case = { kind: Kind; old: Series; deleted: string[]; changed: Changed[]; isOwn: boolean; from: string; form: EventDraft; hasOtherDays: boolean };
const CHANGES = ["title", "time", "date", "date and time", "all day or a time", "zone", "zone and time", "zone at the same moment", "end", "end and date", "repeat", "repeat and date", "no repeat"] as const;

type Random = ReturnType<typeof random>;
type Change = (typeof CHANGES)[number];

/** the form of a day, as the app opens it */
const openedForm = (old: Series, from: string): EventDraft => {
  const { clock, zone } = old;
  const date = from.slice(0, 10);
  return {
    id: "s_day", recurringEventId: "s", calendarId: calendarRef("me@x", "primary"), title: "Swimming", description: "", location: "", allDay: !clock, ...(clock ? { timeZone: zone } : {}),
    startDate: date, endDate: date, startTime: clock || "09:00", endTime: later(clock || "09:00", 30), recurrence: old.lines, originalRecurrence: old.lines, originalStart: timeOf(from, zone), guests: [],
  };
};

const withOtherTime = (opened: EventDraft, change: Change, { clock, zone }: Series, { pick }: Random): Partial<EventDraft> => {
  const movedTo = day(number(opened.startDate) + pick([1, 1, 2, 3, -1, 7, 14, 30]));
  const time = pick(["09:00", "15:00", "06:30"]);
  const there = pick(ZONES.slice(2));
  const [thereDate, thereClock] = wall(instant(timeOf(`${opened.startDate} ${opened.startTime}`, zone)) as Date, there).split(" ");
  const [onDate, atTime] = [{ startDate: movedTo, endDate: movedTo }, { startTime: time, endTime: later(time, 30) }];
  const changes: Partial<Record<Change, Partial<EventDraft>>> = {
    title: { title: "Diving" }, time: atTime, date: onDate, "date and time": { ...onDate, ...atTime }, "end and date": onDate, "repeat and date": onDate,
    "all day or a time": { allDay: Boolean(clock), timeZone: zone }, zone: { timeZone: there }, "zone and time": { timeZone: there, ...atTime },
    "zone at the same moment": { timeZone: there, startDate: thereDate, endDate: thereDate, startTime: thereClock, endTime: later(thereClock, 30) },
  };
  return changes[change] ?? {};
};

/** the lines of the form; undefined: the repeat is not touched */
const withOtherRepeat = (kind: Kind, form: EventDraft, change: Change, { below, pick }: Random): { recurrence?: string[]; hasOtherDays: boolean } => {
  const extra = form.recurrence.slice(1);
  const weekly = `WEEKLY;BYDAY=${CODES[weekday(form.startDate)]}`;
  // the form moves the one weekday of a rule with its first day
  const sameDays = kind.rule.replace(/^(WEEKLY(?:;INTERVAL=2)?)(?:;BYDAY=..)?$/, `$1${weekly.slice(6)}`);
  // the form sets the end only of a rule the app can read, and shows the 2nd Tuesday moved to a Wednesday as another rule
  const canSetEnd = kind.isRead && !/BYDAY=(2|-1)/.test(kind.rule);
  const other = () => pick(["DAILY", "WEEKLY;BYDAY=MO,TU,WE,TH,FR", weekly, "MONTHLY"]);
  if (change === "no repeat") return { recurrence: [], hasOtherDays: true };
  if (change.startsWith("end")) {
    const rule = canSetEnd ? sameDays : other();
    return { recurrence: [`RRULE:FREQ=${rule};COUNT=${30 + below(5)}`, ...extra], hasOtherDays: rule !== sameDays };
  }
  if (!change.startsWith("repeat")) return { hasOtherDays: false };
  const rule = other();
  return { recurrence: [`RRULE:FREQ=${rule}`, ...extra], hasOtherDays: rule !== sameDays };
};

const caseOf = (seed: number): Case => {
  const numbers = random(seed);
  const { below, pick } = numbers;
  const [kind, zone] = [pick(KINDS), pick([ZONES[0], ZONES[0], "UTC"])];
  const clock = pick(["08:00", "08:00", "00:15", "23:15", ""]);
  const at = (date: string, time = clock) => (time ? `${date} ${time}` : date);
  const end = pick(["", "", ";COUNT=9", clock ? ";UNTIL=20280301T225959Z" : ";UNTIL=20280301"]);
  const [exdate, rdate] = ["EXDATE", "RDATE"].map((name) => (list: string[]) => (list.length ? [`${name};${clock ? `TZID=${zone}` : "VALUE=DATE"}:${list.map(stamp)}`] : []));
  const added = kind.rule.startsWith("WEEKLY") && !below(3) ? [at(day(number(kind.start) + 3 + below(25)), clock && pick([clock, "12:00", "15:00"]))] : [];
  const whole: Series = { start: kind.start, clock, zone, lines: [`RRULE:FREQ=${kind.rule}${end}`, ...rdate(added)] };
  const first = at(kind.start);
  const near = layOut(whole).slice(1, 13);
  const gone = near.filter(() => !below(4));
  const excluded = gone.filter(() => !below(3));
  const old = { ...whole, lines: [...whole.lines, ...exdate(excluded)] };
  const live = near.filter((time) => !gone.includes(time) && !added.includes(time));
  const from = below(2) ? first : (pick(live) ?? first);
  const changed = near.filter((time) => time !== from && !gone.includes(time) && !below(4)).map((time) => ({ at: time, ...(clock && below(2) ? { time: "13:30" } : {}) }));
  // a whole day has no time and no zone to change
  const change = pick(CHANGES.filter((name) => clock || !/time$|zone/.test(name) || name === "all day or a time"));
  const opened = openedForm(old, from);
  const moved = { ...opened, baseline: bodyBaseline(opened), ...withOtherTime(opened, change, old, numbers) };
  const { recurrence, hasOtherDays } = withOtherRepeat(kind, moved, change, numbers);
  const form = recurrence ? { ...moved, recurrence, recurrenceChosen: true } : moved;
  return { kind, old, changed, deleted: gone.filter((time) => !excluded.includes(time)), isOwn: Boolean(below(6)), from, form, hasOtherDays };
};

const placeOf = (at: string) => `Pool of ${at}`;

/** what Google is asked for and what it is told */
const google = (one: Case) => {
  const { old, deleted, changed, isOwn, form } = one;
  const { start, clock, zone } = old;
  const times = clock ? { start: timeOf(`${start} ${clock}`, zone), end: timeOf(`${start} ${later(clock, 30)}`, zone) } : { start: { date: start }, end: { date: day(number(start) + 1) } };
  const master = { id: "s", iCalUID: "s@x", summary: "Swimming", ...times, recurrence: old.lines, organizer: isOwn ? { self: true } : { email: "ann@x" } };
  const cancelled = deleted.map((at) => ({ id: `s_${stamp(at)}`, recurringEventId: "s", status: "cancelled", originalStartTime: timeOf(at, zone) }));
  const daysOf = (id: string, series: Series) => layOut(series).map((at) => ({ id: `${id}_${stamp(at)}`, originalStartTime: timeOf(at, series.zone) }));
  const asItIs = (at: string) => (at.length === 10 ? { start: { date: at }, end: { date: day(number(at) + 1) } } : { start: timeOf(at, zone), end: timeOf(`${at.slice(0, 10)} ${later(at.slice(11), 30)}`, zone) });
  const own = changed.map(({ at, time }) => ({ id: `s_${stamp(at)}`, recurringEventId: "s", status: "confirmed", summary: "Swimming", location: placeOf(at), originalStartTime: timeOf(at, zone), ...asItIs(time ? `${at.slice(0, 10)} ${time}` : at) }));
  const sent: Sent[] = [];
  googleRequest.mockImplementation(async (_account: string, method: string, path: string, _query: unknown, body: RawEvent) => {
    if (method !== "GET") {
      sent.push({ method, path, body });
      return { id: "made" };
    }
    if (path.endsWith("/s/instances")) return { items: daysOf("s", old) };
    if (path.endsWith("/instances")) return { items: daysOf("new", saved(sent[0].body, form, old)) };
    if (path.endsWith("/events")) return { items: [master, ...cancelled, ...own] };
    return master;
  });
  return sent;
};

/** a change that does not name the start leaves it */
const saved = (body: RawEvent, form: EventDraft, old: Series): Series => {
  const lines = body.recurrence ?? old.lines;
  if (!body.start) return { ...old, lines };
  if (body.start.date) return { start: body.start.date, clock: "", zone: old.zone, lines };
  const zone = form.timeZone as string;
  const [start, clock] = wall(instant(body.start) as Date, zone).split(" ");
  return { start, clock, zone, lines };
};

const periodOf = ({ period }: Kind, start: string, at: string): string => {
  if (typeof period === "number") return String(Math.floor((number(at.slice(0, 10)) - number(start)) / period));
  return at.slice(0, { month: 7, year: 4, date: 10 }[period ?? "date"]);
};

type Wrong = { what: string; at?: string };
const date = (at: string) => at.slice(0, 10);
/** both series, as they are shown before and after the save, and how a day of the one is found in the other */
const compared = ({ kind, old, deleted, from, form, hasOtherDays }: Case, body: RawEvent) => {
  const now = saved(body, form, old);
  const shown = layOut(now);
  // the same series if Google had not been told of deleted days: what is missing the save has hidden
  const hidden = layOut({ ...now, lines: now.lines.filter((line) => !line.startsWith("EXDATE")) }).filter((at) => !shown.includes(at));
  const ruleAlone = (series: Series) => layOut({ ...series, lines: series.lines.filter((line) => line.startsWith("RRULE")) });
  const [oldRule, newRule] = [ruleAlone(old), ruleAlone(now)];
  const alive = layOut(old).filter((at) => !deleted.includes(at));
  const before = alive.filter((at) => at >= from);
  const gone = [...deleted, ...values(old.lines, "EXDATE", old)].filter((at) => at >= from);
  // an added date keeps its moment, seen by the new clock
  const isAdded = (at: string) => values(old.lines, "RDATE", old).includes(at) && !oldRule.includes(at);
  const byNewClock = (at: string) => (at.length === 10 || !now.clock || old.zone === now.zone ? at : wall(instant(timeOf(at, old.zone)) as Date, now.zone));
  const moved = number(now.start) - number(date(from));
  // in another zone at the same moment all days may be a date later or earlier
  const zoneShift = old.zone === now.zone || !old.clock || !now.clock ? 0 : moved;
  const nowOn = (at: string) => day(number(date(at)) + zoneShift);
  const isOneInPeriod = !hasOtherDays && kind.isRead && Boolean(kind.period);
  const span = typeof kind.period === "number" ? kind.period : 0;
  const isWithinPeriod = isOneInPeriod && (span ? Math.abs(moved) < Math.min(span, 7) : periodOf(kind, now.start, now.start) === periodOf(kind, now.start, from));
  const living = before.filter((at) => !isAdded(at));
  const periods = (list: string[]) => new Set(isOneInPeriod ? list.map((at) => periodOf(kind, date(from), at)) : []);
  const [livingDates, livingPeriods] = [new Set(living.map(nowOn)), periods(living)];
  /** a meeting of the new series that a living one of the old series has become */
  const isLiving = (at: string) => livingDates.has(date(at)) || before.map(byNewClock).includes(at) || livingPeriods.has(periodOf(kind, now.start, at));
  return { now, first: `${now.start}${now.clock && ` ${now.clock}`}`, shown, hidden, newRule, alive, before, gone, isAdded, byNewClock, moved, nowOn, isOneInPeriod, isWithinPeriod, span, livingDates, livingPeriods, gonePeriods: periods(gone), isLiving };
};
type Compared = ReturnType<typeof compared>;

const hiddenAlive = ({ kind }: Case, { now, hidden, before, gone, byNewClock, nowOn, livingDates, livingPeriods, gonePeriods }: Compared): Wrong[] =>
  hidden.filter((at) => {
    const period = periodOf(kind, now.start, at);
    const isSameDate = !livingDates.has(date(at)) && !before.map(byNewClock).includes(at) && gone.some((d) => nowOn(d) === date(at));
    return !isSameDate && !(gonePeriods.has(period) && !livingPeriods.has(period));
  }).map((at) => ({ what: "hidden", at }));

/** the days that keep their dates, and the ones added to the series, are all there */
const lost = ({ kind, form, hasOtherDays }: Case, { now, shown, newRule, before, isAdded, byNewClock, moved }: Compared): Wrong[] => {
  const isUnmoved = moved === 0 && !hasOtherDays;
  const isEndChosen = form.recurrenceChosen && form.recurrence[0].includes("COUNT=");
  const reach = isEndChosen ? date(newRule[newRule.length - 1]) : day(number(now.start) + REACH[kind.rule.split(";")[0]] - 40);
  const isThere = (at: string) => (isAdded(at) ? shown.includes(byNewClock(at)) : !isUnmoved || date(at) > reach || shown.some((d) => date(d) === date(at)));
  return before.filter((at) => !isThere(at)).map((at) => ({ what: "lost", at }));
};

const backInSilence = ({ kind, from }: Case, days: Compared, mayBeBack: string[]): Wrong[] => {
  const { now, first, shown, newRule, gone, isAdded, byNewClock, moved, nowOn, isOneInPeriod, isWithinPeriod, span, livingPeriods, isLiving } = days;
  const inRule = shown.filter((at) => at !== first && newRule.includes(at));
  // where the days moved less than a period, a deleted one is back when its period has a meeting and no living one had it
  const isBackInPeriod = (at: string) => isWithinPeriod && inRule.some((d) => periodOf(kind, now.start, d) === periodOf(kind, date(from), at) && !livingPeriods.has(periodOf(kind, now.start, d)));
  // moved further and to another day of the period, it can only be named
  const isUntold = (at: string) => isOneInPeriod && Boolean(span) && Math.abs(moved) >= span && moved % span !== 0 && nowOn(at) >= now.start && newRule.some((d) => date(d) > nowOn(at));
  const isOnDate = (at: string) => shown.some((d) => d !== first && date(d) === nowOn(at) && !isLiving(d));
  const isBack = (at: string) => (isAdded(at) ? shown.includes(byNewClock(at)) && !newRule.includes(byNewClock(at)) : isBackInPeriod(at) || isUntold(at) || isOnDate(at));
  return gone.filter((at) => !mayBeBack.includes(at) && isBack(at)).map((at) => ({ what: "back", at }));
};

type Place = { location?: string };

/** each day changed on its own goes over to the day it is in the new series, with its own time */
const changedLost = ({ kind, changed, from, hasOtherDays }: Case, carried: Sent[], days: Compared): Wrong[] => {
  const { now, shown, newRule, isAdded, byNewClock, moved, nowOn, isWithinPeriod } = days;
  const inRule = shown.filter((at) => newRule.includes(at));
  const keepsDates = moved === 0 || hasOtherDays || !kind.isRead;
  /** none: that series has no such day, or which one it is cannot be told */
  const expected = (at: string): string[] => {
    if (isAdded(at)) return shown.filter((d) => d === byNewClock(at));
    const inPeriod = isWithinPeriod ? inRule.filter((d) => periodOf(kind, now.start, d) === periodOf(kind, date(from), at)) : [];
    return [...inPeriod, ...(keepsDates ? inRule.filter((d) => date(d) === nowOn(at)) : [])];
  };
  return changed.filter(({ at }) => at >= from).flatMap(({ at, time }): Wrong[] => {
    const sent = carried.find(({ body }) => (body as Place).location === placeOf(at));
    const places = expected(at).map(stamp);
    if (places.length && !places.some((place) => sent?.path.endsWith(`_${place}`))) return [{ what: "a changed day lost", at }];
    return sent && time && !sent.body.start ? [{ what: "its own time lost", at }] : [];
  });
};

/** The old series ends right before the new one, and the days changed on their own go over before that. Google itself puts
 *  them back when all of the series is changed. Nothing else is asked for */
const wrongRequests = (one: Case, sent: Sent[], days: Compared): Wrong[] => {
  if (sent[0].method !== "POST") return sent.length === 1 ? [] : [{ what: "other requests" }];
  const { old, deleted, from } = one;
  const [carried, cut] = [sent.slice(1, -1), sent[sent.length - 1]];
  const kept = layOut({ ...old, lines: cut.body.recurrence ?? old.lines }).filter((at) => !deleted.includes(at));
  const isCutHere = kept.join() === days.alive.filter((at) => at < from).join();
  const isOnlyCarried = carried.every(({ method, path, body }) => method === "PATCH" && path.includes("/new_") && (body as Place).location);
  const areApart = new Set(carried.map(({ path }) => path)).size === carried.length;
  return [
    ...(isCutHere ? [] : [{ what: "the old series is cut elsewhere" }]),
    ...(isOnlyCarried ? [] : [{ what: "other requests" }]),
    ...(areApart ? [] : [{ what: "two changed days on one" }]),
    ...(days.now.lines.length > 0 ? changedLost(one, carried, days) : []),
  ];
};

/** what is wrong with the days after a save, and how many deleted ones it hid or named */
const judge = (one: Case, sent: Sent[], mayBeBack: string[]) => {
  const days = compared(one, sent[0].body);
  const repeats = days.now.lines.length > 0;
  const wrong = [...hiddenAlive(one, days), ...(repeats ? [...lost(one, days), ...backInSilence(one, days, mayBeBack)] : []), ...wrongRequests(one, sent, days)];
  return { wrong, hidden: days.hidden.length, named: mayBeBack.length };
};

/** the same number gives the same series: put it into caseOf to see one that fails. For a longer run set
 *  VITE_RANDOM_SERIES to how many */
const SERIES = Number(import.meta.env.VITE_RANDOM_SERIES ?? 1000);

it("no living meeting is ever hidden, and no deleted one is back without a word", async () => {
  const wrong: unknown[] = [];
  let [hidden, said] = [0, 0];
  for (let seed = 0; seed < SERIES; seed++) {
    forgetMovesOfOthers([]);
    const one = caseOf(seed);
    // the form does not save a start past the end of its series
    if (one.old.lines[0].includes("UNTIL=20280301") && one.form.startDate > "2028-03-01") continue;
    const sent = google(one);
    const outcome = await saveEditedEvent(one.form, "following").catch((error: unknown) => ({ error }));
    const body = sent[0]?.body;
    const isOnlyRenamed = body && !body.recurrence && !body.start;
    if (isOnlyRenamed) continue;
    const { mayBeBack = [], error } = (outcome ?? {}) as { mayBeBack?: Date[]; error?: unknown };
    const { zone, clock } = one.old;
    const named = mayBeBack.map((at) => (clock ? wall(at, zone) : toDateKey(at)));
    const result = body && !error ? judge(one, sent, named) : { wrong: [{ what: "not saved", outcome }], hidden: 0, named: 0 };
    wrong.push(...result.wrong.map((more) => ({ seed, ...more, rule: one.old.lines, zone, from: one.from, deleted: one.deleted, sent: sent.map((q) => [q.method, q.body?.start, q.body?.recurrence]) })));
    hidden += result.hidden;
    said += result.named;
  }
  expect(wrong.slice(0, 12)).toEqual([]);
  // enough of the series have something to hide, and something to say
  expect(hidden).toBeGreaterThan(SERIES / 2);
  expect(said).toBeGreaterThan(SERIES / 4);
}, 60_000 + SERIES * 20);

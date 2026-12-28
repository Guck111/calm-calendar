// Series of many kinds changed in the ways the form allows, over a Google that lays out rules by itself, apart from the
// app's code: no meeting nobody deleted is ever hidden, and no deleted day is back unless the save says so
import { beforeEach, expect, it, vi } from "vitest";
import { saveEditedEvent } from "./event-save";
import { bodyBaseline, instant, type RawEvent } from "./google-events";
import { calendarRef } from "./ref";
import type { EventDraft, EventTime } from "./types";
import { forgetMovesOfOthers } from "./write-queue";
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

const [ZONE, NEW_YORK] = ["Europe/Warsaw", "America/New_York"];
/** how many days of a series are laid out: a yearly one of 29 February has its second day in eight years */
const REACH: Record<string, number> = { DAILY: 200, WEEKLY: 200, MONTHLY: 450, YEARLY: 3300 };
type Series = { start: string; clock: string; zone: string; lines: string[] };
/** "2026-11-04 08:00" of a value of a line: a date, a time in the zone of the series, or UTC */
const values = (lines: string[], name: string, { clock, zone }: Series): string[] =>
  lines.filter((line) => line.startsWith(name)).flatMap((line) => line.slice(line.lastIndexOf(":") + 1).split(",")).map((value) => {
    const date = `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}`;
    if (!value.includes("T")) return `${date} ${clock}`;
    if (!value.endsWith("Z")) return `${date} ${value.slice(9, 11)}:${value.slice(11, 13)}`;
    return wall(new Date(`${date}T${value.slice(9, 11)}:${value.slice(11, 13)}:${value.slice(13, 15)}Z`), zone);
  });
const clocks = new Map([ZONE, NEW_YORK].map((zone) => [zone, new Intl.DateTimeFormat("sv-SE", { timeZone: zone, dateStyle: "short", timeStyle: "short" })]));
const wall = (at: Date, zone: string): string => (clocks.get(zone) as Intl.DateTimeFormat).format(at);
/** the meetings Google shows, by the clock of the series */
const layOut = (series: Series): string[] => {
  const { start, clock, lines } = series;
  const rule = lines.find((line) => line.startsWith("RRULE"));
  const p = rule ? partsOf(rule) : undefined;
  const last = day(number(start) + REACH[p?.FREQ ?? "DAILY"]);
  const until = p?.UNTIL ? values([`X:${p.UNTIL}`], "X", series)[0] : `${last} 99`;
  const found = [`${start} ${clock}`];
  let left = Number(p?.COUNT ?? Infinity) - (p && isDay(p, start, start) ? 1 : 0);
  for (let n = number(start) + 1; p && n <= number(last) && left > 0; n++) {
    if (!isDay(p, start, day(n))) continue;
    if (`${day(n)} ${clock}` <= until) found.push(`${day(n)} ${clock}`);
    left--;
  }
  const excluded = values(lines, "EXDATE", series);
  return [...new Set([...found, ...values(lines, "RDATE", series)])].filter((at) => !excluded.includes(at)).sort();
};

/** period: that many days, a month or a year with one meeting in each. When all of them move, a day is told by its period */
type Kind = { rule: string; start: string; period?: number | "month" | "year"; isRead: boolean };
const KINDS: Kind[] = [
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
const stamp = (at: string) => `${at.slice(0, 10).replaceAll("-", "")}T${at.slice(11).replace(":", "")}00`;
const timeOf = (at: string, isAllDay = false): EventTime => (isAllDay ? { date: at.slice(0, 10) } : { dateTime: fromZoned(at.slice(0, 10), at.slice(11), ZONE).toISOString(), timeZone: ZONE });

type Case = { kind: Kind; old: Series; deleted: string[]; isOwn: boolean; from: string; form: EventDraft; isEdited: boolean };
const CHANGES = ["title", "time", "date", "date and time", "all day", "zone", "repeat", "repeat and date"] as const;

const caseOf = (seed: number): Case => {
  const { below, pick } = random(seed);
  const kind = pick(KINDS);
  const end = pick(["", "", ";COUNT=9", ";UNTIL=20280301T225959Z"]);
  const added = kind.rule.startsWith("WEEKLY") && !below(4) ? [`${day(number(kind.start) + 3 + below(25))} ${pick(["08:00", "12:00", "15:00"])}`] : [];
  const whole: Series = { start: kind.start, clock: "08:00", zone: ZONE, lines: [`RRULE:FREQ=${kind.rule}${end}`, ...added.map((at) => `RDATE;TZID=${ZONE}:${stamp(at)}`)] };
  const near = layOut(whole).slice(1, 13);
  const gone = near.filter(() => !below(4));
  const excluded = gone.filter(() => !below(3));
  const old = { ...whole, lines: [...whole.lines, ...(excluded.length ? [`EXDATE;TZID=${ZONE}:${excluded.map(stamp)}`] : [])] };
  const deleted = gone.filter((at) => !excluded.includes(at));
  const live = near.filter((at) => !gone.includes(at) && at.endsWith("08:00"));
  const from = below(2) ? `${kind.start} 08:00` : (pick(live) ?? `${kind.start} 08:00`);
  const change = pick([...CHANGES]);
  const date = from.slice(0, 10);
  const opened: EventDraft = {
    id: "s_day", recurringEventId: "s", calendarId: calendarRef("me@x", "primary"), title: "Swimming", description: "", location: "", allDay: false, timeZone: ZONE,
    startDate: date, endDate: date, startTime: "08:00", endTime: "08:30", recurrence: old.lines, originalRecurrence: old.lines, originalStart: timeOf(from), guests: [],
  };
  const movedTo = day(number(date) + pick([1, 1, 2, 3, -1, 7, 14, 30]));
  const [startTime, endTime] = pick([["09:00", "09:30"], ["15:00", "16:00"], ["06:30", "07:00"]]);
  const form: EventDraft = {
    ...opened, baseline: bodyBaseline(opened),
    ...(change === "title" ? { title: "Diving" } : {}),
    ...(change.includes("time") ? { startTime, endTime } : {}),
    ...(change.includes("date") ? { startDate: movedTo, endDate: movedTo } : {}),
    ...(change === "all day" ? { allDay: true } : {}),
    ...(change === "zone" ? { timeZone: NEW_YORK } : {}),
  };
  if (change.startsWith("repeat")) {
    const rule = pick(["DAILY", "WEEKLY;BYDAY=MO,TU,WE,TH,FR", `WEEKLY;BYDAY=${CODES[weekday(form.startDate)]}`, "MONTHLY"]);
    Object.assign(form, { recurrence: [`RRULE:FREQ=${rule}`, ...old.lines.slice(1)], recurrenceChosen: true });
  }
  return { kind, old, deleted, isOwn: Boolean(below(6)), from, form, isEdited: change.startsWith("repeat") };
};

/** what Google is asked for and what it is told */
const google = ({ old, deleted, isOwn }: Case) => {
  const master = { id: "s", iCalUID: "s@x", summary: "Swimming", start: timeOf(`${old.start} 08:00`), end: timeOf(`${old.start} 08:30`), recurrence: old.lines, organizer: isOwn ? { self: true } : { email: "ann@x" } };
  const cancelled = deleted.map((at) => ({ id: `s_${stamp(at)}`, recurringEventId: "s", status: "cancelled", originalStartTime: timeOf(at) }));
  const occurrences = layOut(old).map((at) => ({ id: `s_${stamp(at)}`, originalStartTime: timeOf(at) }));
  const sent: { method: string; path: string; body: RawEvent }[] = [];
  googleRequest.mockImplementation(async (_account: string, method: string, path: string, _query: unknown, body: RawEvent) => {
    if (method !== "GET") {
      sent.push({ method, path, body });
      return { id: "made" };
    }
    if (path.endsWith("/s/instances")) return { items: occurrences };
    if (path.endsWith("/events")) return { items: [master, ...cancelled] };
    return master;
  });
  return sent;
};

/** a change that does not name the start leaves it */
const saved = (body: RawEvent, form: EventDraft, old: Series): Series => {
  const start = body.start ?? timeOf(`${old.start} ${old.clock}`);
  const zone = form.allDay ? ZONE : (form.timeZone as string);
  const [date, clock] = start.date ? [start.date, "00:00"] : wall(instant(start) as Date, zone).split(" ");
  return { start: date, clock, zone, lines: body.recurrence ?? [] };
};

const periodOf = ({ period }: Kind, start: string, at: string): string => {
  if (typeof period === "number") return String(Math.floor((number(at.slice(0, 10)) - number(start)) / period));
  return at.slice(0, { month: 7, year: 4, date: 10 }[period ?? "date"]);
};

type Wrong = { what: string; at?: string; outcome?: unknown };
/** what is wrong with the days after a save, and how many deleted ones it hid or named */
const judge = ({ kind, old, deleted, from, form, isEdited }: Case, body: RawEvent, mayBeBack: string[]) => {
  const now = saved(body, form, old);
  const [first, shown] = [`${now.start} ${now.clock}`, layOut(now)];
  // the same series if Google had not been told of deleted days: what is missing the save has hidden
  const hidden = layOut({ ...now, lines: now.lines.filter((line) => !line.startsWith("EXDATE")) }).filter((at) => !shown.includes(at));
  const ruleAlone = (series: Series) => layOut({ ...series, lines: series.lines.filter((line) => line.startsWith("RRULE")) });
  const [oldRule, newRule] = [ruleAlone(old), ruleAlone(now)];
  const before = layOut(old).filter((at) => !deleted.includes(at) && at >= from);
  const gone = [...deleted, ...values(old.lines, "EXDATE", old)].filter((at) => at >= from);
  const isAdded = (at: string) => values(old.lines, "RDATE", old).includes(at) && !oldRule.includes(at);
  const onDate = (at: string) => at.slice(0, 10);
  const isOneInPeriod = !isEdited && kind.isRead && Boolean(kind.period);
  const periods = (list: string[]) => new Set(isOneInPeriod ? list.map((at) => periodOf(kind, onDate(from), at)) : []);
  const living = before.filter((at) => !isAdded(at));
  const [livingDates, livingPeriods, gonePeriods] = [new Set(living.map(onDate)), periods(living), periods(gone)];

  const wrong: Wrong[] = [];
  for (const at of hidden) {
    const period = periodOf(kind, now.start, at);
    const isSameDate = !before.some((d) => onDate(d) === onDate(at)) && gone.some((d) => onDate(d) === onDate(at));
    if (!isSameDate && !(gonePeriods.has(period) && !livingPeriods.has(period))) wrong.push({ what: "hidden", at });
  }
  /** a meeting of the new series that a living one of the old series has become */
  const isLiving = (at: string) => before.includes(at) || livingDates.has(onDate(at)) || livingPeriods.has(periodOf(kind, now.start, at));
  const silent = gone.filter((at) => !mayBeBack.includes(at));
  for (const at of silent) {
    const isBack = isAdded(at) ? shown.includes(at) && !newRule.includes(at) : shown.some((d) => d !== first && onDate(d) === onDate(at) && !isLiving(d));
    if (isBack) wrong.push({ what: "back", at });
  }
  return { wrong, hidden: hidden.length, named: mayBeBack.length };
};

/** the same number gives the same series: put it into caseOf to see one that fails */
const SERIES = 1000;

it("no living meeting is ever hidden, and no deleted one is back without a word", async () => {
  const wrong: unknown[] = [];
  let [hidden, named] = [0, 0];
  for (let seed = 0; seed < SERIES; seed++) {
    forgetMovesOfOthers([]);
    const one = caseOf(seed);
    const sent = google(one);
    const outcome = await saveEditedEvent(one.form, "following").catch((error: unknown) => ({ error }));
    const body = sent[0]?.body;
    const isOnlyRenamed = body && !body.recurrence && !body.start;
    if (isOnlyRenamed) continue;
    const { mayBeBack = [], error } = (outcome ?? {}) as { mayBeBack?: Date[]; error?: unknown };
    const result = body && !error ? judge(one, body, mayBeBack.map((at) => wall(at, ZONE))) : { wrong: [{ what: "not saved", outcome }], hidden: 0, named: 0 };
    wrong.push(...result.wrong.map((more) => ({ seed, ...more, rule: one.old.lines, from: one.from, deleted: one.deleted, sent: [body?.start, body?.recurrence] })));
    hidden += result.hidden;
    named += result.named;
  }
  expect(wrong.slice(0, 12)).toEqual([]);
  // enough of the series have something to hide, and something to say
  expect(hidden).toBeGreaterThan(SERIES / 2);
  expect(named).toBeGreaterThan(SERIES / 4);
}, 120_000);

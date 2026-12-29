// Series of many kinds changed in the ways the form allows, over a Google that lays out rules by itself, apart from the
// app's code: no meeting nobody deleted is ever hidden, and no deleted day is back unless the save says so
import { beforeEach, expect, it, vi } from "vitest";
import { saveEditedEvent } from "./event-save";
import { bodyBaseline, instant, type RawEvent } from "./google-events";
import { calendarRef } from "./ref";
import type { AppError, EventDraft, EventTime } from "./types";
import { forgetMovesOfOthers } from "./write-queue";
import { t } from "@/shared/i18n";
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
const weekOf = (date: string, first: number) => number(date) - ((weekday(date) - first + 7) % 7);

type Parts = Record<string, string>;
const partsOf = (line: string): Parts => Object.fromEntries(line.replace("RRULE:", "").split(";").map((part) => part.split("=")));

/** RFC 5545, section 3.3.10, for the rules of KINDS */
const isDay = (p: Parts, start: string, date: string): boolean => {
  const every = Number(p.INTERVAL ?? 1);
  const firstDay = CODES.indexOf(p.WKST ?? "MO");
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
  if (p.FREQ === "WEEKLY") return ((weekOf(date, firstDay) - weekOf(start, firstDay)) / 7) % every === 0 && (byDay ? isListed : weekday(date) === weekday(start));
  if (p.FREQ === "MONTHLY") return months % every === 0 && isListed && (monthDays ? monthDays.includes(dateOf(date)) : Boolean(byDay) || dateOf(date) === dateOf(start));
  return months % (12 * every) === 0 && dateOf(date) === dateOf(start);
};

const ZONES = ["Europe/Warsaw", "UTC", "America/New_York", "Asia/Tokyo", "Europe/London", "Pacific/Auckland"];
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
    if (at(day(n)).slice(0, until.length) <= until) found.push(at(day(n)));
    left--;
  }
  const excluded = values(lines, "EXDATE", series);
  return [...new Set([...found, ...values(lines, "RDATE", series)])].filter((time) => !excluded.includes(time)).sort();
};

/** isRead: the app can read the rule, so the form can change its end alone */
type Kind = { rule: string; start: string; isRead: boolean };
const kindsOf = (rules: string[], start: string, isRead = true): Kind[] => rules.map((rule) => ({ rule, start, isRead }));
const KINDS: Kind[] = [
  ...kindsOf(["DAILY", "DAILY;INTERVAL=3", "WEEKLY;BYDAY=MO,TU,WE,TH,FR", "WEEKLY;BYDAY=MO,TU,WE,TH,FR", "WEEKLY;BYDAY=MO,TU,TH", "WEEKLY;BYDAY=MO,TH", "WEEKLY;INTERVAL=2;BYDAY=MO,WE", "WEEKLY;BYDAY=MO", "WEEKLY", "WEEKLY;INTERVAL=2;BYDAY=MO", "MONTHLY", "YEARLY",
    // a first day the rule does not have, and weeks that start on Sunday
    "WEEKLY;BYDAY=TU,TH", "WEEKLY;INTERVAL=2;WKST=SU;BYDAY=SU,WE"], "2026-11-02"),
  // over the weeks in March when America has changed its clocks and Europe has not
  ...kindsOf(["DAILY"], "2027-03-08"),
  ...["2027-01-28", "2027-01-30", "2027-01-31"].flatMap((start) => kindsOf(["MONTHLY"], start)),
  ...kindsOf(["MONTHLY;BYDAY=2TU"], "2026-11-10"), ...kindsOf(["MONTHLY;BYDAY=-1FR"], "2026-11-27"), ...kindsOf(["YEARLY"], "2028-02-29"),
  ...kindsOf(["DAILY;BYDAY=MO,TU,WE,TH,FR", "MONTHLY;BYDAY=1MO,3MO"], "2026-11-02", false), ...kindsOf(["MONTHLY;BYMONTHDAY=1,15"], "2026-11-01", false),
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
/** deleted: the day saved may be among them, deleted on another device while the form was open */
type Case = { kind: Kind; old: Series; deleted: string[]; changed: Changed[]; isOwn: boolean; from: string; form: EventDraft; hasOtherDays: boolean };
const CHANGES = ["title", "time", "date", "date and time", "all day or a time", "zone", "zone and time", "zone at the same moment", "zone at the same moment", "date of the zone", "end", "end and date", "repeat", "repeat and date", "repeat and time", "no repeat"] as const;

type Random = ReturnType<typeof random>;
type Change = (typeof CHANGES)[number];

/** the form of a day, as the app opens it */
const openedForm = (old: Series, from: string, isMovedAlone: boolean): EventDraft => {
  const { clock, zone } = old;
  // the day may have been moved to the next one on its own: the form has that date, Google plans the other
  const date = isMovedAlone ? day(number(from.slice(0, 10)) + 1) : from.slice(0, 10);
  return {
    id: "s_day", recurringEventId: "s", calendarId: calendarRef("me@x", "primary"), title: "Swimming", description: "", location: "", allDay: !clock, ...(clock ? { timeZone: zone } : {}),
    startDate: date, endDate: date, startTime: clock || "09:00", endTime: later(clock || "09:00", 30), recurrence: old.lines, originalRecurrence: old.lines, originalStart: timeOf(from, zone), guests: [],
  };
};

const withOtherTime = (opened: EventDraft, change: Change, { clock, zone }: Series, { pick }: Random): Partial<EventDraft> => {
  const movedTo = day(number(opened.startDate) + pick([1, 1, 2, 3, -1, 7, 14, 30]));
  const time = pick(["09:00", "15:00", "06:30"]);
  const there = pick(ZONES.filter((other) => other !== zone));
  const [thereDate, thereClock] = wall(instant(timeOf(`${opened.startDate} ${opened.startTime}`, zone)) as Date, there).split(" ");
  const [onDate, atTime] = [{ startDate: movedTo, endDate: movedTo }, { startTime: time, endTime: later(time, 30) }];
  const changes: Partial<Record<Change, Partial<EventDraft>>> = {
    title: { title: "Diving" }, time: atTime, date: onDate, "date and time": { ...onDate, ...atTime }, "end and date": onDate, "repeat and date": onDate, "repeat and time": atTime,
    "all day or a time": { allDay: Boolean(clock), timeZone: clock ? zone : there }, zone: { timeZone: there }, "zone and time": { timeZone: there, ...atTime },
    "date of the zone": { timeZone: there, startDate: thereDate, endDate: thereDate, ...atTime },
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
  // the form offers the fifth one of a month as the last
  const nth = Math.ceil(dateOf(form.startDate) / 7);
  const other = () => pick(["DAILY", "WEEKLY;BYDAY=MO,TU,WE,TH,FR", weekly, "MONTHLY", `MONTHLY;BYDAY=${nth > 4 ? -1 : nth}${weekly.slice(13)}`]);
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
  const [kind, zone] = [pick(KINDS), pick([ZONES[0], ZONES[0], "UTC", "Pacific/Auckland", "America/New_York"])];
  const clock = pick(["08:00", "00:15", "23:15", "23:15", ""]);
  const at = (date: string, time = clock) => (time ? `${date} ${time}` : date);
  const lastDay = day(number(kind.start) + 24);
  const lastMoment = fromZoned(lastDay, "23:59", zone).toISOString().replace(/[-:]|\.000/g, "");
  const end = pick(["", "", ";COUNT=9", `;UNTIL=${clock ? lastMoment : lastDay.replaceAll("-", "")}`]);
  const [exdate, rdate] = ["EXDATE", "RDATE"].map((name) => (list: string[]) => (list.length ? [`${name};${clock ? `TZID=${zone}` : "VALUE=DATE"}:${list.map(stamp)}`] : []));
  const ruleOnly: Series = { start: kind.start, clock, zone, lines: [`RRULE:FREQ=${kind.rule}${end}`] };
  // not on a day of the rule: such a date is counted twice in a number of repeats, as before this change
  const other = kind.rule.startsWith("WEEKLY") && !below(3) ? at(day(number(kind.start) + 3 + below(25)), clock && pick([clock, "12:05", "15:05"])) : "";
  const added = other && !layOut(ruleOnly).includes(other) ? [other] : [];
  const whole: Series = { ...ruleOnly, lines: [...ruleOnly.lines, ...rdate(added)] };
  const first = at(kind.start);
  const near = layOut(whole).slice(1, 13);
  const gone = near.filter(() => !below(4));
  const excluded = gone.filter(() => !below(3));
  const live = near.filter((time) => !gone.includes(time) && !added.includes(time));
  // a line left from an earlier time of the series, on a day that is there
  const stale = clock && !below(4) ? live.slice(0, 3).map((time) => at(time.slice(0, 10), "07:00")) : [];
  const from = below(2) ? first : (pick(live) ?? first);
  // the day saved may be left out by a line meanwhile
  const old = { ...whole, lines: [...whole.lines, ...exdate([...excluded, ...stale, ...(below(8) ? [] : [from])])] };
  const changed = near.filter((time) => time !== from && !gone.includes(time) && !added.includes(time) && !below(4)).map((time) => ({ at: time, ...(clock && below(2) ? { time: "13:30" } : {}) }));
  const isMovedAlone = Boolean(clock) && !below(8);
  // a whole day has no time and no zone to change
  const change = isMovedAlone ? pick(["title", "time"] as Change[]) : pick(CHANGES.filter((name) => clock || !/time$|zone/.test(name) || /^(all day or a time|repeat and time)$/.test(name)));
  const opened = openedForm(old, from, isMovedAlone);
  const moved = { ...opened, baseline: bodyBaseline(opened), ...withOtherTime(opened, change, old, numbers) };
  const { recurrence, hasOtherDays } = withOtherRepeat(kind, moved, change, numbers);
  const form = recurrence ? { ...moved, recurrence, recurrenceChosen: true } : moved;
  return { kind, old, changed, deleted: [...gone.filter((time) => !excluded.includes(time)), ...(below(8) ? [] : [from])], isOwn: Boolean(below(6)), from, form, hasOtherDays };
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
  googleRequest.mockImplementation(async (_account: string, method: string, path: string, query: Record<string, string>, body: RawEvent) => {
    if (method !== "GET") {
      sent.push({ method, path, body });
      return { id: "made" };
    }
    if (path.endsWith("/s/instances")) return { items: daysOf("s", old) };
    if (path.endsWith("/instances")) return { items: daysOf("new", saved(sent[0].body, form, old)) };
    if (path.endsWith("/events")) return { items: [master, ...(query.showDeleted === "true" ? cancelled : []), ...own] };
    return master;
  });
  return sent;
};

/** a change that does not name the start leaves it */
const saved = (body: RawEvent, form: EventDraft, old: Series): Series => {
  const lines = body.recurrence ?? old.lines;
  if (!body.start) return { ...old, lines };
  if (body.start.date) return { start: body.start.date, clock: "", zone: old.zone, lines };
  const zone = body.start.timeZone ?? (form.timeZone as string);
  const [start, clock] = wall(instant(body.start) as Date, zone).split(" ");
  return { start, clock, zone, lines };
};

type Wrong = { what: string; at?: string };
const date = (at: string) => at.slice(0, 10);
/** both series, as they are shown before and after the save */
const compared = ({ old, deleted, from, form }: Case, body: RawEvent) => {
  const now = saved(body, form, old);
  const shown = layOut(now);
  // the same series if Google had not been told of deleted days: what is missing the save has hidden
  const hidden = layOut({ ...now, lines: now.lines.filter((line) => !line.startsWith("EXDATE")) }).filter((at) => !shown.includes(at));
  const ruleAlone = (series: Series) => layOut({ ...series, lines: series.lines.filter((line) => line.startsWith("RRULE")) });
  const [oldRule, newRule, all] = [ruleAlone(old), ruleAlone(now), layOut({ ...old, lines: old.lines.filter((line) => !line.startsWith("EXDATE")) })];
  const isThere = (at: string) => !deleted.includes(at) || at === from;
  const shownBefore = layOut(old);
  const alive = [...new Set([...shownBefore, from])].sort().filter(isThere);
  const before = alive.filter((at) => at >= from);
  // a line at another time takes nothing out
  const gone = all.filter((at) => at >= from && (deleted.includes(at) || !shownBefore.includes(at)));
  // an added date keeps its moment, seen by the new clock
  const added = values(old.lines, "RDATE", old);
  const isAdded = (at: string) => added.includes(at) && !oldRule.includes(at);
  const byNewClock = (at: string) => (at.length === 10 || !now.clock || old.zone === now.zone ? at : wall(instant(timeOf(at, old.zone)) as Date, now.zone));
  const isSameZone = old.zone === now.zone || !old.clock || !now.clock;
  // the first day is on the date Google plans it, so every day of the rule keeps its date
  const keepsDates = now.start === date(from) && isSameZone;
  return { now, shown, hidden, newRule, all, alive, before, gone, added, isAdded, byNewClock, keepsDates };
};
type Compared = ReturnType<typeof compared>;

/** no living meeting is hidden, or missing where its date is certain */
const livingWrong = ({ kind, old, form, hasOtherDays, isOwn, deleted }: Case, days: Compared): Wrong[] => {
  const { now, shown, hidden, newRule, all, before, gone, isAdded, byNewClock, keepsDates } = days;
  const living = before.filter((at) => !isAdded(at)).map(date);
  const isWrong = (at: string) => !(keepsDates && gone.includes(at)) && (living.includes(date(at)) || before.map(byNewClock).includes(at) || !keepsDates || !gone.some((d) => date(d) === date(at)));
  // someone else's series: the day may be gone from the guest's own calendar alone
  const isOnlyMine = (at: string) => !isOwn && deleted.some((d) => date(d) === date(at)) && !(keepsDates && gone.includes(at) && !deleted.includes(at));
  const isEndChosen = form.recurrenceChosen && form.recurrence[0].includes("COUNT=");
  const last = isEndChosen ? date(newRule[newRule.length - 1]) : day(number(now.start) + 190);
  const isLost = (at: string) => (isAdded(at) ? !shown.includes(byNewClock(at)) : keepsDates && !hasOtherDays && date(at) <= last && !shown.some((d) => date(d) === date(at)));
  const horizon = day(number(old.start) + REACH[kind.rule.split(";")[0]] - 1);
  const isExtra = (at: string) => keepsDates && !form.recurrenceChosen && date(at) <= horizon && !all.some((d) => date(d) === date(at));
  return [...shown.filter(isExtra).map((at) => ({ what: "extra", at })), ...hidden.filter((at) => isWrong(at) || isOnlyMine(at)).map((at) => ({ what: "hidden", at })), ...before.filter(isLost).map((at) => ({ what: "lost", at }))];
};

/** a deleted day is out on its date, or it is named; nothing else is named */
const deletedWrong = ({ isOwn, old, from, hasOtherDays }: Case, { now, shown, newRule, before, gone, added, isAdded, byNewClock, keepsDates }: Compared, mayBeBack: string[]): Wrong[] => {
  const isUnmoved = keepsDates && now.clock === old.clock;
  const isKept = isOwn && (isUnmoved || (keepsDates && added.length === 0));
  const isOut = (at: string) => (isAdded(at) ? !shown.includes(byNewClock(at)) : !shown.some((d) => [at, byNewClock(at)].map(date).includes(date(d)) && d !== `${now.start}${now.clock && ` ${now.clock}`}` && !before.map(byNewClock).includes(d)));
  const isLaidOut = (at: string) => date(at) <= date(newRule[newRule.length - 1]);
  const hasDate = (at: string) => newRule.some((d) => date(d) === date(at));
  const later = gone.filter((at) => date(at) > now.start || (at > from && date(byNewClock(at)) > now.start));
  return [
    ...later.filter((at) => !mayBeBack.includes(at) && !isOut(at)).map((at) => ({ what: "back in silence", at })),
    ...later.filter((at) => isKept && !isOut(at)).map((at) => ({ what: "back though its date is certain", at })),
    ...later.filter((at) => !mayBeBack.includes(at) && !hasDate(at) && !isUnmoved && !keepsDates).map((at) => ({ what: "not named", at })),
    // the 2nd of a month may be its first Monday now
    ...later.filter((at) => hasOtherDays && isLaidOut(at) && !mayBeBack.includes(at) && isKept && !hasDate(at)).map((at) => ({ what: "not named with other days", at })),
    ...later.filter((at) => mayBeBack.includes(at) && isKept && hasDate(at)).map((at) => ({ what: "named though its date is certain", at })),
    ...mayBeBack.filter((at) => !gone.includes(at)).map((at) => ({ what: "named though not deleted", at })),
    ...mayBeBack.filter((at) => at === from && date(at) <= now.start).map((at) => ({ what: "the saved day named", at })),
  ];
};

/** how many dates later the zone alone puts the meeting opened, when the form has it on that date */
const daysByZone = ({ old, from, form }: Case): number => {
  if (!old.clock || form.timeZone === old.zone || form.recurrenceChosen) return 0;
  const there = date(wall(instant(timeOf(from, old.zone)) as Date, form.timeZone as string));
  return there === form.startDate ? number(there) - number(date(from)) : 0;
};

/** in another zone the meetings are the same ones, each so many dates later, and so are the days changed on their own */
const zoneWrong = (one: Case, carried: Sent[], { now, shown, newRule }: Compared): Wrong[] => {
  const { kind, old, from, changed } = one;
  const later = daysByZone(one);
  if (!later) return [];
  const horizon = day(number(old.start) + REACH[kind.rule.split(";")[0]] - 2);
  const isNear = (d: string) => d <= horizon;
  const onRule = layOut({ ...old, lines: old.lines.filter((line) => line.startsWith("RRULE")) });
  const expected = [...new Set([from, ...onRule.filter((at) => at >= from)])].map((at) => day(number(date(at)) + later));
  const isSame = expected.filter(isNear).join() === newRule.map(date).filter(isNear).join();
  const isElsewhere = ({ at }: Changed) => {
    const place = [day(number(date(at)) + later), now.clock].join(" ").trim();
    return at >= from && onRule.includes(at) && shown.includes(place) && !carried.some(({ path, body }) => (body as Place).location === placeOf(at) && path.endsWith(`_${stamp(place)}`));
  };
  return [...(isSame ? [] : [{ what: "other meetings in the other zone" }]), ...changed.filter(isElsewhere).map(({ at }) => ({ what: "a changed day on another meeting", at }))];
};

/** the day after the 2nd Tuesday, the 28th or a rule the app cannot read has no rule: the person is asked */
const isAsked = (one: Case, error: unknown): boolean =>
  daysByZone(one) !== 0 && (!one.kind.isRead || /BYDAY=(2|-1)/.test(one.kind.rule) || dateOf(one.kind.start) >= 28) && (error as AppError | undefined)?.message === t.errors.repeatNotInZone;

type Place = { location?: string };

/** each day changed on its own goes over to its date in the new series, with its own time. Where the days move, which one it
 *  is there is not judged here */
const changedLost = ({ changed, from }: Case, carried: Sent[], { shown, newRule, keepsDates }: Compared): Wrong[] => {
  const expected = (at: string): string[] => shown.filter((d) => keepsDates && newRule.includes(d) && date(d) === date(at));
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
  if (sent[0].method !== "POST") return [...(sent.length === 1 ? [] : [{ what: "other requests" }]), ...zoneWrong({ ...one, changed: [] }, [], days)];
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
    ...zoneWrong(one, carried, days),
  ];
};

const wallOf = (at: EventTime, zone: string) => at.date ?? wall(instant(at) as Date, zone);

/** the repeat chosen in the form and the first day are the ones sent */
const notAsAsked = ({ old, from, form }: Case, { method, path }: Sent, { now }: Compared): Wrong[] => {
  const rule = (lines: string[]) => lines.filter((line) => line.startsWith("RRULE")).join();
  const isStartChosen = form.startDate !== date(form.baseline?.start ? wallOf(JSON.parse(form.baseline.start) as EventTime, old.zone) : from) || form.allDay !== !old.clock;
  return [
    ...(form.recurrenceChosen && rule(now.lines) !== rule(form.recurrence) ? [{ what: "another repeat than chosen" }] : []),
    ...(now.start !== (isStartChosen ? form.startDate : now.start) ? [{ what: "another first day than chosen" }] : []),
    ...(method === "PATCH" && !path.endsWith("/events/s") ? [{ what: "another event changed" }] : []),
    ...(!form.recurrenceChosen && now.lines.length === 0 ? [{ what: "the repeat lost" }] : []),
  ];
};

/** what is wrong with the days after a save, and how many deleted ones it hid or named */
const judge = (one: Case, sent: Sent[], mayBeBack: string[]) => {
  const days = compared(one, sent[0].body);
  // all of a series that is only renamed keeps its days, and the deleted ones, at Google
  const isRenamed = !sent[0].body.recurrence && !sent[0].body.start;
  const repeats = days.now.lines.length > 0 && !isRenamed;
  const wrong = [...(repeats ? livingWrong(one, days) : []), ...(repeats ? deletedWrong(one, days, mayBeBack) : []), ...wrongRequests(one, sent, days), ...notAsAsked(one, sent[0], days)];
  return { wrong, hidden: days.hidden.length, named: mayBeBack.length };
};

/** the same number gives the same series: put it into caseOf to see one that fails. For a longer run set
 *  VITE_RANDOM_SERIES to how many */
const SERIES = Number(import.meta.env.VITE_RANDOM_SERIES ?? 1000);

it("no living meeting is ever hidden, and no deleted one is back without a word", async () => {
  const wrong: unknown[] = [];
  let [hidden, said, asked] = [0, 0, 0];
  for (let seed = 0; seed < SERIES; seed++) {
    forgetMovesOfOthers([]);
    const one = caseOf(seed);
    // the form does not save a start past the end of its series
    const until = /UNTIL=([^;]+)/.exec(one.old.lines[0])?.[1];
    if (until && one.form.startDate > values([`X:${until}`], "X", one.old)[0].slice(0, 10)) continue;
    const sent = google(one);
    const outcome = await saveEditedEvent(one.form, "following").catch((error: unknown) => ({ error }));
    const body = sent[0]?.body;
    const { mayBeBack = [], error } = (outcome ?? {}) as { mayBeBack?: Date[]; error?: unknown };
    const { zone, clock } = one.old;
    // the day is not in the series any more, and it was the last one: the form may ask to open the event again
    if (!body && !layOut(one.old).includes(one.from) && (error as AppError | undefined)?.kind === "series_changed") continue;
    if (!body && isAsked(one, error)) {
      asked++;
      continue;
    }
    const named = mayBeBack.map((at) => (clock ? wall(at, zone) : toDateKey(at)));
    const result = body && !error ? judge(one, sent, named) : { wrong: [{ what: "not saved", outcome }], hidden: 0, named: 0 };
    wrong.push(...result.wrong.map((more) => ({ seed, ...more, rule: one.old.lines, zone, from: one.from, deleted: one.deleted, sent: sent.map((q) => [q.method, q.body?.start, q.body?.recurrence]) })));
    hidden += result.hidden;
    said += result.named;
  }
  expect(wrong.slice(0, 12)).toEqual([]);
  // enough of the series have something to hide, and something to say
  expect(hidden).toBeGreaterThan(SERIES / 4);
  expect(said).toBeGreaterThan(SERIES / 4);
  expect(asked).toBeGreaterThan(0);
}, 60_000 + SERIES * 20);

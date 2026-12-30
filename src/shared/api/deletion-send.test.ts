// What stands at the address of a deletion that waited, over a Google that keeps its events, line by line of the rule
import { beforeEach, describe, expect, it, vi } from "vitest";
import { onEventsChanged, type EventsChanged, type From } from "./changes";
import { type Address, sendDeletion, type Sent } from "./deletion-send";
import { memoryEvents } from "./memory";
import type { AppError, Scope } from "./types";
import { afterEarlierWrites } from "./write-queue";

const googleRequest = vi.hoisted(() => vi.fn());
const logError = vi.hoisted(() => vi.fn());
vi.mock("./bridge", async (original) => ({ ...(await original<typeof import("./bridge")>()), googleRequest }));
vi.mock("@/shared/lib/log", async (original) => ({ ...(await original<typeof import("@/shared/lib/log")>()), logError }));

type Json = Record<string, unknown>;
const [A, B] = ["a@x", "b@x"];
const PATH = /^\/calendar\/v3\/calendars\/([^/]+)\/events(?:\/([^/?]+))?(\/instances|\/move)?$/;
const MONDAYS = "RRULE:FREQ=WEEKLY;BYDAY=MO";

let google: Record<string, Json[]>;
/** what Google answers to a request instead of what it has: "GET s", "DELETE e" */
let answers: Record<string, unknown>;

beforeEach(() => {
  google = { [A]: [], [B]: [], sport: [] };
  answers = {};
  googleRequest.mockReset().mockImplementation(async (account: string, method: string, path: string, query: Record<string, string> = {}, body?: Json) => {
    const parts = PATH.exec(path) as RegExpExecArray;
    const asked = `${method} ${parts[2]}${parts[3] ?? ""}`;
    const named = `${account} ${asked}`;
    const answer = named in answers ? answers[named] : answers[asked];
    if (answer !== undefined) {
      if (answer !== null && "kind" in (answer as object)) throw answer;
      return answer;
    }
    try {
      return memoryEvents(google, decodeURIComponent(parts[1]), parts, () => "made", method, query, body);
    } catch (e) {
      throw { ...(e as AppError), status: Number((e as AppError).message.slice(0, 3)) };
    }
  });
});

const time = (day: number, hour = 9, month = 0) => ({ dateTime: new Date(Date.UTC(2027, month, day, hour)).toISOString(), timeZone: "UTC" });
const event = (day: number, more: Json = {}): Json => ({ id: "e", summary: "Dentist", start: time(day), end: time(day, 10), organizer: { self: true }, ...more });
/** at 9:00 on the Mondays from 4 January 2027 */
const series = (more: Json = {}): Json => event(4, { id: "s", summary: "Planning", recurrence: [MONDAYS], ...more });
const at = (day: number, hour = 9): From => ({ at: Date.UTC(2027, 0, day, hour) });
const idOf = (day: number, hour = 9) => `s_202701${String(day).padStart(2, "0")}T${String(hour).padStart(2, "0")}0000Z`;

const inCalendar = (account: string, more: Partial<Address>): Address => ({ calendarId: `${account}\u0000${account}`, id: "e", organizes: true, ...more });
const single = inCalendar(A, {});
const day = (n: number, account = A, more: Partial<Address> = {}) => inCalendar(account, { id: idOf(n), day: { series: "s", from: at(n) }, ...more });
const send = (copies: Address[], scope: Scope = "this", more: Partial<Parameters<typeof sendDeletion>[0]> = {}): Promise<Sent> =>
  sendDeletion({ copies, scope, isListed: () => true, isReached: () => true, isWanted: () => true, ...more });
const done = (...copies: Address[]): Sent => ({ done: copies, refused: [], waits: [] });

const requests = (which: (method: string) => boolean = () => true) =>
  googleRequest.mock.calls.filter(([, method]) => which(method as string)).map(([account, method, path]) => `${account} ${method} ${(path as string).split("/events/")[1]}`);
const writes = () => requests((method) => method !== "GET");
/** the days left in January and February */
const left = (calendar = A): string[] =>
  (memoryEvents(google, calendar, PATH.exec(`/calendar/v3/calendars/${calendar}/events`) as RegExpExecArray, () => "", "GET", { timeMin: "2027-01-01T00:00:00Z", timeMax: "2027-02-05T00:00:00Z" }) as { items: Json[] }).items
    .map((e) => String((e.start as { dateTime?: string; date?: string }).dateTime ?? (e.start as { date?: string }).date).slice(5, 13));

describe("a single event", () => {
  it("moved, renamed and with a guest is still the one deleted, and its guests are told", async () => {
    google[A] = [event(13, { summary: "Surgeon", attendees: [{ email: "ann@x" }] })];
    expect(await send([single])).toEqual(done(single));
    expect(google[A]).toEqual([]);
    expect(requests()).toEqual([`${A} GET e`, `${A} DELETE e`]);
    expect(googleRequest.mock.lastCall?.[3]).toEqual({ sendUpdates: "all" });
  });

  it("someone else's emails nobody; when only Google knows whose it is, it is asked", async () => {
    for (const [organizes, organizer, emails] of [[false, { self: true }, undefined], [undefined, { email: "boss@x" }, undefined], [undefined, { self: true }, { sendUpdates: "all" }]] as const) {
      google[A] = [event(11, { organizer })];
      await send([{ ...single, organizes }]);
      expect(googleRequest.mock.lastCall?.slice(1, 4)).toEqual(["DELETE", expect.any(String), emails]);
    }
  });

  it("that is over, as it was seen here and as Google has it, is deleted without emails", async () => {
    const [past, ahead] = [{ start: { dateTime: "2020-01-13T09:00:00Z" }, end: { dateTime: "2020-01-13T10:00:00Z" } }, {}];
    const over = Date.UTC(2020, 0, 13, 10);
    for (const [inGoogle, until, emails] of [[past, over, undefined], [ahead, over, "all"], [past, Date.UTC(2099, 0, 13), "all"], [past, undefined, "all"]] as const) {
      google[A] = [event(13, { start: time(13), end: { dateTime: "2099-01-13T10:00:00Z" }, ...inGoogle })];
      await send([single], "this", { until });
      expect(googleRequest.mock.lastCall?.slice(1, 4)).toEqual(["DELETE", expect.any(String), emails && { sendUpdates: emails }]);
    }
  });

  it("made a series is another one", async () => {
    google[A] = [event(11, { recurrence: ["RDATE:20270120T090000Z"] })];
    expect(await send([single])).toEqual({ ...done(), ends: { other: { why: "series" } } });
    expect(writes()).toEqual([]);
  });

  it.each<[string, unknown]>([
    ["cancelled, with the rule it had", { id: "e", status: "cancelled", recurrence: [MONDAYS] }],
    ["cancelled, by its id alone", { id: "e", status: "cancelled" }],
    ["410", { kind: "google", status: 410, message: "410: Gone" }],
    ["404 of a calendar in the list", { kind: "google", status: 404, message: "404: Not Found" }],
  ])("that is gone (%s) ends the deletion without a word", async (_, answer) => {
    answers["GET e"] = answer;
    expect(await send([single])).toEqual({ ...done(), ends: {} });
    expect(writes()).toEqual([]);
  });

  it("not found in a calendar no longer in the list is refused: that proves nothing", async () => {
    const missing = { kind: "google", status: 404, message: "404: Not Found" };
    answers["GET e"] = missing;
    expect(await send([single], "this", { isListed: () => false })).toEqual({ ...done(), refused: [{ address: single, error: missing }] });
  });

  it.each<[string, unknown]>([
    ["no network", { kind: "network", message: "" }],
    ["503", { kind: "google", status: 503, message: "503" }],
    ["an answer without an event", {}],
    ["an empty answer", null],
  ])("that cannot be read (%s) waits", async (_, answer) => {
    answers["GET e"] = answer;
    google[A] = [event(11)];
    expect(await send([single])).toEqual({ ...done(), waits: [single] });
    expect(google[A]).toHaveLength(1);
  });

  it("that Google names without a word of its times goes with the emails, and one with an empty rule is no series", async () => {
    google[A] = [event(11, { start: undefined, end: undefined, recurrence: [] })];
    expect(await send([single], "this", { until: 1 })).toEqual(done(single));
    expect(googleRequest.mock.lastCall?.[3]).toEqual({ sendUpdates: "all" });
  });

  it("deleted elsewhere while the request was on its way: it is over", async () => {
    google[A] = [event(11)];
    answers["DELETE e"] = { kind: "google", status: 410, message: "410" };
    expect(await send([single])).toEqual({ ...done(), ends: {} });
  });

  // seen live on 2026-12-29 as 2000-01-01T01:00:00+01:00: the same moment by the clock of the calendar
  it.each(["2000-01-01T00:00:00Z", "2000-01-01T01:00:00+01:00", "1999-12-31T16:00:00-08:00"])("moved to another calendar is another one: Google marks it with %s", async (dateTime) => {
    answers["GET e"] = { id: "e", status: "cancelled", start: { dateTime, timeZone: "UTC" } };
    expect(await send([single])).toEqual({ ...done(), ends: { other: { why: "calendar" } } });
    expect(writes()).toEqual([]);
  });

  it("taken back while it was read is not deleted", async () => {
    google[A] = [event(11)];
    expect(await send([single], "this", { isWanted: () => false })).toEqual(done());
    expect(writes()).toEqual([]);
  });
});

describe("one day of a series", () => {
  it("is deleted, moved far away on its own too", async () => {
    google[A] = [series(), { ...series(), id: idOf(18), recurrence: undefined, recurringEventId: "s", originalStartTime: time(18), start: time(28), end: time(28, 10) }];
    await send([day(18)]);
    await send([day(25)]);
    expect(left()).toEqual(["01-04T09", "01-11T09", "02-01T09"]);
    expect(writes()).toEqual([`${A} DELETE ${idOf(18)}`, `${A} DELETE ${idOf(25)}`]);
  });

  it("deleted in Google too: done without a word", async () => {
    google[A] = [series(), { id: idOf(18), status: "cancelled", recurringEventId: "s", originalStartTime: time(18), start: time(18), end: time(18, 10) }];
    expect(await send([day(18)])).toEqual({ ...done(), ends: {} });
    expect(writes()).toEqual([]);
  });

  it.each<[string, Json, object]>([
    ["at another time", { start: time(4, 10), end: time(4, 11) }, time(18, 10)],
    ["all-day", { start: { date: "2027-01-04" }, end: { date: "2027-01-05" } }, { date: "2027-01-18" }],
  ])("of a series that is %s now is another one, and the new place is told", async (_, moved, to) => {
    google[A] = [series(moved)];
    expect(await send([day(18)])).toEqual({ ...done(), ends: { other: { why: "moved", to: expect.objectContaining(to) } } });
    expect(writes()).toEqual([]);
  });

  it.each<[string, number, number]>([["Asia/Tokyo", 17, 23], ["America/Los_Angeles", 19, 1]])("made all-day is found by its date in %s, not in UTC", async (zone, n, hour) => {
    google[A] = [series({ start: { date: "2027-01-04" }, end: { date: "2027-01-05" } })];
    const chosen = inCalendar(A, { id: "s_old", day: { series: "s", from: at(n, hour), zone } });
    for (const scope of ["this", "following"] as const) {
      expect(await send([chosen], scope)).toMatchObject({ ends: { other: { why: "moved", to: { date: "2027-01-18" } } } });
    }
  });

  // seen live on 2026-12-29: Google gives such a day cancelled, called "CANCELLED", without its series
  it("of a series at another time, as real Google answers for its old id, is another one too", async () => {
    google[A] = [series({ start: time(4, 10), end: time(4, 11) })];
    answers[`GET ${idOf(18)}`] = { id: idOf(18), status: "cancelled", summary: "CANCELLED", start: time(18), end: time(18, 10) };
    expect(await send([day(18)])).toMatchObject({ ends: { other: { why: "moved" } } });
  });

  it("of a daily series moved by a day stands at the same moment by the same id: it is the one deleted", async () => {
    google[A] = [series({ recurrence: ["RRULE:FREQ=DAILY;COUNT=20"], start: time(5), end: time(5, 10) })];
    expect(await send([day(18)])).toEqual(done(day(18)));
    expect(left()).not.toContain("01-18T09");
  });

  it("of a series with no day on that date any more: nothing is left to delete", async () => {
    google[A] = [series({ recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=TU"], start: time(5), end: time(5, 10) })];
    expect(await send([day(18)])).toEqual({ ...done(), ends: {} });
  });

  it("is looked for around its date, a day at a time too; an answer without a list tells nothing, and it waits", async () => {
    const asked = () => googleRequest.mock.lastCall?.slice(2, 4);
    const instances = `/calendar/v3/calendars/${encodeURIComponent(A)}/events/s/instances`;
    google[A] = [series({ start: time(4, 10), end: time(4, 11) })];
    await send([day(18)]);
    expect(asked()).toEqual([instances, { timeMin: "2027-01-16T09:00:00.000Z", timeMax: "2027-01-21T09:00:00.000Z" }]);
    const wholeDay = inCalendar(A, { id: "s_20270118", day: { series: "s", from: { day: "2027-01-18" } } });
    expect(await send([wholeDay])).toMatchObject({ ends: { other: { why: "moved", to: time(18, 10) } } });
    expect(asked()?.[1]).toEqual({ timeMin: "2027-01-16T00:00:00.000Z", timeMax: "2027-01-21T00:00:00.000Z" });
    await send([wholeDay], "following");
    expect(asked()?.[1]).toEqual({ timeMin: "2027-01-16T00:00:00.000Z" });
    answers["GET s/instances"] = {};
    expect(await send([day(18)])).toEqual({ ...done(), waits: [day(18)] });
    expect(logError).toHaveBeenLastCalledWith("Google did not tell what the event to delete is");
  });

  it("of a series made a single event is another one", async () => {
    google[A] = [event(18, { id: "s" })];
    expect(await send([day(18)])).toEqual({ ...done(), ends: { other: { why: "single" } } });
    google[A][0].recurrence = null;
    expect(await send([day(18)])).toEqual({ ...done(), ends: { other: { why: "single" } } });
  });

  it("whose series the account does not see is deleted by itself", async () => {
    google[A] = [{ ...event(18, { id: idOf(18) }), recurringEventId: "s", originalStartTime: time(18) }];
    for (const scope of ["this", "following"] as const) {
      const kept = google[A];
      expect(await send([day(18)], scope)).toEqual(done(day(18)));
      google[A] = kept.map((e) => ({ ...e, status: "confirmed" }));
    }
    expect(writes()).toEqual([`${A} DELETE ${idOf(18)}`, `${A} DELETE ${idOf(18)}`]);
  });
});

describe("this and following", () => {
  it("cuts the series before the day", async () => {
    google[A] = [series()];
    expect(await send([day(18)], "following")).toEqual(done(day(18)));
    expect(left()).toEqual(["01-04T09", "01-11T09"]);
    expect(writes()).toEqual([`${A} PATCH s`]);
  });

  const rule = (more: string) => `${MONDAYS};${more}`;
  const allDay = (more: Json = {}) => ({ start: { date: "2027-01-04", ...more }, end: { date: "2027-01-05", ...more } });
  /** a rule the app cannot follow: Google is asked where it ends */
  const third = rule("BYSETPOS=1;COUNT=2");
  const named = (n: number) => ({ id: idOf(n), recurringEventId: "s", originalStartTime: time(n) });
  it.each<[string, Json, number | string, string[], Record<string, unknown>?]>([
    ["ended by a count after the day", { recurrence: [rule("COUNT=10")] }, 25, [rule("UNTIL=20270125T085959Z")]],
    ["ended by a count, from a date added after it: no new days appear", { recurrence: [rule("COUNT=2"), "RDATE:20270125T090000Z"] }, 25, [rule("COUNT=2")]],
    ["all-day: by the day before", allDay(), "2027-01-18", [rule("UNTIL=20270117")]],
    ["all-day, counted, in a zone far west of the computer's: from its last day", { ...allDay({ timeZone: "Pacific/Pago_Pago" }), recurrence: [rule("COUNT=3")] }, "2027-01-18", [rule("UNTIL=20270117")],
      { "GET s_20270118": { id: "s_20270118", recurringEventId: "s", originalStartTime: { date: "2027-01-18" } } }],
    ["of a rule the app cannot follow", { recurrence: [third] }, 11, [rule("BYSETPOS=1;UNTIL=20270111T085959Z")], { [`GET ${idOf(11)}`]: named(11), "GET s/instances": { items: [named(4), { id: "broken" }, named(11)] } }],
    ["of such a rule with every day excluded: the added dates go, the rule stays", { recurrence: [third, "EXDATE:20270104T090000Z,20270111T090000Z", "RDATE:20270125T090000Z"] }, 25,
      [third, "EXDATE:20270104T090000Z,20270111T090000Z"], { [`GET ${idOf(25)}`]: named(25), "GET s/instances": { items: [] } }],
  ])("cuts a series %s", async (_, more, from, cut, instead = {}) => {
    google[A] = [series(more)];
    answers = instead;
    const chosen = typeof from === "number" ? day(from) : inCalendar(A, { id: `s_${from.replaceAll("-", "")}`, day: { series: "s", from: { day: from } } });
    expect(await send([chosen], "following")).toEqual(done(chosen));
    expect(googleRequest.mock.calls.filter(([, method]) => method === "PATCH").map(([, , , , body]) => body as Json)).toEqual([{ recurrence: cut }]);
  });

  it.each(["this", "following"] as const)("ended by a count before the day: it is not made longer, %s", async (scope) => {
    google[A] = [series({ recurrence: [rule("COUNT=2")] })];
    expect(await send([day(25)], scope)).toEqual({ ...done(), ends: {} });
    expect(writes()).toEqual([]);
  });

  it.each([["without its start", undefined], ["with a start that is no time", { dateTime: "2027-13-45T99:00:00Z" }]])("of a series Google gives %s is left alone, and does not wait for ever", async (_, start) => {
    answers = { "GET s": { ...series(), start }, [`GET ${idOf(18)}`]: named(18) };
    expect(await send([day(18)], "following")).toEqual({ ...done(), ends: { other: { why: "changed" } } });
    expect(writes()).toEqual([]);
  });

  it("from the first day deletes all of it", async () => {
    google[A] = [series()];
    await send([day(4)], "following");
    expect(google[A]).toEqual([]);
  });

  it("from the first day of a series with dates added on that day and later deletes all of it", async () => {
    google[A] = [series({ recurrence: [MONDAYS, "RDATE:20270104T090000Z", "RDATE:20270106T090000Z"] })];
    await send([day(4)], "following");
    expect(google[A]).toEqual([]);
  });

  it("of a series on another day of the week now is another one: its next day is told", async () => {
    google[A] = [series({ recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=TU"], start: time(5), end: time(5, 10) })];
    expect(await send([day(18)], "following")).toMatchObject({ ends: { other: { why: "moved", to: time(19) } } });
  });

  it("from the first day of a series with a date added before it: it cannot be cut there, and stays", async () => {
    google[A] = [series({ recurrence: [MONDAYS, "RDATE:20270102T090000Z"] })];
    expect(await send([day(4)], "following")).toEqual({ ...done(), ends: { other: { why: "changed" } } });
    expect(writes()).toEqual([]);
  });

  it("with the chosen day itself deleted in Google cuts the rest", async () => {
    google[A] = [series(), { id: idOf(18), status: "cancelled", recurringEventId: "s", originalStartTime: time(18), start: time(18), end: time(18, 10) }];
    await send([day(18)], "following");
    expect(left()).toEqual(["01-04T09", "01-11T09"]);
  });

  it("of a series at another time is another one", async () => {
    google[A] = [series({ start: time(4, 10), end: time(4, 11) })];
    expect(await send([day(18)], "following")).toMatchObject({ ends: { other: { why: "moved", to: time(18, 10) } } });
    expect(writes()).toEqual([]);
  });

  it("cut before the day already, which was deleted by itself before that: nothing is left", async () => {
    google[A] = [
      series({ recurrence: [`${MONDAYS};UNTIL=20270117T235959Z`] }),
      { id: idOf(18), status: "cancelled", recurringEventId: "s", originalStartTime: time(18), start: time(18), end: time(18, 10) },
    ];
    expect(await send([day(18)], "following")).toEqual({ ...done(), ends: {} });
  });

  it("cut before the day already, here or elsewhere: nothing is left, and nobody is told twice", async () => {
    google[A] = [series({ recurrence: [`${MONDAYS};UNTIL=20270117T235959Z`] })];
    expect(await send([day(18)], "following")).toEqual({ ...done(), ends: {} });
    expect(writes()).toEqual([]);
  });

  it("tells the app which days are gone", async () => {
    google[A] = [series()];
    const told: EventsChanged[] = [];
    const stop = onEventsChanged((change) => told.push(change));
    await send([day(18)], "following");
    stop();
    expect(told[0].goes).toMatchObject([{ calendarId: day(18).calendarId, series: "s", from: at(18) }]);
  });
});

describe("the app is told what the reading has found", () => {
  const toldOf = async (sending: () => Promise<unknown>): Promise<object[]> => {
    const told: EventsChanged[] = [];
    const stop = onEventsChanged((change) => told.push(change));
    await sending();
    stop();
    return told.map(({ goes, touched }) => ({ goes: goes.map(({ at: _, ...gone }) => gone), touched }));
  };
  const { calendarId } = single;
  const touched = [{ calendarIds: [calendarId] }];

  it("deleted elsewhere: the event is gone, or a waiting deletion that ends would bring it back on the screen", async () => {
    answers = { "GET e": { id: "e", status: "cancelled" }, "GET s": { id: "s", status: "cancelled" } };
    expect(await toldOf(() => send([single]))).toEqual([{ goes: [{ calendarId, id: "e" }], touched }]);
    expect(await toldOf(() => send([day(18)]))).toEqual([{ goes: [{ calendarId, id: idOf(18) }], touched }]);
    answers = {};
    const cancelled = { id: idOf(18), status: "cancelled", recurringEventId: "s", originalStartTime: time(18), start: time(18), end: time(18, 10) };
    google[A] = [series(), cancelled];
    expect(await toldOf(() => send([day(18)]))).toEqual([{ goes: [{ calendarId, id: idOf(18) }], touched }]);
    google[A] = [series({ recurrence: [`${MONDAYS};UNTIL=20270117T235959Z`] }), cancelled];
    expect(await toldOf(() => send([day(18)], "following"))).toEqual([{ goes: [{ calendarId, series: "s", from: at(18) }], touched }]);
    google[A] = [series({ recurrence: [`${MONDAYS};UNTIL=20270117T235959Z`] })];
    expect(await toldOf(() => send([day(18)], "following"))).toEqual([{ goes: [{ calendarId, series: "s", from: at(18) }], touched }]);
  });

  it("not found: only its calendar is read again, as another account may still have it there", async () => {
    expect(await toldOf(() => send([single]))).toEqual([{ goes: [], touched }]);
    expect(await toldOf(() => send([day(18)]))).toEqual([{ goes: [], touched }]);
  });

  it("another event stands there: its calendar is read again", async () => {
    google[A] = [event(11, { recurrence: [MONDAYS] })];
    expect(await toldOf(() => send([single]))).toEqual([{ goes: [], touched }]);
  });

  it("the same event stands there: only what the request has done is told", async () => {
    google[A] = [event(11)];
    expect(await toldOf(() => send([single]))).toEqual([{ goes: [{ calendarId, id: "e" }], touched: [{ calendarIds: [calendarId], id: "e" }] }]);
  });

  it("nothing could be read: nothing is told", async () => {
    answers["GET e"] = { kind: "network", message: "" };
    expect(await toldOf(() => send([single]))).toEqual([]);
  });
});

describe("a meeting of two accounts", () => {
  const [mine, copy] = [single, inCalendar(B, { organizes: false })];
  const both = [copy, mine];
  const meet = () => (google = { [A]: [event(11)], [B]: [event(11, { organizer: { email: A } })], sport: [] });

  it("goes from the organizer first, though the copies have one id", async () => {
    meet();
    expect(await send(both)).toEqual(done(mine, copy));
    expect(writes()).toEqual([`${A} DELETE e`, `${B} DELETE e`]);
  });

  it("the organizer has it no more: the copy is left alone, as the meeting may live in a calendar that is not shown", async () => {
    meet();
    google[A] = [];
    expect(await send(both)).toEqual({ ...done(), ends: {} });
    expect(google[B]).toHaveLength(1);
  });

  it("another one in either account ends it in both", async () => {
    for (const [changed, whole] of [[A, B], [B, A]]) {
      meet();
      google[changed][0].recurrence = [MONDAYS];
      expect(await send(both)).toMatchObject({ ends: { other: { why: "series" } }, done: [] });
      expect([google[changed], google[whole]].map((list) => list.length)).toEqual([1, 1]);
    }
  });

  it.each<[string, Partial<Parameters<typeof sendDeletion>[0]>, Record<string, unknown>]>([
    ["signed out", { isReached: (account) => account !== A }, {}],
    ["without an answer to the read", {}, { [`${A} GET e`]: { kind: "network", message: "" } }],
    ["without an answer to the deletion", {}, { [`${A} DELETE e`]: { kind: "network", message: "" } }],
  ])("the organizer's account %s: all of it waits", async (_, more, instead) => {
    meet();
    answers = instead;
    expect(await send(both, "this", more)).toEqual({ ...done(), waits: both });
    expect(google[B]).toHaveLength(1);
  });

  it("the other account signed out: it goes from the organizer, the copy waits", async () => {
    meet();
    expect(await send(both, "this", { isReached: (account) => account !== B })).toEqual({ ...done(mine), waits: [copy] });
  });

  it("refused by the organizer's calendar: the copy is left alone; refused by the copy's, it goes from the organizer", async () => {
    const forbidden = { kind: "google", status: 403, message: "403: Forbidden" };
    meet();
    answers = { [`${A} DELETE e`]: forbidden };
    expect(await send(both)).toEqual({ ...done(), refused: [{ address: mine, error: forbidden }] });
    expect(google[B]).toHaveLength(1);
    answers = { [`${B} DELETE e`]: forbidden };
    expect(await send(both)).toEqual({ ...done(mine), refused: [{ address: copy, error: forbidden }] });
  });

  it("deleted by Google along with the organizer's while the request was on its way: done", async () => {
    meet();
    answers = { [`${B} DELETE e`]: { kind: "google", status: 410, message: "410" } };
    expect(await send(both)).toEqual(done(mine, copy));
  });

  it("someone else's: each account by itself", async () => {
    meet();
    google[A] = [];
    const theirs = both.map((address) => ({ ...address, organizes: false }));
    expect(await send(theirs)).toEqual(done(...theirs));
    expect(google[B]).toEqual([]);
  });

  it("someone else's, no answer to the deletion of one: it alone waits, the other goes", async () => {
    meet();
    const [first, second] = both.map((address) => ({ ...address, organizes: false }));
    answers = { [`${B} DELETE e`]: { kind: "network", message: "" } };
    expect(await send([first, second])).toEqual({ ...done(second), waits: [first] });
  });

  it("two deletions of the same two events, named in another order, do not wait for each other", async () => {
    google = { [A]: [event(11, { id: "z" })], [B]: [event(11, { id: "a" })] };
    const [z, a] = [{ ...mine, id: "z" }, { ...copy, id: "a" }];
    let answer = () => {};
    void afterEarlierWrites("z", () => new Promise<void>((ok) => (answer = ok)));
    const sent = Promise.all([send([z, a]), send([a, z])]);
    answer();
    expect(await sent).toEqual([done(z, a), { ...done(), ends: {} }]);
  });

  it("waits for the earlier writes of all its events", async () => {
    google = { [A]: [event(11, { id: "z" })], [B]: [event(11, { id: "a", organizer: { email: A } })] };
    const order: string[] = [];
    let answer = () => {};
    const earlier = afterEarlierWrites("a", () => new Promise<void>((ok) => (answer = ok))).then(() => order.push("earlier"));
    const sent = send([{ ...mine, id: "z" }, { ...copy, id: "a" }]).then(() => order.push("deletion"));
    await new Promise((tick) => setTimeout(tick));
    expect(requests()).toEqual([]);
    answer();
    await Promise.all([earlier, sent]);
    expect(order).toEqual(["earlier", "deletion"]);
    expect(writes()).toEqual([`${A} DELETE z`, `${B} DELETE a`]);
  });
});

// Events without a network: what Google has taken since is in the answers saved before it
import { written } from "./changes.test-utils";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fromEvent } from "@/model/event-draft";
import { eventsChanged } from "@/model/events";
import { addDays, toDateKey, toTimeKey } from "@/shared/lib/date";
import { wallClock } from "@/shared/lib/tz";
import { amendSaved, cacheKey, clearCache, remember } from "./cache";
import { calendarRef } from "./ref";
import { deleteNow } from "./deletion-send.test-utils";
import { listEvents } from "./calendar";
import { moveEvent, patchEvent, saveEvent } from "./event-save";
import { respondToEvent } from "./attendance";
import { toCalendarEvent, type RawEvent } from "./google-events";
import { savedEvent } from "./saved-events";
import { mergeSharedMeetings } from "@/shared/lib/shared-meetings";
import type { CalendarEvent, Scope } from "./types";

const googleRequest = vi.hoisted(() => vi.fn());
vi.mock("./bridge", async (original) => ({ ...(await original<typeof import("./bridge")>()), googleRequest }));

const [MINE, TEAM, WORK] = [calendarRef("me@x", "mine"), calendarRef("me@x", "team@group"), calendarRef("work@x", "work")];
/** the calendar TEAM in the list of the other account */
const TEAM_AT_WORK = calendarRef("work@x", "team@group");
const day = (d: number) => new Date(2026, 10, d);
const weeks = [{ start: day(9), end: day(16) }, { start: day(16), end: day(23) }];
const month = { start: day(1), end: addDays(day(1), 35) };
const time = (d: number, h: number) => ({ dateTime: new Date(2026, 10, d, h).toISOString() });
const raw = (id: string, d: number, h: number, over: Partial<RawEvent> = {}): RawEvent => ({ id, summary: id, iCalUID: `${id}@g`, start: time(d, h), end: time(d, h + 1), ...over });
/** the clock of the zone at the hour here */
const offsetFree = (d: number, h: number, zone: string) => {
  const wall = wallClock(new Date(2026, 10, d, h), zone);
  return { dateTime: `${toDateKey(wall)}T${toTimeKey(wall)}` };
};
const occurrence = (d: number, over: Partial<RawEvent> = {}) =>
  raw(`s_${d}`, d, 9, { recurringEventId: "s", iCalUID: "s@g", originalStartTime: time(d, 9), ...over });
const master = (over: Partial<RawEvent> = {}) => raw("s", 10, 9, { recurrence: ["RRULE:FREQ=DAILY;COUNT=10"], ...over });

const offline = { kind: "network", message: "offline" };
type Google = Record<string, RawEvent[]>;

/** every period is read, then come the changes; after that there is no network */
const saved = async (google: Google) => {
  clearCache();
  const inPeriod = (e: RawEvent, q: Record<string, string>) => (e.start?.dateTime as string) < q.timeMax && (e.end?.dateTime as string) > q.timeMin;
  googleRequest.mockImplementation(async (account: string, _m: string, path: string, q: Record<string, string>) =>
    ({ items: (google[calendarRef(account, decodeURIComponent(path.split("/")[4]))] ?? []).filter((e) => !e.start || inPeriod(e, q)) }));
  const read = () => Promise.all([MINE, TEAM, WORK, TEAM_AT_WORK].map(async (c) => Promise.all([...weeks, month].map((range) => listEvents(c, range)))));
  const [[, , mine]] = await read();
  const event = (id: string) => mine.find((e) => e.id === id) as CalendarEvent;
  /** answers: by method, or by the event asked for */
  const change = async (run: () => Promise<unknown>, answers: Record<string, unknown>) => {
    const known = Object.values(google).flat();
    googleRequest.mockImplementation(async (_a: string, method: string, path: string) => {
      // a deletion asks what stands there now
      const asked = method === "GET" ? known.find(({ id }) => id === path.split("/").at(-1)) : undefined;
      const answer = asked ?? answers[method];
      if (answer && typeof answer === "object" && "kind" in answer) throw answer;
      return answer;
    });
    await run().catch(() => {});
    googleRequest.mockRejectedValue(offline);
  };
  const shown = async (calendar: string) => {
    const [first, second, all] = (await Promise.all([...weeks, month].map((range) => listEvents(calendar, range))))
      .map((events) => events.map((e) => `${e.id} ${e.start.getDate()}/${e.start.getHours()}`).sort());
    expect(all).toEqual([...first, ...second].sort());
    return all;
  };
  return { event, change, shown };
};
const draftOf = (e: CalendarEvent) => ({ ...fromEvent(e), id: e.id });
const remove = (e: CalendarEvent, scope: Scope, series?: string[]) => () => deleteNow(fromEvent(e, series), scope);

describe("without a network after a change", () => {
  beforeEach(() => void googleRequest.mockReset());

  it("a moved event is at its new time in every saved period, also in another week", async () => {
    const { event, change, shown } = await saved({ [MINE]: [raw("a", 10, 9), raw("b", 11, 9)] });
    await change(() => moveEvent(draftOf(event("a"))), { PATCH: raw("a", 18, 15) });
    expect(await shown(MINE)).toEqual(["a 18/15", "b 11/9"]);
    expect(await shown(TEAM)).toEqual([]);
  });

  it("a change made in another window is kept too, as that window tells of it", async () => {
    const { change, shown } = await saved({ [MINE]: [raw("a", 10, 9)], [TEAM]: [raw("b", 10, 9)] });
    await change(async () => eventsChanged(written({ calendarId: MINE, raw: raw("new", 12, 9) })), {});
    await change(async () => eventsChanged(written({ calendarId: TEAM, raw: raw("a", 11, 9), from: MINE })), {});
    expect(await shown(MINE)).toEqual(["new 12/9"]);
    expect(await shown(TEAM)).toEqual(["a 11/9", "b 10/9"]);
  });

  it("a new event is there, and one refused is not", async () => {
    const { event, change, shown } = await saved({ [MINE]: [raw("a", 10, 9)], [WORK]: [raw("new", 10, 9), raw("x", 10, 9)] });
    const { id: _, ...draft } = draftOf(event("a"));
    await change(() => saveEvent(draft), { POST: raw("new", 12, 9), GET: raw("new", 12, 9) });
    expect(await shown(MINE)).toEqual(["a 10/9", "new 12/9"]);
    expect(await shown(WORK)).toEqual(["new 10/9", "x 10/9"]);
    await change(() => moveEvent(draftOf(event("a"))), { PATCH: { kind: "google", status: 403, message: "" } });
    expect(await shown(MINE)).toEqual(["a 10/9", "new 12/9"]);
  });

  it("the reminders set last are there, also in the calendar of an account that keeps its own", async () => {
    const own = (minutes: number) => ({ useDefault: false, overrides: [{ method: "popup", minutes }] });
    const { event, change } = await saved({ [TEAM]: [raw("a", 10, 9, { reminders: { useDefault: true } })], [TEAM_AT_WORK]: [raw("a", 10, 9, { reminders: own(30) })], [MINE]: [raw("a", 10, 9)] });
    const inTeam = { ...draftOf(event("a")), calendarId: TEAM, originalCalendarId: TEAM };
    await change(() => patchEvent(inTeam, ["reminders"]), { PATCH: raw("a", 10, 9, { reminders: own(5) }) });
    const reminders = async (calendar: string) => (await listEvents(calendar, month)).map((e) => e.reminders);
    expect(await reminders(TEAM)).toEqual([[5]]);
    expect(await reminders(TEAM_AT_WORK)).toEqual([[30]]);
  });

  it("an event moved to another calendar is only in that one", async () => {
    const { event, change, shown } = await saved({ [MINE]: [raw("a", 10, 9)] });
    await change(() => saveEvent({ ...draftOf(event("a")), calendarId: TEAM, originalCalendarId: MINE }), { POST: raw("a", 10, 9), GET: raw("a", 10, 9) });
    expect(await shown(MINE)).toEqual([]);
    expect(await shown(TEAM)).toEqual(["a 10/9"]);
  });

  it("a change in a calendar that two accounts have is in both", async () => {
    const [a, b] = [raw("a", 10, 9), raw("b", 11, 9)];
    const inBoth = { [MINE]: [raw("mine", 10, 9)], [TEAM]: [a, b], [TEAM_AT_WORK]: [b, { ...a, reminders: { useDefault: false, overrides: [{ method: "popup", minutes: 5 }] } }] };
    const both = async (shown: (calendar: string) => Promise<string[]>) => {
      const [mine, work] = [await shown(TEAM), await shown(TEAM_AT_WORK)];
      expect(work).toEqual(mine);
      return work;
    };
    const draft = { ...draftOf(toCalendarEvent(TEAM, a) as CalendarEvent) };
    const run = async (change: () => Promise<unknown>, answers: Record<string, unknown>) => {
      const google = await saved(inBoth);
      await google.change(change, answers);
      return both(google.shown);
    };
    expect(await run(() => moveEvent(draft), { PATCH: raw("a", 18, 15, { reminders: { useDefault: true } }) })).toEqual(["a 18/15", "b 11/9"]);
    expect((await listEvents(TEAM_AT_WORK, weeks[1]))[0].reminders).toEqual([5]);
    expect(await run(() => saveEvent({ ...draft, id: undefined }), { POST: raw("new", 12, 9) })).toEqual(["a 10/9", "b 11/9", "new 12/9"]);
    expect(await run(() => deleteNow(draft, "this"), { DELETE: undefined })).toEqual(["b 11/9"]);
    expect(await run(() => saveEvent({ ...draft, calendarId: MINE, originalCalendarId: TEAM }), { POST: a, GET: a })).toEqual(["b 11/9"]);
  });

  it.each([["deleted", undefined], ["deleted before", { kind: "google", status: 410, message: "" }]])("an event %s does not come back, the copy it did not go from stays", async (_, answer) => {
    const { event, change, shown } = await saved({ [MINE]: [raw("a", 10, 9), raw("b", 11, 9)], [WORK]: [raw("a", 10, 9)] });
    await change(remove(event("a"), "this"), { DELETE: answer });
    expect(await shown(MINE)).toEqual(["b 11/9"]);
    expect(await shown(WORK)).toEqual(["a 10/9"]);
  });

  it.each([{ kind: "google", status: 403, message: "" }, offline])("an event whose deletion failed stays: %o", async (failure) => {
    const { event, change, shown } = await saved({ [MINE]: [raw("a", 10, 9)] });
    await change(remove(event("a"), "this"), { DELETE: failure });
    expect(await shown(MINE)).toEqual(["a 10/9"]);
  });

  it("the copy of a meeting in the other account goes along, the other days of its series stay", async () => {
    const copy = raw("copy", 10, 9, { iCalUID: "a@g" });
    const { event, change, shown } = await saved({ [MINE]: [raw("first", 9, 9), raw("a", 10, 9)], [WORK]: [{ id: "gone", status: "cancelled", iCalUID: "a@g" }, copy, raw("other day", 11, 9, { iCalUID: "a@g" }), raw("x", 10, 9)] });
    await change(() => moveEvent(draftOf(event("a"))), { PATCH: raw("a", 18, 15) });
    expect(await shown(WORK)).toEqual(["copy 18/15", "other day 11/9", "x 10/9"]);
  });

  it("another day of the series moved to the same time stays there, and so does a copy that does not name its day", async () => {
    const day = (id: string, planned?: number) => raw(id, 10, 9, { iCalUID: "a@g", recurringEventId: "s", ...(planned !== undefined ? { originalStartTime: raw("", planned, 9).start } : {}) });
    const { event, change, shown } = await saved({ [MINE]: [day("a", 10)], [WORK]: [day("copy", 10), day("other day", 12), day("unknown")] });
    await change(() => moveEvent(draftOf(event("a"))), { PATCH: { ...day("a", 10), ...raw("a", 18, 15) } });
    expect((await shown(WORK)).sort()).toEqual(["copy 18/15", "other day 10/9", "unknown 10/9"]);
  });

  it.each([
    ["the month was read first", [month, weeks[0]], [month, weeks[0]]],
    ["the week was read first", [weeks[0], month], [weeks[0], month]],
    ["the other account has only the newer one", [month, weeks[0]], [weeks[0]]],
  ])("the copy goes along from every time it is saved with, after a move in Google itself: %s", async (_, mine, work) => {
    clearCache();
    const copy = (h: number) => raw("copy", 10, h, { iCalUID: "a@g" });
    const read = (h: number, i: number) => {
      googleRequest.mockImplementation(async (account: string) => ({ items: [account === "me@x" ? raw("a", 10, h) : copy(h)] }));
      return Promise.all([listEvents(MINE, mine[i]), ...work.filter((range) => range === mine[i]).map((range) => listEvents(WORK, range))]);
    };
    await read(9, 0);
    const [[event]] = await read(11, 1);
    googleRequest.mockResolvedValue(raw("a", 10, 15));
    await moveEvent(draftOf(event));
    googleRequest.mockRejectedValue(offline);
    const shown = async (calendar: string, range: typeof month) => (await listEvents(calendar, range)).map((e) => `${e.id} ${e.start.getHours()}`);
    for (const range of mine) expect(await shown(MINE, range)).toEqual(["a 15"]);
    for (const range of work) expect(await shown(WORK, range)).toEqual(["copy 15"]);
  });

  it("events without a common id are no copies of each other", async () => {
    const { event, change, shown } = await saved({ [MINE]: [raw("a", 10, 9, { iCalUID: undefined })], [WORK]: [raw("x", 10, 9, { iCalUID: undefined })] });
    await change(() => moveEvent(draftOf(event("a"))), { PATCH: raw("a", 18, 15, { iCalUID: undefined }) });
    expect(await shown(WORK)).toEqual(["x 10/9"]);
  });

  it("this and following deleted: the days before stay, a series deleted whole is gone", async () => {
    const days = [10, 11, 12, 17].map((d) => occurrence(d));
    const other = occurrence(17, { id: "z_17", recurringEventId: "z" });
    const { event, change, shown } = await saved({ [MINE]: [...days, raw("b", 12, 9), other] });
    const { recurrence } = master();
    await change(remove(event("s_12"), "following", recurrence), { GET: master(), PATCH: master({ recurrence: ["RRULE:FREQ=DAILY;COUNT=2"] }) });
    expect(await shown(MINE)).toEqual(["b 12/9", "s_10 10/9", "s_11 11/9", "z_17 17/9"]);
    await change(remove(event("s_10"), "following", recurrence), { GET: master(), DELETE: undefined });
    expect(await shown(MINE)).toEqual(["b 12/9", "z_17 17/9"]);
  });

  it("a series whose rule was removed is one event, in the other account too; a changed rule leaves the days as they were", async () => {
    const days = [10, 11, 17].map((d) => occurrence(d));
    const { event, change, shown } = await saved({ [MINE]: days, [WORK]: days });
    const patch = () => patchEvent({ ...draftOf(event("s_10")), id: "s" }, ["startDate"]);
    await change(patch, { PATCH: master({ start: time(10, 12) }) });
    expect(await shown(MINE)).toEqual(["s_10 10/9", "s_11 11/9", "s_17 17/9"]);
    await change(patch, { PATCH: raw("s", 10, 14) });
    expect(await shown(MINE)).toEqual(["s 10/14"]);
    expect(await shown(WORK)).toEqual(["s_10 10/14"]);
    const [mine, work] = await Promise.all([MINE, WORK].map((calendar) => listEvents(calendar, month)));
    expect(mergeSharedMeetings([...mine, ...work], new Set()).map((e) => e.alsoIn?.length)).toEqual([1]);
  });

  it.each<[string, Partial<RawEvent>]>([
    ["by its planned time", { originalStartTime: time(10, 9) }],
    ["by the zone of the event when it has no offset", { originalStartTime: offsetFree(10, 9, "Pacific/Kiritimati"), start: { ...time(10, 9), timeZone: "Pacific/Kiritimati" } }],
  ])("the day of a copy is told %s", async (_, over) => {
    const day = (id: string, more: Partial<RawEvent>) => raw(id, 10, 9, { recurringEventId: "s", iCalUID: "s@g", ...more });
    const mine = day("s_10", { originalStartTime: time(10, 9) });
    const { event, change, shown } = await saved({ [MINE]: [mine], [WORK]: [day("copy", over)] });
    await change(() => moveEvent(draftOf(event("s_10"))), { PATCH: { ...mine, start: time(18, 15), end: time(18, 16) } });
    expect(await shown(WORK)).toEqual([`${over.id ?? "copy"} 18/15`]);
  });

  it("a cancelled event without a time in both accounts does not keep the copy from going along", async () => {
    const { event, change, shown } = await saved({ [MINE]: [raw("a", 10, 9)], [WORK]: [raw("copy", 10, 9, { iCalUID: "a@g" })] });
    const moved = event("a");
    amendSaved((key, body) => ({ ...(body as object), items: [{ id: key.startsWith("me@x|") ? "a" : "gone", status: "cancelled", iCalUID: "a@g" }, ...(body as { items: RawEvent[] }).items] }));
    await change(() => moveEvent(draftOf(moved)), { PATCH: raw("a", 18, 15) });
    expect([await shown(MINE), await shown(WORK)]).toEqual([["a 18/15"], ["copy 18/15"]]);
  });

  it("a series whose rule was removed leaves the other account also on the days that only it has saved", async () => {
    const { event, change, shown } = await saved({ [MINE]: [occurrence(10)], [WORK]: [occurrence(10), occurrence(17)] });
    await change(() => patchEvent({ ...draftOf(event("s_10")), id: "s" }, ["startDate"]), { PATCH: raw("s", 10, 14) });
    expect(await shown(WORK)).toEqual(["s_10 10/14"]);
  });

  it("the guests Google left out of its answer to a response stay", async () => {
    const guests = [{ email: "me@x", self: true, responseStatus: "needsAction" as const }, { email: "anna@y" }];
    const { event, change } = await saved({ [MINE]: [raw("a", 10, 9, { attendees: guests })] });
    const mine = { ...guests[0], responseStatus: "accepted" as const };
    await change(() => respondToEvent(event("a"), "accepted"), { PATCH: raw("a", 10, 9, { attendeesOmitted: true, attendees: [mine] }) });
    expect((await listEvents(MINE, month))[0].attendees).toEqual([mine, guests[1]]);
  });

  it("of an answer in pages a new or changed event is shown once", async () => {
    const { event, change } = await saved({ [MINE]: [raw("a", 10, 9)] });
    googleRequest.mockImplementation(async (_a: string, _m: string, _p: string, q: Record<string, string>) =>
      (q.pageToken ? { items: [raw("b", 11, 9)] } : { items: [raw("a", 10, 9)], nextPageToken: "2" }));
    const range = { start: day(9), end: day(14) };
    await listEvents(MINE, range);
    const { id: _, ...draft } = draftOf(event("a"));
    await change(() => saveEvent(draft), { POST: raw("new", 12, 9), GET: raw("new", 12, 9) });
    expect((await listEvents(MINE, range)).map((e) => e.id).sort()).toEqual(["a", "b", "new"]);
    await change(() => moveEvent({ ...draft, id: "b" }), { PATCH: raw("b", 13, 9) });
    expect((await listEvents(MINE, range)).map((e) => `${e.id} ${e.start.getDate()}`).sort()).toEqual(["a 10", "b 13", "new 12"]);
  });

  it("an event that a later page brings at its new time, after a change made between the pages, is there once", async () => {
    const { event, change } = await saved({ [MINE]: [raw("a", 10, 9)] });
    const range = { start: day(9), end: day(14) };
    let secondPage = (_: unknown) => {};
    googleRequest.mockImplementation((_a: string, _m: string, _p: string, q: Record<string, string>) =>
      (q.pageToken ? new Promise((done) => (secondPage = done)) : Promise.resolve({ items: [raw("a", 10, 9)], nextPageToken: "2" })));
    const reading = listEvents(MINE, range);
    await vi.waitFor(() => expect(googleRequest.mock.lastCall?.[3].pageToken).toBe("2"));
    await change(() => moveEvent(draftOf(event("a"))), { PATCH: raw("a", 13, 9) });
    googleRequest.mockResolvedValue({ items: [raw("a", 13, 9)] });
    secondPage({ items: [raw("b", 11, 9)], nextPageToken: "3" });
    const seen = (events: CalendarEvent[]) => events.map((e) => `${e.id} ${e.start.getDate()}`).sort();
    expect(seen(await reading)).toEqual(["a 13", "b 11"]);
    googleRequest.mockRejectedValue(offline);
    expect(seen(await listEvents(MINE, range))).toEqual(["a 13", "b 11"]);
  });

  it.each(["Pacific/Kiritimati", "Pacific/Pago_Pago"])("times without an offset are in the zone of the event or its calendar, for the period and for the copy: %s", async (zone) => {
    const time = (d: number, h: number) => offsetFree(d, h, zone);
    const { event, change, shown } = await saved({ [MINE]: [raw("a", 10, 9)], [WORK]: [raw("copy", 10, 9, { iCalUID: "a@g" })] });
    amendSaved((key, body) => (key.startsWith("work@x|") ? { ...(body as object), timeZone: zone, items: [{ id: "gone", status: "cancelled", iCalUID: "a@g" }, ...(body as { items: RawEvent[] }).items.map((e) => ({ ...e, start: time(10, 9), end: time(10, 10) }))] } : body));
    await change(() => moveEvent(draftOf(event("a"))), { PATCH: raw("a", 15, 12, { start: { ...time(15, 12), timeZone: zone }, end: { ...time(15, 13), timeZone: zone } }) });
    expect(await shown(MINE)).toEqual(["a 15/12"]);
    expect(await shown(WORK)).toEqual(["copy 15/12"]);
  });

  it.each([["Pacific/Kiritimati", 15, 23], ["Pacific/Pago_Pago", 16, 1]])("a new time without an offset and a zone is in the zone of its calendar, also in the copy in a calendar of another zone: %s", async (zone, d, h) => {
    const { event, change, shown } = await saved({ [MINE]: [raw("a", 10, 9)], [WORK]: [raw("copy", 10, 9, { iCalUID: "a@g" })] });
    amendSaved((key, body) => ({ ...(body as object), timeZone: key.includes("/mine/") ? zone : "Asia/Tokyo" }));
    await change(() => moveEvent(draftOf(event("a"))), { PATCH: raw("a", d, h, { start: offsetFree(d, h, zone), end: offsetFree(d, h + 1, zone) }) });
    expect(await shown(MINE)).toEqual([`a ${d}/${h}`]);
    expect(await shown(WORK)).toEqual([`copy ${d}/${h}`]);
    await change(async () => eventsChanged(written({ calendarId: TEAM, raw: raw("in an empty calendar", d, h, { start: offsetFree(d, h, "Asia/Tokyo"), end: offsetFree(d, h + 1, "Asia/Tokyo") }) })), {});
    expect(await shown(TEAM)).toEqual([`in an empty calendar ${d}/${h}`]);
    for (const calendar of [MINE, WORK]) {
      const [e] = (await Promise.all(weeks.map((range) => listEvents(calendar, range)))).flat();
      expect([e.end, e.timeZone]).toEqual([new Date(2026, 10, d, h + 1), zone]);
    }
  });

  it("a new end without an offset and a zone is in the zone of the start, also in the copy", async () => {
    const { event, change, shown } = await saved({ [MINE]: [raw("a", 10, 9)], [WORK]: [raw("copy", 10, 9, { iCalUID: "a@g" })] });
    amendSaved((key, body) => ({ ...(body as object), timeZone: key.includes("/mine/") ? "Pacific/Kiritimati" : "Asia/Tokyo" }));
    const zone = "Pacific/Pago_Pago";
    await change(() => moveEvent(draftOf(event("a"))), { PATCH: raw("a", 11, 9, { start: { ...offsetFree(11, 9, zone), timeZone: zone }, end: offsetFree(11, 10, zone) }) });
    expect([await shown(MINE), await shown(WORK)]).toEqual([["a 11/9"], ["copy 11/9"]]);
    for (const calendar of [MINE, WORK]) expect((await listEvents(calendar, weeks[0]))[0].end).toEqual(new Date(2026, 10, 11, 10));
  });

  it("a new time with an offset but no zone leaves the copy in the zone of its own calendar", async () => {
    const { event, change, shown } = await saved({ [MINE]: [raw("a", 10, 9)], [WORK]: [raw("copy", 10, 9, { iCalUID: "a@g" })] });
    amendSaved((key, body) => ({ ...(body as object), timeZone: key.includes("/mine/") ? "Europe/London" : "Asia/Tokyo" }));
    await change(() => moveEvent(draftOf(event("a"))), { PATCH: raw("a", 11, 9) });
    expect(await shown(WORK)).toEqual(["copy 11/9"]);
    expect((await listEvents(WORK, weeks[0]))[0].timeZone).toBe("Asia/Tokyo");
  });

  it("an event is gone once Google answers that it is cancelled, without a time, or moved to a calendar never read", async () => {
    const { change, shown } = await saved({ [MINE]: [raw("a", 10, 9), raw("b", 11, 9), raw("c", 12, 9)] });
    await change(async () => eventsChanged(written({ calendarId: MINE, raw: { id: "a", status: "cancelled" } })), {});
    expect(await shown(MINE)).toEqual(["b 11/9", "c 12/9"]);
    await change(async () => eventsChanged(written({ calendarId: calendarRef("me@x", "never read"), raw: raw("b", 11, 9), from: MINE })), {});
    expect(await shown(MINE)).toEqual(["c 12/9"]);
  });

  it("an answer on its way during the change, from before it, is saved with the change, and shown as it came", async () => {
    const { event, change, shown } = await saved({ [MINE]: [raw("a", 10, 9)] });
    let answer = (_: unknown) => {};
    googleRequest.mockImplementation(() => new Promise((done) => (answer = done)));
    const reading = listEvents(MINE, weeks[0]);
    await vi.waitFor(() => expect(googleRequest).toHaveBeenCalled());
    await change(() => moveEvent(draftOf(event("a"))), { PATCH: raw("a", 11, 15) });
    answer({ items: [raw("a", 10, 9)] });
    expect((await reading).map((e) => e.start.getDate())).toEqual([10]);
    expect(await shown(MINE)).toEqual(["a 11/15"]);
  });

  it.each([["with a newer state of the event is saved as it came", 3, "a 13"], ["with an older one takes the change, whatever else is newer in it", 1, "a 12"]] as const)(
    "an answer that comes after the change %s", async (_, version, expected) => {
    const at = (minutes: number) => ({ updated: new Date(2026, 10, 9, 8, minutes).toISOString() });
    const { event, change } = await saved({ [MINE]: [raw("a", 10, 9, at(1)), raw("b", 11, 9, at(9))] });
    let answer = (_: unknown) => {};
    googleRequest.mockImplementation(() => new Promise((done) => (answer = done)));
    const range = { start: day(9), end: day(14) };
    const reading = listEvents(MINE, range);
    const draft = draftOf(event("a"));
    await vi.waitFor(() => expect(googleRequest).toHaveBeenCalled());
    const read = answer;
    await change(() => moveEvent(draft), { PATCH: raw("a", 12, 9, at(2)) });
    read({ items: [raw("a", 13, 9, at(version)), raw("b", 11, 9, at(9))] });
    await reading;
    expect((await listEvents(MINE, range)).map((e) => `${e.id} ${e.start.getDate()}`).sort()).toEqual([expected, "b 11"]);
  });

  it("the newest of an event in all of them is found, in either account that has the calendar", async () => {
    clearCache();
    const at = (minutes: number) => ({ updated: new Date(2026, 10, 9, 8, minutes).toISOString() });
    const put = (account: string, id: string, items: RawEvent[]) =>
      remember(`${account}|${cacheKey(`/calendar/v3/calendars/${encodeURIComponent(id)}/events`, { timeMin: items[0].updated as string })}`, { items }, 1);
    expect(savedEvent(TEAM, "a")).toBeUndefined();
    put("me@x", "team@group", [raw("a", 10, 9, at(1)), raw("other", 10, 9, at(8))]);
    put("work@x", "team@group", [raw("a", 10, 9, at(3))]);
    put("me@x", "team@group", [raw("a", 10, 9, at(2))]);
    put("me@x", "mine", [raw("a", 10, 9, at(7))]);
    expect([TEAM, TEAM_AT_WORK].map((c) => savedEvent(c, "a")?.updated)).toEqual([at(3).updated, at(3).updated]);
  });

  it("the newest of an event in all of them has the reminders the account asked for has itself", async () => {
    clearCache();
    const popup = (minutes: number) => ({ reminders: { useDefault: false, overrides: [{ method: "popup", minutes }] } });
    const put = (account: string, minutes: number, list: Partial<RawEvent>) =>
      remember(`${account}|${cacheKey("/calendar/v3/calendars/team%40group/events", { timeMin: "x" })}`, { items: [raw("a", 10, 9, { updated: new Date(2026, 10, 9, 8, minutes).toISOString(), ...list })] }, 1);
    put("work@x", 3, popup(30));
    expect(savedEvent(TEAM, "a")).toMatchObject({ id: "a", reminders: undefined });
    put("me@x", 1, popup(5));
    expect([TEAM, TEAM_AT_WORK].map((c) => savedEvent(c, "a")?.reminders)).toEqual([popup(5).reminders, popup(30).reminders]);
  });

  it("other saved answers and their age stay as they were", async () => {
    const { event, change } = await saved({ [MINE]: [raw("a", 10, 9)] });
    const { recall } = await import("./cache");
    const query = { singleEvents: "true", orderBy: "startTime", timeMin: weeks[0].start.toISOString(), timeMax: weeks[0].end.toISOString(), maxResults: "2500" };
    const key = `me@x|${cacheKey("/calendar/v3/calendars/mine/events", query)}`;
    clearCache();
    remember(key, { items: [raw("a", 10, 9)], timeZone: "UTC" }, 7);
    remember("me@x|/calendar/v3/users/me/calendarList?a=1", { items: [{ id: "a" }] }, 7);
    remember("me@x|/calendar/v3/calendars/mine/events?empty=1", {}, 7);
    await change(remove(event("a"), "this"), { DELETE: undefined });
    expect(recall(key)).toEqual({ at: 7, body: { items: [], timeZone: "UTC" } });
    expect(recall("me@x|/calendar/v3/users/me/calendarList?a=1")).toEqual({ at: 7, body: { items: [{ id: "a" }] } });
    expect(recall("me@x|/calendar/v3/calendars/mine/events?empty=1")).toEqual({ at: 7, body: { items: [] } });
  });
});

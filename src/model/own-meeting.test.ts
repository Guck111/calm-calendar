// A meeting between two accounts of the person: a new time goes to the organizer's copy, whatever the order of the
// accounts. Google passes on to a guest what the organizer changes, and to no one what a guest changes
import { allSettled, fork } from "effector";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RawEvent } from "@/shared/api/google-events";
import { calendarRef } from "@/shared/api/ref";
import { loadEvents } from "@/shared/api/load";
import type { Calendar, CalendarEvent } from "@/shared/api/types";
import { addDays, addMinutes, localTimeZone } from "@/shared/lib/date";
import { deleteClicked, draftChanged, eventMoved, eventOpened, eventPatched, saveClicked, scopeChosen } from "./editor";
import { undoDismissed, undoTimerFx } from "./undo";

const googleRequest = vi.hoisted(() => vi.fn());
vi.mock("@/shared/api/bridge", async (original) => ({ ...(await original<typeof import("@/shared/api/bridge")>()), googleRequest }));

const [HOST, GUEST] = ["host@example.com", "guest@example.com"];
let google: Record<string, RawEvent[]>;
/** the changes sent: [account, method, path, emails, fields] */
const writes = () => googleRequest.mock.calls.filter(([, method]) => method !== "GET")
  .map(([account, method, path, query, body]) => [account, method, path, query?.sendUpdates, Object.keys((body as object | undefined) ?? {}).sort()]);
const EVENTS = "/calendar/v3/calendars/host%40example.com/events";
const changeOf = (id: string, ...fields: string[]) => [[HOST, "PATCH", `${EVENTS}/${id}`, "all", fields]];

beforeEach(() => {
  googleRequest.mockReset().mockImplementation(async (account: string, method: string, path: string, _query: unknown, body?: Partial<RawEvent>) => {
    const [, calendar, id] = /^\/calendar\/v3\/calendars\/([^/]+)\/events(?:\/([^/]+))?$/.exec(path) ?? [];
    if (decodeURIComponent(calendar ?? "") !== account) throw new Error(`no such calendar: ${account} ${path}`);
    if (!id && method === "GET") return { items: google[account].filter((e) => !e.recurrence) };
    const own = google[account].find((e) => e.id === id);
    if (!own) throw { kind: "google", status: 404, message: "404: Not Found" };
    if (method === "PATCH") {
      const { colorId: _, ...shared } = body ?? {};
      const change = (place: string, fields: Partial<RawEvent>) => (google[place] = google[place].map((e) => (e.id === id ? { ...e, ...fields } : e)));
      // a color is of the copy it was given to
      if (own.organizer?.self) for (const place of [HOST, GUEST]) change(place, shared);
      change(account, body ?? {});
    } else if (method === "DELETE") google[account] = google[account].filter((e) => e.id !== id);
    else if (method !== "GET") throw new Error(`unexpected ${method} ${path}`);
    return google[account].find((e) => e.id === id) ?? null;
  });
});

const meet = (over: Partial<RawEvent>): void => {
  const raw = { id: "m", iCalUID: "m@google.com", summary: "Planning", ...over } as RawEvent;
  const seenBy = (me: string): RawEvent => ({
    ...raw,
    organizer: { email: HOST, self: me === HOST },
    attendees: [HOST, GUEST].map((email) => ({ email, self: email === me, responseStatus: "accepted" })),
  });
  google = { [HOST]: [seenBy(HOST)], [GUEST]: [seenBy(GUEST)] };
};
const calendar = (account: string, over: Partial<Calendar> = {}) =>
  ({ id: calendarRef(account, account), googleId: account, primary: true, account, name: account, color: "#fff", accessRole: "owner", owned: true, ...over }) as Calendar;
const range = { start: new Date(2026, 10, 1), end: new Date(2026, 11, 1) };
const shown = async (calendars: Calendar[]) => (await loadEvents(calendars, range)).events;
const app = () => fork({ handlers: [[undoTimerFx, () => -1]] });

const timed = (day: number, hour = 10) => ({
  start: { dateTime: new Date(2026, 10, day, hour).toISOString(), timeZone: localTimeZone() },
  end: { dateTime: new Date(2026, 10, day, hour + 1).toISOString(), timeZone: localTimeZone() },
});
const allDay = (day: number) => ({ start: { date: `2026-11-${day}` }, end: { date: `2026-11-${day + 1}` } });
const MEETINGS = {
  "a single one": timed(11),
  "an all-day one": allDay(11),
  "a day of an all-day series": { ...allDay(11), recurringEventId: "s", originalStartTime: allDay(11).start },
  "a day of a series": { ...timed(11), recurringEventId: "s", originalStartTime: timed(11).start },
  "a day of a series moved before": { ...timed(11, 14), recurringEventId: "s", originalStartTime: timed(11).start },
};
type Change = (e: CalendarEvent, scope: ReturnType<typeof app>) => Promise<unknown>;
const HOW = ["dragged, or moved from Ctrl+K", "made longer by its edge", "given another time in the form"] as const;
/** the start and the end after it */
const NEW_TIMES = {
  "dragged, or moved from Ctrl+K": ({ start, end }: CalendarEvent) => [addDays(start, 1), addDays(end, 1)],
  "made longer by its edge": ({ start, end }: CalendarEvent) => [start, addMinutes(end, 30)],
  "given another time in the form": ({ start, end }: CalendarEvent) => [addDays(start, 1), addDays(end, 1)],
};
const CHANGES: Record<(typeof HOW)[number], Change> = {
  "dragged, or moved from Ctrl+K": (event, scope) =>
    allSettled(eventMoved, { scope, params: { event, start: addDays(event.start, 1), end: addDays(event.end, 1) } }),
  "made longer by its edge": (event, scope) =>
    allSettled(eventMoved, { scope, params: { event, start: event.start, end: addMinutes(event.end, 30) } }),
  "given another time in the form": async (event, scope) => {
    await allSettled(eventOpened, { scope, params: event });
    await allSettled(draftChanged, { scope, params: { startDate: "2026-11-12", endDate: "2026-11-12" } });
    await allSettled(saveClicked, { scope });
    if (event.recurring) await allSettled(scopeChosen, { scope, params: "this" });
  },
};
const ORDERS = [["above", [HOST, GUEST]], ["below", [GUEST, HOST]]] as const;

describe.each(ORDERS)("the organizer is %s the guest in the list of accounts", (_, accounts) => {
  const calendars = accounts.map((a) => calendar(a));

  describe.each(Object.keys(MEETINGS) as (keyof typeof MEETINGS)[])("%s", (kind) => {
    // an all-day event has no edge on screen
    it.each(HOW.filter((how) => !(kind.includes("all-day") && how.includes("edge"))))("%s: one meeting, at the new time for both", async (how) => {
      meet(MEETINGS[kind]);
      const [before, ...rest] = await shown(calendars);
      expect(rest).toEqual([]);
      await CHANGES[how](before, app());
      const after = await shown(calendars);
      expect(after).toHaveLength(1);
      const copies = await Promise.all(calendars.map(async (c) => (await shown([c]))[0]));
      expect(copies.map(({ start, end }) => [start, end])).toEqual([NEW_TIMES[how](before), NEW_TIMES[how](before)]);
      expect(writes()).toEqual(changeOf("m", "end", "start"));
    });
  });

  it("a series that ends after five times gets another time as a whole", async () => {
    const day = { ...timed(11), id: "s_1", recurringEventId: "s", originalStartTime: timed(11).start };
    meet(day);
    const days = google;
    meet({ ...timed(11), id: "s", recurrence: ["RRULE:FREQ=DAILY;COUNT=5"] });
    google = { [HOST]: [...days[HOST], ...google[HOST]], [GUEST]: [...days[GUEST], ...google[GUEST]] };
    const [event] = await shown(calendars);
    const scope = app();
    await allSettled(eventOpened, { scope, params: event });
    await allSettled(draftChanged, { scope, params: { startTime: "15:00", endTime: "16:00" } });
    await allSettled(saveClicked, { scope });
    await allSettled(scopeChosen, { scope, params: "following" });
    expect(writes()).toEqual(changeOf("s", "end", "recurrence", "start"));
    const startOf = (account: string) => google[account].find((e) => e.id === "s")?.start?.dateTime;
    expect(new Date(startOf(HOST) as string)).toEqual(new Date(2026, 10, 11, 15));
    expect(startOf(GUEST)).toBe(startOf(HOST));
  });

  it("the guest invited to one day of a series only: that day moves in both, the others stay", async () => {
    meet({ ...timed(11), recurringEventId: "s", originalStartTime: timed(11).start });
    const next = { ...timed(12), id: "n", iCalUID: "m@google.com", recurringEventId: "s", originalStartTime: timed(12).start, organizer: { email: HOST, self: true } } as RawEvent;
    google[HOST].push(next);
    const [event] = await shown(calendars);
    await allSettled(eventMoved, { scope: app(), params: { event, start: addMinutes(event.start, 60), end: addMinutes(event.end, 60) } });
    expect((await shown(calendars)).map((e) => [e.id, +e.start])).toEqual([["m", +addMinutes(event.start, 60)], ["n", Date.parse(String(next.start?.dateTime))]]);
  });

  it("a color from Ctrl+K goes to the same copy", async () => {
    meet(timed(11));
    const [event] = await shown(calendars);
    await allSettled(eventPatched, { scope: app(), params: { event, patch: { colorId: "5" } } });
    expect(writes()).toEqual(changeOf("m", "colorId"));
    expect([HOST, GUEST].map((place) => google[place][0].colorId)).toEqual(["5", undefined]);
  });

  it("deleted, it goes from both accounts", async () => {
    meet(timed(11));
    const [event] = await shown(calendars);
    const scope = app();
    await allSettled(eventOpened, { scope, params: event });
    await allSettled(deleteClicked, { scope });
    await allSettled(undoDismissed, { scope });
    expect(await shown(calendars)).toEqual([]);
  });
});

describe("the copy on screen is still the first one that can be edited", () => {
  const first = async (calendars: Calendar[]) => (await shown(calendars)).map((e) => e.account);

  it("when the calendar of the organizer can only be read", async () => {
    meet(timed(11));
    expect(await first([calendar(GUEST), calendar(HOST, { accessRole: "reader" })])).toEqual([GUEST]);
  });

  it("when the organizer is a colleague whose calendar one of the accounts may edit", async () => {
    meet(timed(11));
    expect(await first([calendar(GUEST), calendar(HOST, { owned: undefined, accessRole: "writer" })])).toEqual([GUEST]);
  });

  it("when someone else organizes the meeting", async () => {
    meet(timed(11));
    google[HOST][0].organizer = { email: "boss@example.com" };
    expect(await first([calendar(GUEST), calendar(HOST)])).toEqual([GUEST]);
  });
});

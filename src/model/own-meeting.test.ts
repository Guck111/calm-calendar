// A meeting between two accounts of the person: a new time goes to the organizer's copy, whatever the order of the
// accounts. Google passes on to a guest what the organizer changes, and to no one what a guest changes
import { allSettled, fork } from "effector";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RawEvent } from "@/shared/api/google-events";
import { isDeclined, respondToEvent } from "@/shared/api/attendance";
import { calendarRef } from "@/shared/api/ref";
import { loadEvents } from "@/shared/api/load";
import type { Calendar, CalendarEvent } from "@/shared/api/types";
import { withWritten } from "@/shared/api/written";
import { addDays, addMinutes, localTimeZone } from "@/shared/lib/date";
import { $status } from "./auth";
import { deleteClicked, deleteRequested, draftChanged, eventMoved, eventOpened, eventPatched, saveClicked, scopeChosen } from "./editor";
import { fromEvent } from "./event-draft";
import { buildReminders, remindedOnce } from "./reminders";
import "./deletions-send";
import { undoDismissed, undoTimerFx } from "./undo-bar";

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
    // the accounts are invited to days of a series they do not see
    if (!own && id === "s" && method === "GET") return { id, status: "cancelled" };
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
const app = () => fork({
  values: [[$status, { clientSource: "file" as const, accounts: [HOST, GUEST].map((email) => ({ email, signedIn: true, features: [] })) }]],
  handlers: [[undoTimerFx, () => -1]],
});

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

describe.each([
  ["each account has only one of them", timed(11).start],
  ["the copy of the guest does not say which day it is", undefined],
])("two days of a series at one time are not taken for one meeting: %s", (_, planned) => {
  const calendars = [HOST, GUEST].map((a) => calendar(a, { defaultReminders: [10] }));
  beforeEach(() => {
    meet({ ...timed(11), id: "s_10", recurringEventId: "s", originalStartTime: timed(10).start });
    google[GUEST] = google[GUEST].map((e) => ({ ...e, id: "s_11", originalStartTime: planned }));
  });

  it("both are shown, and neither names the other account", async () => {
    expect((await shown(calendars)).map((e) => [e.id, e.alsoIn])).toEqual([["s_10", undefined], ["s_11", undefined]]);
  });

  it.each([["s_10", HOST, "s_11"], ["s_11", GUEST, "s_10"]])("%s deleted, the other day stays", async (id, account, left) => {
    const event = (await shown(calendars)).find((e) => e.id === id) as CalendarEvent;
    const scope = app();
    await allSettled(eventOpened, { scope, params: event });
    await allSettled(deleteClicked, { scope });
    await allSettled(scopeChosen, { scope, params: "this" });
    await allSettled(undoDismissed, { scope });
    expect(writes().map(([from, method, path]) => [from, method, String(path).split("/").at(-1)])).toEqual([[account, "DELETE", id]]);
    expect((await shown(calendars)).map((e) => e.id)).toEqual([left]);
  });

  it("the guest's 'No' is of its own day only", async () => {
    const guests = (await shown(calendars)).find((e) => e.id === "s_11") as CalendarEvent;
    await respondToEvent(guests, "declined");
    expect(writes().map(([from, , path]) => [from, String(path).split("/").at(-1)])).toEqual([[GUEST, "s_11"]]);
    google[GUEST] = google[GUEST].map((e) => ({ ...e, attendees: [{ email: GUEST, self: true, responseStatus: "declined" }] }));
    expect((await shown(calendars)).map((e) => [e.id, isDeclined(e)])).toEqual([["s_10", false], ["s_11", true]]);
  });

  it("moved, it leaves the other day where it is", async () => {
    const [event] = await shown(calendars);
    const known = Object.fromEntries(await Promise.all(calendars.map(async (c) => [c.id, await shown([c])] as const)));
    const raw = { ...google[HOST][0], ...timed(12) };
    const after = withWritten(known, { calendarId: event.calendarId, raw });
    expect(Object.values(after).flat().map((e) => [e.id, e.start])).toEqual([["s_10", addDays(event.start, 1)], ["s_11", event.start]]);
  });

  it("each has its reminder", async () => {
    const events = await shown(calendars);
    const reminders = buildReminders(remindedOnce(events, calendars), calendars, addMinutes(events[0].start, -60));
    expect(new Set(reminders.map((r) => r.key)).size).toBe(2);
    expect(reminders.map((r) => r.accounts)).toEqual([[HOST], [GUEST]]);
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

  describe("when the account of the organizer has another copy of the meeting: that one would stay on screen beside it", () => {
    const [TEAM, KATE] = ["team@group.calendar.google.com", "kate@example.com"];
    const both = (other: string, over: Partial<Calendar>) => [calendar(GUEST), calendar(HOST), { ...calendar(HOST, over), id: calendarRef(HOST, other), googleId: other, primary: false }];
    const copyIn = (place: string) => {
      const answer = googleRequest.getMockImplementation() as (...asked: unknown[]) => Promise<unknown>;
      const items = [{ ...google[HOST][0], organizer: { email: place === TEAM ? TEAM : HOST, self: place === TEAM } }];
      googleRequest.mockImplementation(async (account: string, method: string, path: string, ...rest: unknown[]) => {
        if (!path.includes(encodeURIComponent(place))) return answer(account, method, path, ...rest);
        if (path.endsWith("/events")) return { items };
        return method === "GET" ? items[0] : {};
      });
    };

    it("its own team calendar, which organizes it", async () => {
      meet(timed(11));
      google[HOST][0].organizer = google[GUEST][0].organizer = { email: TEAM };
      copyIn(TEAM);
      const events = await shown(both(TEAM, {}));
      expect(events.map((e) => [e.account, e.alsoIn?.length])).toEqual([[GUEST, 2]]);
      const scope = app();
      await allSettled(deleteRequested, { scope, params: { draft: { ...fromEvent(events[0]), id: "m" }, scope: "this", event: events[0] } });
      await allSettled(undoDismissed, { scope });
      expect(writes().map(([account, method, path]) => [account, method, decodeURIComponent(String(path)).split("/")[4]]).sort()).toEqual([[GUEST, "DELETE", GUEST], [HOST, "DELETE", HOST], [HOST, "DELETE", TEAM]]);
    });

    it("the calendar of a colleague it can see", async () => {
      meet(timed(11));
      copyIn(KATE);
      expect((await shown(both(KATE, { owned: undefined, accessRole: "reader" }))).map((e) => [e.account, e.alsoIn?.length])).toEqual([[GUEST, 2]]);
    });
  });

  it("when someone else organizes the meeting", async () => {
    meet(timed(11));
    google[HOST][0].organizer = { email: "boss@example.com" };
    expect(await first([calendar(GUEST), calendar(HOST)])).toEqual([GUEST]);
  });
});

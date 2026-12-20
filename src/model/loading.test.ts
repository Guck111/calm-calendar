// Loading calendars and events: the real request handlers over a fake API, and how the stores react
import { allSettled, createWatch, fork, type Scope } from "effector";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as api from "../shared/api/calendar";
import { forgetFeeds } from "../shared/api/feeds";
import type { Task } from "../shared/api/tasks";
import type { AuthStatus, Calendar, CalendarEvent, EventDraft } from "../shared/api/types";
import { t } from "../shared/i18n";
import { logError } from "../shared/lib/log";
import { $authError, fetchStatusFx, sessionLost, signInFx, signOutClicked, signOutFx } from "./auth";
import {
  $calendarById,
  $calendarsRequestId,
  $calendars,
  $failedAccounts,
  $visibleCalendars,
  $writableCalendars,
  calendarToggled,
  fetchCalendarsFx,
} from "./calendars";
import { $cachedCalendarsAt, $cachedEventsAt } from "./connection";
import { $holidayRegion } from "./display";
import {
  $conflicts,
  $events,
  $eventsRequestId,
  $actionError,
  $loadError,
  $loading,
  actionErrorClosed,
  actionFailed,
  actionStarted,
  eventShifted,
  eventsHidden,
  eventsRestored,
  fetchEventsFx,
  hidingEnded,
  refreshRequested,
  reloadRequested,
  type Hidden,
} from "./events";
import { deleteRequested } from "./editor";
import { $query, $results, queryChanged, searchFx } from "./search";
import { retryFx } from "./sync";
import { $taskDrag, taskDragStarted } from "./task-drag";
import { $undo, persistDeleteFx, undoTimerFx } from "./undo";
import { viewChanged } from "./view";

vi.mock("../shared/api/calendar", async (original) => ({
  ...(await original<typeof import("../shared/api/calendar")>()),
  listEvents: vi.fn(),
  listAllCalendars: vi.fn(),
}));
vi.mock("../shared/api/feeds", async (original) => ({
  ...(await original<typeof import("../shared/api/feeds")>()),
  forgetFeeds: vi.fn(),
}));
vi.mock("../shared/lib/log", async (original) => ({
  ...(await original<typeof import("../shared/lib/log")>()),
  logError: vi.fn(),
}));

const listEvents = vi.mocked(api.listEvents);
const listAllCalendars = vi.mocked(api.listAllCalendars);
afterEach(() => vi.clearAllMocks());

const range = { start: new Date(2026, 10, 9), end: new Date(2026, 10, 16) };
const cal = (id: string, account: string, over: Partial<Calendar> = {}): Calendar => ({
  id, googleId: id, account, name: id, color: "#000", textColor: "#fff", accessRole: "owner", primary: false,
  selected: true, defaultReminders: [], ...over,
});
const ev = (key: string, calendarId: string, account: string, h = 9, over: Partial<CalendarEvent> = {}): CalendarEvent => ({
  key, id: key, calendarId, account, title: key, start: new Date(2026, 10, 10, h), end: new Date(2026, 10, 10, h + 1),
  allDay: false, recurring: false, ...over,
});
/** retries after a failure would load again and again: in these tests a failure stays a failure */
const noRetry: [typeof retryFx, () => Promise<never>] = [retryFx, async () => { throw new Error("no retries in tests"); }];
const signedOut: [typeof fetchStatusFx, () => AuthStatus] = [fetchStatusFx, () => ({ clientSource: "file", accounts: [] })];
const signedIn: AuthStatus = { clientSource: "file", accounts: [{ email: "me@x", signedIn: true, features: [] }] };
const watch = (scope: Scope, unit: Parameters<typeof createWatch>[0]["unit"]) => {
  const fn = vi.fn();
  createWatch({ unit, fn, scope });
  return fn;
};

describe("loading events from several calendars", () => {
  const personal = cal("personal", "me@x");
  const work = cal("work", "work@x");
  const lunch = ev("lunch", "personal", "me@x");

  it("a calendar that failed is named, the rest are shown, an expired sign-in is noticed", async () => {
    listEvents.mockImplementation(async (id) => {
      if (id === "personal") return [lunch];
      throw { kind: "not_signed_in", message: "expired" };
    });
    const { value } = await allSettled(fetchEventsFx, { scope: fork({ handlers: [noRetry, signedOut] }), params: { calendars: [personal, work], range, id: 7 } });
    expect(value).toEqual({ events: [lunch], failed: ["work"], lost: true, id: 7 });
  });

  it("another kind of failure is not an expired sign-in", async () => {
    listEvents.mockImplementation(async (id) => {
      if (id === "personal") return [];
      throw { kind: "network", message: "offline" };
    });
    const { value } = await allSettled(fetchEventsFx, { scope: fork({ handlers: [noRetry] }), params: { calendars: [personal, work], range, id: 1 } });
    expect(value).toMatchObject({ failed: ["work"], lost: false });
  });

  it("when every calendar failed, the first error is the failure", async () => {
    listEvents.mockRejectedValueOnce(new Error("first")).mockRejectedValueOnce(new Error("second"));
    const result = await allSettled(fetchEventsFx, { scope: fork({ handlers: [noRetry] }), params: { calendars: [personal, work], range, id: 1 } });
    expect(result).toEqual({ status: "fail", value: { kind: "other", message: "first" } });
  });

  it("no calendars is an empty week, not a failure", async () => {
    const result = await allSettled(fetchEventsFx, { scope: fork({ handlers: [noRetry] }), params: { calendars: [], range, id: 1 } });
    expect(result).toEqual({ status: "done", value: { events: [], failed: [], lost: false, id: 1 } });
  });

  it("of a meeting in two accounts the copy in an owned or writable calendar is kept", async () => {
    for (const role of ["owner", "writer"] as const) {
      const shared = cal("shared", "me@x", { accessRole: "reader" });
      const own = cal("own", "work@x", { accessRole: role });
      listEvents.mockImplementation(async (id) => [ev(`copy-${id}`, id, id === "own" ? "work@x" : "me@x", 9, { iCalUID: "x" })]);
      const { value } = await allSettled(fetchEventsFx, { scope: fork({ handlers: [noRetry] }), params: { calendars: [shared, own], range, id: 1 } });
      expect((value as { events: CalendarEvent[] }).events.map((e) => e.key)).toEqual(["copy-own"]);
    }
  });
});

describe("a meeting declined in one account and accepted in another", () => {
  it("is declined while the calendar of the other account is hidden", async () => {
    const calendars = [cal("personal", "me@x", { owned: true }), cal("work", "work@x", { owned: true })];
    listEvents.mockImplementation(async (id) => [
      ev(id, id, id === "work" ? "work@x" : "me@x", 9, {
        iCalUID: "meeting",
        organizerSelf: false,
        attendees: [{ email: "me", self: true, responseStatus: id === "work" ? "accepted" : "declined" }],
      }),
    ]);
    const scope = fork({
      handlers: [noRetry, [fetchStatusFx, async () => signedIn], [fetchCalendarsFx, async () => ({ calendars, failed: [], lost: [] })]],
    });
    await allSettled(fetchStatusFx, { scope });
    const declined = () => scope.getState($events).map((e) => [e.key, api.isDeclined(e)]);
    expect(declined()).toEqual([["personal", false]]);
    await allSettled(calendarToggled, { scope, params: "work" });
    expect(declined()).toEqual([["personal", true]]);
  });
});

describe("what the events store shows", () => {
  const load = (scope: Scope, id = 1) =>
    allSettled(fetchEventsFx, { scope, params: { calendars: [], range, id } });
  const scopeWith = (events: CalendarEvent[]) =>
    fork({ handlers: [noRetry, signedOut, [fetchEventsFx, ({ id }: { id: number }) => ({ events, failed: [], lost: false, id })], [signOutFx, async () => undefined]] });
  const a = ev("a", "c", "me@x");
  const copy = ev("a-copy", "d", "me@x", 9, { id: "a" });
  const hidden: Hidden = { key: "del", calendarId: "c", id: "a" };

  it("an event deleted on screen stays hidden in a new load until restored, only in its own calendar", async () => {
    const scope = scopeWith([a, copy]);
    await allSettled(eventsHidden, { scope, params: hidden });
    await load(scope);
    expect(scope.getState($events).map((e) => e.key)).toEqual(["a-copy"]);
    await allSettled(eventsRestored, { scope, params: { hidden, events: [a] } });
    await load(scope);
    expect(scope.getState($events).map((e) => e.key)).toEqual(["a", "a-copy"]);
  });

  it("restoring one deletion keeps the other hidden", async () => {
    const b = ev("b", "c", "me@x", 11);
    const other: Hidden = { key: "del-b", calendarId: "c", id: "b" };
    const scope = scopeWith([a, b]);
    await allSettled(eventsHidden, { scope, params: hidden });
    await allSettled(eventsHidden, { scope, params: other });
    await allSettled(eventsRestored, { scope, params: { hidden, events: [a] } });
    await load(scope);
    expect(scope.getState($events).map((e) => e.key)).toEqual(["a"]);
  });

  it("when the deletion reached Google, the list is taken as is", async () => {
    const scope = scopeWith([a]);
    await allSettled(eventsHidden, { scope, params: hidden });
    await allSettled(hidingEnded, { scope, params: "other" });
    await load(scope);
    expect(scope.getState($events)).toEqual([]);
    await allSettled(hidingEnded, { scope, params: "del" });
    await load(scope);
    expect(scope.getState($events)).toEqual([a]);
  });

  it("a moved event changes only itself, overlaps between accounts are found", async () => {
    const work = ev("w", "work", "work@x", 9);
    const scope = scopeWith([a, work]);
    await load(scope);
    expect(scope.getState($conflicts).get("a")?.map((e) => e.key)).toEqual(["w"]);
    const start = new Date(2026, 10, 10, 14);
    const end = new Date(2026, 10, 10, 15);
    await allSettled(eventShifted, { scope, params: { key: "a", start, end } });
    expect(scope.getState($events).map((e) => [e.key, e.start.getHours()])).toEqual([["a", 14], ["w", 9]]);
  });

  it("sign-out makes any answer on the way stale", async () => {
    const scope = scopeWith([]);
    await load(scope, 5);
    await allSettled(signOutFx, { scope, params: undefined });
    expect(scope.getState($eventsRequestId)).toBe(6);
  });

  it("is loading while events are on the way", async () => {
    let finish!: () => void;
    const scope = fork({ handlers: [noRetry, [fetchEventsFx, () => new Promise((ok) => (finish = () => ok({ events: [], failed: [], lost: false, id: 1 })))]] });
    const request = allSettled(fetchEventsFx, { scope, params: { calendars: [], range, id: 1 } });
    await Promise.resolve();
    expect(scope.getState($loading)).toBe(true);
    finish();
    await request;
    expect(scope.getState($loading)).toBe(false);
  });
});

describe("load errors", () => {
  it("names the calendars that failed, then the request error, then a calendar list error", async () => {
    const scope = fork({
      handlers: [noRetry, 
        [fetchEventsFx, ({ id }: { id: number }) =>
          id === 1 ? { events: [], failed: ["Work", "Home"], lost: false, id } : Promise.reject({ kind: "network", message: "Offline" })],
        [fetchCalendarsFx, () => Promise.reject({ kind: "timeout", message: "Too slow" })],
      ],
    });
    await allSettled(fetchEventsFx, { scope, params: { calendars: [], range, id: 1 } });
    expect(scope.getState($loadError)).toBe(t.errors.calendarsFailed("Work, Home"));
    await allSettled(fetchEventsFx, { scope, params: { calendars: [], range, id: 2 } });
    expect(scope.getState($loadError)).toBe("Offline");
    await allSettled(fetchCalendarsFx, { scope, params: { accounts: ["me@x"], id: 1 } });
    expect(scope.getState($loadError)).toBe("Too slow");
  });

  it("names the accounts whose calendars didn't load", async () => {
    const scope = fork({ handlers: [noRetry, [fetchCalendarsFx, async () => ({ calendars: [], failed: ["a@x", "b@x"], lost: [] })]] });
    await allSettled(fetchCalendarsFx, { scope, params: { accounts: ["a@x", "b@x"], id: 1 } });
    expect(scope.getState($failedAccounts)).toEqual(["a@x", "b@x"]);
    expect(scope.getState($loadError)).toBe(t.errors.accountsFailed("a@x, b@x"));
  });

  it("an expired or missing sign-in ends the session, other failures don't; UI failures are logged", async () => {
    for (const [kind, lost] of [["not_signed_in", 1], ["not_configured", 1], ["network", 0], ["other", 0]] as const) {
      const scope = fork({ handlers: [noRetry, signedOut, [fetchEventsFx, () => Promise.reject({ kind, message: kind })]] });
      const session = watch(scope, sessionLost);
      await allSettled(fetchEventsFx, { scope, params: { calendars: [], range, id: 1 } });
      expect(session).toHaveBeenCalledTimes(lost);
    }
    expect(vi.mocked(logError)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(logError)).toHaveBeenCalledWith("loading events failed", { kind: "other", message: "other" });
  });

  it("a failed calendar list of the 'other' kind is logged, and calendars or events with an expired account end the session", async () => {
    const scope = fork({
      handlers: [noRetry, 
        [fetchCalendarsFx, ({ id }: { id: number }) =>
          id === 1 ? Promise.reject({ kind: "other", message: "bug" }) : { calendars: [], failed: [], lost: ["me@x"] }],
        [fetchEventsFx, ({ id }: { id: number }) => ({ events: [], failed: [], lost: true, id })],
        // the session check after a lost sign-in finds nobody signed in, so nothing loads again
        [fetchStatusFx, async () => ({ clientSource: "file" as const, accounts: [] })],
      ],
    });
    const session = watch(scope, sessionLost);
    await allSettled(fetchCalendarsFx, { scope, params: { accounts: ["me@x"], id: 1 } });
    expect(vi.mocked(logError)).toHaveBeenCalledWith("loading calendars failed", { kind: "other", message: "bug" });
    await allSettled(fetchCalendarsFx, { scope, params: { accounts: ["me@x"], id: 2 } });
    await allSettled(fetchEventsFx, { scope, params: { calendars: [], range, id: 1 } });
    expect(session).toHaveBeenCalledTimes(2);
  });
});

describe("an action error in the bar", () => {
  const personal = cal("personal", "me@x");
  const signedInScope = async (eventsFx = async ({ id }: { id: number }) => ({ events: [], failed: [], lost: false, id })) => {
    const scope = fork({
      handlers: [
        noRetry,
        [fetchStatusFx, async () => signedIn],
        [fetchCalendarsFx, async () => ({ calendars: [personal], failed: [], lost: [] })],
        [fetchEventsFx, eventsFx],
        [signOutFx, async () => undefined],
      ],
    });
    await allSettled(fetchStatusFx, { scope });
    await allSettled(actionFailed, { scope, params: "Couldn't delete the event" });
    return scope;
  };

  it("stays through the reloads and refreshes after it, ahead of their errors, and is not a load error", async () => {
    const scope = await signedInScope(async ({ id }: { id: number }) =>
      id === 3 ? Promise.reject({ kind: "network", message: "Offline" }) : { events: [], failed: [], lost: false, id },
    );
    await allSettled(reloadRequested, { scope });
    expect(scope.getState($actionError)).toBe("Couldn't delete the event");
    expect(scope.getState($loadError)).toBeNull();
    await allSettled(reloadRequested, { scope });
    expect(scope.getState($loadError)).toBe("Offline");
    await allSettled(refreshRequested, { scope });
    expect(scope.getState($actionError)).toBe("Couldn't delete the event");
  });

  it("goes when another action starts", async () => {
    const scope = await signedInScope();
    await allSettled(actionStarted, { scope });
    expect(scope.getState($actionError)).toBeNull();
  });

  it("keeps every failure of one action, each once, and only the failures of the next one after it starts", async () => {
    const scope = await signedInScope();
    await allSettled(actionFailed, { scope, params: "Couldn't share the file" });
    await allSettled(actionFailed, { scope, params: "Couldn't share the file" });
    expect(scope.getState($actionError)).toBe("Couldn't delete the event · Couldn't share the file");
    await allSettled(actionStarted, { scope });
    await allSettled(actionFailed, { scope, params: "Couldn't move the event" });
    expect(scope.getState($actionError)).toBe("Couldn't move the event");
  });

  it("shows a failure whose own text has the separator once when it comes again", async () => {
    const scope = await signedInScope();
    await allSettled(actionFailed, { scope, params: "Couldn't save: Google · 403" });
    await allSettled(actionFailed, { scope, params: "Couldn't save: Google · 403" });
    expect(scope.getState($actionError)).toBe("Couldn't delete the event · Couldn't save: Google · 403");
  });

  it("goes when it is closed", async () => {
    const scope = await signedInScope();
    await allSettled(actionErrorClosed, { scope });
    expect(scope.getState($actionError)).toBeNull();
  });

  it("goes when the period changes", async () => {
    const scope = await signedInScope();
    await allSettled(viewChanged, { scope, params: "day" });
    expect(scope.getState($actionError)).toBeNull();
  });

  it("goes on signing out", async () => {
    const scope = await signedInScope();
    await allSettled(signOutFx, { scope, params: "me@x" });
    expect(scope.getState($actionError)).toBeNull();
  });
});

describe("what starts a load", () => {
  const personal = cal("personal", "me@x");

  it("signing in loads calendars, then events; paging, reload and refresh load again", async () => {
    const calendarsFx = vi.fn(async () => ({ calendars: [personal], failed: [], lost: [] }));
    const eventsFx = vi.fn(async ({ id }: { id: number; calendars: Calendar[] }) => ({ events: [], failed: [], lost: false, id }));
    const scope = fork({ handlers: [noRetry, [fetchStatusFx, async () => signedIn], [fetchCalendarsFx, calendarsFx], [fetchEventsFx, eventsFx]] });
    await allSettled(fetchStatusFx, { scope });
    expect(calendarsFx).toHaveBeenCalledWith({ accounts: ["me@x"], id: 1 });
    expect(eventsFx.mock.calls.map(([p]) => [p.calendars.map((c) => c.id), p.id])).toEqual([[["personal"], 1]]);
    await allSettled(viewChanged, { scope, params: "day" });
    await allSettled(reloadRequested, { scope });
    expect(eventsFx.mock.calls.map(([p]) => p.id)).toEqual([1, 2, 3]);
    await allSettled(refreshRequested, { scope });
    expect(calendarsFx).toHaveBeenLastCalledWith({ accounts: ["me@x"], id: 2 });
    expect(vi.mocked(forgetFeeds)).toHaveBeenCalledTimes(1);
  });

  it("Google refusing even a fresh token while the account stays signed in doesn't reload calendars in a loop", async () => {
    let attempts = 0;
    const scope = fork({
      handlers: [noRetry,
        [fetchStatusFx, async () => ({ clientSource: "file" as const, accounts: [{ email: "me@x", signedIn: true, features: [] }] })],
        [fetchCalendarsFx, async () => ({ calendars: [], failed: [], lost: ++attempts < 5 ? ["me@x"] : [] })],
        [fetchEventsFx, async ({ id }: { id: number }) => ({ events: [], failed: [], lost: false, id })]],
    });
    await allSettled(fetchStatusFx, { scope });
    expect(attempts).toBe(1);
  });

  it("signing in again to an account already signed in loads its calendars again", async () => {
    const calendarsFx = vi.fn(async () => ({ calendars: [personal], failed: [], lost: [] }));
    const scope = fork({
      handlers: [noRetry, [fetchStatusFx, async () => ({ ...signedIn })], [signInFx, async () => "ME@x"], [fetchCalendarsFx, calendarsFx],
        [fetchEventsFx, async ({ id }: { id: number }) => ({ events: [], failed: [], lost: false, id })]],
    });
    await allSettled(fetchStatusFx, { scope });
    await allSettled(signInFx, { scope, params: undefined });
    expect(calendarsFx).toHaveBeenCalledTimes(2);
  });

  it("signing in to a new account loads calendars once; signing in again to one of two accounts loads them again", async () => {
    const account = (email: string) => ({ email, signedIn: true, features: [] });
    let accounts = [account("a@x")];
    const calendarsFx = vi.fn(async () => ({ calendars: [personal], failed: [], lost: [] }));
    const scope = fork({
      handlers: [noRetry, [fetchStatusFx, async () => ({ clientSource: "file" as const, accounts })], [signInFx, async () => "b@x"], [fetchCalendarsFx, calendarsFx],
        [fetchEventsFx, async ({ id }: { id: number }) => ({ events: [], failed: [], lost: false, id })]],
    });
    await allSettled(fetchStatusFx, { scope });
    accounts = [account("a@x"), account("B@x")];
    await allSettled(signInFx, { scope, params: undefined });
    expect(calendarsFx).toHaveBeenCalledTimes(2);
    await allSettled(signInFx, { scope, params: undefined });
    expect(calendarsFx).toHaveBeenCalledTimes(3);
  });

  it("nothing loads while signed out", async () => {
    const calendarsFx = vi.fn();
    const eventsFx = vi.fn();
    const scope = fork({
      handlers: [noRetry, [fetchStatusFx, async () => ({ clientSource: "file", accounts: [{ email: "me@x", signedIn: false, features: [] }] })], [fetchCalendarsFx, calendarsFx], [fetchEventsFx, eventsFx]],
    });
    await allSettled(fetchStatusFx, { scope });
    await allSettled(reloadRequested, { scope });
    expect([calendarsFx.mock.calls.length, eventsFx.mock.calls.length]).toEqual([0, 0]);
  });

  it("the real calendar request asks the API for the active accounts", async () => {
    listAllCalendars.mockResolvedValue({ calendars: [personal], failed: [], lost: [] });
    await allSettled(fetchCalendarsFx, { scope: fork({ handlers: [noRetry] }), params: { accounts: ["me@x"], id: 1 } });
    expect(listAllCalendars).toHaveBeenCalledWith(["me@x"]);
  });
});

describe("calendar list", () => {
  const owner = cal("owner", "me@x");
  const writer = cal("writer", "me@x", { accessRole: "writer" });
  const reader = cal("reader", "me@x", { accessRole: "reader" });
  let stored: Map<string, string>;

  beforeEach(() => {
    stored = new Map();
    vi.stubGlobal("localStorage", { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => void stored.set(k, v) });
  });
  afterEach(() => vi.unstubAllGlobals());

  const loaded = async (calendars: Calendar[], values: [typeof $holidayRegion, string][] = []) => {
    const scope = fork({ values, handlers: [noRetry, [fetchStatusFx, async () => signedIn], [fetchCalendarsFx, async () => ({ calendars, failed: [], lost: [] })], [fetchEventsFx, async ({ id }: { id: number }) => ({ events: [], failed: [], lost: false, id })]] });
    await allSettled(fetchStatusFx, { scope });
    return scope;
  };

  it("loaded calendars are listed with the holiday calendar, writable ones are owned or writer, all found by id", async () => {
    const scope = await loaded([owner, writer, reader], [[$holidayRegion, "PL"]]);
    expect(scope.getState($calendars).map((c) => c.id)).toEqual(["owner", "writer", "reader", "me@x\u0000ru.polish#holiday@group.v.calendar.google.com"]);
    expect(scope.getState($writableCalendars).map((c) => c.id)).toEqual(["owner", "writer"]);
    expect(scope.getState($calendarById).get("writer")).toBe(writer);
  });

  it("a calendar switched off in Google can be switched on", async () => {
    const off = cal("off", "me@x", { selected: false });
    const scope = await loaded([owner, off]);
    await allSettled(calendarToggled, { scope, params: "off" });
    expect(scope.getState($visibleCalendars).map((c) => c.id)).toEqual(["owner", "off"]);
  });

  it("sign-out makes a calendar answer on the way stale", async () => {
    const scope = fork({ handlers: [noRetry, [signOutFx, async () => undefined], [fetchStatusFx, async () => ({ clientSource: "file" as const, accounts: [] })],
      [fetchCalendarsFx, async () => ({ calendars: [], failed: [], lost: [] })]] });
    await allSettled(fetchCalendarsFx, { scope, params: { accounts: ["me@x"], id: 4 } });
    await allSettled(signOutFx, { scope, params: undefined });
    expect(scope.getState($calendarsRequestId)).toBe(5);
  });

  const events = [ev("lunch", "owner", "me@x")];

  it("signing out of one account leaves the events of the others and the age of their saved copy while the next load is on its way", async () => {
    const both = [...events, ev("standup", "job", "work@x")];
    let accounts = ["me@x", "work@x"];
    const read = vi.fn(async ({ id }: { id: number }) => ({ events: both, failed: [], lost: false, id, cachedAt: { "me@x": 500, "work@x": 300 } }));
    const scope = fork({ handlers: [noRetry, [signOutFx, async () => void (accounts = ["me@x"])],
      [fetchStatusFx, async () => ({ clientSource: "file" as const, accounts: accounts.map((email) => ({ email, signedIn: true, features: [] })) })],
      [fetchEventsFx, read],
      [fetchCalendarsFx, async () => ({ calendars: [owner], failed: [], lost: [] })]] });
    await allSettled(fetchStatusFx, { scope });
    expect(scope.getState($cachedEventsAt)).toBe(300);
    read.mockImplementation(() => new Promise(() => {}));
    void allSettled(signOutFx, { scope, params: "work@x" });
    await vi.waitFor(() => expect(scope.getState($events)).toEqual(events));
    expect(scope.getState($cachedEventsAt)).toBe(500);
    void allSettled(signOutFx, { scope, params: undefined });
    await vi.waitFor(() => expect(scope.getState($events)).toEqual([]));
    expect(scope.getState($cachedEventsAt)).toBeNull();
  });

  it("a sign-out that failed offline keeps the calendars and events on screen and asks for them again", async () => {
    const read = vi.fn().mockResolvedValueOnce({ calendars: [owner], failed: [], lost: [] }).mockRejectedValue({ kind: "network", message: "offline" });
    const scope = fork({ handlers: [noRetry, [signOutFx, async () => Promise.reject({ kind: "unavailable", message: "file locked" })],
      [fetchStatusFx, async () => ({ clientSource: "file" as const, accounts: [{ email: "me@x", signedIn: true, features: [] }] })],
      [fetchEventsFx, ({ id }: { id: number }) => ({ events, failed: [], lost: false, id })],
      [fetchCalendarsFx, read]] });
    await allSettled(fetchStatusFx, { scope });
    await allSettled(signOutFx, { scope, params: "me@x" });
    expect(read).toHaveBeenCalledTimes(2);
    expect(scope.getState($calendars).map((c) => c.id)).toEqual(["owner"]);
    expect(scope.getState($events)).toEqual(events);
  });

  it("a sign-out that failed says so, why and what to do in the bar that closes, and goes once the sign-out works", async () => {
    const signOut = vi.fn().mockRejectedValue({ kind: "unavailable", message: "file locked" });
    const scope = fork({ handlers: [[signOutFx, signOut], [fetchStatusFx, () => null]] });
    const failed = async () => {
      await allSettled(signOutClicked, { scope, params: "me@gmail.com" });
      expect(scope.getState($actionError)).toBe("Не удалось выйти из аккаунта: компьютер не дал его убрать. Попробуйте чуть позже, а если это повторится, перезагрузите компьютер");
      expect(scope.getState($authError)).toBeNull();
    };
    await failed();
    await allSettled(actionErrorClosed, { scope });
    expect(scope.getState($actionError)).toBeNull();
    await allSettled(actionFailed, { scope, params: "an older failure" });
    await failed();
    signOut.mockResolvedValue(undefined);
    await allSettled(signOutClicked, { scope, params: "me@gmail.com" });
    expect(scope.getState($actionError)).toBeNull();
  });

  it("a sign-out that failed keeps the search, the task being dragged, the bar of a deletion and the age of saved events", async () => {
    const task = { key: "k", account: "me@x" } as Task;
    const lunch = ev("lunch", "owner", "me@x");
    const scope = fork({
      values: [[$events, [lunch]]],
      handlers: [noRetry, [signOutFx, () => Promise.reject({ kind: "unavailable", message: "locked" })], [fetchStatusFx, () => null],
        [fetchCalendarsFx, () => new Promise(() => {})],
        [fetchEventsFx, async ({ id }: { id: number }) => ({ events: [], failed: [], lost: false, id, cachedAt: { "me@x": 5 } })], [searchFx, async ({ id }: { id: number }) => ({ id, results: [lunch], failed: [] })],
        [persistDeleteFx, () => undefined], [undoTimerFx, () => -1]],
    });
    await allSettled(queryChanged, { scope, params: "lunch" });
    await allSettled(searchFx, { scope, params: { query: "lunch", calendars: [], id: 0 } });
    await allSettled(taskDragStarted, { scope, params: task });
    await allSettled(deleteRequested, { scope, params: { draft: { id: "lunch", calendarId: "owner", title: "lunch" } as EventDraft, scope: "this", event: lunch } });
    void allSettled(fetchEventsFx, { scope, params: { calendars: [], range, id: 1 } });
    await vi.waitFor(() => expect(scope.getState($cachedEventsAt)).toBe(5));
    for (const params of ["me@x", undefined]) {
      void allSettled(signOutFx, { scope, params });
      await new Promise((done) => setTimeout(done));
      expect(scope.getState($query)).toBe("lunch");
      expect(scope.getState($results)).toEqual([lunch]);
      expect(scope.getState($taskDrag)?.task).toBe(task);
      expect(scope.getState($undo)).toMatchObject({ kind: "deleted" });
      expect(scope.getState($cachedEventsAt)).toBe(5);
    }
  });

  it("a sign-out takes off the account signed out from those that failed, and all of them without one", async () => {
    const reading = vi.fn<() => Promise<unknown>>(async () => ({ calendars: [owner], failed: ["me@x", "work@x"], lost: [] }));
    const accounts = ["me@x", "work@x"].map((email) => ({ email, signedIn: true, features: [] }));
    const scope = fork({ handlers: [noRetry, [signOutFx, async () => {}], [fetchStatusFx, async () => ({ clientSource: "file" as const, accounts })],
      [fetchCalendarsFx, reading], [fetchEventsFx, ({ id }: { id: number }) => ({ events, failed: [], lost: false, id })]] });
    await allSettled(fetchStatusFx, { scope });
    expect(scope.getState($failedAccounts)).toEqual(["me@x", "work@x"]);
    reading.mockImplementation(() => new Promise(() => {}));
    const signOut = async (params?: string) => {
      void allSettled(signOutFx, { scope, params });
      await new Promise((done) => setTimeout(done));
      return scope.getState($failedAccounts);
    };
    expect(await signOut("me@x")).toEqual(["work@x"]);
    expect(await signOut()).toEqual([]);
  });

  it("signing out of an account whose sign-in expired leaves the calendars of the others on screen", async () => {
    const me = { email: "me@x", signedIn: true, features: [] };
    let accounts = [me, { email: "work@x", signedIn: false, features: [] }];
    const read = vi.fn(async () => ({ calendars: [owner], failed: [], lost: [], cachedAt: { "me@x": 5 } }));
    const scope = fork({ handlers: [noRetry, [signOutFx, async () => void (accounts = [me])],
      [fetchStatusFx, async () => ({ clientSource: "file" as const, accounts })], [fetchCalendarsFx, read],
      [fetchEventsFx, ({ id }: { id: number }) => ({ events, failed: [], lost: false, id })]] });
    await allSettled(fetchStatusFx, { scope });
    await allSettled(signOutFx, { scope, params: "work@x" });
    expect(scope.getState($calendars).map((c) => c.id)).toEqual(["owner"]);
    expect(scope.getState($cachedCalendarsAt)).toBe(5);
    expect(scope.getState($events)).toEqual(events);
    await allSettled(signOutFx, { scope, params: "me@x" });
    expect(scope.getState($calendars)).toEqual([]);
    expect(scope.getState($cachedCalendarsAt)).toBeNull();
  });

  it("signing out of an account whose sign-in expired while the calendars of the others load asks for them once more", async () => {
    const me = { email: "me@x", signedIn: true, features: [] };
    const old = (email: string) => ({ email, signedIn: false, features: [] });
    let accounts = [me, old("work@x"), old("home@x")];
    const answers: (() => void)[] = [];
    const read = vi.fn(() => new Promise((done) => answers.push(() => done({ calendars: [owner], failed: [], lost: [] }))));
    const scope = fork({ handlers: [noRetry, [signOutFx, async (account: string) => void (accounts = accounts.filter((a) => a.email !== account))],
      [fetchStatusFx, async () => ({ clientSource: "file" as const, accounts })], [fetchCalendarsFx, read],
      [fetchEventsFx, ({ id }: { id: number }) => ({ events, failed: [], lost: false, id })]] });
    const all: Promise<unknown>[] = [allSettled(fetchStatusFx, { scope })];
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1));
    all.push(allSettled(signOutFx, { scope, params: "work@x" }));
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    answers.forEach((answer) => answer());
    await Promise.all(all);
    expect(scope.getState($calendars).map((c) => c.id)).toEqual(["owner"]);
    await allSettled(signOutFx, { scope, params: "home@x" });
    expect(read).toHaveBeenCalledTimes(2);
    expect(scope.getState($events)).toEqual(events);
  });

  it("signing out of an account in use while the calendars load asks for the others only once the account is gone", async () => {
    let accounts = ["me@x", "work@x"].map((email) => ({ email, signedIn: true, features: [] }));
    const read = vi.fn((_: { accounts: string[] }) => new Promise(() => {}));
    const scope = fork({ handlers: [noRetry, [signOutFx, async (account?: string) => void (accounts = accounts.filter((a) => account && a.email !== account))],
      [fetchStatusFx, async () => ({ clientSource: "file" as const, accounts })], [fetchCalendarsFx, read]] });
    void allSettled(fetchStatusFx, { scope });
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1));
    void allSettled(signOutFx, { scope, params: "work@x" });
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    void allSettled(signOutFx, { scope, params: undefined });
    await new Promise((done) => setTimeout(done));
    expect(read.mock.calls.map(([{ accounts }]) => accounts)).toEqual([["me@x", "work@x"], ["me@x"]]);
  });

  it("a calendar switched off is hidden and remembered, a calendar not in the list is switched off too", async () => {
    const scope = await loaded([owner, reader]);
    await allSettled(calendarToggled, { scope, params: "reader" });
    expect(scope.getState($visibleCalendars).map((c) => c.id)).toEqual(["owner"]);
    await allSettled(calendarToggled, { scope, params: "gone" });
    expect(JSON.parse(stored.get("calm.calendarVisibility") ?? "{}")).toEqual({ reader: false, gone: false });
  });

  it("a calendar list answer to an older request is dropped, whether it succeeded or failed", async () => {
    let failOld!: (e: unknown) => void;
    const scope = fork({ handlers: [noRetry, [fetchCalendarsFx, ({ id }: { id: number }) =>
      id === 1 ? new Promise((_, fail) => (failOld = fail)) : { calendars: [owner], failed: [], lost: [] }]] });
    const old = allSettled(fetchCalendarsFx, { scope, params: { accounts: ["me@x"], id: 1 } });
    const latest = allSettled(fetchCalendarsFx, { scope, params: { accounts: ["me@x"], id: 2 } });
    failOld({ kind: "network", message: "old failure" });
    await Promise.all([old, latest]);
    expect(scope.getState($calendars).map((c) => c.id)).toEqual(["owner"]);
    expect(scope.getState($loadError)).toBeNull();
  });
});

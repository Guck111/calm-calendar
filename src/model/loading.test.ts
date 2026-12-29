// Loading calendars and events: the real request handlers over a fake API, and how the stores react
import { deleted, moment, written as change } from "@/shared/api/changes.test-utils";
import { allSettled, createWatch, fork, scopeBind, type EventCallable, type Scope } from "effector";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import * as api from "@/shared/api/calendar";
import { isDeclined } from "@/shared/api/attendance";
import type { RawEvent } from "@/shared/api/google-events";
import { savedAt } from "@/shared/api/saved-parts";
import { forgetFeeds } from "@/shared/api/feeds";
import { FEED_ACCOUNT } from "@/shared/lib/feeds";
import type { Task } from "@/shared/api/tasks";
import type { WrittenEvent } from "@/shared/api/event-requests";
import type { AuthStatus, Calendar, CalendarEvent, EventDraft } from "@/shared/api/types";
import { t } from "@/shared/i18n";
import { localTimeZone, type DateRange } from "@/shared/lib/date";
import { logError } from "@/shared/lib/log";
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
import { $feeds, $holidayRegion } from "./display";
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
  calendarsTouched,
  eventShifted,
  eventsChanged,
  eventsHidden,
  eventsRestored,
  fetchEventsFx,
  hidingEnded,
  refreshRequested,
  reloadRequested,
  rereadRequested,
  type Hidden,
} from "./events";
import { deleteFx, deleteRequested } from "./editor";
import { fromEvent } from "./event-draft";
import { $query, $results, queryChanged, searchFx, searchRequested } from "./search";
import { retryFx } from "./sync";
import { $taskDrag, taskDragStarted } from "./task-drag";
import { $deleteJournal, $leftoverDeletes, persistDeleteFx } from "./undo";
import { $undo, undoTimerFx } from "./undo-bar";
import { $now, $range, dateSelected, minuteTicked, nextClicked, prevClicked, todayClicked, viewChanged } from "./view";
import "./tasks-reading";
import "./tasks-shared";

vi.mock("@/shared/api/calendar", async (original) => ({
  ...(await original<typeof import("@/shared/api/calendar")>()),
  listEvents: vi.fn(),
  listAllCalendars: vi.fn(),
}));
vi.mock("@/shared/api/saved-parts", () => ({ savedAt: vi.fn(), listSavedPart: vi.fn() }));
vi.mock("@/shared/api/feeds", async (original) => ({
  ...(await original<typeof import("@/shared/api/feeds")>()),
  forgetFeeds: vi.fn(),
}));
vi.mock("@/shared/lib/log", async (original) => ({
  ...(await original<typeof import("@/shared/lib/log")>()),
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
    expect(value).toMatchObject({ events: [lunch], failed: ["work"], lost: true, id: 7 });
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
    expect(result).toEqual({ status: "fail", value: { kind: "other", internal: true, message: "first" } });
  });

  it("no calendars is an empty week, not a failure", async () => {
    const result = await allSettled(fetchEventsFx, { scope: fork({ handlers: [noRetry] }), params: { calendars: [], range, id: 1 } });
    expect(result).toEqual({ status: "done", value: { answers: {}, events: [], failed: [], lost: false, id: 1, range } });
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
    const declined = () => scope.getState($events).map((e) => [e.key, isDeclined(e)]);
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
  const hidden: Hidden = { key: "del", calendarId: "c", id: "a", copies: [] };

  it("an event deleted on screen stays hidden in a new load until restored, only in its own calendar", async () => {
    const scope = scopeWith([a, copy]);
    await allSettled(eventsHidden, { scope, params: [hidden] });
    await load(scope);
    expect(scope.getState($events).map((e) => e.key)).toEqual(["a-copy"]);
    await allSettled(eventsRestored, { scope, params: { hidden, events: [a] } });
    await load(scope);
    expect(scope.getState($events).map((e) => e.key)).toEqual(["a", "a-copy"]);
  });

  it("restoring one deletion keeps the other hidden", async () => {
    const b = ev("b", "c", "me@x", 11);
    const other: Hidden = { key: "del-b", calendarId: "c", id: "b", copies: [] };
    const scope = scopeWith([a, b]);
    await allSettled(eventsHidden, { scope, params: [hidden] });
    await allSettled(eventsHidden, { scope, params: [other] });
    await allSettled(eventsRestored, { scope, params: { hidden, events: [a] } });
    await load(scope);
    expect(scope.getState($events).map((e) => e.key)).toEqual(["a"]);
  });

  it("when the deletion reached Google, the list is taken as is", async () => {
    const scope = scopeWith([a]);
    await allSettled(eventsHidden, { scope, params: [hidden] });
    await allSettled(hidingEnded, { scope, params: ["other"] });
    await load(scope);
    expect(scope.getState($events)).toEqual([]);
    await allSettled(hidingEnded, { scope, params: ["del"] });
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

describe("a calendar Google refuses for a while", () => {
  const busy = { kind: "google", status: 429, message: "Too many requests" };
  const mine = cal("me@x\u0000mine", "me@x");
  const team = cal("work@x\u0000team", "work@x");
  const noon = (h: number) => new Date(new Date().setHours(h, 0, 0, 0));
  const today = { start: noon(12), end: noon(13) };
  const lunch = ev("lunch", mine.id, "me@x", 9, today);
  const standup = ev("standup", team.id, "work@x", 9, today);

  const loadedOnce = async () => {
    const refused = new Set<string>();
    /** as the real one: what Google has deleted is told before the deletion ends */
    const deletion = vi.fn(async ({ calendarId, id = "" }: EventDraft): Promise<void> => scopeBind(eventsChanged, { scope })(deleted({ calendarId, id })));
    const accounts = new Set(["me@x", "work@x"]);
    listAllCalendars.mockImplementation(async () => ({ calendars: [mine, team].filter((c) => accounts.has(c.account)), failed: [], lost: [] }));
    listEvents.mockImplementation(async (id) => {
      if (refused.has(id)) throw busy;
      return id === mine.id ? [lunch] : [standup];
    });
    const scope = fork({ handlers: [noRetry, [persistDeleteFx, () => undefined], [undoTimerFx, () => -1],
      [fetchStatusFx, async () => ({ clientSource: "file" as const, accounts: [...accounts].map((email) => ({ email, signedIn: true, features: [] })) })],
      [signOutFx, async (account?: string) => void (account ? accounts.delete(account) : accounts.clear())],
      [deleteFx, ({ draft }: { draft: EventDraft }) => deletion(draft)]] });
    await allSettled(fetchStatusFx, { scope });
    const shown = () => scope.getState($events).map((e) => e.key).sort();
    expect(shown()).toEqual(["lunch", "standup"]);
    return { scope, refused, shown, deletion };
  };

  it("keeps its events on screen through every refusal, and is named", async () => {
    const { scope, refused, shown } = await loadedOnce();
    refused.add(team.id);
    for (let i = 0; i < 2; i++) await allSettled(reloadRequested, { scope });
    expect(shown()).toEqual(["lunch", "standup"]);
    expect(scope.getState($loadError)).toBe(t.errors.calendarsFailed(team.name));
  });

  it("keeps all of them when no calendar answers, and tells the reason", async () => {
    const { scope, refused, shown } = await loadedOnce();
    [mine, team].forEach((c) => refused.add(c.id));
    await allSettled(reloadRequested, { scope });
    expect(shown()).toEqual(["lunch", "standup"]);
    expect(scope.getState($loadError)).toBe(busy.message);
  });

  it("does not show them in a period it has not answered for", async () => {
    const { scope, refused, shown } = await loadedOnce();
    refused.add(team.id);
    await allSettled(viewChanged, { scope, params: "month" });
    expect(shown()).toEqual(["lunch"]);
  });

  const raw = (e: CalendarEvent, over: Partial<RawEvent> = {}): RawEvent => ({
    id: e.id, summary: e.title, iCalUID: e.iCalUID, start: { dateTime: e.start.toISOString() }, end: { dateTime: e.end.toISOString() }, ...over,
  });
  const at = (h: number) => ({ start: { dateTime: noon(h).toISOString() }, end: { dateTime: noon(h + 1).toISOString() } });

  it("shows what Google took meanwhile: a new title, a new time, a new event", async () => {
    const { scope, refused } = await loadedOnce();
    [mine, team].forEach((c) => refused.add(c.id));
    const seen = () => scope.getState($events).map((e) => `${e.title} ${e.start.getHours()}`).sort();
    await allSettled(eventsChanged, { scope, params: change({ calendarId: team.id, raw: raw(standup, { summary: "daily", ...at(15) }) }) });
    await allSettled(eventsChanged, { scope, params: change({ calendarId: mine.id, raw: { id: "new", summary: "new", ...at(16) } }) });
    await allSettled(reloadRequested, { scope });
    expect(seen()).toEqual(["daily 15", "lunch 12", "new 16"]);
    expect(scope.getState($loadError)).toBe(busy.message);
    await allSettled(eventsChanged, { scope, params: change({ calendarId: mine.id, raw: raw(lunch, { start: { dateTime: "2030-01-01T10:00:00Z" }, end: { dateTime: "2030-01-01T11:00:00Z" } }) }) });
    await allSettled(reloadRequested, { scope });
    expect(seen()).toEqual(["daily 15", "new 16"]);
  });

  it("a series that lost its rule is one event while Google refuses its calendar", async () => {
    const { scope, refused, shown } = await loadedOnce();
    const days = [9, 14].map((h) => ev(`s_${h}`, mine.id, mine.account, h, { ...today, id: `s_${h}`, recurringEventId: "s", iCalUID: "s@g", start: noon(h), end: noon(h + 1) }));
    listEvents.mockImplementation(async (id) => {
      if (refused.has(id)) throw busy;
      return id === mine.id ? days : [];
    });
    await allSettled(reloadRequested, { scope });
    expect(shown()).toEqual(["s_14", "s_9"]);
    refused.add(mine.id);
    await allSettled(eventsChanged, { scope, params: change({ calendarId: mine.id, raw: { id: "s", iCalUID: "s@g", ...at(10) } }) });
    await allSettled(reloadRequested, { scope });
    expect(scope.getState($events).map((e) => `${e.id} ${e.start.getHours()}`)).toEqual(["s 10"]);
  });

  /** without waiting for the copies of the meeting to be read later */
  const running = (scope: Scope) => {
    vi.useFakeTimers();
    return <T,>(unit: EventCallable<T>, params: T) => {
      scopeBind(unit, { scope })(params);
      return vi.advanceTimersByTimeAsync(0);
    };
  };
  afterEach(() => void vi.useRealTimers());

  it.each([["refuses it", true], ["answers from before the move", false]])("a meeting moved during a refresh stays one, though the other account %s", async (_, refuses) => {
    const { scope } = await loadedOnce();
    const copies = [mine, team].map((c) => ev(c.id, c.id, c.account, 9, { ...today, id: "m", iCalUID: "m@google" }));
    listEvents.mockImplementation(async (id) => copies.filter((e) => e.calendarId === id));
    await allSettled(reloadRequested, { scope });
    let answer = () => {};
    const held = new Promise<void>((done) => (answer = done));
    listEvents.mockImplementation(async (id) => {
      await held;
      if (id === mine.id) return [{ ...copies[0], start: noon(15), end: noon(16) }];
      if (refuses) throw busy;
      return [copies[1]];
    });
    const run = running(scope);
    await run(reloadRequested, undefined);
    await run(eventsChanged, change({ calendarId: mine.id, raw: raw(copies[0], at(15)) }));
    answer();
    await vi.advanceTimersByTimeAsync(0);
    expect(scope.getState($events).map((e) => [e.start.getHours(), e.alsoIn?.length])).toEqual([[15, 1]]);
  });

  it.each([["both accounts", [mine, team]], ["one of them", [team]]])("a meeting of two accounts moved while Google refuses %s stays one meeting", async (_, busyOnes) => {
    const { scope, refused } = await loadedOnce();
    const copies = [mine, team].map((c) => ev(c.id, c.id, c.account, 9, { ...today, id: "m", iCalUID: "m@google" }));
    let answers = copies;
    listEvents.mockImplementation(async (id) => {
      if (refused.has(id)) throw busy;
      return answers.filter((e) => e.calendarId === id);
    });
    await allSettled(reloadRequested, { scope });
    busyOnes.forEach((c) => refused.add(c.id));
    const run = running(scope);
    for (const h of [15, 12]) {
      answers = copies.map((e) => ({ ...e, start: noon(h), end: noon(h + 1) }));
      await run(eventsChanged, change({ calendarId: mine.id, raw: raw(copies[0], at(h)) }));
      await run(reloadRequested, undefined);
      expect(scope.getState($events).map((e) => e.start.getHours())).toEqual([h]);
    }
  });

  it("a saved change it cannot show is told of until the calendar is read again", async () => {
    const { scope, refused } = await loadedOnce();
    const later = `${t.errors.calendarsFailed(team.name)} · ${t.errors.savedShownLater}`;
    const series = (c: Calendar) => allSettled(eventsChanged, { scope, params: change({ calendarId: c.id, raw: raw(standup, { recurrence: ["RRULE:FREQ=DAILY"] }) }) });
    refused.add(team.id);
    await series(mine);
    expect(scope.getState($loadError)).toBeNull();
    await allSettled(reloadRequested, { scope });
    expect(scope.getState($loadError)).toBe(t.errors.calendarsFailed(team.name));
    await series(team);
    await allSettled(reloadRequested, { scope });
    expect(scope.getState($loadError)).toBe(later);
    const cut = (...calendars: Calendar[]) =>
      ({ goes: calendars.map(({ id }) => ({ calendarId: id, series: "s", from: { at: Date.now() }, at: moment(Date.now()) })), comes: [], touched: [] });
    await allSettled(eventsChanged, { scope, params: deleted({ calendarId: team.id, id: "other" }) });
    await allSettled(eventsChanged, { scope, params: cut(mine) });
    expect(scope.getState($loadError)).toBe(later);
    await allSettled(eventsChanged, { scope, params: cut(mine, team) });
    expect(scope.getState($loadError)).toBe(t.errors.calendarsFailed(team.name));
    // a cut comes with the whole series in the answer: its days are off the screen; a new series made by it is not on it yet
    const whole = (id: string) => change({ calendarId: team.id, raw: raw(standup, { id, recurrence: ["RRULE:FREQ=DAILY"] }) }).comes;
    await allSettled(eventsChanged, { scope, params: { ...cut(team), comes: whole("s") } });
    expect(scope.getState($loadError)).toBe(t.errors.calendarsFailed(team.name));
    await allSettled(eventsChanged, { scope, params: { ...cut(team), comes: [...whole("s"), ...whole("t")] } });
    expect(scope.getState($loadError)).toBe(later);
    await allSettled(eventsChanged, { scope, params: cut(team) });
    await allSettled(viewChanged, { scope, params: "month" });
    await allSettled(eventsChanged, { scope, params: change({ calendarId: team.id, raw: raw(standup) }) });
    await allSettled(reloadRequested, { scope });
    expect(scope.getState($loadError)).toBe(later);
    refused.clear();
    await allSettled(reloadRequested, { scope });
    expect(scope.getState($loadError)).toBeNull();
    refused.add(team.id);
    await allSettled(eventsChanged, { scope, params: change({ calendarId: team.id, raw: raw(standup) }) });
    await allSettled(reloadRequested, { scope });
    expect(scope.getState($loadError)).toBe(t.errors.calendarsFailed(team.name));
  });

  it("the event itself stays deleted when its copy could not be deleted, for good or for a while", async () => {
    const { scope, refused, shown, deletion } = await loadedOnce();
    refused.add(team.id);
    const draft: EventDraft = { ...fromEvent(standup), id: standup.id, alsoIn: [{ calendarId: mine.id, id: lunch.id, own: true }] };
    const failing = async (error: object, gone: { calendarId: string; id: string }[]) => {
      deletion.mockImplementationOnce(async () => {
        scopeBind(eventsChanged, { scope })(deleted(...gone));
        throw { kind: "google", message: "", status: 403, ...error };
      });
      await allSettled(deleteFx, { scope, params: { draft, scope: "this" } });
    };
    await failing({}, []);
    expect(shown()).toEqual(["lunch", "standup"]);
    await failing({ account: "me@x", kind: "network" }, [{ calendarId: team.id, id: standup.id }]);
    expect(shown()).toEqual(["lunch"]);
  });

  describe("an old deletion that goes again while the events are being read", () => {
    const leftover = (e: CalendarEvent) => ({ draft: { ...fromEvent(e), id: e.id, originalCalendarId: e.calendarId }, scope: "this" as const });

    it.each([false, true])("is not brought back by the answer from before it (the next read is refused: %s)", async (refusedAfter) => {
      const [a, b, c] = ["a", "b", "c"].map((id) => ev(id, mine.id, "me@x", 9, today));
      let there = [a, b, c];
      let refuse = false;
      const gates: (() => void)[] = [];
      const sent: (() => void)[] = [];
      listAllCalendars.mockResolvedValue({ calendars: [mine], failed: [], lost: [] });
      listEvents.mockImplementation(async () => {
        if (refuse) throw busy;
        const answer = there;
        if (gates.length === 0) await new Promise<void>((done) => gates.push(done));
        return answer;
      });
      const scope = fork({
        values: [[$leftoverDeletes, [a, b].map(leftover)], [$deleteJournal, [a, b].map(leftover)]],
        handlers: [noRetry, [persistDeleteFx, () => undefined], [undoTimerFx, () => -1], [fetchStatusFx, async () => signedIn],
          [deleteFx, ({ draft }: { draft: EventDraft }) => new Promise<void>((done) => sent.push(() => {
            there = there.filter((e) => e.id !== draft.id);
            scopeBind(eventsChanged, { scope })(deleted({ calendarId: mine.id, id: draft.id as string }));
            done();
          }))]],
      });
      const shown = () => scope.getState($events).map((e) => e.id);
      const all = allSettled(fetchStatusFx, { scope });
      await vi.waitFor(() => expect([gates.length, sent.length]).toEqual([1, 1]));
      sent[0]();
      await vi.waitFor(() => expect(sent).toHaveLength(2));
      gates[0]();
      await vi.waitFor(() => expect(shown()).toEqual(["c"]));
      refuse = refusedAfter;
      sent[1]();
      await all;
      expect(shown()).toEqual(["c"]);
    });
  });

  it("does not bring back an event deleted meanwhile", async () => {
    const { scope, refused, shown } = await loadedOnce();
    refused.add(team.id);
    await allSettled(deleteFx, { scope, params: { draft: { ...fromEvent(standup), id: standup.id }, scope: "this" } });
    await allSettled(reloadRequested, { scope });
    expect(shown()).toEqual(["lunch"]);
  });

  it("does not keep the events of an account that was signed out", async () => {
    const { scope, refused, shown } = await loadedOnce();
    [mine, team].forEach((c) => refused.add(c.id));
    await allSettled(signOutFx, { scope, params: "work@x" });
    expect(shown()).toEqual(["lunch"]);
    await allSettled(fetchEventsFx, { scope, params: { calendars: [mine, team], range, id: scope.getState($eventsRequestId) + 1 } });
    expect(shown()).toEqual(["lunch"]);
  });
});

describe("turning the pages", () => {
  const team = Array.from({ length: 20 }, (_, i) => cal(`me@x\u0000${i}`, "me@x"));
  const weekly = (range: { start: Date; end: Date }, id: string) => {
    const days = Array.from({ length: 120 }, (_, i) => new Date(2026, 10, 2 + 7 * i, 10));
    return days.filter((d) => d >= range.start && d < range.end).map((start) => ev(`${id} ${start.toDateString()}`, id, "me@x", 9, { start, end: new Date(start.getTime() + 3_600_000) }));
  };

  const opened = async (calendars = team, view: "week" | "month" | "day" = "week") => {
    vi.useFakeTimers({ now: new Date(2026, 10, 11, 9) });
    let latency = 0;
    listAllCalendars.mockImplementation(async () => ({ calendars, failed: [], lost: [] }));
    const answer = async (id: string, range: { start: Date; end: Date }) => {
      if (latency) await new Promise((done) => setTimeout(done, latency));
      return weekly(range, id);
    };
    listEvents.mockImplementation(answer);
    const scope = fork({ handlers: [noRetry, [fetchStatusFx, async () => signedIn], [persistDeleteFx, () => undefined], [undoTimerFx, () => -1],
      [signOutFx, () => Promise.reject({ kind: "unavailable", message: "locked" })]] });
    scopeBind(todayClicked, { scope })();
    scopeBind(viewChanged, { scope })(view);
    void allSettled(fetchStatusFx, { scope });
    await vi.advanceTimersByTimeAsync(60_000);
    listEvents.mockClear();
    const [next, prev, reload] = [nextClicked, prevClicked, reloadRequested].map((unit) => scopeBind(unit, { scope }));
    const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
    const right = () => {
      const range = scope.getState($range);
      const keys = (list: CalendarEvent[]) => list.map((e) => e.key).sort();
      expect(keys(scope.getState($events))).toEqual(keys(calendars.flatMap((c) => weekly(range, c.id))));
    };
    return { scope, next, prev, reload, wait, right, slow: (ms: number) => void (latency = ms), asked: () => listEvents.mock.calls.length };
  };
  afterEach(() => void vi.useRealTimers());

  it("an all-day event read a moment before Windows changed its time zone is on its own day after a step back", async () => {
    // without TZ, Node on Windows does not go back to the zone of the computer
    const zone = localTimeZone();
    onTestFinished(() => void vi.stubEnv("TZ", zone));
    vi.stubEnv("TZ", "Europe/Berlin");
    const { scope, next, prev, wait } = await opened(team.slice(0, 1));
    listEvents.mockImplementation(async (id, range) => {
      const [start, end] = [new Date(2026, 10, 11), new Date(2026, 10, 12)];
      return start < range.end && end > range.start ? [ev("holiday", id, "me@x", 0, { start, end, allDay: true })] : [];
    });
    next();
    await wait(1_000);
    vi.stubEnv("TZ", "America/New_York");
    scopeBind(minuteTicked, { scope })(new Date());
    await wait(1_000);
    prev();
    await wait(1_000);
    expect(scope.getState($events).map((e) => [e.start, e.end])).toEqual([[new Date(2026, 10, 11), new Date(2026, 10, 12)]]);
  });

  it.each(["week", "month"] as const)("an all-day event stays on its day when Windows changes its time zone without a network: %s", async (view) => {
    const zone = localTimeZone();
    onTestFinished(() => void vi.stubEnv("TZ", zone));
    for (const [before, after] of [["Europe/Berlin", "America/New_York"], ["America/New_York", "Asia/Tokyo"], ["America/New_York", "Africa/Cairo"]]) {
      vi.stubEnv("TZ", before);
      const { scope, reload, wait } = await opened(team.slice(0, 1), view);
      const meeting = new Date(Date.UTC(2026, 10, 12, 12));
      listEvents.mockImplementation(async (id) => [
        ev("trip", id, "me@x", 0, { start: new Date(2026, 10, 11), end: new Date(2026, 10, 13), allDay: true }),
        ev("meeting", id, "me@x", 0, { start: meeting, end: new Date(+meeting + 3_600_000) }),
      ]);
      reload();
      await wait(1_000);
      listEvents.mockRejectedValue({ kind: "network", message: "offline" });
      vi.stubEnv("TZ", after);
      scopeBind(minuteTicked, { scope })(new Date());
      await wait(1_000);
      expect(scope.getState($events).map((e) => [e.id, e.start])).toEqual([["trip", new Date(2026, 10, 11)], ["meeting", meeting]]);
      expect(scope.getState($events)[0].end).toEqual(new Date(2026, 10, 13));
    }
  });

  it("an all-day event is on its day in a week turned to after two changes of the zone without a network", async () => {
    const zone = localTimeZone();
    onTestFinished(() => void vi.stubEnv("TZ", zone));
    vi.stubEnv("TZ", "Europe/Berlin");
    const { scope, next, prev, wait } = await opened(team.slice(0, 1));
    listEvents.mockImplementation(async (id) => [ev("trip", id, "me@x", 0, { start: new Date(2026, 10, 11), end: new Date(2026, 10, 12), allDay: true })]);
    next();
    await wait(1_000);
    listEvents.mockRejectedValue({ kind: "network", message: "offline" });
    for (const after of ["America/New_York", "Asia/Tokyo"]) {
      vi.stubEnv("TZ", after);
      scopeBind(minuteTicked, { scope })(new Date());
      await wait(1_000);
    }
    prev();
    expect(scope.getState($events).map((e) => e.start)).toEqual([new Date(2026, 10, 11)]);
    await wait(1_000);
  });

  it("the first change of the zone since the start of the window moves the all-day events too", async () => {
    const zone = localTimeZone();
    onTestFinished(() => void vi.stubEnv("TZ", zone));
    const { scope, reload, wait } = await opened(team.slice(0, 1));
    listEvents.mockImplementation(async (id) => [ev("trip", id, "me@x", 0, { start: new Date(2026, 10, 11), end: new Date(2026, 10, 12), allDay: true })]);
    reload();
    await wait(1_000);
    listEvents.mockRejectedValue({ kind: "network", message: "offline" });
    // west of every other zone: the old midnight is the day before there
    vi.stubEnv("TZ", "Pacific/Pago_Pago");
    scopeBind(minuteTicked, { scope })(new Date());
    await wait(1_000);
    expect(scope.getState($events).map((e) => e.start)).toEqual([new Date(2026, 10, 11)]);
  });

  it("an all-day event of an old week stays on its day when the zone changes to one with the same clock now, but not then", async () => {
    const zone = localTimeZone();
    onTestFinished(() => void vi.stubEnv("TZ", zone));
    vi.stubEnv("TZ", "Asia/Seoul");
    const { scope, wait } = await opened(team.slice(0, 1));
    listEvents.mockImplementation(async (id) => [ev("trip", id, "me@x", 0, { start: new Date(2016, 10, 9), end: new Date(2016, 10, 10), allDay: true })]);
    scopeBind(dateSelected, { scope })(new Date(2016, 10, 9));
    await wait(1_000);
    listEvents.mockRejectedValue({ kind: "network", message: "offline" });
    // half an hour behind Seoul from August 2015 to May 2018
    vi.stubEnv("TZ", "Asia/Pyongyang");
    scopeBind(minuteTicked, { scope })(new Date());
    await wait(1_000);
    expect(scope.getState($events).map((e) => [e.start, e.end])).toEqual([[new Date(2016, 10, 9), new Date(2016, 10, 10)]]);
    expect(scope.getState($range).start.getHours()).toBe(0);
  });

  it("the period on screen has its end at midnight after a change to a zone with another clock only from its middle on", async () => {
    const zone = localTimeZone();
    onTestFinished(() => void vi.stubEnv("TZ", zone));
    vi.stubEnv("TZ", "Europe/Berlin");
    const { scope, wait } = await opened(team.slice(0, 1), "month");
    // the clock of Berlin goes forward on 29 March, the one of Lagos does not
    scopeBind(dateSelected, { scope })(new Date(2026, 2, 10));
    await wait(1_000);
    vi.stubEnv("TZ", "Africa/Lagos");
    scopeBind(minuteTicked, { scope })(new Date());
    await wait(1_000);
    const { start, end } = scope.getState($range);
    expect([start.getHours(), end.getHours()]).toEqual([0, 0]);
  });

  it("a change of the zone to one with the same clock asks Google for nothing, to another one it does", async () => {
    const zone = localTimeZone();
    onTestFinished(() => void vi.stubEnv("TZ", zone));
    vi.stubEnv("TZ", "Europe/Berlin");
    const { scope, wait, asked } = await opened(team.slice(0, 1));
    const before = asked();
    for (const [after, isRead] of [["Europe/Paris", false], ["Europe/Berlin", false], ["America/New_York", true]] as const) {
      // long enough for a step to read the week again
      await wait(180_000);
      vi.stubEnv("TZ", after);
      scopeBind(minuteTicked, { scope })(new Date());
      await wait(1_000);
      expect([after, asked() > before]).toEqual([after, isRead]);
    }
  });

  it("a week read just before the clock of the computer was set back is read again", async () => {
    const { next, prev, wait, asked } = await opened(team.slice(0, 1));
    next();
    await wait(1_000);
    expect(asked()).toBe(1);
    vi.setSystemTime(Date.now() - 3_600_000);
    prev();
    await wait(1_000);
    expect(asked()).toBe(2);
  });

  it.each([0, 1_500])("60 weeks, one a second, with 20 calendars stay below the 600 requests Google allows a minute (an answer takes %s ms)", async (ms) => {
    const { next, wait, right, slow, asked } = await opened();
    slow(ms);
    for (let step = 0; step < 60; step++) {
      next();
      await wait(1_000);
      if (!ms) right();
    }
    await wait(ms);
    right();
    expect(asked()).toBeLessThan(600);
  });

  it("an arrow held for 2 s costs two loads at most", async () => {
    const { next, wait, right, asked } = await opened();
    for (let ms = 0; ms < 2_000; ms += 33) {
      next();
      await wait(33);
    }
    await wait(1_000);
    right();
    expect(asked()).toBeLessThanOrEqual(2 * team.length);
  });

  it("the week just seen and the ones beside it are there at once, without a request", async () => {
    const { next, prev, wait, right, asked } = await opened(team.slice(0, 1));
    next();
    await wait(1_000);
    expect(asked()).toBe(1);
    for (const step of [prev, prev, next, next, next, next]) {
      step();
      right();
      await wait(1_000);
    }
    expect(asked()).toBe(1);
    next();
    await wait(0);
    expect(asked()).toBe(2);
    right();
  });

  it("days are read two weeks around, a month alone", async () => {
    const day = await opened(team.slice(0, 1), "day");
    for (let i = 0; i < 15; i++) {
      day.next();
      await day.wait(1_000);
      day.right();
    }
    expect(day.asked()).toBe(1);
    vi.useRealTimers();
    const month = await opened(team.slice(0, 1), "month");
    month.next();
    await month.wait(0);
    expect(listEvents.mock.calls.map(([, range]) => range)).toEqual([month.scope.getState($range)]);
  });

  it("what was read a minute ago is read again", async () => {
    const { next, prev, wait, right, asked } = await opened(team.slice(0, 1));
    next();
    await wait(59_000);
    prev();
    await wait(0);
    expect(asked()).toBe(1);
    await wait(1_000);
    next();
    right();
    await wait(0);
    expect(asked()).toBe(2);
  });

  it("a week beside the one still on its way is shown from the same answer", async () => {
    const { next, wait, right, slow, asked } = await opened(team.slice(0, 2));
    slow(1_500);
    next();
    await wait(1_000);
    next();
    await wait(1_000);
    expect(asked()).toBe(2);
    right();
  });

  it("the calendars that have the week show it at once, the others when they answer", async () => {
    const { scope, next, wait, right, slow } = await opened(team.slice(0, 2));
    const answer = listEvents.getMockImplementation() as typeof api.listEvents;
    listEvents.mockImplementation(async (id, range) => {
      if (id === team[0].id) throw { kind: "google", status: 503, message: "busy" };
      return weekly(range, id);
    });
    next();
    await wait(1_000);
    listEvents.mockImplementation(answer);
    slow(500);
    next();
    expect(scope.getState($events).map((e) => e.calendarId)).toEqual([team[1].id]);
    await wait(1_000);
    right();
  });

  it("the old events stay until the new ones come when no calendar has the week", async () => {
    const { scope, next, wait, right } = await opened(team.slice(0, 2));
    const before = scope.getState($events);
    next();
    expect(scope.getState($events)).toBe(before);
    await wait(0);
    right();
  });

  it("a calendar closed for good does not make every step a request", async () => {
    const { scope, next, prev, wait, asked } = await opened(team.slice(0, 2));
    listEvents.mockImplementation(async (id, range) => {
      if (id === team[0].id) throw { kind: "google", status: 403, message: "closed" };
      return weekly(range, id);
    });
    next();
    await wait(1_000);
    prev();
    const [shown] = scope.getState($events);
    expect(shown.start >= scope.getState($range).start && shown.start < scope.getState($range).end).toBe(true);
    await wait(1_000);
    expect(asked()).toBe(2);
  });

  it("nothing is loaded while signed out", async () => {
    const read = vi.fn();
    const scope = fork({ values: [[$feeds, [{ id: "f", url: "https://example.com/a.ics", name: "Feed", color: "#000" }]]], handlers: [[fetchEventsFx, read]] });
    expect(scope.getState($visibleCalendars)).not.toEqual([]);
    await allSettled(nextClicked, { scope });
    expect(read).not.toHaveBeenCalled();
  });

  it("after a change or a refresh only the week on screen is new: the one beside it is read again", async () => {
    const { scope, next, reload, wait, asked } = await opened(team.slice(0, 1));
    next();
    await wait(1_000);
    listEvents.mockResolvedValue([]);
    reload();
    await wait(1_000);
    expect(listEvents.mock.lastCall?.[1]).toEqual(scope.getState($range));
    next();
    await wait(0);
    expect(asked()).toBe(3);
    expect(scope.getState($events)).toEqual([]);
  });

  it("a week turned to while a change is being read again waits for its own answer", async () => {
    const { next, reload, wait, right, slow, asked } = await opened(team.slice(0, 1));
    next();
    await wait(1_000);
    slow(500);
    reload();
    next();
    right();
    await wait(1_000);
    expect(asked()).toBe(3);
    right();
  });

  it("a read dropped by a sign-out that then failed does not count: the week beside it is asked for", async () => {
    const { scope, next, wait, right, slow, asked } = await opened(team.slice(0, 1));
    slow(500);
    next();
    await wait(100);
    listAllCalendars.mockRejectedValue({ kind: "google", status: 403, message: "closed" });
    void allSettled(signOutFx, { scope, params: "me@x" });
    await wait(1_000);
    expect(asked()).toBe(1);
    next();
    await wait(1_000);
    expect(asked()).toBe(2);
    right();
  });

  it("only a calendar that failed is asked again at the next step", async () => {
    const { next, prev, wait, asked } = await opened(team.slice(0, 3));
    listEvents.mockImplementation(async (id, range) => {
      if (id === team[0].id) throw { kind: "google", status: 503, message: "busy" };
      return weekly(range, id);
    });
    next();
    await wait(1_000);
    expect(asked()).toBe(3);
    prev();
    await wait(1_000);
    expect(listEvents.mock.calls.slice(3).map(([id]) => id)).toEqual([team[0].id]);
  });

  it.each([
    ["is always busy", { kind: "google", status: 500, message: "" }, "me@x"],
    ["is in an account on pause", { kind: "paused", message: "", retryIn: 480_000 }, "work@x"],
    ["is a subscription whose site does not answer", { kind: "network", message: "" }, FEED_ACCOUNT],
    ["is closed for good", { kind: "google", status: 404, message: "" }, "me@x"],
  ])("60 weeks, one a second, stay below 600 requests when one more calendar %s", async (_, failure, account) => {
    const bad = cal(`${account}\u0000bad`, account);
    const { next, wait, asked, scope } = await opened([...team, bad]);
    listEvents.mockImplementation(async (id, range) => {
      if (id === bad.id) throw failure;
      return weekly(range, id);
    });
    for (let step = 0; step < 60; step++) {
      next();
      await wait(1_000);
      expect(scope.getState($events)).toHaveLength(team.length);
      expect(scope.getState($loadError)).toBe(t.errors.calendarsFailed(bad.name));
    }
    expect(asked()).toBeLessThan(600);
  });

  it("a step made while another week was on its way is asked for when that load did not bring it", async () => {
    const { scope, next, wait, slow, asked } = await opened(team.slice(0, 1));
    const saved = scope.getState($range);
    const isLong = (range: DateRange) => range.end.getTime() - range.start.getTime() > 8 * 86_400_000;
    vi.mocked(savedAt).mockImplementation((_, range) => (isLong(range) ? undefined : 1));
    listEvents.mockImplementation(async (id, range) => {
      await new Promise((done) => setTimeout(done, 1_500));
      if (isLong(range) && listEvents.mock.calls.length === 1) throw { kind: "network", message: "" };
      return weekly(range, id);
    });
    slow(0);
    next();
    await wait(1_000);
    next();
    await wait(1_000);
    expect(asked()).toBe(2);
    await wait(6_000);
    expect(scope.getState($range)).not.toEqual(saved);
    expect(scope.getState($events)).toHaveLength(1);
    expect(scope.getState($events)[0].start >= scope.getState($range).start).toBe(true);
    expect(asked()).toBe(3);
  });

  it("a step past what the other calendars have does not wait for the one still on its way", async () => {
    const { next, wait, asked } = await opened(team.slice(0, 2));
    let first = true;
    listEvents.mockImplementation(async (id, range) => {
      if (id !== team[0].id) return weekly(range, id);
      if (first) {
        first = false;
        throw { kind: "google", status: 503, message: "busy" };
      }
      await new Promise((done) => setTimeout(done, 10_000));
      return weekly(range, id);
    });
    for (let i = 0; i < 3; i++) {
      next();
      await wait(1_000);
    }
    expect(asked()).toBe(3);
    next();
    await wait(0);
    expect(listEvents.mock.calls.slice(3).map(([id]) => id)).toEqual([team[0].id, team[1].id]);
  });

  it("the answer for the month does not empty the agenda just switched to, though it does not cover it", async () => {
    const { scope, next, prev, wait, right, slow } = await opened(team.slice(0, 1), "month");
    slow(200);
    prev();
    await wait(1_000);
    const before = scope.getState($events);
    next();
    const month = scope.getState($range);
    await wait(100);
    scopeBind(viewChanged, { scope })("agenda");
    await wait(150);
    expect(scope.getState($range).end > month.end).toBe(true);
    expect(before).not.toEqual([]);
    expect(scope.getState($events)).toBe(before);
    await wait(1_000);
    right();
  });

  describe("a change", () => {
    const changing = async (calendars = team) => {
      const page = await opened(calendars);
      const read = () => listEvents.mock.calls.splice(0).map(([id]) => id);
      const { scope } = page;
      return { ...page, read, written: (event: WrittenEvent) => scopeBind(eventsChanged, { scope })(change(event)), touched: scopeBind(calendarsTouched, { scope }), reread: scopeBind(rereadRequested, { scope }) };
    };
    const at = (h: number) => ({ dateTime: new Date(2026, 10, 12, h).toISOString() });
    const written = (id: string) => ({ calendarId: team[3].id, raw: { id, start: at(9), end: at(10) } });

    it("reads its calendar again, not the other 19, and the events of those stay", async () => {
      const { scope, wait, read, written: write, reread } = await changing();
      listEvents.mockImplementation(async (id, range) => [...weekly(range, id), ev("from Google", id, "me@x", 9, { start: new Date(2026, 10, 12, 9), end: new Date(2026, 10, 12, 10) })]);
      write(written("new"));
      reread();
      await wait(0);
      expect(read()).toEqual([team[3].id]);
      expect(scope.getState($events).map((e) => e.key).filter((key) => key === "from Google")).toHaveLength(1);
      expect(scope.getState($events)).toHaveLength(team.length + 1);
    });

    describe("of a meeting two accounts have, brought to the copy by Google seconds later", () => {
      const [mine, work] = [team[0], cal("work@x\u0000w", "work@x")];
      const meeting = async () => {
        const page = await changing([mine, work, team[1]]);
        const google = { [mine.id]: 9, [work.id]: 9 };
        listEvents.mockImplementation(async (id) =>
          google[id] ? [ev(id, id, id.split("\u0000")[0], 9, { id: "m", iCalUID: "m@g", start: new Date(2026, 10, 12, google[id]), end: new Date(2026, 10, 12, google[id] + 1) })] : []);
        page.reload();
        await page.wait(0);
        page.read();
        const move = async (h: number) => {
          google[mine.id] = h;
          page.written({ calendarId: mine.id, raw: { id: "m", iCalUID: "m@g", start: at(h), end: at(h + 1), attendees: [{ email: work.googleId }] } });
          page.reread();
          await page.wait(0);
        };
        return { ...page, google, move, hours: () => page.scope.getState($events).map((e) => e.start.getHours()) };
      };

      it("the copy moves on screen at once and is read once, some time after the last change", async () => {
        const { google, move, wait, read, written, hours } = await meeting();
        await move(15);
        expect(hours()).toEqual([15]);
        await wait(9_000);
        await move(17);
        await wait(9_000);
        expect(read()).toEqual([mine.id, mine.id]);
        expect(hours()).toEqual([17]);
        google[work.id] = 17;
        await wait(1_000);
        expect(read()).toEqual([work.id]);
        expect(hours()).toEqual([17]);
        written({ calendarId: team[1].id, raw: { id: "x", start: at(9), end: at(10), attendees: [{ email: mine.googleId }] } });
        await wait(30_000);
        expect(read()).toEqual([mine.id, team[1].id]);
      });

      it("a refresh meanwhile brings the old copy back only until then", async () => {
        const { google, move, wait, read, reload, hours } = await meeting();
        await move(15);
        reload();
        await wait(1_000);
        expect(hours()).toEqual([15, 9]);
        google[work.id] = 15;
        read();
        await wait(9_000);
        expect(read()).toEqual([work.id]);
        expect(hours()).toEqual([15]);
      });

      it("a calendar with the copy that was hidden during the change and shown right after is read later too", async () => {
        const { scope, google, move, wait, read, hours } = await meeting();
        const toggle = () => scopeBind(calendarToggled, { scope })(work.id);
        toggle();
        await wait(0);
        await move(15);
        toggle();
        await wait(0);
        expect(hours()).toEqual([15, 9]);
        google[work.id] = 15;
        read();
        await wait(10_000);
        expect(read()).toEqual([work.id]);
        expect(hours()).toEqual([15]);
      });

      it("with the answer lost the copy is read at once and once more later", async () => {
        const { google, wait, read, touched, reread, hours } = await meeting();
        google[mine.id] = 15;
        touched({ calendarIds: [mine.id], id: "m" });
        reread();
        await wait(0);
        expect(read()).toEqual([mine.id, work.id]);
        google[work.id] = 15;
        await wait(10_000);
        expect(read()).toEqual([work.id]);
        expect(hours()).toEqual([15]);
      });
    });

    describe("in a calendar that two accounts have", () => {
      const family = ["me@x", "work@x"].map((account) => cal(`${account}\u0000family`, account, { googleId: "family" }));
      const holding = async (...ids: string[]) => {
        const page = await changing([...family, team[1]]);
        const events = new Set(ids);
        listEvents.mockImplementation(async (id) => (id === team[1].id ? [] : [...events].map((e) => ev(`${id} ${e}`, id, id.split("\u0000")[0], 9, { id: e, iCalUID: `${e}@g` }))));
        page.reload();
        await page.wait(0);
        page.read();
        return { ...page, events, shown: () => page.scope.getState($events).map((e) => [e.id, e.calendarId]) };
      };

      it.each(["answers", "refuses the read"])("a new event made in the account where the calendar is hidden is on screen from the one that shows it, when Google %s", async (google) => {
        const { scope, wait, read, written: write, reread, events, shown } = await holding();
        scopeBind(calendarToggled, { scope })(family[0].id);
        await wait(0);
        read();
        write({ calendarId: family[0].id, raw: { id: "new", iCalUID: "new@g", start: at(9), end: at(10) } });
        if (google === "answers") events.add("new");
        else listEvents.mockRejectedValue({ kind: "google", status: 503, message: "busy" });
        reread();
        await wait(0);
        expect(read()).toEqual([family[1].id]);
        expect(shown()).toEqual([["new", family[1].id]]);
        await wait(30_000);
        expect(read()).toEqual([]);
      });

      it("a deleted event does not come back from the other account, neither while it waits nor after", async () => {
        const { scope, wait, read, touched, reread, events, shown } = await holding("m");
        expect(shown()).toEqual([["m", family[0].id]]);
        const hidden: Hidden = { key: "k", calendarId: family[0].id, id: "m", copies: [] };
        scopeBind(eventsHidden, { scope })([hidden]);
        expect(shown()).toEqual([]);
        scopeBind(calendarToggled, { scope })(family[0].id);
        await wait(0);
        expect(shown()).toEqual([]);
        scopeBind(calendarToggled, { scope })(family[0].id);
        await wait(0);
        scopeBind(eventsChanged, { scope })(deleted({ calendarId: hidden.calendarId, id: "m" }));
        scopeBind(hidingEnded, { scope })(["k"]);
        expect(shown()).toEqual([]);
        events.clear();
        read();
        touched({ calendarIds: [family[0].id], id: "m" });
        reread();
        await wait(0);
        expect(read()).toEqual(family.map((c) => c.id));
      });
    });

    it("one that failed or took an event away reads its calendars too; when nothing was asked of Google nothing is read", async () => {
      const { wait, read, touched, reread } = await changing();
      touched({ calendarIds: [team[1].id, team[2].id], id: "x" });
      reread();
      await wait(0);
      expect(read()).toEqual([team[1].id, team[2].id]);
      reread();
      await wait(0);
      expect(read()).toEqual([]);
    });

    it("made before the last one was read again does not leave that one out", async () => {
      const { wait, slow, read, touched, reread } = await changing();
      slow(500);
      for (const { id } of team.slice(0, 2)) {
        touched({ calendarIds: [id] });
        reread();
        await wait(100);
      }
      await wait(1_000);
      expect(read()).toEqual([team[0].id, team[0].id, team[1].id]);
    });

    it("made during a refresh: an answer asked for before it does not count, and a refresh cut short is made up for", async () => {
      const { wait, slow, read, reload, touched, reread } = await changing(team.slice(0, 3));
      slow(500);
      reload();
      await wait(100);
      touched({ calendarIds: [team[1].id] });
      await wait(1_000);
      expect(read()).toHaveLength(3);
      reread();
      await wait(1_000);
      expect(read()).toEqual([team[1].id]);
      reload();
      await wait(100);
      reread();
      await wait(1_000);
      expect(read()).toHaveLength(6);
      reread();
      await wait(1_000);
      expect(read()).toEqual([]);
    });

    it("a late answer to a refresh it cut short is never taken for the one to the next refresh", async () => {
      const { scope, wait, slow, right, reload, reread } = await changing(team.slice(0, 1));
      listEvents.mockImplementationOnce(async () => {
        await new Promise((done) => setTimeout(done, 300));
        return [ev("late", team[0].id, "me@x", 9, { start: new Date(2026, 10, 12, 9), end: new Date(2026, 10, 12, 10) })];
      });
      slow(1_000);
      reload();
      reread();
      reload();
      await wait(500);
      expect(scope.getState($events).map((e) => e.key)).not.toContain("late");
      await wait(1_000);
      right();
    });

    it("asks a calendar without an answer along, and what is on screen of a calendar that fails then stays", async () => {
      const { scope, wait, read, reload, touched, reread } = await changing(team.slice(0, 3));
      listEvents.mockImplementation(async (id, range) => {
        if (id === team[0].id) throw { kind: "google", status: 503, message: "busy" };
        return weekly(range, id);
      });
      reload();
      await wait(0);
      read();
      touched({ calendarIds: [team[2].id] });
      reread();
      await wait(0);
      expect(read()).toEqual([team[0].id, team[2].id]);
      expect(scope.getState($loadError)).toBe(t.errors.calendarsFailed(team[0].name));
      expect(scope.getState($events)).toHaveLength(3);
    });

    it("leaves the weeks beside the one on screen known for the other calendars", async () => {
      const { next, wait, right, read, touched, reread } = await changing(team.slice(0, 3));
      next();
      await wait(1_000);
      read();
      touched({ calendarIds: [team[1].id] });
      reread();
      await wait(0);
      next();
      await wait(1_000);
      expect(read()).toEqual([team[1].id, team[1].id]);
      right();
    });

    it("a move that failed puts the event back without a request when Google was not asked", async () => {
      const { scope, wait, right, read, reread } = await changing(team.slice(0, 1));
      const [event] = scope.getState($events);
      scopeBind(eventShifted, { scope })({ key: event.key, start: new Date(2026, 10, 13, 9), end: new Date(2026, 10, 13, 10) });
      reread();
      await wait(0);
      expect(scope.getState($events)[0].start).toEqual(event.start);
      expect(read()).toEqual([]);
      right();
    });

    it("a deletion taken back shows the event of another week too, without a request", async () => {
      const { scope, next, wait, right, read, reread } = await changing(team.slice(0, 1));
      const [event] = scope.getState($events);
      const hidden: Hidden = { key: "k", calendarId: team[0].id, id: event.id, copies: [] };
      scopeBind(eventsHidden, { scope })([hidden]);
      next();
      await wait(1_000);
      read();
      scopeBind(eventsRestored, { scope })({ hidden, events: [] });
      scopeBind(prevClicked, { scope })();
      reread();
      await wait(1_000);
      expect(read()).toEqual([]);
      right();
    });

    it("a deletion names the calendars of the meeting's copies in other accounts, also when it failed", async () => {
      for (const answer of [async () => undefined, () => Promise.reject({ kind: "google", status: 500, message: "" })]) {
        const scope = fork({ handlers: [noRetry, [deleteFx, answer]] });
        const touched = vi.fn();
        const off = createWatch({ unit: calendarsTouched, scope, fn: touched });
        const alsoIn = [{ calendarId: "work@x", id: "copy" }];
        await allSettled(deleteFx, { scope, params: { draft: { ...fromEvent(ev("e", team[0].id, "me@x")), id: "e", alsoIn }, scope: "this" } });
        await allSettled(deleteFx, { scope, params: { draft: { ...fromEvent(ev("e", team[0].id, "me@x")), id: "e" }, scope: "this" } });
        off();
        expect(touched.mock.calls).toEqual([[{ calendarIds: ["work@x"] }], [{ calendarIds: [] }]]);
      }
    });
  });

  it("hiding the last calendar on screen leaves no events", async () => {
    const { scope, wait } = await opened(team.slice(0, 1));
    expect(scope.getState($events)).toHaveLength(1);
    scopeBind(calendarToggled, { scope })(team[0].id);
    await wait(1_000);
    expect(scope.getState($visibleCalendars)).toEqual([]);
    expect(scope.getState($events)).toEqual([]);
  });

  it("a calendar hidden while the only other one is on pause leaves the screen at once", async () => {
    const work = cal("work@x\u0000w", "work@x");
    const { scope, next, wait } = await opened([team[0], work], "month");
    const shown = () => [...new Set(scope.getState($events).map((e) => e.calendarId))];
    listEvents.mockImplementation(async (id, range) => {
      if (id === work.id) throw { kind: "paused", message: "", retryIn: 480_000 };
      return weekly(range, id);
    });
    next();
    await wait(1_000);
    expect(shown()).toEqual([team[0].id]);
    scopeBind(calendarToggled, { scope })(team[0].id);
    await wait(1_000);
    expect(shown()).toEqual([]);
  });

  it("a load that failed takes nothing of the calendars still on screen away", async () => {
    const { scope, next, wait } = await opened(team.slice(0, 2));
    const before = scope.getState($events);
    listEvents.mockRejectedValue({ kind: "google", status: 503, message: "busy" });
    next();
    await wait(1_000);
    expect(scope.getState($loadError)).not.toBeNull();
    expect(scope.getState($events)).toEqual(before);
  });

  it("a quick look at the agenda and back takes no event of the week off the screen, not even for a moment", async () => {
    const { scope, wait, right, slow } = await opened(team.slice(0, 1));
    const view = scopeBind(viewChanged, { scope });
    const week = scope.getState($events);
    expect(week.map((e) => e.start < scope.getState($now))).toEqual([true]);
    const shown: CalendarEvent[][] = [];
    const off = createWatch({ unit: $events, scope, fn: (events) => shown.push(events) });
    slow(250);
    view("agenda");
    await wait(100);
    view("week");
    await wait(2_000);
    off();
    expect(shown.filter((events) => !events.some((e) => e.key === week[0].key))).toEqual([]);
    right();
  });

  it("the answer for the week before shows what it has for the one on screen, though a calendar failed", async () => {
    const { scope, next, wait } = await opened(team.slice(0, 2));
    listEvents.mockImplementation(async (id, range) => {
      await new Promise((done) => setTimeout(done, 1_500));
      if (id === team[0].id) throw { kind: "google", status: 503, message: "busy" };
      return weekly(range, id);
    });
    next();
    await wait(1_000);
    next();
    await wait(600);
    expect(scope.getState($events).map((e) => e.key)).toEqual(weekly(scope.getState($range), team[1].id).map((e) => e.key));
  });

  it("a calendar that failed in a refresh stays named at the next step, with the saved change it does not show, and is asked again", async () => {
    const { scope, next, reload, wait } = await opened(team.slice(0, 2));
    next();
    await wait(1_000);
    listEvents.mockImplementation(async (id, range) => {
      if (id === team[0].id) throw { kind: "paused", message: "", retryIn: 480_000 };
      return weekly(range, id);
    });
    const start = { dateTime: scope.getState($range).start.toISOString() };
    scopeBind(eventsChanged, { scope })(change({ calendarId: team[0].id, raw: { id: "s", start, end: start, recurrence: ["RRULE:FREQ=DAILY"] } }));
    reload();
    await wait(1_000);
    const banner = `${t.errors.calendarsFailed(team[0].name)} · ${t.errors.savedShownLater}`;
    expect(scope.getState($loadError)).toBe(banner);
    listEvents.mockClear();
    next();
    await wait(1_000);
    expect(listEvents.mock.calls.map(([id]) => id)).toContain(team[0].id);
    expect(scope.getState($loadError)).toBe(banner);
  });

  it("a load that ends while the pages are being turned asks for nothing until they stop", async () => {
    const { next, wait, right, asked } = await opened(team.slice(0, 1));
    listEvents.mockImplementation(async (id, range) => {
      await new Promise((done) => setTimeout(done, 300));
      return weekly(range, id);
    });
    next();
    for (let i = 0; i < 10; i++) {
      await wait(100);
      next();
    }
    expect(asked()).toBe(1);
    await wait(2_000);
    expect(asked()).toBe(2);
    right();
  });

  it("a step back during a load for another week shows its events, and the late answer does not take them away", async () => {
    const { next, prev, wait, right, slow, asked } = await opened(team.slice(0, 1));
    next();
    await wait(1_000);
    slow(4_000);
    for (let i = 0; i < 3; i++) {
      next();
      await wait(500);
    }
    expect(asked()).toBe(2);
    for (let i = 0; i < 4; i++) {
      prev();
      await wait(500);
    }
    right();
    await wait(5_000);
    right();
    expect(asked()).toBe(2);
  });

  it("an event waiting for its deletion stays off a week shown without a request", async () => {
    const { scope, next, prev, wait } = await opened(team.slice(0, 1));
    next();
    await wait(1_000);
    const [gone] = scope.getState($events);
    scopeBind(eventsHidden, { scope })([{ key: "k", calendarId: gone.calendarId, id: gone.id, copies: [] }]);
    prev();
    await wait(1_000);
    expect(scope.getState($events)).toHaveLength(1);
    next();
    expect(scope.getState($events)).toEqual([]);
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

  it("a held arrow turns the page at every step and loads only where it started and where it stopped", async () => {
    const read = vi.fn(async ({ id }: { id: number; range: unknown }) => ({ events: [], failed: [], lost: false, id }));
    const scope = fork({ handlers: [noRetry, [fetchStatusFx, async () => signedIn], [fetchCalendarsFx, async () => ({ calendars: [cal("personal", "me@x")], failed: [], lost: [] })], [fetchEventsFx, read]] });
    await allSettled(fetchStatusFx, { scope });
    vi.useFakeTimers();
    try {
      read.mockClear();
      const next = scopeBind(nextClicked, { scope });
      next();
      const first = scope.getState($range);
      await vi.advanceTimersByTimeAsync(0);
      expect(scope.getState($loading)).toBe(false);
      for (let step = 0; step < 20; step++) {
        const before = scope.getState($range);
        next();
        expect(scope.getState($range).start > before.start).toBe(true);
        await vi.advanceTimersByTimeAsync(50);
      }
      expect(read).toHaveBeenCalledTimes(1);
      expect(scope.getState($loading)).toBe(true);
      await vi.runAllTimersAsync();
      expect(read.mock.calls.map(([p]) => p.range)).toEqual([first, scope.getState($range)]);
      expect(scope.getState($loading)).toBe(false);
    } finally {
      vi.useRealTimers();
    }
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
    const [lunch, late] = ["lunch", "late lunch"].map((id) => ev(id, "owner", "me@x"));
    const scope = fork({
      values: [[$events, [lunch]]],
      handlers: [noRetry, [signOutFx, () => Promise.reject({ kind: "unavailable", message: "locked" })], [fetchStatusFx, () => null],
        [fetchCalendarsFx, () => new Promise(() => {})],
        [fetchEventsFx, async ({ id }: { id: number }) => ({ events: [], failed: [], lost: false, id, cachedAt: { "me@x": 5 } })], [searchFx, async ({ id }: { id: number }) => ({ id, results: [late], failed: [] })],
        [persistDeleteFx, () => undefined], [undoTimerFx, () => -1]],
    });
    await allSettled(queryChanged, { scope, params: "lunch" });
    await allSettled(searchRequested, { scope });
    await allSettled(taskDragStarted, { scope, params: task });
    await allSettled(deleteRequested, { scope, params: { draft: { id: "lunch", calendarId: "owner", title: "lunch" } as EventDraft, scope: "this", event: lunch } });
    void allSettled(fetchEventsFx, { scope, params: { calendars: [], range, id: 1 } });
    await vi.waitFor(() => expect(scope.getState($cachedEventsAt)).toBe(5));
    for (const params of ["me@x", undefined]) {
      void allSettled(signOutFx, { scope, params });
      await new Promise((done) => setTimeout(done));
      expect(scope.getState($query)).toBe("lunch");
      expect(scope.getState($results)).toEqual([late]);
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

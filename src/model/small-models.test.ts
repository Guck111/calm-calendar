// Small models with a stored setting: rating card, second time zone, side panel, welcome card, offline note, quick add
import { allSettled, createWatch, fork } from "effector";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppError, EventDraft } from "@/shared/api/types";
import { t } from "@/shared/i18n";
import { logError } from "@/shared/lib/log";

const googleRequest = vi.hoisted(() => vi.fn());
vi.mock("@/shared/api/bridge", async (original) => ({ ...(await original<typeof import("@/shared/api/bridge")>()), googleRequest }));
vi.mock("@/shared/api/store", () => ({ isStoreBuild: vi.fn(async () => true), requestStoreRating: vi.fn(async () => Promise.reject(new Error("no store"))) }));
vi.mock("@/shared/lib/log", async (original) => ({ ...(await original<typeof import("@/shared/lib/log")>()), logError: vi.fn() }));

let stored: Map<string, string>;
beforeEach(() => {
  stored = new Map();
  vi.stubGlobal("localStorage", { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => void stored.set(k, v) });
  vi.resetModules();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  vi.useRealTimers();
});
const store = (items: Record<string, unknown>) => {
  for (const [k, v] of Object.entries(items)) stored.set(k, JSON.stringify(v));
};

describe("rating card", () => {
  beforeEach(() => void vi.stubGlobal("window", new EventTarget()));

  it("a valid stored state is kept, anything else starts today unanswered", async () => {
    store({ "calm.rating": { since: "2026-01-01", answered: true } });
    expect((await import("./rating")).$ratingState.getState()).toEqual({ since: "2026-01-01", answered: true });
    for (const bad of [{ since: 1, answered: true }, { since: "2026-01-01", answered: "yes" }, "x", null]) {
      vi.resetModules();
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date(2026, 10, 4, 12));
      store({ "calm.rating": bad });
      expect((await import("./rating")).$ratingState.getState()).toEqual({ since: "2026-11-04", answered: false });
      vi.useRealTimers();
    }
  });

  it("is due only in the Store build, after the check at start; the answer is saved; a failed Store dialog is logged", async () => {
    store({ "calm.rating": { since: "2026-01-01", answered: false }, "calm.welcome": true });
    const rating = await import("./rating");
    const { appStarted } = await import("./auth");
    const scope = fork({ handlers: [[(await import("./auth")).fetchStatusFx, async () => ({ clientSource: "file", accounts: [] })]] });
    expect(scope.getState(rating.$ratingOpen)).toBe(false);
    await allSettled(appStarted, { scope });
    expect(scope.getState(rating.$ratingOpen)).toBe(true);
    await allSettled(rating.rateClicked, { scope });
    expect(scope.getState(rating.$ratingOpen)).toBe(false);
    expect(JSON.parse(stored.get("calm.rating") ?? "{}")).toMatchObject({ answered: true });
    expect(vi.mocked(logError)).toHaveBeenCalledWith("store rating failed", expect.any(Error));
  });
});

describe("calendars switched off", () => {
  const polish = (language: string, account = "me@x") => `${account}\u0000${language}.polish#holiday@group.v.calendar.google.com`;
  const inAccount = "me@x\u0000polish#holiday@group.v.calendar.google.com";
  const anyAccount = "polish#holiday@group.v.calendar.google.com";
  const saved = () => JSON.parse(stored.get("calm.calendarVisibility") ?? "null");
  const atStart = async () => (await import("./calendars")).$visibility.getState();

  it("holidays hidden in an older version are hidden for every language and account, for the small windows too", async () => {
    const sport = { "me@x\u0000ru.sport": false };
    store({ "calm.calendarVisibility": { [polish("ru")]: false, [polish("en")]: true, ...sport } });
    const kept = { [anyAccount]: false, [polish("ru")]: false, [polish("en")]: true, ...sport };
    expect(await atStart()).toEqual(kept);
    expect(saved()).toEqual(kept);
  });

  it.each<[string, Record<string, boolean>, boolean | undefined]>([
    ["hidden for every language of one account", { [inAccount]: false }, false],
    ["shown again after it was kept for every language", { [polish("ru")]: false, [inAccount]: true }, true],
    ["hidden after it was kept for every language", { [polish("ru")]: true, [inAccount]: false }, false],
    ["hidden in one of two accounts", { [polish("ru", "a@x")]: false, [polish("ru", "b@x")]: true }, false],
    ["hidden in another language only", { [polish("en")]: false }, undefined],
  ])("holidays %s", async (_, before, expected) => {
    store({ "calm.calendarVisibility": before });
    expect((await atStart())[anyAccount]).toBe(expected);
  });

  it("a choice made after the update stays", async () => {
    const chosen = { [polish("ru")]: false, [inAccount]: false, [anyAccount]: true };
    store({ "calm.calendarVisibility": chosen });
    expect(await atStart()).toEqual(chosen);
  });

  it("nothing is written when there is nothing to keep", async () => {
    expect(await atStart()).toEqual({});
    expect(saved()).toBeNull();
  });
});

describe("second time zone", () => {
  it("only a real zone and an explicit 'on' are taken", async () => {
    const { parseSecondZone } = await import("./zones");
    expect(parseSecondZone({ enabled: true, zone: "Asia/Tokyo" })).toEqual({ enabled: true, zone: "Asia/Tokyo" });
    expect(parseSecondZone({ enabled: "true", zone: "Mars/Base" })).toEqual({ enabled: false, zone: "UTC" });
    expect(parseSecondZone(undefined)).toEqual({ enabled: false, zone: "UTC" });
  });

  it("is off by default, follows changes, is saved and re-read from another window", async () => {
    const zones = await import("./zones");
    const scope = fork();
    expect(scope.getState(zones.$secondZone)).toBeNull();
    await allSettled(zones.secondZoneChanged, { scope, params: { zone: "Asia/Tokyo" } });
    expect(scope.getState(zones.$secondZone)).toBeNull();
    await allSettled(zones.secondZoneChanged, { scope, params: { enabled: true } });
    expect(scope.getState(zones.$secondZone)).toBe("Asia/Tokyo");
    expect(JSON.parse(stored.get("calm.secondZone") ?? "{}")).toEqual({ enabled: true, zone: "Asia/Tokyo" });
    store({ "calm.secondZone": { enabled: true, zone: "Europe/Lisbon" } });
    zones.secondZoneSetting.reread();
    expect(zones.$secondZone.getState()).toBe("Europe/Lisbon");
  });
});

describe("side panel", () => {
  it("in a wide window it is pinned unless stored as hidden, and the choice is saved", async () => {
    store({ "calm.sidebar": false });
    const sidebar = await import("./sidebar");
    const scope = fork();
    expect(scope.getState(sidebar.$sidebar)).toEqual({ shown: false, over: false });
    await allSettled(sidebar.sidebarToggled, { scope });
    expect(scope.getState(sidebar.$sidebar)).toEqual({ shown: true, over: false });
    expect(stored.get("calm.sidebar")).toBe("true");
  });

  it("a narrow window starts with the panel pulled in and follows the window width", async () => {
    let listener!: (e: { matches: boolean }) => void;
    const matchMedia = vi.fn(() => ({ matches: true, addEventListener: (_: string, f: typeof listener) => (listener = f) }));
    vi.stubGlobal("window", { matchMedia });
    const sidebar = await import("./sidebar");
    expect(matchMedia).toHaveBeenCalledWith("(max-width: 960px)");
    expect(sidebar.$sidebar.getState()).toEqual({ shown: false, over: true });
    listener({ matches: false });
    expect(sidebar.$sidebar.getState()).toEqual({ shown: true, over: false });
  });
});

describe("welcome card", () => {
  it("shows until closed once, then only on request", async () => {
    const first = await import("./welcome");
    const scope = fork();
    expect(scope.getState(first.$welcomeOpen)).toBe(true);
    await allSettled(first.welcomeClosed, { scope });
    expect(stored.get("calm.welcome")).toBe("true");
    vi.resetModules();
    expect((await import("./welcome")).$welcomeOpen.getState()).toBe(false);
  });
});

describe("offline note", () => {
  it("follows the cache's connection state and says how old the data is", async () => {
    const connection = await import("./connection");
    const cache = await import("@/shared/api/cache");
    const at = new Date(2026, 10, 4, 9, 30).getTime();
    cache.savedAnswerShown("me@x", at, true);
    expect(connection.$offlineSince.getState()).toBe(at);
    expect(connection.$offlineText.getState()).toBe(connection.offlineText(at));
    cache.markOnline();
    expect(connection.$offlineText.getState()).toBeNull();
  });

  it("says only how old the data is when saved data is shown with the network working", async () => {
    const connection = await import("./connection");
    const at = new Date(2026, 10, 4, 9, 30).getTime();
    const scope = fork({ values: [[connection.$cachedCalendarsAt, at]] });
    expect(scope.getState(connection.$offlineText)).toBe(connection.savedDataText(at));
    const now = new Date(2026, 10, 4, 12);
    expect(connection.savedDataText(at, now)).toBe(t.errors.savedData("09:30"));
    expect(connection.savedDataText(new Date(2026, 10, 2, 9, 30).getTime(), now)).toMatch(/, 09:30/);
  });

  it("names the day when it isn't today", async () => {
    const { offlineText } = await import("./connection");
    const now = new Date(2026, 10, 4, 12);
    expect(offlineText(new Date(2026, 10, 4, 9, 30).getTime(), now)).toBe(t.errors.offline("09:30"));
    expect(offlineText(new Date(2026, 10, 2, 9, 30).getTime(), now)).toMatch(/^.+, 09:30/);
    expect(offlineText(new Date(2026, 10, 2, 9, 30).getTime(), now)).not.toBe(t.errors.offline("09:30"));
  });
});

describe("quick add model", () => {
  const draft: EventDraft = {
    calendarId: "me@x\u0000primary", title: "x", allDay: false, startDate: "2026-11-11", startTime: "09:00", endDate: "2026-11-11", endTime: "10:00",
    location: "", description: "", recurrence: [],
  };
  const OFFLINE: AppError = { kind: "network", message: "offline" };
  beforeEach(() => void googleRequest.mockReset().mockResolvedValue({ id: "made" }));

  it("saves through the API and reloads; an expired sign-in ends the session", async () => {
    const quick = await import("./quick");
    const { rereadRequested } = await import("./events");
    const { fetchStatusFx, sessionLost } = await import("./auth");
    const scope = fork();
    const reloads = vi.fn();
    createWatch({ unit: rereadRequested, fn: reloads, scope });
    await allSettled(quick.quickCreateFx, { scope, params: draft });
    expect(googleRequest.mock.calls).toEqual([["me@x", "POST", "/calendar/v3/calendars/primary/events", undefined, expect.objectContaining({ summary: "x" })]]);
    expect(reloads).toHaveBeenCalledTimes(1);
    for (const [error, times] of [[{ kind: "not_signed_in", message: "expired" }, 1], [OFFLINE, 0]] as const) {
      googleRequest.mockRejectedValue(error);
      const failing = fork({ handlers: [[fetchStatusFx, async () => ({ clientSource: "file" as const, accounts: [] })]] });
      const lost = vi.fn();
      createWatch({ unit: sessionLost, fn: lost, scope: failing });
      await allSettled(quick.quickCreateFx, { scope: failing, params: draft });
      expect(lost).toHaveBeenCalledTimes(times);
    }
  });

  it("an event a small window asks for is added, answered and counted once; examples and real accounts do not mix", async () => {
    const { quickAsked } = await import("./quick");
    const { $status } = await import("./auth");
    const { DEMO } = await import("@/shared/api/demo");
    const asked = { id: "1", at: Date.now(), draft: { ...draft, creation: { id: "abc12", calendarId: draft.calendarId, tried: [] } } };
    const inMain = (email: string) => fork({ values: [[$status, { clientSource: "file" as const, accounts: [{ email, signedIn: true, features: [] }] }]] });
    await allSettled(quickAsked, { scope: inMain(DEMO), params: asked as never });
    expect(googleRequest).not.toHaveBeenCalled();
    const example = { ...asked, draft: { ...asked.draft, calendarId: `${DEMO}\u0000sample`, creation: undefined } };
    await allSettled(quickAsked, { scope: inMain("me@x"), params: example as never });
    expect(googleRequest).not.toHaveBeenCalled();
    await allSettled(quickAsked, { scope: inMain(DEMO), params: example as never });
    expect(googleRequest.mock.calls).toEqual([[DEMO, "POST", "/calendar/v3/calendars/sample/events", undefined, expect.objectContaining({ summary: "x" })]]);
    googleRequest.mockClear();
    await allSettled(quickAsked, { scope: inMain("me@x"), params: asked as never });
    expect(googleRequest.mock.calls).toEqual([["me@x", "POST", "/calendar/v3/calendars/primary/events", undefined, expect.objectContaining({ summary: "x", id: "abc12" })]]);
  });

  it("an event of a small window leaves the failure this window tells of in its bar", async () => {
    const { quickAsked } = await import("./quick");
    const { $status } = await import("./auth");
    const { $actionError, actionFailed, calendarsTouched, rereadRequested } = await import("./events");
    const scope = fork({ values: [[$status, { clientSource: "file" as const, accounts: [{ email: "me@x", signedIn: true, features: [] }] }]] });
    await allSettled(actionFailed, { scope, params: "the move failed" });
    const calls: unknown[] = [];
    createWatch({ unit: calendarsTouched, fn: (calendars) => calls.push(calendars), scope });
    createWatch({ unit: rereadRequested, fn: () => calls.push("read again"), scope });
    await allSettled(quickAsked, { scope, params: { id: "1", at: Date.now(), draft: { ...draft, creation: { id: "abc12", calendarId: draft.calendarId, tried: [] } } } as never });
    expect(googleRequest).toHaveBeenCalledTimes(1);
    expect(scope.getState($actionError)).toBe("the move failed");
    // its calendar is read again, for that window too
    expect(calls).toEqual([{ calendarIds: [draft.calendarId] }, "read again"]);
  });

  it.each([
    ["may be in Google after a lost answer", OFFLINE, true],
    ["was refused", { kind: "google", status: 403, message: "not allowed" } as AppError, false],
  ])("the calendar of a small window's event that %s is read again only if the event may be there", async (_, error, isRead) => {
    const { quickAsked } = await import("./quick");
    const { calendarsTouched } = await import("./events");
    googleRequest.mockRejectedValue(error);
    const scope = fork();
    const touched: unknown[] = [];
    createWatch({ unit: calendarsTouched, fn: (calendars) => touched.push(calendars), scope });
    await allSettled(quickAsked, { scope, params: { id: "1", at: Date.now(), draft: { ...draft, creation: { id: "abc12", calendarId: draft.calendarId, tried: [] } } } as never });
    expect(googleRequest).toHaveBeenCalled();
    expect(touched).toEqual(isRead ? [{ calendarIds: [draft.calendarId] }] : []);
  });

  it("the calendar is read again when the event of a failed save may be in Google, not after a refusal", async () => {
    const { quickCreateFx } = await import("./quick");
    const { scheduleTaskFx } = await import("./task-drag");
    const { rereadRequested } = await import("./events");
    for (const [fx, params] of [[quickCreateFx, draft], [scheduleTaskFx, { draft, task: {}, day: "2026-11-11" }]] as const) {
      for (const [error, times] of [[OFFLINE, 1], [{ kind: "google", status: 403, message: "not allowed" }, 0]] as const) {
        googleRequest.mockRejectedValue(error);
        const scope = fork();
        const reloads = vi.fn();
        createWatch({ unit: rereadRequested, fn: reloads, scope });
        await allSettled(fx as typeof quickCreateFx, { scope, params: params as never });
        expect(reloads).toHaveBeenCalledTimes(times);
      }
    }
  });
});

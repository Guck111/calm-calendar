// @vitest-environment jsdom
// One account of two does not answer: the computer did not give out its saved sign-in, or there is no network.
// Only Google is faked, so the saved answers, the main window and the widget are the real ones
import { allSettled, fork, type Scope } from "effector";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearCache, markOnline } from "@/shared/api/cache";
import { googleRequest } from "@/shared/api/bridge";
import { received } from "@/shared/api/schedule";
import type { AppError, Feature } from "@/shared/api/types";
import { $loadFailed, $upcoming, fetchStatusFx as widgetStatusFx, scheduleShared } from "@/widget/model";
import { fetchStatusFx, signInFx, signOutFx } from "./auth";
import { $calendars } from "./calendars";
import { $cachedEventsAt, $offlineSince, $offlineText, savedDataText } from "./connection";
import { $events, $loadError, refreshRequested } from "./events";
import { scheduleAsked, shareScheduleFx, windowsShown } from "./schedule";
import { retryFx } from "./sync";
import { $taskLists, $tasks } from "./tasks";
import { fetchTasksFx, syncTasksFx } from "./tasks-requests";
import { taskSavedElsewhere, tasksRefreshClicked, tasksRetryFx, tasksSyncDue } from "./tasks-reading";
import "./tasks-shared";

vi.mock("@/shared/api/bridge", async (original) => ({ ...(await original<typeof import("@/shared/api/bridge")>()), googleRequest: vi.fn() }));

const ME = "me@x";
const WORK = "work@x";
const google = vi.mocked(googleRequest);
let failing: Partial<Record<string, AppError["kind"]>> = {};
let empty: string[] = [];
let accounts: { email: string; signedIn: boolean; features: Feature[] }[] = [];

const answer = async (account: string, _method: string, path: string): Promise<unknown> => {
  const kind = failing[account] ?? (path.startsWith("/tasks/") ? failing[`${account} tasks`] : undefined);
  if (kind) throw { kind, message: kind };
  if (path.endsWith("/calendarList")) return { items: [{ id: "c", summary: account, accessRole: "owner", selected: true }] };
  if (path.endsWith("/lists")) return { items: [{ id: "mine", title: "Mine", updated: "2026-12-01T10:00:00.000Z" }] };
  if (path.startsWith("/tasks/")) return { items: [{ id: "bank", title: "Bank", status: "needsAction", position: "1", updated: "2026-12-01T10:00:00.000Z" }] };
  if (empty.includes(account)) return { items: [] };
  const start = new Date(Date.now() + 3_600_000).toISOString();
  return { items: [{ id: "e", summary: `${account} meeting`, start: { dateTime: start }, end: { dateTime: start } }] };
};

beforeEach(() => {
  failing = {};
  empty = [];
  accounts = [ME, WORK].map((email) => ({ email, signedIn: true, features: [] }));
  clearCache();
  markOnline();
  google.mockImplementation(answer as typeof googleRequest);
});
afterEach(() => {
  vi.clearAllMocks();
  vi.useRealTimers();
});

const nextTurn = () => new Promise((done) => setTimeout(done));

const status = async () => ({ clientSource: "file" as const, accounts });
const opened = async (handlers: unknown[] = []) => {
  const scope = fork({ handlers: [[fetchStatusFx, status], [retryFx, () => Promise.reject(new Error("no retry here"))], ...handlers] as never });
  await allSettled(fetchStatusFx, { scope });
  return scope;
};
/** the main window with the widget on screen; what the widget shows of its messages */
const withWidget = async () => {
  const widget = fork({ handlers: [[widgetStatusFx, status]] });
  await allSettled(widgetStatusFx, { scope: widget });
  const main = await opened([[shareScheduleFx, (schedule: object) => allSettled(scheduleShared, { scope: widget, params: received(JSON.parse(JSON.stringify(schedule))) })]]);
  await allSettled(windowsShown, { scope: main, params: { widget: true, agenda: false, number: 1 } });
  await allSettled(scheduleAsked, { scope: main, params: {} });
  return { main, inWidget: () => ({ accounts: widget.getState($upcoming).map((e) => e.account).sort(), failed: widget.getState($loadFailed) }) };
};
const shown = (scope: Scope) => scope.getState($events).map((e) => e.account).sort();

describe("an account that does not answer for a moment", () => {
  it.each(["network", "unavailable"] as const)("keeps its events on screen beside the others (%s)", async (kind) => {
    const scope = await opened();
    failing[WORK] = kind;
    await allSettled(refreshRequested, { scope });
    expect(scope.getState($calendars).map((c) => c.account)).toEqual([ME, WORK]);
    expect(shown(scope)).toEqual([ME, WORK]);
    expect(scope.getState($loadError)).toBeNull();
  });

  it("the main window says how old the events are, and not that there is no network", async () => {
    const scope = await opened();
    failing = { [ME]: "unavailable", [WORK]: "unavailable" };
    await allSettled(refreshRequested, { scope });
    expect(scope.getState($offlineText)).toBe(savedDataText(scope.getState($cachedEventsAt)!));
    failing = {};
    await allSettled(refreshRequested, { scope });
    expect(scope.getState($offlineText)).toBeNull();
  });

  it.each(["network", "unavailable"] as const)("at the start of the app shows what was saved (%s)", async (kind) => {
    await opened();
    failing = { [ME]: kind, [WORK]: kind };
    expect(shown(await opened())).toEqual([ME, WORK]);
  });

  it.each(["network", "unavailable"] as const)("keeps its events in the widget and the tray agenda (%s)", async (kind) => {
    const { main, inWidget } = await withWidget();
    failing[WORK] = kind;
    await allSettled(refreshRequested, { scope: main });
    expect(inWidget()).toEqual({ accounts: [ME, WORK], failed: false });
  });

  it("with nothing saved, an account whose list of calendars did not come is told in the widget and the tray agenda until it does", async () => {
    failing = { [WORK]: "unavailable" };
    const { main, inWidget } = await withWidget();
    expect(inWidget()).toEqual({ accounts: [ME], failed: true });
    await allSettled(refreshRequested, { scope: main });
    expect(inWidget().failed).toBe(true);
    failing = {};
    await allSettled(refreshRequested, { scope: main });
    expect(inWidget()).toEqual({ accounts: [ME, WORK], failed: false });
    google.mockImplementation((async (account: string, method: string, path: string) => {
      if (account === WORK && path.endsWith("/calendarList")) throw { kind: "google", status: 503, message: "busy" };
      return answer(account, method, path);
    }) as typeof googleRequest);
    await allSettled(refreshRequested, { scope: main });
    expect(inWidget()).toEqual({ accounts: [ME, WORK], failed: false });
  });

  it("with nothing saved, a day without events of the others is not an empty day in the widget and the tray agenda", async () => {
    empty = [ME];
    google.mockImplementation((async (account: string, method: string, path: string) => {
      if (account === WORK && path.endsWith("/events")) throw { kind: "unavailable", message: "locked" };
      return answer(account, method, path);
    }) as typeof googleRequest);
    const { main, inWidget } = await withWidget();
    expect(inWidget()).toEqual({ accounts: [], failed: true });
    google.mockImplementation(answer as typeof googleRequest);
    await allSettled(refreshRequested, { scope: main });
    expect(inWidget().failed).toBe(false);
  });

  it("the tasks of an account are read again a minute later, also when saved ones were shown", async () => {
    accounts = [{ email: ME, signedIn: true, features: ["tasks"] }];
    await opened();
    failing[`${ME} tasks`] = "unavailable";
    let minute = () => {};
    const wait = vi.fn(() => new Promise<void>((done) => (minute = done)));
    const scope = fork({ handlers: [[fetchStatusFx, status], [retryFx, () => Promise.reject(new Error("no retry here"))], [tasksRetryFx, wait]] as never });
    const done = allSettled(fetchStatusFx, { scope });
    await vi.waitFor(() => expect(wait).toHaveBeenCalledTimes(1));
    expect(scope.getState($tasks).map((x) => x.title)).toEqual(["Bank"]);
    minute();
    await vi.waitFor(() => expect(wait).toHaveBeenCalledTimes(2));
    failing = {};
    google.mockClear();
    minute();
    await done;
    expect(google.mock.calls.filter(([, , path]) => path.startsWith("/tasks/"))).not.toEqual([]);
    expect(wait).toHaveBeenCalledTimes(2);
  });
});

describe("the tasks of two accounts, one of them silent", () => {
  const asked = (account: string) => google.mock.calls.filter(([a, , path]) => a === account && path.startsWith("/tasks/")).length;
  beforeEach(() => void (accounts = [ME, WORK].map((email) => ({ email, signedIn: true, features: ["tasks"] }))));

  it("are asked of the silent one alone, five times with growing pauses, and then wait for the hourly read", async () => {
    const start = new Date(2026, 11, 20, 12).getTime();
    vi.useFakeTimers({ toFake: ["Date"], now: start });
    await opened();
    failing[`${WORK} tasks`] = "unavailable";
    google.mockClear();
    google.mockImplementation((async (account: string, method: string, path: string) => {
      if (account === ME) await new Promise((done) => setTimeout(done, 5));
      return answer(account, method, path);
    }) as typeof googleRequest);
    const wait = vi.fn(async ({ after }: { after: number }) => void vi.setSystemTime(Date.now() + after));
    const scope = await opened([[tasksRetryFx, wait]]);
    expect(wait.mock.calls.map(([{ after }]) => after / 60_000)).toEqual([1, 2, 4, 8, 16]);
    expect(asked(ME)).toBe(3);
    vi.setSystemTime(start + 56 * 60_000);
    await allSettled(tasksSyncDue, { scope });
    expect(wait).toHaveBeenCalledTimes(10);
    expect(asked(ME)).toBeLessThanOrEqual(4);
    failing = {};
    await allSettled(tasksRefreshClicked, { scope });
    expect(scope.getState($tasks).map((x) => x.account).sort()).toEqual([ME, WORK]);
  });

  it("come from Google at the first try the silent one answers, also when the accounts are being read at that moment", async () => {
    await opened();
    failing[`${WORK} tasks`] = "unavailable";
    google.mockClear();
    let minute = () => {};
    const wait = vi.fn(() => new Promise<void>((done) => (minute = done)));
    let known = () => {};
    const read = vi.fn(status).mockImplementationOnce(status).mockImplementationOnce(() => new Promise((done) => (known = () => done({ clientSource: "file", accounts }))));
    const scope = fork({ handlers: [[fetchStatusFx, read], [retryFx, () => Promise.reject(new Error("no retry here"))], [tasksRetryFx, wait]] as never });
    const started = allSettled(fetchStatusFx, { scope });
    await vi.waitFor(() => expect(wait).toHaveBeenCalledTimes(1));
    failing = {};
    google.mockImplementation((async (account: string, method: string, path: string) =>
      account === WORK && path.endsWith("/tasks") ? { items: [{ id: "rent", title: "Rent", status: "needsAction", position: "1", updated: "2026-12-02T10:00:00.000Z" }] } : answer(account, method, path)) as typeof googleRequest);
    const readAgain = allSettled(fetchStatusFx, { scope });
    minute();
    await nextTurn();
    known();
    await Promise.all([started, readAgain]);
    expect(scope.getState($tasks).map((x) => `${x.account} ${x.title}`).sort()).toEqual([`${ME} Bank`, `${WORK} Rent`]);
    expect(asked(ME)).toBe(3);
    expect(wait).toHaveBeenCalledTimes(1);
  });

  it("are all read when one more account signs in", async () => {
    accounts = accounts.slice(0, 1);
    const scope = await opened();
    google.mockClear();
    accounts = [ME, WORK].map((email) => ({ email, signedIn: true, features: ["tasks"] }));
    await allSettled(fetchStatusFx, { scope });
    expect([asked(ME), asked(WORK)]).toEqual([3, 3]);
  });

  it.each(["done", "failed"] as const)("stay as they were changed since the morning, when the other one signs out without a network (%s)", async (how) => {
    const scope = await opened([[tasksRetryFx, () => Promise.reject(new Error("no second try here"))], [signOutFx, async (account: string) => {
      if (how === "failed") throw { kind: "unavailable", message: "locked" };
      const { signOut } = await import("@/shared/api/bridge");
      accounts = accounts.filter((a) => a.email !== account);
      await signOut(account);
    }]]);
    const mine = () => scope.getState($tasks).filter((x) => x.account === ME).map((x) => x.title);
    await allSettled(taskSavedElsewhere, { scope, params: { ...scope.getState($tasks).find((x) => x.account === ME)!, title: "Bank at 14:00" } });
    failing = { [ME]: "network", [WORK]: "network" };
    await allSettled(signOutFx, { scope, params: WORK });
    expect(mine()).toEqual(["Bank at 14:00"]);
  });
});

describe("the tasks of an account whose sign-in expired beside another one", () => {
  it("leave the screen, and come back with their lists at the new sign-in", async () => {
    const signedIn = (yes: boolean) => void (accounts = [ME, WORK].map((email) => ({ email, signedIn: yes || email === ME, features: ["tasks"] })));
    signedIn(true);
    const scope = await opened([[signInFx, async () => (signedIn(true), WORK)]]);
    const shownOf = () => [$taskLists, $tasks].map((store) => scope.getState<{ account: string }[]>(store).map((x) => x.account).sort());
    signedIn(false);
    await allSettled(fetchStatusFx, { scope });
    expect(shownOf()).toEqual([[ME], [ME]]);
    await allSettled(signInFx, { scope, params: undefined });
    expect(shownOf()).toEqual([[ME, WORK], [ME, WORK]]);
  });
});

describe("tasks that could not be read", () => {
  it.each([["unavailable", 1], ["google", 1], ["network", 0]] as const)("are read again a minute later unless there is no network (%s)", async (kind, times) => {
    accounts = [{ email: ME, signedIn: true, features: ["tasks"] }];
    const wait = vi.fn(async (_: { after: number }) => {});
    const read = vi.fn().mockRejectedValueOnce({ kind, status: 503, message: kind }).mockImplementation(async ({ id }: { id: number }) => ({ id, lists: [], tasks: [] }));
    await opened([[fetchTasksFx, read], [tasksRetryFx, wait]]);
    expect(wait.mock.calls).toEqual(Array(times).fill([{ after: 60_000 }]));
  });
});

describe("saved tasks without a network", () => {
  it("are not read again until Google answers", async () => {
    accounts = [{ email: ME, signedIn: true, features: ["tasks"] }];
    await opened();
    failing[ME] = "network";
    const wait = vi.fn(async () => Promise.reject(new Error("no second try here")));
    const scope = fork({ values: [[$offlineSince, 1]], handlers: [[fetchStatusFx, status], [retryFx, async () => Promise.reject(new Error("no retry here"))], [tasksRetryFx, wait]] as never });
    await allSettled(fetchStatusFx, { scope });
    expect(scope.getState($tasks).map((x) => x.title)).toEqual(["Bank"]);
    expect(wait).not.toHaveBeenCalled();
  });
});

describe("saved tasks of one account beside a refusal of another", () => {
  it.each([["a 403 stays", 403, 2], ["Google is busy", 503, 1]] as const)("are read again a minute later, for a busy Google once (%s)", async (_, status, times) => {
    accounts = [ME, WORK].map((email) => ({ email, signedIn: true, features: ["tasks"] }));
    const wait = vi.fn(async () => {});
    const answer = { lists: [], tasks: [], failed: [WORK], refusal: { kind: "google", status, message: "no" }, marks: {} };
    const read = vi.fn(async ({ id }: { id: number }) => ({ ...answer, synced: [], id, saved: wait.mock.calls.length < 2 }));
    await opened([[fetchTasksFx, read], [syncTasksFx, read], [tasksRetryFx, wait]]);
    expect(wait).toHaveBeenCalledTimes(times);
  });
});

describe("signing out of one account without a network", () => {
  it("leaves the events of the others on screen, saved and dated", async () => {
    const scope = await opened([[signOutFx, async (account: string) => {
      const { signOut } = await import("@/shared/api/bridge");
      accounts = accounts.filter((a) => a.email !== account);
      await signOut(account);
    }]]);
    failing = { [ME]: "network", [WORK]: "network" };
    await allSettled(signOutFx, { scope, params: WORK });
    expect(shown(scope)).toEqual([ME]);
    expect(scope.getState($cachedEventsAt)).not.toBeNull();
    expect(shown(await opened())).toEqual([ME]);
  });
});

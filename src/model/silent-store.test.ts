// @vitest-environment jsdom
// One account of two does not answer: the computer did not give out its saved sign-in, or there is no network.
// Only Google is faked, so the saved answers, the main window and the widget are the real ones
import { allSettled, fork, type Scope } from "effector";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearCache, markOnline } from "../shared/api/cache";
import { googleRequest } from "../shared/api/bridge";
import type { AppError, Feature } from "../shared/api/types";
import { t } from "../shared/i18n";
import { $error, $upcoming, fetchStatusFx as widgetStatusFx, refreshRequested as widgetRefreshed, scheduleShown } from "../widget/model";
import { fetchStatusFx, signOutFx } from "./auth";
import { $calendars } from "./calendars";
import { $cachedEventsAt, $offlineSince, $offlineText, savedDataText } from "./connection";
import { $events, $loadError, refreshRequested } from "./events";
import { retryFx } from "./sync";
import { $tasks, fetchTasksFx, tasksRetryFx } from "./tasks";

vi.mock("../shared/api/bridge", async (original) => ({ ...(await original<typeof import("../shared/api/bridge")>()), googleRequest: vi.fn() }));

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
afterEach(() => vi.clearAllMocks());

const status = async () => ({ clientSource: "file" as const, accounts });
const opened = async (handlers: unknown[] = []) => {
  const scope = fork({ handlers: [[fetchStatusFx, status], [retryFx, () => Promise.reject(new Error("no retry here"))], ...handlers] as never });
  await allSettled(fetchStatusFx, { scope });
  return scope;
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
    const scope = fork({ handlers: [[widgetStatusFx, status]] });
    await allSettled(scheduleShown, { scope });
    await allSettled(widgetStatusFx, { scope });
    failing[WORK] = kind;
    await allSettled(widgetRefreshed, { scope });
    expect(scope.getState($upcoming).map((e) => e.account).sort()).toEqual([ME, WORK]);
    expect(scope.getState($error)).toBeNull();
  });

  it("with nothing saved, a day without events of the others is not an empty day in the widget and the tray agenda", async () => {
    empty = [ME];
    const scope = fork({ handlers: [[widgetStatusFx, status]] });
    await allSettled(scheduleShown, { scope });
    google.mockImplementation((async (account: string, method: string, path: string) => {
      if (account === WORK && path.endsWith("/events")) throw { kind: "unavailable", message: "locked" };
      return answer(account, method, path);
    }) as typeof googleRequest);
    await allSettled(widgetStatusFx, { scope });
    expect(scope.getState($upcoming)).toEqual([]);
    expect(scope.getState($error)).toBe(t.errors.calendarsFailed(WORK));
    google.mockImplementation(answer as typeof googleRequest);
    await allSettled(widgetRefreshed, { scope });
    expect(scope.getState($error)).toBeNull();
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

describe("tasks that could not be read", () => {
  it.each([["unavailable", 1], ["google", 1], ["network", 0]] as const)("are read again a minute later unless there is no network (%s)", async (kind, times) => {
    accounts = [{ email: ME, signedIn: true, features: ["tasks"] }];
    const wait = vi.fn(async () => {});
    const read = vi.fn().mockRejectedValueOnce({ kind, status: 503, message: kind }).mockImplementation(async ({ id }: { id: number }) => ({ id, lists: [], tasks: [] }));
    await opened([[fetchTasksFx, read], [tasksRetryFx, wait]]);
    expect(wait).toHaveBeenCalledTimes(times);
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
    const read = vi.fn(async ({ id }: { id: number }) => ({ ...answer, id, saved: wait.mock.calls.length < 2 }));
    await opened([[fetchTasksFx, read], [tasksRetryFx, wait]]);
    expect(wait).toHaveBeenCalledTimes(times);
  });
});

describe("signing out of one account without a network", () => {
  it("leaves the events of the others on screen, saved and dated", async () => {
    const scope = await opened([[signOutFx, async (account: string) => {
      const { signOut } = await import("../shared/api/bridge");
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

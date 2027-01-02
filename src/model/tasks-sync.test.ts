import { allSettled, fork, scopeBind, type Scope } from "effector";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { broadcast } from "@/shared/api/bus";
import { clearCache } from "@/shared/api/cache";
import { calendarRef, splitRef } from "@/shared/api/ref";
import { dueToApi, taskKey, type Task, type TaskChanges, type TaskList } from "@/shared/api/tasks";
import type { Account } from "@/shared/api/types";
import { $accounts, fetchStatusFx, signOutFx } from "./auth";
import { refreshRequested } from "./events";
import { connectionChanged } from "./connection";
import { retryClicked, retryFx } from "./sync";
import { $taskLists, $tasks, $tasksError, taskListToggled } from "./tasks";
import {
  $inGoogle,
  clearCompletedFx,
  completedCleared,
  taskMoved,
  taskChanged,
  deleteTaskFx,
  patchTaskFx,
  taskCreated,
  taskDeleted,
  taskToggled,
  createTaskFx,
} from "./tasks-changes";
import { fetchTasksFx } from "./tasks-requests";
import { taskSavedElsewhere, tasksRefreshClicked, tasksSyncDue, tasksWindowShown, tasksRetryFx } from "./tasks-reading";
import { tasksShareAsked } from "./tasks-shared";

vi.mock("@/shared/api/bus", async (original) => ({ ...(await original<typeof import("@/shared/api/bus")>()), broadcast: vi.fn() }));

const googleRequest = vi.hoisted(() => vi.fn());
vi.mock("@/shared/api/bridge", async (original) => ({ ...(await original<typeof import("@/shared/api/bridge")>()), googleRequest }));

const ME = "me@gmail.com";
const me: Account = { email: ME, signedIn: true, features: ["tasks"] };

const listOf = (googleId: string, title: string, account = ME): TaskList => ({ id: calendarRef(account, googleId), googleId, account, title });
const mine: TaskList = { ...listOf("mine", "My Tasks"), updated: "2026-12-01T10:00:00.000Z" };
const home: TaskList = { ...listOf("home", "Home"), updated: "2026-12-01T10:00:00.000Z" };

const task = (id: string, over: Partial<Task> = {}, list = mine): Task => ({
  key: taskKey(list.id, id),
  id,
  listId: list.id,
  account: list.account,
  title: id,
  completed: false,
  position: id,
  ...over,
});

const bank = task("bank", { due: "2026-12-15", updated: "2026-12-15T08:00:00.000Z" });
const rent = task("rent", { completed: true, due: "2026-12-14", updated: "2026-12-14T08:00:00.000Z" });
const tap = task("tap", { updated: "2026-12-10T08:00:00.000Z" }, home);

const START = new Date(2026, 11, 15, 9);
const MINUTE = 60_000;

/** what a list tells of its changes: the tasks as they are now, and the ones taken away with the time it was done */
type Changes = { changed: Task[]; gone?: { id: string; updated: string }[] };
const nothingChanged: Changes = { changed: [] };

/** What Google answers, a call for each request; for all the tasks of a list it gets two, for the open and the completed ones */
const api = {
  listTaskLists: vi.fn<(account: string) => Promise<TaskList[]>>(),
  listTasks: vi.fn<(list: string) => Promise<Task[]>>(),
  /** since: the time the request asks for */
  listChangedTasks: vi.fn<(list: string, since: string) => Promise<Changes>>(),
};
const rawTask = ({ id, title, due, completed, parent, position, updated }: Task) => ({
  id, title, parent, position, updated, status: completed ? "completed" : "needsAction",
  ...(due ? { due: dueToApi(due) } : {}),
});
const fromGoogle = async (account: string, _method: string, path: string, query: Record<string, string>): Promise<{ items: object[] }> => {
  if (path === "/tasks/v1/users/@me/lists") return { items: (await api.listTaskLists(account)).map(({ googleId, title, updated }) => ({ id: googleId, title, updated })) };
  const [, list] = /^\/tasks\/v1\/lists\/([^/]+)\/tasks$/.exec(path) ?? [];
  // of the calendar there is nothing
  if (!list) return { items: [] };
  if (query.updatedMin) {
    const { changed, gone = [] } = await api.listChangedTasks(list, query.updatedMin);
    return { items: [...changed.map(rawTask), ...(query.showDeleted === "true" ? gone.map((one) => ({ ...one, deleted: true })) : [])] };
  }
  return { items: (await api.listTasks(list)).filter(({ completed }) => completed === (query.showCompleted === "true")).map(rawTask) };
};

/** what Google has: the lists and the tasks of each */
const google = (lists: TaskList[] = [mine, home], tasks: Task[] = [bank, rent, tap]) => {
  api.listTaskLists.mockImplementation(async () => lists);
  api.listTasks.mockImplementation(async (list) => tasks.filter((x) => x.listId === calendarRef(ME, list)));
  api.listChangedTasks.mockImplementation(async () => nothingChanged);
};

/** the requests Google got; whole: for all the tasks of a list, both of them */
const requests = () => ({
  lists: api.listTaskLists.mock.calls.length,
  whole: api.listTasks.mock.calls.length / 2,
  changes: api.listChangedTasks.mock.calls.length,
});

const clearRequests = () => Object.values(api).forEach((fn) => fn.mockClear());

const started = async (handlers: unknown[] = []): Promise<Scope> => {
  const scope = fork({
    handlers: [[fetchStatusFx, async () => ({ clientSource: "file" as const, accounts: [me] })], ...handlers] as never,
  });
  await allSettled(fetchStatusFx, { scope });
  clearRequests();
  return scope;
};

const later = (ms: number) => vi.setSystemTime(Date.now() + ms);

/** the hourly timer goes off an hour later */
const hourly = (scope: Scope) => {
  later(60 * MINUTE);
  return allSettled(tasksSyncDue, { scope });
};

const deferred = <T>() => {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((ok, fail) => ((resolve = ok), (reject = fail)));
  return { promise, resolve, reject };
};

const nextTurn = () => new Promise((done) => setTimeout(done, 0));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(START);
  [...Object.values(api), googleRequest].forEach((fn) => fn.mockReset());
  googleRequest.mockImplementation(fromGoogle);
  clearCache();
  vi.mocked(broadcast).mockClear();
  google();
});

afterEach(() => vi.useRealTimers());

describe("the start", () => {
  it("reads the lists and every task once", async () => {
    const scope = fork({ handlers: [[fetchStatusFx, async () => ({ clientSource: "file" as const, accounts: [me] })]] as never });
    await allSettled(fetchStatusFx, { scope });
    expect(requests()).toEqual({ lists: 1, whole: 2, changes: 0 });
    expect(scope.getState($tasks)).toEqual([bank, rent, tap]);
  });

  it("a window shown while the accounts are being learned adds no second reading", async () => {
    const status = deferred<{ clientSource: "file"; accounts: Account[] }>();
    const scope = fork({ handlers: [[fetchStatusFx, () => status.promise]] as never });
    const start = allSettled(fetchStatusFx, { scope });
    await nextTurn();
    const shown = allSettled(tasksWindowShown, { scope });
    status.resolve({ clientSource: "file", accounts: [me] });
    await Promise.all([start, shown]);
    expect(requests()).toEqual({ lists: 1, whole: 2, changes: 0 });
  });

  it("a sign-in Google no longer takes shows as expired after the read; another failure leaves the account signed in", async () => {
    for (const [kind, signedIn] of [["not_signed_in", false], ["google", true]] as const) {
      api.listTaskLists.mockImplementation(() => Promise.reject({ kind, message: "No" }));
      let asked = 0;
      const status = async () => ({ clientSource: "file" as const, accounts: [{ ...me, signedIn: ++asked === 1 }] });
      const scope = await started([[fetchStatusFx, status]]);
      expect(scope.getState($accounts)).toMatchObject([{ email: ME, signedIn }]);
    }
  });

  it("the calendar's refresh every 5 minutes reads no tasks", async () => {
    const scope = await started();
    await allSettled(refreshRequested, { scope });
    expect(requests()).toEqual({ lists: 0, whole: 0, changes: 0 });
  });
});

describe("the hourly reading", () => {
  it("asks each known list once for what changed since Google's latest time, and nothing else", async () => {
    // two minutes earlier: the clocks of Google's servers may differ
    const scope = await started();
    later(60 * MINUTE);
    await hourly(scope);
    expect(requests()).toEqual({ lists: 0, whole: 0, changes: 2 });
    expect(api.listChangedTasks.mock.calls.map(([list, since]) => [list, since])).toEqual([
      ["mine", "2026-12-15T07:58:00.000Z"],
      ["home", "2026-12-15T07:58:00.000Z"],
    ]);
  });

  it("shows the changes: a changed task in its place, a new one, a gone one taken away", async () => {
    const scope = await started();
    const paid = { ...bank, completed: true, updated: "2026-12-15T09:30:00.000Z" };
    const fresh = task("fresh", { updated: "2026-12-15T09:40:00.000Z" });
    api.listChangedTasks.mockImplementation(async (list) =>
      list === "mine" ? { changed: [paid, fresh], gone: [{ id: "rent", updated: "2026-12-15T09:20:00.000Z" }] } : nothingChanged,
    );
    await hourly(scope);
    expect(scope.getState($tasks)).toEqual([paid, tap, fresh]);
  });

  it("a task moved to another list in Google's apps is shown once, in the new list", async () => {
    const scope = await started();
    const moved = { ...bank, key: taskKey(home.id, "bank"), listId: home.id, updated: "2026-12-15T09:30:00.000Z" };
    api.listChangedTasks.mockImplementation(async (list) =>
      list === "home" ? { changed: [moved] } : nothingChanged,
    );
    await hourly(scope);
    expect(scope.getState($tasks)).toEqual([rent, tap, moved]);
  });

  it("the next reading starts from the latest time of the changes, never from the computer's clock", async () => {
    const scope = await started();
    api.listChangedTasks.mockImplementation(async (list) =>
      list === "home" ? { changed: [], gone: [{ id: "tap", updated: "2026-12-15T09:50:00.000Z" }] } : nothingChanged,
    );
    later(60 * MINUTE);
    await hourly(scope);
    api.listChangedTasks.mockClear();
    later(60 * MINUTE);
    await hourly(scope);
    expect(api.listChangedTasks.mock.calls.map(([, since]) => since)).toEqual(["2026-12-15T09:48:00.000Z", "2026-12-15T09:48:00.000Z"]);
  });

  it("an own change does not move the time the next reading starts from", async () => {
    const scope = await started([[patchTaskFx, async ({ task: x }: { task: Task }) => ({ ...x, completed: true, updated: "2026-12-15T09:55:00.000Z" })]]);
    await allSettled(taskToggled, { scope, params: bank.key });
    await hourly(scope);
    expect(api.listChangedTasks.mock.calls.map(([, since]) => since)).toEqual(["2026-12-15T07:58:00.000Z", "2026-12-15T07:58:00.000Z"]);
  });

  it("a list deleted in Google: the lists and tasks are read whole again, as Google has them now", async () => {
    const scope = await started();
    google([mine], [bank]);
    api.listChangedTasks.mockImplementation(async (list) => {
      if (list === "home") throw { kind: "google", message: "404: Not Found", status: 404 };
      return nothingChanged;
    });
    await hourly(scope);
    expect(requests()).toMatchObject({ lists: 1, whole: 1 });
    expect(scope.getState($tasks)).toEqual([bank]);
    expect(scope.getState($taskLists)).toEqual([mine]);
  });

  it("an account whose first reading failed is read whole", async () => {
    api.listTaskLists.mockRejectedValueOnce({ kind: "network", message: "offline" });
    const scope = await started();
    expect(scope.getState($tasks)).toEqual([]);
    await hourly(scope);
    expect(requests()).toEqual({ lists: 1, whole: 2, changes: 0 });
    expect(scope.getState($tasks)).toEqual([bank, rent, tap]);
  });

  it("an account whose first reading failed is read again with the calendar's retry; one read is not", async () => {
    api.listTaskLists.mockRejectedValueOnce({ kind: "network", message: "offline" });
    const scope = await started();
    await allSettled(retryClicked, { scope });
    expect(requests()).toEqual({ lists: 1, whole: 2, changes: 0 });
    clearRequests();
    await allSettled(retryClicked, { scope });
    expect(requests()).toEqual({ lists: 0, whole: 0, changes: 0 });
  });

  it("a reading that failed, or tasks shown from saved answers, are read again once Google answers again", async () => {
    const scope = await started();
    api.listChangedTasks.mockRejectedValueOnce({ kind: "network", message: "offline" });
    await hourly(scope);
    clearRequests();
    await allSettled(connectionChanged, { scope, params: Date.now() - MINUTE });
    await allSettled(connectionChanged, { scope, params: null });
    expect(requests()).toEqual({ lists: 0, whole: 0, changes: 2 });
    clearRequests();
    await allSettled(connectionChanged, { scope, params: Date.now() - MINUTE });
    await allSettled(connectionChanged, { scope, params: null });
    expect(requests()).toEqual({ lists: 0, whole: 0, changes: 0 });
  });

  it("the timer, checked every 5 minutes, reads within the hour after the last attempt, never sooner", async () => {
    const scope = await started();
    later(50 * MINUTE);
    await allSettled(tasksWindowShown, { scope });
    clearRequests();
    for (let i = 0; i < 10; i++) {
      later(5 * MINUTE);
      await allSettled(tasksSyncDue, { scope });
    }
    expect(requests()).toEqual({ lists: 0, whole: 0, changes: 0 });
    later(5 * MINUTE);
    await allSettled(tasksSyncDue, { scope });
    expect(requests()).toEqual({ lists: 0, whole: 0, changes: 2 });
  });

  it("a timed reading that failed is not tried again at the next 5-minute check", async () => {
    const scope = await started([[tasksRetryFx, async () => undefined]]);
    api.listChangedTasks.mockRejectedValue({ kind: "google", message: "403: Forbidden", status: 403 });
    await hourly(scope);
    clearRequests();
    later(5 * MINUTE);
    await allSettled(tasksSyncDue, { scope });
    expect(requests()).toEqual({ lists: 0, whole: 0, changes: 0 });
  });

  it("the second try after a refusal reads nothing when a reading came back meanwhile", async () => {
    const wait = deferred<void>();
    const scope = await started([[tasksRetryFx, () => wait.promise]]);
    api.listChangedTasks.mockRejectedValueOnce({ kind: "google", message: "503: Backend Error", status: 503 });
    const timed = hourly(scope);
    await nextTurn();
    later(MINUTE);
    const click = allSettled(tasksRefreshClicked, { scope });
    await nextTurn();
    clearRequests();
    wait.resolve();
    await Promise.all([timed, click]);
    expect(requests()).toEqual({ lists: 0, whole: 0, changes: 0 });
  });

  it("a refusal that passes by itself is tried once more a little later", async () => {
    const retried = vi.fn(async () => undefined);
    const scope = await started([[tasksRetryFx, retried]]);
    api.listChangedTasks.mockRejectedValue({ kind: "google", message: "503: Backend Error", status: 503 });
    await hourly(scope);
    expect(retried).toHaveBeenCalledTimes(1);
    expect(requests().changes).toBe(4);
    expect(scope.getState($tasksError)).not.toBeNull();
    api.listChangedTasks.mockImplementation(async () => nothingChanged);
    await hourly(scope);
    expect(scope.getState($tasksError)).toBeNull();
  });

  it("the second try after a refusal does not restart a reading already on its way", async () => {
    const wait = deferred<void>();
    const scope = await started([[tasksRetryFx, () => wait.promise]]);
    api.listChangedTasks.mockRejectedValueOnce({ kind: "google", message: "503: Backend Error", status: 503 });
    const timed = hourly(scope);
    await nextTurn();
    const answer = deferred<TaskList[]>();
    api.listTaskLists.mockImplementationOnce(() => answer.promise);
    later(MINUTE);
    const click = allSettled(tasksRefreshClicked, { scope });
    await nextTurn();
    clearRequests();
    wait.resolve();
    await nextTurn();
    answer.resolve([mine, home]);
    await Promise.all([timed, click]);
    expect(requests()).toEqual({ lists: 0, whole: 0, changes: 2 });
  });

  it("a refusal that does not pass by itself is not tried again", async () => {
    const retried = vi.fn(async () => undefined);
    const scope = await started([[tasksRetryFx, retried]]);
    api.listChangedTasks.mockRejectedValue({ kind: "google", message: "403: Forbidden", status: 403 });
    await hourly(scope);
    expect(retried).not.toHaveBeenCalled();
  });

  it("a reading without a network keeps the tasks on screen", async () => {
    const scope = await started();
    api.listChangedTasks.mockRejectedValue({ kind: "network", message: "offline" });
    await hourly(scope);
    expect(scope.getState($tasks)).toEqual([bank, rent, tap]);
    expect(scope.getState($tasksError)).toBeNull();
  });

  it("a new day reads every task again: completed ones leave the 30 days, and a start without a network finds the day's answers", async () => {
    const scope = await started();
    later(15 * 60 * MINUTE);
    await hourly(scope);
    expect(requests()).toEqual({ lists: 1, whole: 2, changes: 0 });
    clearRequests();
    await hourly(scope);
    expect(requests()).toEqual({ lists: 0, whole: 0, changes: 2 });
  });

  it("a refusal of the first whole reading is tried once more a little later", async () => {
    const retried = vi.fn(async () => undefined);
    api.listTaskLists.mockRejectedValueOnce({ kind: "google", message: "503: Backend Error", status: 503 });
    const scope = fork({
      handlers: [
        [fetchStatusFx, async () => ({ clientSource: "file" as const, accounts: [me] })],
        [tasksRetryFx, retried],
      ] as never,
    });
    await allSettled(fetchStatusFx, { scope });
    expect(retried).toHaveBeenCalledTimes(1);
    expect(requests()).toEqual({ lists: 2, whole: 2, changes: 0 });
    expect(scope.getState($tasks)).toEqual([bank, rent, tap]);
  });

  it("waits a minute before the second try", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    const tried = vi.fn();
    const waiting = tasksRetryFx({ after: 60_000 }).then(tried);
    await vi.advanceTimersByTimeAsync(60_000 - 1);
    expect(tried).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await waiting;
    expect(tried).toHaveBeenCalled();
  });

  it("a reading that failed is read again when the calendar's own retry comes", async () => {
    api.listTaskLists.mockRejectedValueOnce({ kind: "network", message: "offline" });
    const scope = await started([[retryFx, async () => undefined]]);
    await allSettled(retryFx, { scope, params: 1000 });
    expect(requests()).toEqual({ lists: 1, whole: 2, changes: 0 });
  });

  it("a clock set back since the last reading does not stop the next one", async () => {
    const scope = await started();
    vi.setSystemTime(START.getTime() - 120 * MINUTE);
    await allSettled(tasksRefreshClicked, { scope });
    expect(requests().lists).toBe(1);
  });

  it("reading accounts of which one fails gives what the others had, which one failed and why", async () => {
    const refusal = { kind: "google", message: "403: Forbidden", status: 403 };
    api.listTaskLists.mockImplementation(async (account) => {
      if (account !== ME) throw refusal;
      return [mine];
    });
    const read = await allSettled(fetchTasksFx, { scope: fork(), params: { accounts: [ME, "work@company.com"], id: 1 } });
    expect(read).toEqual({
      status: "done",
      value: { lists: [mine], tasks: [bank, rent], failed: ["work@company.com"], refusal, id: 1, marks: { [ME]: bank.updated } },
    });
  });

  it("a refusal other than a list not found reads nothing whole", async () => {
    const scope = await started([[tasksRetryFx, async () => undefined]]);
    api.listChangedTasks.mockRejectedValue({ kind: "google", message: "403: Forbidden", status: 403 });
    await hourly(scope);
    expect(requests()).toMatchObject({ lists: 0, whole: 0 });
  });

  it("a reading dropped for a change and refused after it shows no error", async () => {
    const saved = deferred<Task>();
    const scope = await started([[patchTaskFx, () => saved.promise], [tasksRetryFx, async () => undefined]]);
    const answer = deferred<Changes>();
    api.listChangedTasks.mockImplementationOnce(() => answer.promise);
    const reading = hourly(scope);
    await nextTurn();
    const toggle = allSettled(taskToggled, { scope, params: bank.key });
    await nextTurn();
    answer.reject({ kind: "google", message: "403: Forbidden", status: 403 });
    await nextTurn();
    expect(scope.getState($tasksError)).toBeNull();
    saved.resolve({ ...bank, completed: true });
    await Promise.all([reading, toggle]);
  });

  it("Google answering again while a change waits for it reads the changes once Google answers the change", async () => {
    const saved = deferred<Task>();
    const scope = await started([[patchTaskFx, () => saved.promise]]);
    api.listChangedTasks.mockRejectedValueOnce({ kind: "network", message: "offline" });
    await hourly(scope);
    clearRequests();
    const toggle = allSettled(taskToggled, { scope, params: bank.key });
    await nextTurn();
    scopeBind(connectionChanged, { scope })(Date.now() - MINUTE);
    scopeBind(connectionChanged, { scope })(null);
    expect(requests()).toEqual({ lists: 0, whole: 0, changes: 0 });
    saved.resolve({ ...bank, completed: true });
    await toggle;
    expect(requests()).toEqual({ lists: 0, whole: 0, changes: 2 });
  });

  it("going offline asks no reading", async () => {
    const scope = await started();
    api.listChangedTasks.mockRejectedValueOnce({ kind: "network", message: "offline" });
    await hourly(scope);
    clearRequests();
    await allSettled(connectionChanged, { scope, params: Date.now() });
    expect(requests()).toEqual({ lists: 0, whole: 0, changes: 0 });
  });

  it("after a reading that came back, a new refusal is tried once more again", async () => {
    const retried = vi.fn(async () => undefined);
    const scope = await started([[tasksRetryFx, retried]]);
    const refused = { kind: "google", message: "503: Backend Error", status: 503 };
    api.listTaskLists.mockRejectedValueOnce(refused);
    later(MINUTE);
    await allSettled(tasksRefreshClicked, { scope });
    api.listTaskLists.mockRejectedValueOnce(refused);
    later(MINUTE);
    await allSettled(tasksRefreshClicked, { scope });
    expect(retried).toHaveBeenCalledTimes(2);
  });

  it("the second try after a refused Refresh reads the lists again", async () => {
    const scope = await started([[tasksRetryFx, async () => undefined]]);
    later(MINUTE);
    api.listTaskLists.mockRejectedValueOnce({ kind: "google", message: "503: Backend Error", status: 503 });
    await allSettled(tasksRefreshClicked, { scope });
    expect(requests().lists).toBe(2);
  });

  it("reading no account reads nothing and fails nothing", async () => {
    const scope = fork();
    const read = await allSettled(fetchTasksFx, { scope, params: { accounts: [], id: 1 } });
    expect(read).toEqual({ status: "done", value: { lists: [], tasks: [], failed: [], id: 1, marks: {} } });
  });
});

describe("two accounts", () => {
  const WORK = "work@company.com";
  const work: Account = { email: WORK, signedIn: true, features: ["tasks"] };
  const job: TaskList = { ...listOf("job", "Job", WORK), updated: "2026-12-01T10:00:00.000Z" };
  const deal = task("deal", { due: "2026-12-15", updated: "2026-12-12T08:00:00.000Z" }, job);

  /** the accounts are learned only once this is resolved */
  let statusHeld: Promise<void> | undefined;

  let accounts: Account[] = [];
  const bothGoogle = (workLists = [job]) => {
    api.listTaskLists.mockImplementation(async (account) => (account === WORK ? workLists : [mine, home]));
    api.listTasks.mockImplementation(async (list) => [bank, rent, tap, deal].filter((x) => splitRef(x.listId).googleId === list));
  };

  const bothStarted = async (handlers: unknown[] = [], workLists = [job]) => {
    statusHeld = undefined;
    bothGoogle(workLists);
    accounts = [me, work];
    const scope = fork({
      handlers: [
        [
          fetchStatusFx,
          async () => {
            await statusHeld;
            return { clientSource: "file" as const, accounts };
          },
        ],
        [signOutFx, async (account: string) => void (accounts = accounts.filter((a) => a.email !== account))],
        ...handlers,
      ] as never,
    });
    await allSettled(fetchStatusFx, { scope });
    clearRequests();
    return scope;
  };

  it("an account read whole again keeps the other account's tasks", async () => {
    const scope = await bothStarted();
    api.listChangedTasks.mockImplementation(async (list) => {
      if (list === "home") throw { kind: "google", message: "404: Not Found", status: 404 };
      return nothingChanged;
    });
    await hourly(scope);
    expect(scope.getState($tasks)).toEqual([deal, bank, rent, tap]);
  });

  it("an account with no lists, which gives no time to start from, keeps no other account back and is read again when asked", async () => {
    const scope = await bothStarted([], []);
    api.listChangedTasks.mockImplementation(async (list) =>
      list === "mine" ? { changed: [], gone: [{ id: "old", updated: "2026-12-15T09:50:00.000Z" }] } : nothingChanged,
    );
    await hourly(scope);
    api.listChangedTasks.mockClear();
    await hourly(scope);
    expect(api.listChangedTasks.mock.calls.map(([list, since]) => [list, since])).toEqual([
      ["mine", "2026-12-15T09:48:00.000Z"],
      ["home", "2026-12-15T09:48:00.000Z"],
    ]);
    clearRequests();
    await allSettled(retryClicked, { scope });
    expect(api.listTaskLists.mock.calls.map(([account]) => account)).toEqual([WORK]);
  });

  it("an account signed out and in again while Google refuses is read whole once it answers", async () => {
    const scope = await bothStarted([[tasksRetryFx, async () => undefined]]);
    api.listTaskLists.mockRejectedValue({ kind: "network", message: "offline" });
    await allSettled(signOutFx, { scope, params: WORK });
    accounts = [me, work];
    await allSettled(fetchStatusFx, { scope });
    bothGoogle();
    clearRequests();
    await allSettled(retryClicked, { scope });
    expect(api.listTasks.mock.calls.map(([list]) => list)).toContain("job");
  });

  it("a sign-out while Google refuses keeps the other account's time: it is read for its changes once Google answers", async () => {
    const scope = await bothStarted([[tasksRetryFx, async () => undefined]]);
    for (const read of [api.listTaskLists, api.listChangedTasks]) read.mockRejectedValue({ kind: "network", message: "offline" });
    await allSettled(signOutFx, { scope, params: WORK });
    bothGoogle();
    clearRequests();
    await allSettled(retryClicked, { scope });
    expect(requests()).toEqual({ lists: 0, whole: 0, changes: 2 });
  });

  it("a refusal after a retry for an account while the other answers is not tried again and again", async () => {
    const retried = vi.fn(async () => undefined);
    const scope = await bothStarted([[tasksRetryFx, retried]]);
    api.listChangedTasks.mockImplementation(async (list) => {
      if (list === "job") throw { kind: "google", message: "503: Backend Error", status: 503 };
      return nothingChanged;
    });
    await hourly(scope);
    expect(retried).toHaveBeenCalledTimes(1);
  });

  it("an account Google refuses while the other answers is tried once more a little later", async () => {
    const retried = vi.fn(async () => undefined);
    const scope = await bothStarted([[tasksRetryFx, retried]]);
    api.listChangedTasks.mockImplementation(async (list) => {
      if (list === "job" && retried.mock.calls.length === 0) throw { kind: "google", message: "503: Backend Error", status: 503 };
      return nothingChanged;
    });
    await hourly(scope);
    expect(retried).toHaveBeenCalledTimes(1);
    expect(requests().changes).toBe(6);
  });

  it("an account that did not answer keeps its lists and tasks while the other's changes show", async () => {
    const scope = await bothStarted([[tasksRetryFx, async () => undefined]]);
    const paid = { ...bank, completed: true, updated: "2026-12-15T09:30:00.000Z" };
    api.listChangedTasks.mockImplementation(async (list) => {
      if (list === "job") throw { kind: "google", message: "403: Forbidden", status: 403 };
      return list === "mine" ? { changed: [paid] } : nothingChanged;
    });
    await hourly(scope);
    expect(scope.getState($taskLists)).toEqual([mine, home, job]);
    expect(scope.getState($tasks)).toEqual([paid, rent, tap, deal]);
  });

  it("an account signed out while the changes are read: its tasks and lists do not come back with the answer", async () => {
    const scope = await bothStarted();
    const answer = deferred<Changes>();
    api.listChangedTasks.mockImplementation((list) => (list === "job" ? answer.promise : Promise.resolve(nothingChanged)));
    const reading = hourly(scope);
    await nextTurn();
    const learned = deferred<void>();
    statusHeld = learned.promise;
    void scopeBind(signOutFx, { scope })(WORK);
    await nextTurn();
    answer.resolve({ changed: [{ ...deal, title: "Deal" }] });
    await nextTurn();
    expect(scope.getState($tasks).filter((x) => x.account === WORK)).toEqual([]);
    expect(scope.getState($taskLists).filter((x) => x.account === WORK)).toEqual([]);
    learned.resolve();
    await reading;
  });
});

describe("showing the window", () => {
  it("within 15 minutes of the last reading asks nothing", async () => {
    const scope = await started();
    later(15 * MINUTE);
    await allSettled(tasksWindowShown, { scope });
    expect(requests()).toEqual({ lists: 0, whole: 0, changes: 0 });
  });

  it("a failed reading counts too: the next show within 15 minutes of it asks nothing", async () => {
    const scope = await started([[tasksRetryFx, async () => undefined]]);
    api.listChangedTasks.mockRejectedValue({ kind: "google", message: "429: Rate Limit Exceeded", status: 429 });
    later(16 * MINUTE);
    await allSettled(tasksWindowShown, { scope });
    clearRequests();
    later(MINUTE);
    await allSettled(tasksWindowShown, { scope });
    expect(requests()).toEqual({ lists: 0, whole: 0, changes: 0 });
  });

  it("later than 15 minutes after it asks for the changes", async () => {
    const scope = await started();
    later(15 * MINUTE + 1000);
    await allSettled(tasksWindowShown, { scope });
    expect(requests()).toEqual({ lists: 0, whole: 0, changes: 2 });
    await allSettled(tasksWindowShown, { scope });
    expect(requests()).toEqual({ lists: 0, whole: 0, changes: 2 });
  });
});

describe("the Refresh button", () => {
  it("reads the lists and the changes, a new list whole, and a list gone takes its tasks away", async () => {
    const scope = await started();
    const work = listOf("work", "Work");
    const deal = task("deal", {}, work);
    google([mine, work], [bank, rent, deal]);
    later(MINUTE);
    await allSettled(tasksRefreshClicked, { scope });
    expect(requests()).toEqual({ lists: 1, whole: 1, changes: 1 });
    expect(api.listTasks.mock.calls).toEqual([["work"], ["work"]]);
    expect(scope.getState($tasks)).toEqual([bank, rent, deal]);
  });

  it("a second click within 30 seconds asks nothing, a click after them asks again", async () => {
    const scope = await started();
    later(MINUTE);
    await allSettled(tasksRefreshClicked, { scope });
    later(30 * 1000 - 1);
    await allSettled(tasksRefreshClicked, { scope });
    expect(requests()).toEqual({ lists: 1, whole: 0, changes: 2 });
    later(1);
    await allSettled(tasksRefreshClicked, { scope });
    expect(requests()).toEqual({ lists: 2, whole: 0, changes: 4 });
  });

  it("a click while the changes are being read, as on coming back to the window, reads the lists too; one more right after asks nothing", async () => {
    const scope = await started();
    later(16 * MINUTE);
    const answer = deferred<Changes>();
    api.listChangedTasks.mockImplementationOnce(() => answer.promise);
    const shown = allSettled(tasksWindowShown, { scope });
    await nextTurn();
    const click = allSettled(tasksRefreshClicked, { scope });
    answer.resolve(nothingChanged);
    await Promise.all([shown, click]);
    expect(requests().lists).toBe(1);
    later(5000);
    await allSettled(tasksRefreshClicked, { scope });
    expect(requests().lists).toBe(1);
  });

  it("the next reading starts from Google's latest time among the lists and the tasks of a new list too", async () => {
    const scope = await started();
    const work = listOf("work", "Work");
    const deal = task("deal", { updated: "2026-12-15T09:30:00.000Z" }, work);
    google([mine, home, work], [bank, rent, tap, deal]);
    later(MINUTE);
    await allSettled(tasksRefreshClicked, { scope });
    await hourly(scope);
    expect(api.listChangedTasks.mock.calls.at(-1)?.[1]).toBe("2026-12-15T09:28:00.000Z");
    google([{ ...mine, updated: "2026-12-15T10:45:00.000Z" }, home, work], [bank, rent, tap, deal]);
    later(MINUTE);
    await allSettled(tasksRefreshClicked, { scope });
    await hourly(scope);
    expect(api.listChangedTasks.mock.calls.at(-1)?.[1]).toBe("2026-12-15T10:43:00.000Z");
  });

  it("a click right after the hourly reading of the changes reads the lists", async () => {
    const scope = await started();
    await hourly(scope);
    clearRequests();
    later(1000);
    await allSettled(tasksRefreshClicked, { scope });
    expect(requests().lists).toBe(1);
  });

  it("a second click at the same moment asks nothing", async () => {
    const scope = await started();
    later(MINUTE);
    await allSettled(tasksRefreshClicked, { scope });
    await allSettled(tasksRefreshClicked, { scope });
    expect(requests().lists).toBe(1);
  });

  it("asks held while a change waits for Google: the strongest of them goes once Google answers", async () => {
    const saved = deferred<Task>();
    const scope = await started([[patchTaskFx, () => saved.promise]]);
    later(16 * MINUTE);
    const toggle = allSettled(taskToggled, { scope, params: bank.key });
    await nextTurn();
    scopeBind(tasksRefreshClicked, { scope })();
    scopeBind(tasksWindowShown, { scope })();
    expect(requests()).toEqual({ lists: 0, whole: 0, changes: 0 });
    saved.resolve({ ...bank, completed: true });
    await toggle;
    expect(requests()).toEqual({ lists: 1, whole: 0, changes: 2 });
  });

  it("a click while a reading is on its way asks nothing more", async () => {
    const scope = await started();
    later(MINUTE);
    const answer = deferred<TaskList[]>();
    api.listTaskLists.mockImplementationOnce(() => answer.promise);
    const first = allSettled(tasksRefreshClicked, { scope });
    await nextTurn();
    later(MINUTE);
    const second = allSettled(tasksRefreshClicked, { scope });
    answer.resolve([mine, home]);
    await Promise.all([first, second]);
    expect(requests()).toEqual({ lists: 1, whole: 0, changes: 2 });
  });
});

describe("own changes", () => {
  it("a change made while the changes are being read: the reading is asked again once Google answers it, not whole", async () => {
    const saved = deferred<Task>();
    const scope = await started([[patchTaskFx, () => saved.promise]]);
    const answer = deferred<Changes>();
    api.listChangedTasks.mockImplementationOnce(() => answer.promise);
    const reading = hourly(scope);
    await nextTurn();
    const toggle = allSettled(taskToggled, { scope, params: bank.key });
    await nextTurn();
    answer.resolve({ changed: [{ ...bank, title: "stale" }] });
    saved.resolve({ ...bank, completed: true });
    await Promise.all([reading, toggle]);
    expect(requests()).toEqual({ lists: 0, whole: 0, changes: 4 });
    expect(scope.getState($tasks).find((x) => x.id === "bank")).toMatchObject({ title: "bank", completed: true });
  });

  it("clearing the completed tasks takes away their subtasks too, open ones included: Google deletes them with their task", async () => {
    const trip = task("trip", { completed: true });
    const tickets = task("tickets", { parent: "trip" });
    google([mine, home], [bank, rent, trip, tickets, tap]);
    const scope = await started([[clearCompletedFx, async () => undefined]]);
    await allSettled(completedCleared, { scope, params: mine.id });
    expect(scope.getState($tasks)).toEqual([bank, tap]);
    expect(requests()).toEqual({ lists: 0, whole: 0, changes: 0 });
  });

  it("a task ticked in the widget is not undone by a late answer to an edit made here before", async () => {
    const saved = deferred<Task>();
    const scope = await started([[patchTaskFx, () => saved.promise]]);
    const edit = allSettled(taskChanged, { scope, params: { key: bank.key, changes: { title: "Call the bank" } } });
    await nextTurn();
    const done = { ...bank, title: "Call the bank", completed: true };
    scopeBind(taskSavedElsewhere, { scope })(done);
    saved.resolve({ ...bank, title: "Call the bank" });
    await edit;
    expect(scope.getState($tasks)[0]).toEqual(done);
  });

  it("a task ticked and unticked at once is open in Google and on screen, though the first answer is late", async () => {
    const inGoogle: Record<string, unknown> = { id: "bank", title: "bank", status: "needsAction", position: "1" };
    const late = deferred<void>();
    const scope = await started();
    let sent = 0;
    googleRequest.mockImplementation(async (_account, _method, _path, _query, body: object) => {
      if (!sent++) await late.promise;
      return { ...Object.assign(inGoogle, body) };
    });
    const ticks = [1, 2].map(() => allSettled(taskToggled, { scope, params: bank.key }));
    await nextTurn();
    late.resolve();
    await Promise.all(ticks);
    expect(sent).toBe(2);
    expect(inGoogle.status).toBe("needsAction");
    expect(scope.getState($tasks).find((x) => x.id === "bank")?.completed).toBe(false);
  });

  it("the first of two changes is slow and saved, the second refused: the first stays on screen", async () => {
    const late = deferred<void>();
    const scope = await started();
    googleRequest.mockImplementation(async (_account, _method, _path, _query, body: { title?: string }) => {
      if (!body.title) throw { kind: "google", status: 403, message: "no" };
      await late.promise;
      return { id: "bank", title: body.title, status: "needsAction", due: "2026-12-15T00:00:00.000Z", position: "bank" };
    });
    const changes = [{ title: "Call the bank" }, { due: "2026-12-25" }].map((change) => allSettled(taskChanged, { scope, params: { key: bank.key, changes: change } }));
    await nextTurn();
    late.resolve();
    await Promise.all(changes);
    expect(scope.getState($tasks).find((x) => x.id === "bank")).toMatchObject({ title: "Call the bank", due: "2026-12-15" });
  });

  it.each([
    ["the task is as the widget left it", { ...bank, completed: true }, { ...bank, completed: true }],
    ["another task ticked there changes nothing", { ...tap, completed: true }, bank],
  ])("ticked in the widget between two changes that both fail: %s", async (_, done, expected) => {
    const answers = [deferred<Task>(), deferred<Task>()];
    let n = 0;
    const scope = await started([[patchTaskFx, () => answers[n++].promise]]);
    const change = (changes: TaskChanges) => allSettled(taskChanged, { scope, params: { key: bank.key, changes } });
    const all = [change({ title: "Call the bank" })];
    await nextTurn();
    scopeBind(taskSavedElsewhere, { scope })(done);
    all.push(change({ due: "2026-12-25" }));
    await nextTurn();
    answers.forEach(({ reject }) => reject({ kind: "network", message: "offline" }));
    await Promise.all(all);
    expect(scope.getState($tasks)[0]).toEqual(expected);
  });

  it("two changes of a task both fail, and one edited before is ticked in the widget meanwhile: the first goes back to what Google has", async () => {
    const answers = [deferred<Task>(), deferred<Task>()];
    let n = 0;
    const scope = await started([[patchTaskFx, ({ task }: { task: Task }) => (task.key === tap.key ? { ...tap, title: "Fix the tap" } : answers[n++].promise)]]);
    const change = (key: string, changes: TaskChanges) => allSettled(taskChanged, { scope, params: { key, changes } });
    await change(tap.key, { title: "Fix the tap" });
    const both = [change(bank.key, { title: "Call the bank" }), change(bank.key, { due: "2026-12-25" })];
    await nextTurn();
    scopeBind(taskSavedElsewhere, { scope })({ ...tap, title: "Fix the tap", completed: true });
    answers.forEach(({ reject }) => reject({ kind: "network", message: "offline" }));
    await Promise.all(both);
    expect(scope.getState($tasks).find((x) => x.key === bank.key)).toEqual(bank);
  });

  it("a new task, an edit and a move go to Google as they were asked", async () => {
    google([mine], [bank, tap]);
    const scope = await started();
    googleRequest.mockImplementation(async () => ({ id: "new", title: "Water", parent: "bank", position: "1" }));
    await allSettled(taskCreated, { scope, params: { listId: mine.id, title: "Water", due: "2026-12-16", parent: "bank" } });
    await allSettled(taskChanged, { scope, params: { key: taskKey(mine.id, "new"), changes: { title: "Water the plants" } } });
    await allSettled(taskMoved, { scope, params: { key: taskKey(mine.id, "new"), to: "out" } });
    expect(googleRequest.mock.calls.filter(([, method]) => method !== "GET")).toEqual([
      [ME, "POST", "/tasks/v1/lists/mine/tasks", { parent: "bank" }, { title: "Water", due: "2026-12-16T00:00:00.000Z" }],
      [ME, "PATCH", "/tasks/v1/lists/mine/tasks/new", undefined, { title: "Water the plants" }],
      [ME, "POST", "/tasks/v1/lists/mine/tasks/new/move", { previous: "bank" }],
    ]);
  });

  it("a deletion is not followed by a reading", async () => {
    const scope = await started([[deleteTaskFx, async () => undefined]]);
    await allSettled(taskDeleted, { scope, params: bank.key });
    expect(requests()).toEqual({ lists: 0, whole: 0, changes: 0 });
    expect(scope.getState($tasks)).toEqual([rent, tap]);
  });

  it("a task ticked in the widget is shown as Google answered it, without a reading", async () => {
    const scope = await started();
    const done = { ...bank, completed: true };
    await allSettled(taskSavedElsewhere, { scope, params: done });
    expect(scope.getState($tasks)).toEqual([done, rent, tap]);
    expect(requests()).toEqual({ lists: 0, whole: 0, changes: 0 });
  });

  it("a task ticked in the widget whose account has signed out meanwhile is not kept", async () => {
    const scope = await started([[signOutFx, async () => undefined]]);
    await allSettled(signOutFx, { scope, params: ME });
    await allSettled(taskSavedElsewhere, { scope, params: { ...bank, completed: true } });
    expect(scope.getState($inGoogle)).toEqual({});
  });

  it("a task ticked in the widget while the lists are read: the lists are read again", async () => {
    const scope = await started();
    later(MINUTE);
    const answer = deferred<TaskList[]>();
    api.listTaskLists.mockImplementationOnce(() => answer.promise);
    const click = allSettled(tasksRefreshClicked, { scope });
    await nextTurn();
    scopeBind(taskSavedElsewhere, { scope })({ ...bank, completed: true });
    answer.resolve([mine, home]);
    await click;
    expect(requests().lists).toBe(2);
  });

  it("a task ticked in the widget while the tasks are read: the reading is asked again", async () => {
    const scope = await started();
    const answer = deferred<Changes>();
    api.listChangedTasks.mockImplementationOnce(() => answer.promise);
    const reading = hourly(scope);
    await nextTurn();
    const done = { ...bank, completed: true };
    const saved = allSettled(taskSavedElsewhere, { scope, params: done });
    await nextTurn();
    answer.resolve({ changed: [bank] });
    await Promise.all([reading, saved]);
    expect(scope.getState($tasks)).toEqual([done, rent, tap]);
  });
});

describe("the tasks the widget and the tray agenda show", () => {
  const shared = () =>
    vi
      .mocked(broadcast)
      .mock.calls.filter(([name]) => name === "tasks-shared")
      .map(([, payload]) => (payload as { tasks: Task[] }).tasks.map((x) => x.id));

  it("are open tasks with a day from the lists shown, sent when read and when asked for", async () => {
    const dated = task("dated", { due: "2026-12-16" }, home);
    google([mine, home], [bank, rent, tap, dated]);
    const scope = await started();
    expect(shared()).toEqual([["bank", "dated"]]);
    await allSettled(tasksShareAsked, { scope });
    expect(shared()).toEqual([["bank", "dated"], ["bank", "dated"]]);
    await allSettled(taskListToggled, { scope, params: home.id });
    expect(shared().at(-1)).toEqual(["bank"]);
  });

  it("are sent empty when the first reading failed: the widget does not wait for ever", async () => {
    api.listTaskLists.mockRejectedValue({ kind: "google", message: "403: Quota exceeded", status: 403 });
    await started();
    expect(shared()).toEqual([[]]);
  });

  it("are not sent before the main window has read them: the widget waits", async () => {
    const answer = deferred<TaskList[]>();
    api.listTaskLists.mockImplementation(() => answer.promise);
    const scope = fork({ handlers: [[fetchStatusFx, async () => ({ clientSource: "file" as const, accounts: [me] })]] as never });
    const start = allSettled(fetchStatusFx, { scope });
    await nextTurn();
    const ask = allSettled(tasksShareAsked, { scope });
    await nextTurn();
    expect(shared()).toEqual([]);
    answer.resolve([mine, home]);
    await Promise.all([start, ask]);
    expect(shared()).toEqual([["bank"]]);
  });

  it("a task created in the main window reaches them", async () => {
    const scope = await started([
      [createTaskFx, async () => task("call", { due: "2026-12-15" })],
    ]);
    await allSettled(taskCreated, { scope, params: { listId: mine.id, title: "call", due: "2026-12-15" } });
    expect(shared().at(-1)?.sort()).toEqual(["bank", "call"]);
  });

  it("go list by list in the order of the lists, a task just created among the rest of its list", async () => {
    const scope = await started([
      [createTaskFx, async () => task("call", { due: "2026-12-15" }, home)],
    ]);
    await allSettled(taskCreated, { scope, params: { listId: home.id, title: "call", due: "2026-12-15" } });
    expect(shared().at(-1)).toEqual(["bank", "call"]);
  });

  it("leave out a task Google has not saved yet: the widget could not tick it", async () => {
    const created = deferred<Task>();
    const scope = await started([[createTaskFx, () => created.promise]]);
    const creating = allSettled(taskCreated, { scope, params: { listId: mine.id, title: "call", due: "2026-12-15" } });
    await nextTurn();
    expect(shared().at(-1)).toEqual(["bank"]);
    created.resolve(task("call", { due: "2026-12-15" }));
    await creating;
  });

  it("are not sent after a sign-out and a sign-in until the tasks are read again", async () => {
    let accounts = [me];
    const scope = fork({ handlers: [[fetchStatusFx, async () => ({ clientSource: "file" as const, accounts })]] as never });
    await allSettled(fetchStatusFx, { scope });
    accounts = [];
    await allSettled(fetchStatusFx, { scope });
    const answer = deferred<TaskList[]>();
    api.listTaskLists.mockImplementation(() => answer.promise);
    accounts = [me];
    const signIn = allSettled(fetchStatusFx, { scope });
    await nextTurn();
    vi.mocked(broadcast).mockClear();
    scopeBind(tasksShareAsked, { scope })();
    expect(shared()).toEqual([]);
    answer.resolve([mine, home]);
    await signIn;
  });
});

describe("a new task whose answer was lost", () => {
  it("is looked for in Google; one that was refused is not", async () => {
    google();
    const scope = await started([[createTaskFx, async () => { throw { kind: "google", status: 403, message: "403" }; }]]);
    await allSettled(taskCreated, { scope, params: { listId: mine.id, title: "Water the plants" } });
    expect(requests()).toEqual({ lists: 0, whole: 0, changes: 0 });
  });

  it("reads what changed; a stronger read asked for meanwhile goes alone and shows the new lists", async () => {
    google();
    const lost = [deferred<Task>(), deferred<Task>()];
    let n = 0;
    const scope = await started([[createTaskFx, () => lost[n++].promise]]);
    const create = () => void allSettled(taskCreated, { scope, params: { listId: mine.id, title: "Water the plants" } });
    create();
    lost[0].reject({ kind: "timeout", message: "30 s" });
    await nextTurn();
    expect(requests()).toEqual({ lists: 0, whole: 0, changes: 2 });
    clearRequests();
    create();
    later(MINUTE);
    google([mine, home, listOf("work", "Work")]);
    void allSettled(tasksRefreshClicked, { scope });
    await nextTurn();
    lost[1].reject({ kind: "timeout", message: "30 s" });
    await vi.waitFor(() => expect(scope.getState($taskLists).map(({ title }) => title)).toEqual(["My Tasks", "Home", "Work"]));
    expect(requests().lists).toBe(1);
  });
});

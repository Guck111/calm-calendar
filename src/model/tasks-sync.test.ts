import { allSettled, fork, type Scope } from "effector";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { broadcast } from "../shared/api/bus";
import type { ChangedTasks, Task, TaskList } from "../shared/api/tasks";
import type { Account } from "../shared/api/types";
import { fetchStatusFx } from "./auth";
import { refreshRequested } from "./events";
import { connectionChanged } from "./connection";
import { retryClicked } from "./sync";
import {
  $tasks,
  $tasksError,
  deleteTaskFx,
  patchTaskFx,
  taskCreated,
  taskDeleted,
  taskListToggled,
  taskSavedElsewhere,
  tasksRefreshClicked,
  tasksShareAsked,
  tasksSyncDue,
  tasksWindowShown,
  taskToggled,
  createTaskFx,
  tasksRetryFx,
} from "./tasks";

vi.mock("../shared/api/bus", async (original) => ({ ...(await original<typeof import("../shared/api/bus")>()), broadcast: vi.fn() }));

const api = vi.hoisted(() => ({
  listTaskLists: vi.fn(),
  listTasks: vi.fn(),
  listChangedTasks: vi.fn(),
}));
vi.mock("../shared/api/tasks", async (original) => ({ ...(await original<typeof import("../shared/api/tasks")>()), ...api }));

const ME = "me@gmail.com";
const me: Account = { email: ME, signedIn: true, features: ["tasks"] };

const mine: TaskList = { id: "mine", googleId: "mine", account: ME, title: "My Tasks", updated: "2026-12-01T10:00:00.000Z" };
const home: TaskList = { id: "home", googleId: "home", account: ME, title: "Home", updated: "2026-12-01T10:00:00.000Z" };

const task = (id: string, over: Partial<Task> = {}): Task => ({
  key: `mine\u0000${id}`,
  id,
  listId: "mine",
  account: ME,
  title: id,
  completed: false,
  position: id,
  ...over,
});

const bank = task("bank", { due: "2026-12-15", updated: "2026-12-15T08:00:00.000Z" });
const rent = task("rent", { completed: true, due: "2026-12-14", updated: "2026-12-14T08:00:00.000Z" });
const tap = task("tap", { key: "home\u0000tap", listId: "home", updated: "2026-12-10T08:00:00.000Z" });

const START = new Date("2026-12-15T09:00:00.000Z");
const MINUTE = 60_000;

const nothingChanged: ChangedTasks = { changed: [], gone: [] };

/** what Google has: the lists and the tasks of each */
const google = (lists: TaskList[] = [mine, home], tasks: Task[] = [bank, rent, tap]) => {
  api.listTaskLists.mockImplementation(async () => lists);
  api.listTasks.mockImplementation(async (list: TaskList) => tasks.filter((x) => x.listId === list.id));
  api.listChangedTasks.mockImplementation(async () => nothingChanged);
};

const requests = () => ({
  lists: api.listTaskLists.mock.calls.length,
  whole: api.listTasks.mock.calls.length,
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
  const promise = new Promise<T>((ok) => (resolve = ok));
  return { promise, resolve };
};

const nextTurn = () => new Promise((done) => setTimeout(done, 0));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(START);
  Object.values(api).forEach((fn) => fn.mockReset());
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

  it("the calendar's refresh every 5 minutes reads no tasks", async () => {
    const scope = await started();
    await allSettled(refreshRequested, { scope });
    expect(requests()).toEqual({ lists: 0, whole: 0, changes: 0 });
  });
});

describe("the hourly reading", () => {
  it("asks each known list once for what changed since Google's latest time, and nothing else", async () => {
    const scope = await started();
    later(60 * MINUTE);
    await hourly(scope);
    expect(requests()).toEqual({ lists: 0, whole: 0, changes: 2 });
    expect(api.listChangedTasks.mock.calls.map(([list, mark]) => [list.id, mark])).toEqual([
      ["mine", "2026-12-15T08:00:00.000Z"],
      ["home", "2026-12-15T08:00:00.000Z"],
    ]);
  });

  it("shows the changes: a changed task in its place, a new one, a gone one taken away", async () => {
    const scope = await started();
    const paid = { ...bank, completed: true, updated: "2026-12-15T09:30:00.000Z" };
    const fresh = task("fresh", { updated: "2026-12-15T09:40:00.000Z" });
    api.listChangedTasks.mockImplementation(async (list: TaskList) =>
      list.id === "mine" ? { changed: [paid, fresh], gone: [rent.key], mark: "2026-12-15T09:40:00.000Z" } : nothingChanged,
    );
    await hourly(scope);
    expect(scope.getState($tasks)).toEqual([paid, tap, fresh]);
  });

  it("a task moved to another list in Google's apps is shown once, in the new list", async () => {
    const scope = await started();
    const moved = { ...bank, key: "home\u0000bank", listId: "home", updated: "2026-12-15T09:30:00.000Z" };
    api.listChangedTasks.mockImplementation(async (list: TaskList) =>
      list.id === "home" ? { changed: [moved], gone: [], mark: moved.updated } : nothingChanged,
    );
    await hourly(scope);
    expect(scope.getState($tasks)).toEqual([rent, tap, moved]);
  });

  it("the next reading starts from the latest time of the changes, never from the computer's clock", async () => {
    const scope = await started();
    api.listChangedTasks.mockImplementation(async (list: TaskList) =>
      list.id === "home" ? { changed: [], gone: [tap.key], mark: "2026-12-15T09:50:00.000Z" } : nothingChanged,
    );
    later(60 * MINUTE);
    await hourly(scope);
    api.listChangedTasks.mockClear();
    later(60 * MINUTE);
    await hourly(scope);
    expect(api.listChangedTasks.mock.calls.map(([, mark]) => mark)).toEqual(["2026-12-15T09:50:00.000Z", "2026-12-15T09:50:00.000Z"]);
  });

  it("an own change does not move the time the next reading starts from", async () => {
    const scope = await started([[patchTaskFx, async ({ task: x }: { task: Task }) => ({ ...x, completed: true, updated: "2026-12-15T09:55:00.000Z" })]]);
    await allSettled(taskToggled, { scope, params: bank.key });
    await hourly(scope);
    expect(api.listChangedTasks.mock.calls.map(([, mark]) => mark)).toEqual(["2026-12-15T08:00:00.000Z", "2026-12-15T08:00:00.000Z"]);
  });

  it("a list deleted in Google: the lists and tasks are read whole again", async () => {
    const scope = await started();
    google([mine], [bank, rent]);
    api.listChangedTasks.mockImplementation(async (list: TaskList) => {
      if (list.id === "home") throw { kind: "google", message: "404: Not Found", status: 404 };
      return nothingChanged;
    });
    await hourly(scope);
    expect(requests()).toMatchObject({ lists: 1, whole: 1 });
    expect(scope.getState($tasks)).toEqual([bank, rent]);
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
    const work: TaskList = { id: "work", googleId: "work", account: ME, title: "Work" };
    const deal = task("deal", { key: "work\u0000deal", listId: "work" });
    google([mine, work], [bank, rent, deal]);
    later(MINUTE);
    await allSettled(tasksRefreshClicked, { scope });
    expect(requests()).toEqual({ lists: 1, whole: 1, changes: 1 });
    expect(api.listTasks.mock.calls[0][0]).toEqual(work);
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
    const answer = deferred<ChangedTasks>();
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
    const answer = deferred<ChangedTasks>();
    api.listChangedTasks.mockImplementationOnce(() => answer.promise);
    const reading = hourly(scope);
    await nextTurn();
    const toggle = allSettled(taskToggled, { scope, params: bank.key });
    await nextTurn();
    answer.resolve({ changed: [{ ...bank, title: "stale" }], gone: [] });
    saved.resolve({ ...bank, completed: true });
    await Promise.all([reading, toggle]);
    expect(requests()).toEqual({ lists: 0, whole: 0, changes: 4 });
    expect(scope.getState($tasks).find((x) => x.id === "bank")).toMatchObject({ title: "bank", completed: true });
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

  it("a task ticked in the widget while the tasks are read: the reading is asked again", async () => {
    const scope = await started();
    const answer = deferred<ChangedTasks>();
    api.listChangedTasks.mockImplementationOnce(() => answer.promise);
    const reading = hourly(scope);
    await nextTurn();
    const done = { ...bank, completed: true };
    const saved = allSettled(taskSavedElsewhere, { scope, params: done });
    await nextTurn();
    answer.resolve({ changed: [bank], gone: [] });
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
    const dated = task("dated", { key: "home\u0000dated", listId: "home", due: "2026-12-16" });
    google([mine, home], [bank, rent, tap, dated]);
    const scope = await started();
    expect(shared()).toEqual([["bank", "dated"]]);
    await allSettled(tasksShareAsked, { scope });
    expect(shared()).toEqual([["bank", "dated"], ["bank", "dated"]]);
    await allSettled(taskListToggled, { scope, params: "home" });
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
      [createTaskFx, async () => task("call", { key: "mine\u0000call", due: "2026-12-15" })],
    ]);
    await allSettled(taskCreated, { scope, params: { listId: "mine", title: "call", due: "2026-12-15" } });
    expect(shared().at(-1)?.sort()).toEqual(["bank", "call"]);
  });
});

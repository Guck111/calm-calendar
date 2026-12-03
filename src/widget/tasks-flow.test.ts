// @vitest-environment jsdom
// Tasks in the widget and the tray agenda on mocked Google requests: which are read, ticking one off
import { allSettled, fork } from "effector";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getAuthStatus } from "../shared/api/bridge";
import { broadcast } from "../shared/api/bus";
import { listAllCalendars, listEvents } from "../shared/api/calendar";
import { TASK_VISIBILITY_KEY, listDueTasks, listTaskLists, patchTask, type Task, type TaskList } from "../shared/api/tasks";
import type { AuthStatus } from "../shared/api/types";
import { $taskError, $tasks, $today, authChanged, refreshRequested, taskCompleted, widgetStarted } from "./model";

vi.mock("../shared/api/bridge", async (original) => ({ ...(await original()), getAuthStatus: vi.fn() }));
vi.mock("../shared/api/bus", async (original) => ({ ...(await original()), broadcast: vi.fn() }));
vi.mock("../shared/api/calendar", async (original) => ({ ...(await original()), listAllCalendars: vi.fn(), listEvents: vi.fn() }));
vi.mock("../shared/api/tasks", async (original) => ({
  ...(await original()),
  listTaskLists: vi.fn(),
  listDueTasks: vi.fn(),
  patchTask: vi.fn(),
}));

const ME = "me@example.com";
const NO_TASKS = "cal-only@example.com";
const list = (googleId: string): TaskList => ({ id: `${ME}\u0000${googleId}`, googleId, account: ME, title: googleId });
const task = (title: string, due: string | undefined, listId = list("home").id): Task => ({
  key: `${listId}\u0000${title}`,
  id: title,
  listId,
  account: ME,
  title,
  ...(due ? { due } : {}),
  completed: false,
  position: title,
});

const status: AuthStatus = {
  clientSource: "build",
  accounts: [
    { email: ME, signedIn: true, features: ["tasks"] },
    { email: NO_TASKS, signedIn: true, features: [] },
  ],
};
const titles = (list: Task[]) => list.map((x) => x.title);
const later = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => ((resolve = yes), (reject = no)));
  return { promise, resolve, reject };
};
const settle = () => new Promise((done) => setTimeout(done, 0));

beforeEach(() => {
  vi.mocked(getAuthStatus).mockResolvedValue(status);
  vi.mocked(listAllCalendars).mockResolvedValue({ calendars: [], failed: [], lost: [] });
  vi.mocked(listEvents).mockResolvedValue([]);
  vi.mocked(listTaskLists).mockResolvedValue([list("home"), list("work")]);
  vi.mocked(listDueTasks).mockImplementation(async (l) =>
    l.googleId === "home"
      ? [task("Overdue", "2026-11-02"), task("Today", "2026-11-11"), task("Tomorrow", "2026-11-12"), task("Later", "2026-11-20"), task("No date", undefined)]
      : [task("Work today", "2026-11-11", l.id)],
  );
});
afterEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
});

const started = async () => {
  const scope = fork({ values: [[$today, new Date(2026, 10, 11)]] });
  await allSettled(widgetStarted, { scope });
  return scope;
};

describe("tasks of the widget", () => {
  it("are the open ones due by tomorrow, from accounts that allowed tasks and lists shown in the calendar", async () => {
    localStorage.setItem(TASK_VISIBILITY_KEY, JSON.stringify({ [list("work").id]: false }));
    const scope = await started();
    expect(titles(scope.getState($tasks))).toEqual(["Overdue", "Today", "Tomorrow"]);
    expect(vi.mocked(listTaskLists).mock.calls.map(([account]) => account)).toEqual([ME]);
    expect(vi.mocked(listDueTasks).mock.calls.map(([l, lastDay]) => [l.googleId, lastDay])).toEqual([
      ["home", "2026-11-12"],
      ["work", "2026-11-12"],
    ]);
  });

  it("are not asked for when no account allowed tasks", async () => {
    vi.mocked(getAuthStatus).mockResolvedValue({ ...status, accounts: [status.accounts[1]] });
    const scope = await started();
    expect(scope.getState($tasks)).toEqual([]);
    expect(listTaskLists).not.toHaveBeenCalled();
  });

  it("keep what was shown when Google does not answer", async () => {
    const scope = await started();
    vi.mocked(listTaskLists).mockRejectedValue({ kind: "network", message: "offline" });
    await allSettled(refreshRequested, { scope });
    expect(titles(scope.getState($tasks))).toEqual(["Overdue", "Today", "Work today", "Tomorrow"]);
  });

  it("are cleared when the last account with tasks signs out and another account stays", async () => {
    const scope = await started();
    vi.mocked(getAuthStatus).mockResolvedValue({ ...status, accounts: [status.accounts[1]] });
    await allSettled(authChanged, { scope });
    expect(scope.getState($tasks)).toEqual([]);
  });

  it("stay cleared when a read started before the last account with tasks signed out answers after it", async () => {
    const scope = await started();
    const lists = later<TaskList[]>();
    vi.mocked(listTaskLists).mockReturnValue(lists.promise);
    const reading = allSettled(refreshRequested, { scope });
    vi.mocked(getAuthStatus).mockResolvedValue({ ...status, accounts: [status.accounts[1]] });
    const signingOut = allSettled(authChanged, { scope });
    await vi.waitFor(() => expect(scope.getState($tasks)).toEqual([]));
    lists.resolve([list("home")]);
    await Promise.all([reading, signingOut]);
    expect(scope.getState($tasks)).toEqual([]);
  });
});

describe("ticking a task off in the widget", () => {
  it("hides it at once, completes it in Google and tells the other windows", async () => {
    const scope = await started();
    vi.mocked(patchTask).mockImplementation(async (x) => ({ ...x, completed: true }));
    await allSettled(taskCompleted, { scope, params: task("Today", "2026-11-11").key });
    expect(titles(scope.getState($tasks))).toEqual(["Overdue", "Work today", "Tomorrow"]);
    expect(patchTask).toHaveBeenCalledWith(expect.objectContaining({ title: "Today" }), { completed: true });
    expect(broadcast).toHaveBeenCalledWith("tasks-changed", { from: "widget" });
  });

  it("puts it back in its place when Google refuses and says why until the next tick", async () => {
    const scope = await started();
    vi.mocked(patchTask).mockRejectedValue({ kind: "network", message: "offline" });
    await allSettled(taskCompleted, { scope, params: task("Today", "2026-11-11").key });
    expect(titles(scope.getState($tasks))).toEqual(["Overdue", "Today", "Work today", "Tomorrow"]);
    expect(broadcast).not.toHaveBeenCalledWith("tasks-changed", expect.anything());
    expect(scope.getState($taskError)).toContain("offline");
    vi.mocked(patchTask).mockImplementation(async (x) => ({ ...x, completed: true }));
    await allSettled(taskCompleted, { scope, params: task("Today", "2026-11-11").key });
    expect(scope.getState($taskError)).toBeNull();
  });

  it("a read while the tick is on its way does not bring the task back, and a refusal puts it back once", async () => {
    const scope = await started();
    const tick = later<Task>();
    vi.mocked(patchTask).mockReturnValue(tick.promise);
    const ticking = allSettled(taskCompleted, { scope, params: task("Today", "2026-11-11").key });
    vi.mocked(listDueTasks).mockClear();
    const reading = allSettled(refreshRequested, { scope });
    await vi.waitFor(() => expect(listDueTasks).toHaveBeenCalledTimes(2));
    await settle();
    expect(titles(scope.getState($tasks))).toEqual(["Overdue", "Work today", "Tomorrow"]);
    tick.reject({ kind: "network", message: "offline" });
    await Promise.all([ticking, reading]);
    expect(titles(scope.getState($tasks))).toEqual(["Overdue", "Today", "Work today", "Tomorrow"]);
  });

  it("the error of a failed tick goes once the tasks are read again", async () => {
    const scope = await started();
    vi.mocked(patchTask).mockRejectedValue({ kind: "network", message: "offline" });
    await allSettled(taskCompleted, { scope, params: task("Today", "2026-11-11").key });
    await allSettled(refreshRequested, { scope });
    expect(scope.getState($taskError)).toBeNull();
  });

  it("the error stays through a read that started before the tick failed", async () => {
    const scope = await started();
    const lists = later<TaskList[]>();
    vi.mocked(listTaskLists).mockReturnValue(lists.promise);
    const reading = allSettled(refreshRequested, { scope });
    vi.mocked(patchTask).mockRejectedValue({ kind: "network", message: "offline" });
    const ticking = allSettled(taskCompleted, { scope, params: task("Today", "2026-11-11").key });
    await vi.waitFor(() => expect(scope.getState($taskError)).toContain("offline"));
    lists.resolve([list("home"), list("work")]);
    await Promise.all([reading, ticking]);
    expect(scope.getState($taskError)).toContain("offline");
  });

  it("asks who is signed in again when the sign-in has expired", async () => {
    const scope = await started();
    vi.mocked(patchTask).mockRejectedValue({ kind: "not_signed_in", message: "Sign in" });
    vi.mocked(getAuthStatus).mockClear();
    await allSettled(taskCompleted, { scope, params: task("Today", "2026-11-11").key });
    expect(getAuthStatus).toHaveBeenCalled();
  });
});

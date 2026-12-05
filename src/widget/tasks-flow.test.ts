// @vitest-environment jsdom
// Tasks in the widget and the tray agenda on mocked Google requests: which are read, ticking one off
import { allSettled, fork } from "effector";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getAuthStatus } from "../shared/api/bridge";
import { broadcast } from "../shared/api/bus";
import { listAllCalendars, listEvents } from "../shared/api/calendar";
import { TASK_VISIBILITY_KEY, listDueTasks, listTaskLists, patchTask, type Task, type TaskList } from "../shared/api/tasks";
import type { AuthStatus } from "../shared/api/types";
import { $taskError, $tasks, $today, authChanged, minuteTicked, refreshRequested, scheduleShown, taskCompleted, tasksRefreshRequested, widgetStarted } from "./model";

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

const deferred = <T>() => {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((ok, fail) => ((resolve = ok), (reject = fail)));
  return { promise, resolve, reject };
};
const nextTurn = () => new Promise((done) => setTimeout(done, 0));
const today = task("Today", "2026-11-11");
const overdue = task("Overdue", "2026-11-02");
/** reads of the "home" list wait for the test from now on; the "work" list answers at once */
const heldHomeReads = () => {
  const reads: ((tasks: Task[]) => void)[] = [];
  vi.mocked(listDueTasks).mockImplementation((l) =>
    l.googleId === "home" ? new Promise((ok) => reads.push(ok)) : Promise.resolve([task("Work today", "2026-11-11", l.id)]),
  );
  return reads;
};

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
  await allSettled(scheduleShown, { scope });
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

  it("keep what was shown when a sign-in in another window reads them again and Google does not answer", async () => {
    const scope = await started();
    vi.mocked(listTaskLists).mockRejectedValue({ kind: "network", message: "offline" });
    await allSettled(authChanged, { scope });
    expect(titles(scope.getState($tasks))).toEqual(["Overdue", "Today", "Work today", "Tomorrow"]);
  });

  it("of an account Google does not answer leave the tasks of the other accounts shown", async () => {
    const OTHER = "other@example.com";
    vi.mocked(getAuthStatus).mockResolvedValue({ ...status, accounts: [...status.accounts, { email: OTHER, signedIn: true, features: ["tasks"] }] });
    vi.mocked(listTaskLists).mockImplementation(async (account) => {
      if (account === OTHER) throw { kind: "network", message: "offline" };
      return [list("home"), list("work")];
    });
    const scope = await started();
    expect(vi.mocked(listTaskLists).mock.calls.map(([account]) => account)).toContain(OTHER);
    expect(titles(scope.getState($tasks))).toEqual(["Overdue", "Today", "Work today", "Tomorrow"]);
  });

  it("a read on its way when the last account with tasks signs out does not bring its tasks back", async () => {
    const scope = await started();
    const reads = heldHomeReads();
    const read = allSettled(tasksRefreshRequested, { scope });
    await nextTurn();
    vi.mocked(getAuthStatus).mockResolvedValue({ ...status, accounts: [status.accounts[1]] });
    const auth = allSettled(authChanged, { scope });
    await nextTurn();
    expect(scope.getState($tasks)).toEqual([]);
    reads[0]([overdue, today]);
    await Promise.all([read, auth]);
    expect(scope.getState($tasks)).toEqual([]);
  });

  it("are read again with each refresh of the window (every five minutes, each show of the agenda): what changed in Google shows", async () => {
    const scope = await started();
    vi.mocked(listDueTasks).mockImplementation(async (l) => (l.googleId === "home" ? [task("New today", "2026-11-11")] : []));
    await allSettled(refreshRequested, { scope });
    expect(titles(scope.getState($tasks))).toEqual(["New today"]);
  });

  it("are read again when a new day starts, up to its tomorrow", async () => {
    vi.mocked(listDueTasks).mockImplementation(async (l) =>
      l.googleId === "home" ? [task("Due 11th", "2026-11-11"), task("Due 12th", "2026-11-12"), task("Due 13th", "2026-11-13")] : [],
    );
    const scope = await started();
    expect(titles(scope.getState($tasks))).toEqual(["Due 11th", "Due 12th"]);
    vi.mocked(listDueTasks).mockClear();
    await allSettled(minuteTicked, { scope, params: new Date(2026, 10, 12, 0, 1) });
    expect(vi.mocked(listDueTasks).mock.calls.map(([l, lastDay]) => [l.googleId, lastDay])).toEqual([
      ["home", "2026-11-13"],
      ["work", "2026-11-13"],
    ]);
    expect(titles(scope.getState($tasks))).toEqual(["Due 11th", "Due 12th", "Due 13th"]);
  });

  it("are cleared when the last account with tasks signs out and another account stays", async () => {
    const scope = await started();
    vi.mocked(getAuthStatus).mockResolvedValue({ ...status, accounts: [status.accounts[1]] });
    await allSettled(authChanged, { scope });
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

  it("a read while the tick waits for Google does not bring the task back, nor twice when Google refuses", async () => {
    const scope = await started();
    const answer = deferred<Task>();
    vi.mocked(patchTask).mockReturnValue(answer.promise);
    const tick = allSettled(taskCompleted, { scope, params: today.key });
    const read = allSettled(tasksRefreshRequested, { scope });
    await nextTurn();
    expect(titles(scope.getState($tasks))).toEqual(["Overdue", "Work today", "Tomorrow"]);
    answer.reject({ kind: "network", message: "offline" });
    await Promise.all([tick, read]);
    expect(titles(scope.getState($tasks))).toEqual(["Overdue", "Today", "Work today", "Tomorrow"]);
  });

  it("a read on its way when Google completes the task is dropped and done again", async () => {
    const scope = await started();
    const reads = heldHomeReads();
    vi.mocked(patchTask).mockImplementation(async (x) => ({ ...x, completed: true }));
    const read = allSettled(tasksRefreshRequested, { scope });
    await nextTurn();
    const tick = allSettled(taskCompleted, { scope, params: today.key });
    await nextTurn();
    // the read started before Google completed the task still has it open
    reads[0]([overdue, today]);
    await nextTurn();
    expect(titles(scope.getState($tasks))).toEqual(["Overdue", "Work today", "Tomorrow"]);
    expect(reads).toHaveLength(2);
    reads[1]([overdue]);
    await Promise.all([read, tick]);
    expect(titles(scope.getState($tasks))).toEqual(["Overdue", "Work today"]);
  });

  it("a task completed from the widget and opened again elsewhere shows again with the next read", async () => {
    const scope = await started();
    vi.mocked(patchTask).mockImplementation(async (x) => ({ ...x, completed: true }));
    await allSettled(taskCompleted, { scope, params: today.key });
    expect(titles(scope.getState($tasks))).toEqual(["Overdue", "Work today", "Tomorrow"]);
    await allSettled(tasksRefreshRequested, { scope });
    expect(titles(scope.getState($tasks))).toEqual(["Overdue", "Today", "Work today", "Tomorrow"]);
  });

  it("two ticks Google refuses come back each in its own place", async () => {
    const scope = await started();
    const answers = [deferred<Task>(), deferred<Task>()];
    let n = 0;
    vi.mocked(patchTask).mockImplementation(() => answers[n++].promise);
    const ticks = [allSettled(taskCompleted, { scope, params: overdue.key }), allSettled(taskCompleted, { scope, params: today.key })];
    answers[1].reject({ kind: "network", message: "offline" });
    await nextTurn();
    answers[0].reject({ kind: "network", message: "offline" });
    await Promise.all(ticks);
    expect(titles(scope.getState($tasks))).toEqual(["Overdue", "Today", "Work today", "Tomorrow"]);
  });

  it("why a tick failed stays through a read already on its way and goes with a read started after", async () => {
    const scope = await started();
    const reads = heldHomeReads();
    vi.mocked(patchTask).mockRejectedValue({ kind: "network", message: "offline" });
    const before = allSettled(tasksRefreshRequested, { scope });
    await nextTurn();
    const tick = allSettled(taskCompleted, { scope, params: today.key });
    await nextTurn();
    reads[0]([overdue, today]);
    await Promise.all([before, tick]);
    expect(scope.getState($taskError)).toContain("offline");
    const after = allSettled(tasksRefreshRequested, { scope });
    await nextTurn();
    reads[1]([overdue, today]);
    await after;
    expect(scope.getState($taskError)).toBeNull();
  });

  it("why a tick failed goes when the last account with tasks signs out", async () => {
    const scope = await started();
    vi.mocked(patchTask).mockRejectedValue({ kind: "network", message: "offline" });
    await allSettled(taskCompleted, { scope, params: today.key });
    expect(scope.getState($taskError)).toContain("offline");
    vi.mocked(getAuthStatus).mockResolvedValue({ ...status, accounts: [status.accounts[1]] });
    await allSettled(authChanged, { scope });
    expect(scope.getState($taskError)).toBeNull();
  });

  it("asks who is signed in again when the sign-in has expired", async () => {
    const scope = await started();
    vi.mocked(patchTask).mockRejectedValue({ kind: "not_signed_in", message: "Sign in" });
    vi.mocked(getAuthStatus).mockClear();
    await allSettled(taskCompleted, { scope, params: task("Today", "2026-11-11").key });
    expect(getAuthStatus).toHaveBeenCalled();
  });

  it("a tick refused for an account that is signed out by now takes its tasks off", async () => {
    const scope = await started();
    vi.mocked(patchTask).mockRejectedValue({ kind: "not_signed_in", message: "Sign in" });
    vi.mocked(getAuthStatus).mockResolvedValue({ ...status, accounts: [status.accounts[1]] });
    await allSettled(taskCompleted, { scope, params: today.key });
    expect(scope.getState($tasks)).toEqual([]);
  });

  it("a tick refused when another account is signed out by now reads the tasks of those left", async () => {
    const scope = await started();
    vi.mocked(patchTask).mockRejectedValue({ kind: "not_signed_in", message: "Sign in" });
    vi.mocked(getAuthStatus).mockResolvedValue({ ...status, accounts: [status.accounts[0], { ...status.accounts[1], signedIn: false }] });
    vi.mocked(listTaskLists).mockClear();
    await allSettled(taskCompleted, { scope, params: today.key });
    expect(listTaskLists).toHaveBeenCalledWith(ME);
  });

  it("a tick refused for an account that still counts as signed in reads nothing again", async () => {
    const scope = await started();
    vi.mocked(patchTask).mockRejectedValue({ kind: "not_signed_in", message: "Sign in" });
    vi.mocked(listTaskLists).mockClear();
    vi.mocked(listAllCalendars).mockClear();
    await allSettled(taskCompleted, { scope, params: today.key });
    expect(listTaskLists).not.toHaveBeenCalled();
    expect(listAllCalendars).not.toHaveBeenCalled();
    expect(titles(scope.getState($tasks))).toContain("Today");
  });
});

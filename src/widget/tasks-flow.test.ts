// @vitest-environment jsdom
// Tasks in the widget and the tray agenda: they come from the main window, only the tick goes to Google from here
import { allSettled, fork } from "effector";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getAuthStatus, googleRequest } from "@/shared/api/bridge";
import { broadcast } from "@/shared/api/bus";
import { clearCache } from "@/shared/api/cache";
import { memoryTasks } from "@/shared/api/memory";
import { dueToApi, type Task, type TaskList } from "@/shared/api/tasks";
import { splitRef } from "@/shared/api/ref";
import type { AppError, AuthStatus } from "@/shared/api/types";
import {
  $taskError,
  $tasks,
  $tasksWaiting,
  $today,
  authChanged,
  minuteTicked,
  refreshRequested,
  scheduleShown,
  taskCompleted,
  tasksAsked,
  tasksShared,
  widgetStarted,
} from "./model";

vi.mock("@/shared/api/bridge", async (original) => ({ ...(await original()), getAuthStatus: vi.fn(), googleRequest: vi.fn() }));
const tauri = vi.hoisted(() => ({ on: true }));
vi.mock("@/shared/api/bus", async (original) => ({
  ...(await original()),
  broadcast: vi.fn(),
  get inTauri() {
    return tauri.on;
  },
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
const overdue = task("Overdue", "2026-11-02");
const today = task("Today", "2026-11-11");
const tomorrow = task("Tomorrow", "2026-11-12");
const later = task("Later", "2026-11-20");
const workToday = task("Work today", "2026-11-11", list("work").id);
/** what the main window sends: open tasks with a day, list by list */
const fromMain = [overdue, today, tomorrow, later, workToday];

const google = vi.mocked(googleRequest);
type Asked = [account: string, method: string, path: string, query?: Record<string, string>, body?: Record<string, unknown>];
/** Google has these tasks, and no calendars */
const has = (...tasks: Task[]) => {
  const lists = { [ME]: ["home", "work"].map((id) => ({ id, title: id })) };
  const inLists: Record<string, Record<string, unknown>[]> = {};
  for (const { id, title, due, position, listId } of tasks) (inLists[splitRef(listId).googleId] ??= []).push({ id, title, position, status: "needsAction", ...(due ? { due: dueToApi(due) } : {}) });
  google.mockImplementation((async (...[account, method, path, query = {}, body]: Asked) =>
    (path.startsWith("/tasks/") ? memoryTasks(inLists, lists, () => 1, account, method, path, query, body) : { items: [] })) as typeof googleRequest);
};
/** what Google was asked to change */
const ticks = () => google.mock.calls.filter(([, method]) => method !== "GET");
const tickOf = (task: Task) => [task.account, "PATCH", `/tasks/v1/lists/${splitRef(task.listId).googleId}/tasks/${encodeURIComponent(task.id)}`, undefined, { status: "completed" }];
/** the answer of Google to a tick: the widget asks it for nothing else */
const answerTicks = (answer: () => Promise<never>) => google.mockImplementation(answer);
const OFFLINE: AppError = { kind: "network", message: "offline" };
const SIGNED_OUT: AppError = { kind: "not_signed_in", message: "Sign in" };

beforeEach(() => {
  clearCache();
  vi.mocked(getAuthStatus).mockResolvedValue(status);
  has(...fromMain);
});
afterEach(() => {
  tauri.on = true;
  vi.resetAllMocks();
  localStorage.clear();
});

const started = async (shared: Task[] | null = fromMain) => {
  const scope = fork({ values: [[$today, new Date(2026, 10, 11)]] });
  await allSettled(scheduleShown, { scope });
  await allSettled(widgetStarted, { scope });
  if (shared) await allSettled(tasksShared, { scope, params: { tasks: shared } });
  return scope;
};

describe("tasks of the widget", () => {
  it("are the open ones due by tomorrow the main window sent, the oldest first", async () => {
    const scope = await started();
    expect(titles(scope.getState($tasks))).toEqual(["Overdue", "Today", "Work today", "Tomorrow"]);
  });

  it("are never read from Google here: not at the start, on a refresh, at a sign-in or on a new day", async () => {
    const scope = await started();
    await allSettled(refreshRequested, { scope });
    await allSettled(authChanged, { scope });
    await allSettled(minuteTicked, { scope, params: new Date(2026, 10, 12, 0, 1) });
    expect(googleRequest).not.toHaveBeenCalled();
  });

  it("are asked of the main window when the window starts waiting for them and when it listens", async () => {
    const scope = await started(null);
    expect(broadcast).toHaveBeenCalledWith("tasks-asked");
    vi.mocked(broadcast).mockClear();
    await allSettled(tasksAsked, { scope });
    expect(broadcast).toHaveBeenCalledWith("tasks-asked");
  });

  it("requests a fresh list when permission for a second account arrives after its tasks", async () => {
    const scope = await started([today]);
    const second = { ...today, account: NO_TASKS, key: "second" };
    const tasks = [today, second];
    vi.mocked(broadcast).mockClear();
    await allSettled(tasksShared, { scope, params: { tasks } });
    expect(scope.getState($tasks)).toEqual([today]);
    await allSettled(taskCompleted, { scope, params: second.key });
    expect(ticks()).toEqual([]);
    vi.mocked(getAuthStatus).mockResolvedValue({ ...status, accounts: [status.accounts[0], { ...status.accounts[1], features: ["tasks"] }] });
    await allSettled(authChanged, { scope });
    expect(broadcast).toHaveBeenCalledWith("tasks-asked");
    expect(scope.getState($tasks)).toEqual([today]);
    await allSettled(tasksShared, { scope, params: { tasks } });
    expect(scope.getState($tasks)).toEqual(tasks);
  });

  it("are taken from a list that also has tasks of an account not known here yet", async () => {
    const scope = await started([today, { ...today, account: NO_TASKS, key: "second" }]);
    expect(scope.getState($tasksWaiting)).toBe(false);
    expect(scope.getState($tasks)).toEqual([today]);
  });

  it("are not asked when the app has no Google client: its accounts cannot be read", async () => {
    vi.mocked(getAuthStatus).mockResolvedValue({ ...status, clientSource: "none" });
    await started(null);
    expect(broadcast).not.toHaveBeenCalledWith("tasks-asked");
  });

  it("are asked once at the start, not again when they come", async () => {
    await started();
    expect(vi.mocked(broadcast).mock.calls.filter(([name]) => name === "tasks-asked")).toHaveLength(1);
  });

  it("are not asked before the window knows an account that allowed tasks: the demo would show none", async () => {
    tauri.on = false;
    const scope = fork({ values: [[$today, new Date(2026, 10, 11)]] });
    await allSettled(scheduleShown, { scope });
    await allSettled(tasksAsked, { scope });
    expect(googleRequest).not.toHaveBeenCalled();
    expect(scope.getState($tasksWaiting)).toBe(false);
    has(today);
    await allSettled(widgetStarted, { scope });
    expect(titles(scope.getState($tasks))).toEqual(["Today"]);
  });

  it("are not asked by a window that does not show them", async () => {
    const scope = fork();
    await allSettled(widgetStarted, { scope });
    await allSettled(tasksAsked, { scope });
    expect(broadcast).not.toHaveBeenCalledWith("tasks-asked");
  });

  it("are asked of the main window again when they are waited for again: it may have nothing new to send by itself", async () => {
    const scope = await started();
    vi.mocked(getAuthStatus).mockResolvedValue({ ...status, accounts: [status.accounts[1]] });
    await allSettled(authChanged, { scope });
    vi.mocked(broadcast).mockClear();
    vi.mocked(getAuthStatus).mockResolvedValue(status);
    await allSettled(authChanged, { scope });
    expect(vi.mocked(broadcast).mock.calls.filter(([name]) => name === "tasks-asked")).toHaveLength(1);
  });

  it("in a browser without Tauri, where no main window answers, are the demo tasks read here", async () => {
    tauri.on = false;
    has(today, later, task("Someday", undefined));
    const scope = await started(null);
    await allSettled(tasksAsked, { scope });
    expect(new Set(google.mock.calls.filter(([, , path]) => path.startsWith("/tasks/")).map(([account, method, path]) => `${account} ${method} ${path}`))).toEqual(new Set([
      `${ME} GET /tasks/v1/users/@me/lists`, `${ME} GET /tasks/v1/lists/home/tasks`, `${ME} GET /tasks/v1/lists/work/tasks`,
    ]));
    expect(titles(scope.getState($tasks))).toEqual(["Today"]);
    expect(broadcast).not.toHaveBeenCalledWith("tasks-asked");
  });

  it("wait for the main window until it sends them, and do not when no account allowed tasks", async () => {
    const scope = await started(null);
    expect(scope.getState($tasksWaiting)).toBe(true);
    expect(scope.getState($tasks)).toEqual([]);
    await allSettled(tasksShared, { scope, params: { tasks: [] } });
    expect(scope.getState($tasksWaiting)).toBe(false);

    vi.mocked(getAuthStatus).mockResolvedValue({ ...status, accounts: [status.accounts[1]] });
    const without = await started(null);
    expect(without.getState($tasksWaiting)).toBe(false);
  });

  it("show what the main window sends next: a task created there comes here", async () => {
    const scope = await started();
    await allSettled(tasksShared, { scope, params: { tasks: [...fromMain, task("New today", "2026-11-11")] } });
    expect(titles(scope.getState($tasks))).toEqual(["Overdue", "New today", "Today", "Work today", "Tomorrow"]);
  });

  it("move to the new day's tomorrow when a new day starts", async () => {
    const scope = await started();
    await allSettled(minuteTicked, { scope, params: new Date(2026, 10, 19, 0, 1) });
    expect(titles(scope.getState($tasks))).toEqual(["Overdue", "Today", "Work today", "Tomorrow", "Later"]);
  });

  it("are cleared when the last account with tasks signs out and another account stays, and waited for when tasks are allowed again", async () => {
    const scope = await started();
    vi.mocked(getAuthStatus).mockResolvedValue({ ...status, accounts: [status.accounts[1]] });
    await allSettled(authChanged, { scope });
    expect(scope.getState($tasks)).toEqual([]);
    vi.mocked(getAuthStatus).mockResolvedValue(status);
    await allSettled(authChanged, { scope });
    expect(scope.getState($tasksWaiting)).toBe(true);
  });
});

describe("ticking a task off in the widget", () => {
  it("hides it at once, completes it in Google and gives the main window Google's answer", async () => {
    const scope = await started();
    await allSettled(taskCompleted, { scope, params: today.key });
    expect(titles(scope.getState($tasks))).toEqual(["Overdue", "Work today", "Tomorrow"]);
    expect(ticks()).toEqual([tickOf(today)]);
    expect(broadcast).toHaveBeenCalledWith("tasks-changed", { from: "widget", task: { ...today, completed: true } });
  });

  it("puts it back in its place when Google refuses and says why until the next tick", async () => {
    const scope = await started();
    answerTicks(() => Promise.reject(OFFLINE));
    await allSettled(taskCompleted, { scope, params: today.key });
    expect(titles(scope.getState($tasks))).toEqual(["Overdue", "Today", "Work today", "Tomorrow"]);
    expect(broadcast).not.toHaveBeenCalledWith("tasks-changed", expect.anything());
    expect(scope.getState($taskError)).toContain("offline");
    has(...fromMain);
    await allSettled(taskCompleted, { scope, params: today.key });
    expect(scope.getState($taskError)).toBeNull();
  });

  it("why a tick failed goes when the main window sends its tasks again", async () => {
    const scope = await started();
    answerTicks(() => Promise.reject(OFFLINE));
    await allSettled(taskCompleted, { scope, params: today.key });
    await allSettled(tasksShared, { scope, params: { tasks: fromMain } });
    expect(scope.getState($taskError)).toBeNull();
  });

  it("tasks the main window sends while the tick waits for Google do not bring it back, nor twice when Google refuses", async () => {
    const scope = await started();
    const answer = deferred<never>();
    answerTicks(() => answer.promise);
    const tick = allSettled(taskCompleted, { scope, params: today.key });
    await nextTurn();
    const sent = allSettled(tasksShared, { scope, params: { tasks: fromMain } });
    await nextTurn();
    expect(titles(scope.getState($tasks))).toEqual(["Overdue", "Work today", "Tomorrow"]);
    answer.reject(OFFLINE);
    await Promise.all([tick, sent]);
    expect(titles(scope.getState($tasks))).toEqual(["Overdue", "Today", "Work today", "Tomorrow"]);
  });

  it("a completed task stays hidden while the main window still sends it open, and shows again once opened elsewhere", async () => {
    const scope = await started();
    await allSettled(taskCompleted, { scope, params: today.key });
    // sent before the main window had Google's answer
    await allSettled(tasksShared, { scope, params: { tasks: fromMain } });
    expect(titles(scope.getState($tasks))).toEqual(["Overdue", "Work today", "Tomorrow"]);
    await allSettled(tasksShared, { scope, params: { tasks: fromMain.filter((x) => x !== today) } });
    await allSettled(tasksShared, { scope, params: { tasks: fromMain } });
    expect(titles(scope.getState($tasks))).toEqual(["Overdue", "Today", "Work today", "Tomorrow"]);
  });

  it("two ticks Google refuses come back each in its own place", async () => {
    const scope = await started();
    const answers = [deferred<never>(), deferred<never>()];
    let n = 0;
    answerTicks(() => answers[n++].promise);
    const both = [allSettled(taskCompleted, { scope, params: overdue.key }), allSettled(taskCompleted, { scope, params: today.key })];
    answers[1].reject(OFFLINE);
    await nextTurn();
    answers[0].reject(OFFLINE);
    await Promise.all(both);
    expect(titles(scope.getState($tasks))).toEqual(["Overdue", "Today", "Work today", "Tomorrow"]);
  });

  it("a task completed here shows again after a sign-out and a sign-in once the main window sends it open: it was opened elsewhere", async () => {
    const scope = await started();
    await allSettled(taskCompleted, { scope, params: today.key });
    vi.mocked(getAuthStatus).mockResolvedValue({ ...status, accounts: [status.accounts[1]] });
    await allSettled(authChanged, { scope });
    vi.mocked(getAuthStatus).mockResolvedValue(status);
    await allSettled(authChanged, { scope });
    await allSettled(tasksShared, { scope, params: { tasks: fromMain } });
    expect(titles(scope.getState($tasks))).toContain("Today");
  });

  it("why a tick failed goes when the last account with tasks signs out", async () => {
    const scope = await started();
    answerTicks(() => Promise.reject(OFFLINE));
    await allSettled(taskCompleted, { scope, params: today.key });
    expect(scope.getState($taskError)).toContain("offline");
    vi.mocked(getAuthStatus).mockResolvedValue({ ...status, accounts: [status.accounts[1]] });
    await allSettled(authChanged, { scope });
    expect(scope.getState($taskError)).toBeNull();
  });

  it("asks who is signed in again when the sign-in has expired", async () => {
    const scope = await started();
    answerTicks(() => Promise.reject(SIGNED_OUT));
    vi.mocked(getAuthStatus).mockClear();
    await allSettled(taskCompleted, { scope, params: today.key });
    expect(getAuthStatus).toHaveBeenCalled();
  });

  it("a tick refused for an account that is signed out by now takes its tasks off", async () => {
    const scope = await started();
    answerTicks(() => Promise.reject(SIGNED_OUT));
    vi.mocked(getAuthStatus).mockResolvedValue({ ...status, accounts: [status.accounts[1]] });
    await allSettled(taskCompleted, { scope, params: today.key });
    expect(scope.getState($tasks)).toEqual([]);
  });

  it("a tick refused for an account that still counts as signed in reads nothing again", async () => {
    const scope = await started();
    answerTicks(() => Promise.reject(SIGNED_OUT));
    google.mockClear();
    vi.mocked(broadcast).mockClear();
    await allSettled(taskCompleted, { scope, params: today.key });
    expect(google.mock.calls).toEqual([tickOf(today)]);
    // the main window is asked for nothing either
    expect(broadcast).not.toHaveBeenCalled();
    expect(titles(scope.getState($tasks))).toContain("Today");
  });
});

it("the example tasks are asked for, shown and ticked without a Google client too", async () => {
  const example = { ...today, account: "demo", key: "demo-task" };
  vi.mocked(getAuthStatus).mockResolvedValue({ clientSource: "none", accounts: [{ email: "demo", signedIn: true, features: ["tasks"] }] });
  const scope = await started([example]);
  expect(broadcast).toHaveBeenCalledWith("tasks-asked");
  expect(scope.getState($tasks)).toEqual([example]);
  await allSettled(taskCompleted, { scope, params: example.key });
  expect(ticks()).toEqual([tickOf(example)]);
});

it.each([true, false])("rejects the tasks of the account after a switch to the preview, and of the preview before it (the main window switches first: %s)", async (mainFirst) => {
  const demo = { ...today, account: "demo", key: "demo-task" };
  const preview: AuthStatus = { clientSource: "build", accounts: [{ email: "demo", signedIn: true, features: ["tasks"] }] };
  const scope = await started([today]);
  const signOut = async () => {
    vi.mocked(getAuthStatus).mockResolvedValue(preview);
    await allSettled(authChanged, { scope });
  };
  if (mainFirst) {
    await allSettled(tasksShared, { scope, params: { tasks: [demo] } });
    expect(scope.getState($tasks)).not.toContainEqual(demo);
    await allSettled(taskCompleted, { scope, params: demo.key });
  }
  await signOut();
  expect(scope.getState($tasks)).not.toContainEqual(today);
  await allSettled(tasksShared, { scope, params: { tasks: [today] } });
  expect(scope.getState($tasks)).toEqual([]);
  await allSettled(taskCompleted, { scope, params: today.key });
  expect(ticks()).toEqual([]);
  await allSettled(tasksShared, { scope, params: { tasks: [demo] } });
  expect(scope.getState($tasks)).toEqual([demo]);
  await allSettled(tasksShared, { scope, params: { tasks: [today] } });
  expect(scope.getState($tasks)).toEqual([demo]);
});

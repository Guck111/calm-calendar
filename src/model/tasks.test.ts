import { allSettled, fork, type Scope } from "effector";
import { afterEach, describe, expect, it, vi } from "vitest";
import { broadcast } from "@/shared/api/bus";
import type { Task, TaskChanges, TaskList } from "@/shared/api/tasks";
import type { Account } from "@/shared/api/types";
import { orderTasks } from "@/shared/lib/tasks";
import { fetchStatusFx, signInFx, signOutFx } from "./auth";
import { $actionError } from "./events";
import { $gridTasks, $newSubtaskOf, $openTask, $taskLists, $tasks, $tasksError, subtaskStarted, taskListToggled, taskOpened } from "./tasks";
import {
  $inGoogle,
  $movingTasks,
  clearCompletedFx,
  completedCleared,
  createTaskFx,
  deleteTaskFx,
  moveTaskFx,
  patchTaskFx,
  taskChanged,
  taskCreated,
  taskDeleted,
  taskMoved,
  taskToggled,
} from "./tasks-changes";
import { fetchTasksFx, syncTasksFx } from "./tasks-requests";
import { tasksRequested } from "./tasks-reading";
import "./tasks-shared";

vi.mock("@/shared/api/bus", async (original) => ({ ...(await original<typeof import("@/shared/api/bus")>()), broadcast: vi.fn() }));

const ME = "me@gmail.com";
const WORK = "work@company.com";
const me: Account = { email: ME, signedIn: true, features: ["tasks"] };
const work: Account = { email: WORK, signedIn: true, features: [] };

const mine: TaskList = { id: "mine", googleId: "mine", account: ME, title: "My Tasks" };
const home: TaskList = { id: "home", googleId: "home", account: ME, title: "Home" };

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

const bank = task("bank", { due: "2026-11-09" });
const rent = task("rent", { completed: true, due: "2026-11-10" });
const tap = task("tap", { key: "home\u0000tap", listId: "home" });

const OTHER = "other@gmail.com";
const otherWithTasks: Account = { email: OTHER, signedIn: true, features: ["tasks"] };
const job: TaskList = { id: "job", googleId: "job", account: OTHER, title: "Job" };
const deal = task("deal", { key: "job\u0000deal", listId: "job", account: OTHER });

const deferred = <T>() => {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((ok, fail) => ((resolve = ok), (reject = fail)));
  return { promise, resolve, reject };
};

/** a signed-in app with the tasks already on screen */
const started = async (handlers: unknown[] = [], accounts: Account[] = [me]): Promise<Scope> => {
  const scope = fork({
    handlers: [
      [fetchStatusFx, async () => ({ clientSource: "file" as const, accounts })],
      [fetchTasksFx, async ({ id }: { id: number }) => ({ lists: [mine, home], tasks: [bank, rent, tap], failed: [], id })],
      ...handlers,
    ] as never,
  });
  await allSettled(fetchStatusFx, { scope });
  return scope;
};

/** the first read answers at once; later ones wait until the test answers them with the tasks Google has */
const heldReads = (shown: Task[] = [bank, rent, tap]) => {
  const reads: ((tasks: Task[]) => void)[] = [];
  let first = true;
  const read = ({ id }: { id: number }) => {
    if (first) {
      first = false;
      return Promise.resolve({ lists: [mine, home], tasks: shown, failed: [], id });
    }
    return new Promise((ok) => reads.push((tasks) => ok({ lists: [mine, home], tasks, failed: [], id })));
  };
  return { reads, handler: [fetchTasksFx, read] };
};

/** every read answers at once; asked keeps whose tasks each read was for */
const countedReads = () => {
  const asked: string[][] = [];
  const read = async ({ accounts, id }: { accounts: string[]; id: number }) => {
    asked.push(accounts);
    return { lists: [mine, home], tasks: [bank, rent, tap], failed: [], id };
  };
  return { asked, handler: [fetchTasksFx, read] };
};

/** the accounts are `before` until signedOut(), `after` from then on. The same answers every time: a new list
 *  of accounts would start the reading of calendars again */
const statusAround = (before: Account[], after: Account[]) => {
  const answers = { before: { clientSource: "file" as const, accounts: before }, after: { clientSource: "file" as const, accounts: after } };
  let out = false;
  return { signedOut: () => void (out = true), handler: [fetchStatusFx, async () => (out ? answers.after : answers.before)] };
};

/** the first read brings bank of me and deal of the other account, or the tasks given; the reads after it never answer */
const onlyFirstRead = (tasks: Task[] = [bank, deal]) => {
  let reads = 0;
  const read = ({ id }: { id: number }) =>
    ++reads === 1 ? Promise.resolve({ lists: [mine, job], tasks, failed: [], id }) : new Promise(() => {});
  return [fetchTasksFx, read];
};

/** every read brings these tasks */
const bringing = (tasks: Task[], lists: TaskList[] = [mine]) => [
  fetchTasksFx,
  async ({ id }: { id: number }) => ({ lists, tasks, failed: [], id }),
];

const nextTurn = () => new Promise((done) => setTimeout(done, 0));

const titles = (scope: Scope) => scope.getState($tasks).map((t) => t.title);
const byId = (scope: Scope, id: string) => scope.getState($tasks).find((t) => t.id === id);

/** the titles in the order the panel shows them, a subtask after a dash */
const rows = (scope: Scope) => orderTasks(scope.getState($tasks)).map(({ task: t, depth }) => (depth ? `- ${t.title}` : t.title));

/** what the app throws while it handles a click ends in the console */
const consoleErrors = () => vi.spyOn(console, "error").mockImplementation(() => {});
afterEach(() => vi.restoreAllMocks());

describe("loading", () => {
  it("tasks are read as soon as an account that allowed them is signed in", async () => {
    const scope = await started();
    expect(scope.getState($taskLists)).toEqual([mine, home]);
    expect(titles(scope)).toEqual(["bank", "rent", "tap"]);
  });

  it("only accounts that gave the permission are asked", async () => {
    const asked: string[][] = [];
    const scope = await started(
      [[fetchTasksFx, async ({ accounts, id }: { accounts: string[]; id: number }) => (asked.push(accounts), { lists: [], tasks: [], failed: [], id })]],
      [me, work, { email: "old@gmail.com", signedIn: false, features: ["tasks"] }],
    );
    await allSettled(tasksRequested, { scope });
    expect(asked).toEqual([[ME], [ME]]);
  });

  it("no account allowed tasks: nothing is asked and nothing is shown", async () => {
    let asked = 0;
    const scope = await started([[fetchTasksFx, async () => (asked++, { lists: [mine], tasks: [bank], failed: [], id: 1 })]], [work]);
    await allSettled(tasksRequested, { scope });
    expect(asked).toBe(0);
    expect(scope.getState($tasks)).toEqual([]);
  });

  it("a late answer to an older request does not replace a newer one", async () => {
    const first = deferred<unknown>();
    let calls = 0;
    const scope = await started([
      [
        fetchTasksFx,
        ({ id }: { id: number }) =>
          ++calls === 2 ? first.promise : Promise.resolve({ lists: [mine], tasks: [task("fresh")], failed: [], id }),
      ],
    ]);
    const old = allSettled(tasksRequested, { scope });
    const fresh = allSettled(tasksRequested, { scope });
    first.resolve({ lists: [mine], tasks: [task("stale")], failed: [], id: 2 });
    await Promise.all([old, fresh]);
    expect(titles(scope)).toEqual(["fresh"]);
  });

  it("signing out of every account empties the panel, and nothing is read after", async () => {
    const status = statusAround([me], []);
    const { asked, handler } = countedReads();
    const scope = await started([handler, status.handler, [signOutFx, async () => status.signedOut()]]);
    await allSettled(signOutFx, { scope, params: undefined });
    expect(scope.getState($tasks)).toEqual([]);
    expect(scope.getState($taskLists)).toEqual([]);
    expect(asked).toEqual([[ME]]);
  });

  it("an answer on its way at a sign-out stays out, also before the accounts are known; the read after shows", async () => {
    const other: Account = { email: "other@gmail.com", signedIn: true, features: ["tasks"] };
    const before = { clientSource: "file" as const, accounts: [me, other] };
    const after = { clientSource: "file" as const, accounts: [me] };
    const learned = deferred<typeof after>();
    let out = false;
    const { reads, handler } = heldReads();
    const scope = await started([
      handler,
      [fetchStatusFx, () => (out ? learned.promise : Promise.resolve(before))],
      [signOutFx, async () => void (out = true)],
    ]);
    const request = allSettled(tasksRequested, { scope });
    await nextTurn();
    const signOut = allSettled(signOutFx, { scope, params: other.email });
    await nextTurn();
    reads[0]([task("stale")]);
    await nextTurn();
    expect(titles(scope)).toEqual(["bank", "rent", "tap"]);
    learned.resolve(after);
    await nextTurn();
    expect(reads).toHaveLength(2);
    reads[1]([rent]);
    await Promise.all([request, signOut]);
    expect(titles(scope)).toEqual(["rent"]);
  });

  it("an answer asked before a sign-out stays out also when it comes during the read after it", async () => {
    const status = statusAround([me, otherWithTasks], [me]);
    const { reads, handler } = heldReads();
    const scope = await started([handler, status.handler, [signOutFx, async () => status.signedOut()]]);
    const request = allSettled(tasksRequested, { scope });
    await nextTurn();
    const signOut = allSettled(signOutFx, { scope, params: OTHER });
    await nextTurn();
    expect(reads).toHaveLength(2);
    reads[0]([task("stale")]);
    await nextTurn();
    expect(titles(scope)).toEqual(["bank", "rent", "tap"]);
    reads[1]([rent]);
    await Promise.all([request, signOut]);
    expect(titles(scope)).toEqual(["rent"]);
  });

  it("an answer that comes after the sign-in of the only account expired stays out, also during the read after a new sign-in", async () => {
    let signedIn = true;
    const { reads, handler } = heldReads();
    const scope = await started([
      handler,
      [fetchStatusFx, async () => ({ clientSource: "file" as const, accounts: [{ ...me, signedIn }] })],
    ]);
    const requests = [allSettled(tasksRequested, { scope }), allSettled(tasksRequested, { scope })];
    const status: Promise<unknown>[] = [];
    await nextTurn();
    signedIn = false;
    status.push(allSettled(fetchStatusFx, { scope }));
    await nextTurn();
    reads[1]([task("stale")]);
    await nextTurn();
    expect(titles(scope)).toEqual([]);
    signedIn = true;
    status.push(allSettled(fetchStatusFx, { scope }));
    await nextTurn();
    expect(reads).toHaveLength(3);
    reads[2]([rent]);
    await nextTurn();
    reads[0]([task("stale")]);
    await Promise.all([...requests, ...status]);
    expect(titles(scope)).toEqual(["rent"]);
  });

  it("an answer to a read before the sign-in expired does not show while the read after a new sign-in is on its way", async () => {
    let signedIn = true;
    const { reads, handler } = heldReads();
    const scope = await started([
      handler,
      [fetchStatusFx, async () => ({ clientSource: "file" as const, accounts: [{ ...me, signedIn }] })],
    ]);
    const requests = [allSettled(tasksRequested, { scope })];
    const status: Promise<unknown>[] = [];
    await nextTurn();
    for (signedIn of [false, true]) {
      status.push(allSettled(fetchStatusFx, { scope }));
      await nextTurn();
    }
    expect(reads).toHaveLength(2);
    reads[0]([task("stale")]);
    await nextTurn();
    expect(titles(scope)).toEqual([]);
    reads[1]([rent]);
    await Promise.all([...requests, ...status]);
    expect(titles(scope)).toEqual(["rent"]);
  });

  it("signing out of an account without tasks reads the tasks of the others again", async () => {
    const status = statusAround([me, work], [me]);
    const changes = vi.fn(async ({ id }: { accounts: string[]; id: number }) => ({ synced: [], failed: [], id }));
    const { asked, handler } = countedReads();
    const scope = await started([handler, [syncTasksFx, changes], status.handler, [signOutFx, async () => status.signedOut()]]);
    await allSettled(signOutFx, { scope, params: WORK });
    expect(titles(scope)).toEqual(["bank", "rent", "tap"]);
    expect(asked).toEqual([[ME]]);
    expect(changes.mock.calls.map(([{ accounts }]) => accounts)).toEqual([[ME]]);
  });

  it("signing in again to an account already signed in reads its tasks again", async () => {
    const { asked, handler } = countedReads();
    const scope = await started([handler, [signInFx, async () => ME]]);
    await allSettled(signInFx, { scope, params: undefined });
    expect(asked).toEqual([[ME], [ME]]);
  });

  it("signing out of one of two accounts with tasks reads once, for the one left", async () => {
    const other: Account = { email: "other@gmail.com", signedIn: true, features: ["tasks"] };
    const status = statusAround([me, other], [me]);
    const { asked, handler } = countedReads();
    const scope = await started([handler, status.handler, [signOutFx, async () => status.signedOut()]]);
    await allSettled(signOutFx, { scope, params: other.email });
    expect(asked).toEqual([[ME, other.email], [ME]]);
  });

  it("signing out of one account takes its tasks and lists off at once and keeps the others' until the read", async () => {
    const scope = await started([onlyFirstRead(), [signOutFx, async () => undefined]], [me, otherWithTasks]);
    void allSettled(signOutFx, { scope, params: OTHER });
    await nextTurn();
    await nextTurn();
    expect(titles(scope)).toEqual(["bank"]);
    expect(scope.getState($taskLists)).toEqual([mine]);
  });

  it("a sign-out that failed leaves the tasks of that account on screen until the read", async () => {
    const scope = await started(
      [onlyFirstRead(), [signOutFx, () => Promise.reject({ kind: "io", message: "Couldn't sign out" })]],
      [me, otherWithTasks],
    );
    void allSettled(signOutFx, { scope, params: OTHER });
    await nextTurn();
    await nextTurn();
    expect(titles(scope)).toEqual(["bank", "deal"]);
  });

  it("the task open for editing and the new subtask line stay when another account signs out", async () => {
    const scope = await started([onlyFirstRead(), [signOutFx, async () => undefined]], [me, otherWithTasks]);
    await allSettled(taskOpened, { scope, params: bank.key });
    await allSettled(subtaskStarted, { scope, params: bank.key });
    void allSettled(signOutFx, { scope, params: OTHER });
    await nextTurn();
    await nextTurn();
    expect(scope.getState($openTask)).toBe(bank.key);
    expect(scope.getState($newSubtaskOf)).toBe(bank.key);
  });

  it("the task open for editing and the new subtask line close when their account signs out", async () => {
    const scope = await started([onlyFirstRead(), [signOutFx, async () => undefined]], [me, otherWithTasks]);
    await allSettled(taskOpened, { scope, params: deal.key });
    await allSettled(subtaskStarted, { scope, params: deal.key });
    void allSettled(signOutFx, { scope, params: OTHER });
    await nextTurn();
    await nextTurn();
    expect(scope.getState($openTask)).toBeNull();
    expect(scope.getState($newSubtaskOf)).toBeNull();
  });

  it("a sign-out that failed shows the tasks again", async () => {
    const scope = await started([[signOutFx, () => Promise.reject({ kind: "io", message: "Couldn't sign out" })]], [me, work]);
    await allSettled(signOutFx, { scope, params: WORK });
    expect(titles(scope)).toEqual(["bank", "rent", "tap"]);
  });

  it("the lists and tasks of an account that could not be read stay where they were among the others", async () => {
    let failed: string[] = [];
    const read = async ({ id }: { id: number }) => ({
      lists: [mine, job].filter((l) => !failed.includes(l.account)), tasks: [bank, deal].filter((x) => !failed.includes(x.account)), failed, id,
    });
    const scope = await started([[fetchTasksFx, read]], [me, otherWithTasks]);
    const shown = () => [scope.getState($taskLists).map((l) => l.id), scope.getState($tasks).map((x) => x.id)];
    const before = shown();
    expect(before).toEqual([["mine", "job"], ["bank", "deal"]]);
    failed = [ME];
    await allSettled(tasksRequested, { scope });
    expect(shown()).toEqual(before);
  });

  it("a failure says why and keeps what was on screen", async () => {
    let calls = 0;
    const scope = await started([
      [
        fetchTasksFx,
        async ({ id }: { id: number }) => {
          if (++calls === 1) return { lists: [mine], tasks: [bank], failed: [], id };
          throw { kind: "google", message: "Google returned error 500" };
        },
      ],
    ]);
    await allSettled(tasksRequested, { scope });
    expect(titles(scope)).toEqual(["bank"]);
    expect(scope.getState($tasksError)).toContain("Google returned error 500");
  });
});

describe("ticking a task", () => {
  it("shows at once and goes to Google as one change", async () => {
    const sent: unknown[] = [];
    const answer = deferred<Task>();
    const scope = await started([[patchTaskFx, (p: { changes: unknown }) => (sent.push(p.changes), answer.promise)]]);
    const done = allSettled(taskToggled, { scope, params: bank.key });
    await Promise.resolve();
    expect(byId(scope, "bank")?.completed).toBe(true);
    answer.resolve({ ...bank, completed: true, position: "9" });
    await done;
    expect(sent).toEqual([{ completed: true }]);
    // Google's answer is the truth from then on
    expect(byId(scope, "bank")).toMatchObject({ completed: true, position: "9" });
  });

  it("goes back when Google refuses, with the reason in the error bar", async () => {
    const scope = await started([[patchTaskFx, async () => Promise.reject({ kind: "network", message: "Can't reach Google" })]]);
    await allSettled(taskToggled, { scope, params: bank.key });
    expect(byId(scope, "bank")?.completed).toBe(false);
    expect(scope.getState($actionError)).toContain("Can't reach Google");
  });

  it("twice in a row: the answer to the first tick does not undo the second", async () => {
    const answers = [deferred<Task>(), deferred<Task>()];
    let n = 0;
    const scope = await started([[patchTaskFx, () => answers[n++].promise]]);
    const first = allSettled(taskToggled, { scope, params: bank.key });
    const second = allSettled(taskToggled, { scope, params: bank.key });
    answers[0].resolve({ ...bank, completed: true });
    await Promise.resolve();
    await Promise.resolve();
    expect(byId(scope, "bank")?.completed).toBe(false);
    answers[1].resolve({ ...bank, completed: false });
    await Promise.all([first, second]);
    expect(byId(scope, "bank")?.completed).toBe(false);
  });

  describe("two changes on their way, the network lost", () => {
    const OFFLINE = { kind: "network", message: "Can't reach Google" };
    const changing = async (accounts = [me]) => {
      const answers = [deferred<Task>(), deferred<Task>()];
      const removed = deferred<void>();
      let n = 0;
      const scope = await started([[patchTaskFx, () => answers[n++].promise], [deleteTaskFx, () => removed.promise], [signOutFx, async () => undefined]], accounts);
      const change = (changes: TaskChanges) => void allSettled(taskChanged, { scope, params: { key: bank.key, changes } });
      return { scope, answers, removed, change };
    };

    it("both fail: the task is as Google has it", async () => {
      const { scope, answers, change } = await changing();
      change({ title: "Call the bank today" });
      change({ due: "2026-12-25" });
      answers[0].reject(OFFLINE);
      await nextTurn();
      answers[1].reject(OFFLINE);
      await nextTurn();
      expect(byId(scope, "bank")).toEqual(bank);
    });

    it("the first is taken and the second fails: the task has the place Google gave it", async () => {
      const { scope, answers, change } = await changing();
      change({ title: "Call the bank today" });
      change({ due: "2026-12-25" });
      answers[0].resolve({ ...bank, title: "Call the bank today", position: "0007" });
      await nextTurn();
      answers[1].reject(OFFLINE);
      await nextTurn();
      expect(byId(scope, "bank")).toEqual({ ...bank, title: "Call the bank today", position: "0007" });
    });

    it("both fail after another account signed out: the task is as Google has it", async () => {
      const errors = consoleErrors();
      const { scope, answers, change } = await changing([me, work]);
      change({ title: "Call the bank today" });
      void allSettled(signOutFx, { scope, params: WORK });
      await nextTurn();
      change({ due: "2026-12-25" });
      answers[0].reject(OFFLINE);
      await nextTurn();
      answers[1].reject(OFFLINE);
      await nextTurn();
      expect(byId(scope, "bank")).toEqual(bank);
      expect(errors).not.toHaveBeenCalled();
    });

    it("the answer comes with the lists of two accounts there: the task is as Google answered", async () => {
      const answered = { ...bank, title: "Call the bank today", position: "9" };
      const scope = await started([
        [patchTaskFx, async () => answered],
        [fetchTasksFx, async ({ id }: { id: number }) => ({ lists: [mine, job], tasks: [bank, deal], failed: [], id })],
      ], [me, otherWithTasks]);
      await allSettled(taskChanged, { scope, params: { key: bank.key, changes: { title: "Call the bank today" } } });
      expect(byId(scope, "bank")).toEqual(answered);
    });

    it("the answer comes after the sign-out of the account: nothing of its task is kept", async () => {
      const answer = deferred<Task>();
      const scope = await started([
        [patchTaskFx, () => answer.promise],
        [signOutFx, async () => undefined],
        [fetchTasksFx, async ({ id }: { id: number }) => ({ lists: [mine, job], tasks: [bank, deal], failed: [], id })],
      ], [me, otherWithTasks]);
      void allSettled(taskChanged, { scope, params: { key: bank.key, changes: { title: "Call the bank today" } } });
      void allSettled(signOutFx, { scope, params: ME });
      await nextTurn();
      expect(scope.getState($taskLists)).toEqual([job]);
      answer.resolve({ ...bank, title: "Call the bank today" });
      await nextTurn();
      // no screen shows it: only the memory could keep it
      expect(scope.getState($inGoogle)).toEqual({});
    });

    it("a change of a task and its deletion with a subtask both fail: each comes back as it was", async () => {
      const [saved, removed] = [deferred<Task>(), deferred<void>()];
      const card = task("card", { parent: "bank" });
      const scope = await started([
        [fetchTasksFx, async ({ id }: { id: number }) => ({ lists: [mine], tasks: [bank, card], failed: [], id })],
        [patchTaskFx, () => saved.promise],
        [deleteTaskFx, () => removed.promise],
      ]);
      void allSettled(taskChanged, { scope, params: { key: bank.key, changes: { title: "Call the bank today" } } });
      void allSettled(taskDeleted, { scope, params: bank.key });
      saved.reject(OFFLINE);
      await nextTurn();
      removed.reject(OFFLINE);
      await nextTurn();
      expect(scope.getState($tasks)).toEqual([bank, card]);
    });

    it("only the second fails: the first stays, as Google answered", async () => {
      const { scope, answers, change } = await changing();
      const saved = { ...bank, title: "Call the bank today", updated: "2026-12-24T10:00:00.000Z" };
      change({ title: "Call the bank today" });
      change({ due: "2026-12-25" });
      answers[0].resolve(saved);
      await nextTurn();
      answers[1].reject(OFFLINE);
      await nextTurn();
      expect(byId(scope, "bank")).toEqual(saved);
    });

    it("a change made after an earlier one was saved goes back to what was saved", async () => {
      const { scope, answers, change } = await changing();
      const saved = { ...bank, title: "Call the bank today" };
      change({ title: "Call the bank today" });
      answers[0].resolve(saved);
      await nextTurn();
      change({ due: "2026-12-25" });
      answers[1].reject(OFFLINE);
      await nextTurn();
      expect(byId(scope, "bank")).toEqual(saved);
    });

    it("a change and the deletion after it both fail: the task comes back as Google has it", async () => {
      const { scope, answers, removed, change } = await changing();
      change({ title: "Call the bank today" });
      void allSettled(taskDeleted, { scope, params: bank.key });
      answers[0].reject(OFFLINE);
      await nextTurn();
      removed.reject(OFFLINE);
      await nextTurn();
      expect(byId(scope, "bank")).toEqual(bank);
    });

    it("the change is saved, the deletion after it fails: the task comes back with the change, as Google answered", async () => {
      const { scope, answers, removed, change } = await changing();
      const saved = { ...bank, title: "Call the bank today", updated: "2026-12-24T10:00:00.000Z" };
      change({ title: "Call the bank today" });
      void allSettled(taskDeleted, { scope, params: bank.key });
      answers[0].resolve(saved);
      await nextTurn();
      removed.reject(OFFLINE);
      await nextTurn();
      expect(byId(scope, "bank")).toEqual(saved);
    });
  });

  it("twice with another account signing out in between: the answer to the first tick does not undo the second", async () => {
    const answers = [deferred<Task>(), deferred<Task>()];
    let n = 0;
    const scope = await started([[patchTaskFx, () => answers[n++].promise], [signOutFx, async () => undefined]], [me, work]);
    const all: Promise<unknown>[] = [allSettled(taskToggled, { scope, params: bank.key })];
    await nextTurn();
    all.push(allSettled(signOutFx, { scope, params: WORK }));
    await nextTurn();
    all.push(allSettled(taskToggled, { scope, params: bank.key }));
    await nextTurn();
    answers[0].resolve({ ...bank, completed: true });
    await nextTurn();
    expect(byId(scope, "bank")?.completed).toBe(false);
    answers[1].resolve({ ...bank, completed: false });
    await Promise.all(all);
  });

  it("un-ticking a completed task brings it back", async () => {
    const scope = await started([[patchTaskFx, async ({ task: t, changes }: { task: Task; changes: object }) => ({ ...t, ...changes })]]);
    await allSettled(taskToggled, { scope, params: rent.key });
    expect(byId(scope, "rent")?.completed).toBe(false);
  });
});

describe("editing", () => {
  it("a new title, notes and day show at once; removing the day sends null", async () => {
    const sent: unknown[] = [];
    const scope = await started([
      [patchTaskFx, async ({ task: t, changes }: { task: Task; changes: object }) => (sent.push(changes), { ...t })],
    ]);
    const edit = allSettled(taskChanged, { scope, params: { key: bank.key, changes: { title: "Call the bank today", due: null } } });
    expect(byId(scope, "bank")).toMatchObject({ title: "Call the bank today" });
    expect(byId(scope, "bank")?.due).toBeUndefined();
    await edit;
    expect(sent).toEqual([{ title: "Call the bank today", due: null }]);
  });

  it("notes and the day show at once, before Google answers, and leave at once", async () => {
    const scope = await started([[patchTaskFx, () => new Promise(() => {})]]);
    void allSettled(taskChanged, { scope, params: { key: tap.key, changes: { notes: "By phone", due: "2026-11-12" } } });
    expect(byId(scope, "tap")).toEqual({ ...tap, notes: "By phone", due: "2026-11-12" });
    void allSettled(taskChanged, { scope, params: { key: tap.key, changes: { title: "Fix the tap" } } });
    expect(byId(scope, "tap")).toEqual({ ...tap, title: "Fix the tap", notes: "By phone", due: "2026-11-12" });
    void allSettled(taskChanged, { scope, params: { key: tap.key, changes: { notes: "", due: null } } });
    expect(byId(scope, "tap")).toEqual({ ...tap, title: "Fix the tap" });
  });

  it("a change that changes nothing is not sent", async () => {
    let sent = 0;
    const scope = await started([[patchTaskFx, async ({ task: t }: { task: Task }) => (sent++, t)]]);
    await allSettled(taskChanged, { scope, params: { key: bank.key, changes: { title: "bank", due: "2026-11-09" } } });
    await allSettled(taskChanged, { scope, params: { key: tap.key, changes: { due: null, notes: "" } } });
    await allSettled(taskChanged, { scope, params: { key: rent.key, changes: { completed: true } } });
    expect(sent).toBe(0);
  });

  it("an empty title is not saved: the old one stays", async () => {
    let sent = 0;
    const scope = await started([[patchTaskFx, async ({ task: t }: { task: Task }) => (sent++, t)]]);
    await allSettled(taskChanged, { scope, params: { key: bank.key, changes: { title: "   " } } });
    expect(sent).toBe(0);
    expect(byId(scope, "bank")?.title).toBe("bank");
  });
});

describe("a tick that cannot go to Google", () => {
  it("of a task Google has not saved yet is not sent", async () => {
    const sent = vi.fn(async ({ task: t }: { task: Task }) => t);
    const scope = await started([[createTaskFx, () => new Promise(() => {})], [patchTaskFx, sent]]);
    void allSettled(taskCreated, { scope, params: { listId: "mine", title: "Book flights" } });
    void allSettled(taskToggled, { scope, params: scope.getState($tasks)[0].key });
    await nextTurn();
    expect(sent).not.toHaveBeenCalled();
    expect(scope.getState($tasks)[0].completed).toBe(false);
  });

  it("of a task no longer there does nothing, without an error", async () => {
    const errors = consoleErrors();
    const sent = vi.fn(async ({ task: t }: { task: Task }) => t);
    const scope = await started([[patchTaskFx, sent]]);
    await allSettled(taskToggled, { scope, params: "mine\u0000gone" });
    await allSettled(taskChanged, { scope, params: { key: "mine\u0000gone", changes: { completed: true } } });
    expect(sent).not.toHaveBeenCalled();
    expect(errors).not.toHaveBeenCalled();
  });
});

describe("creating", () => {
  it("the task shows first in its list at once, then becomes Google's", async () => {
    const answer = deferred<Task>();
    const scope = await started([[createTaskFx, () => answer.promise]]);
    const create = allSettled(taskCreated, { scope, params: { listId: "mine", title: "  Book flights " } });
    await Promise.resolve();
    expect(titles(scope)).toEqual(["Book flights", "bank", "rent", "tap"]);
    answer.resolve(task("t9", { title: "Book flights", position: "0" }));
    await create;
    expect(scope.getState($tasks)[0]).toMatchObject({ id: "t9", title: "Book flights" });
    expect(scope.getState($tasks)).toHaveLength(4);
  });

  it("before Google answers it shows open, on its day, above the tasks already there", async () => {
    const scope = await started([
      bringing([task("bank", { position: "00000000000000000001" }), task("rent", { position: "00000000000000000002" })]),
      [createTaskFx, () => new Promise(() => {})],
    ]);
    void allSettled(taskCreated, { scope, params: { listId: "mine", title: "Book flights", due: "2026-11-12" } });
    expect(rows(scope)).toEqual(["Book flights", "bank", "rent"]);
    expect(scope.getState($tasks)[0]).toMatchObject({ due: "2026-11-12", completed: false });
  });

  it("a title of spaces creates nothing", async () => {
    let sent = 0;
    const scope = await started([[createTaskFx, async () => (sent++, task("t9"))]]);
    await allSettled(taskCreated, { scope, params: { listId: "mine", title: "   " } });
    expect(sent).toBe(0);
    expect(scope.getState($tasks)).toHaveLength(3);
  });

  it("a refusal removes it again and says why", async () => {
    const scope = await started([[createTaskFx, async () => Promise.reject({ kind: "network", message: "Can't reach Google" })]]);
    await allSettled(taskCreated, { scope, params: { listId: "mine", title: "Book flights" } });
    expect(titles(scope)).toEqual(["bank", "rent", "tap"]);
    expect(scope.getState($actionError)).toContain("Can't reach Google");
  });
});

describe("deleting", () => {
  it("a task leaves with its subtasks", async () => {
    const party = task("party");
    const cake = task("cake", { parent: "party" });
    const deleted: string[] = [];
    const scope = await started([
      [fetchTasksFx, async ({ id }: { id: number }) => ({ lists: [mine], tasks: deleted.length ? [bank] : [party, cake, bank], failed: [], id })],
      [deleteTaskFx, async (t: Task) => void deleted.push(t.id)],
    ]);
    await allSettled(taskDeleted, { scope, params: party.key });
    expect(deleted).toEqual(["party"]);
    expect(titles(scope)).toEqual(["bank"]);
  });

  it("leaves the subtasks of a task with the same id in another list", async () => {
    const tasks = [
      task("trip"),
      task("tickets", { parent: "trip" }),
      task("trip", { key: "home\u0000trip", listId: "home", title: "trip at home" }),
      task("bags", { key: "home\u0000bags", listId: "home", parent: "trip" }),
    ];
    const scope = await started([bringing(tasks, [mine, home]), [deleteTaskFx, async () => undefined]]);
    await allSettled(taskDeleted, { scope, params: "mine\u0000trip" });
    expect(titles(scope)).toEqual(["trip at home", "bags"]);
  });

  it("comes back when Google refuses", async () => {
    const scope = await started([[deleteTaskFx, async () => Promise.reject({ kind: "google", message: "Google returned error 500" })]]);
    await allSettled(taskDeleted, { scope, params: bank.key });
    expect(titles(scope)).toEqual(["bank", "rent", "tap"]);
    expect(scope.getState($actionError)).toContain("Google returned error 500");
  });

  it("comes back when Google refuses, also after another account signed out meanwhile", async () => {
    const refused = deferred<void>();
    const scope = await started(
      [onlyFirstRead(), [deleteTaskFx, () => refused.promise], [signOutFx, async () => undefined]],
      [me, otherWithTasks],
    );
    void allSettled(taskDeleted, { scope, params: bank.key });
    await nextTurn();
    void allSettled(signOutFx, { scope, params: OTHER });
    await nextTurn();
    refused.reject({ kind: "network", message: "Can't reach Google" });
    await nextTurn();
    await nextTurn();
    expect(titles(scope)).toEqual(["bank"]);
  });

  it("a task of an account that signed out does not come back when Google refuses its deletion", async () => {
    const refused = deferred<void>();
    const scope = await started(
      [onlyFirstRead(), [deleteTaskFx, () => refused.promise], [signOutFx, async () => undefined]],
      [me, otherWithTasks],
    );
    void allSettled(taskDeleted, { scope, params: deal.key });
    await nextTurn();
    void allSettled(signOutFx, { scope, params: OTHER });
    await nextTurn();
    refused.reject({ kind: "network", message: "Can't reach Google" });
    await nextTurn();
    await nextTurn();
    expect(titles(scope)).toEqual(["bank"]);
  });

  it("a task Google has not saved yet is not deleted", async () => {
    const saved = deferred<Task>();
    const deleted: string[] = [];
    const scope = await started([
      [createTaskFx, () => saved.promise],
      [deleteTaskFx, async (t: Task) => void deleted.push(t.id)],
    ]);
    const all = [allSettled(taskCreated, { scope, params: { listId: "mine", title: "Photos" } })];
    await nextTurn();
    const photos = scope.getState($tasks).find((x) => x.title === "Photos")!;
    all.push(allSettled(taskDeleted, { scope, params: photos.key }));
    await nextTurn();
    expect(deleted).toEqual([]);
    saved.resolve(task("photos", { title: "Photos" }));
    await Promise.all(all);
  });

  it("the task open for editing closes when it is deleted", async () => {
    const scope = await started([[deleteTaskFx, async () => undefined]]);
    await allSettled(taskOpened, { scope, params: bank.key });
    expect(scope.getState($openTask)).toBe(bank.key);
    await allSettled(taskDeleted, { scope, params: bank.key });
    expect(scope.getState($openTask)).toBeNull();
  });

  it("clearing removes the completed tasks of that list only", async () => {
    const cleared: string[][] = [];
    const doneAtHome = task("dishes", { key: "home\u0000dishes", listId: "home", completed: true });
    const scope = await started([
      [fetchTasksFx, async ({ id }: { id: number }) => ({ lists: [mine, home], tasks: cleared.length ? [bank, doneAtHome] : [bank, rent, doneAtHome], failed: [], id })],
      [clearCompletedFx, async (list: Task[]) => void cleared.push(list.map((t) => t.id))],
    ]);
    await allSettled(completedCleared, { scope, params: "mine" });
    expect(cleared).toEqual([["rent"]]);
    expect(titles(scope)).toEqual(["bank", "dishes"]);
  });
});

describe("tasks in the calendar", () => {
  it("are the ones with a day from the lists that are switched on", async () => {
    const dated = task("tap", { key: "home\u0000tap", listId: "home", due: "2026-11-12" });
    const scope = await started([
      [fetchTasksFx, async ({ id }: { id: number }) => ({ lists: [mine, home], tasks: [bank, rent, dated, task("someday")], failed: [], id })],
    ]);
    await allSettled(tasksRequested, { scope });
    expect(scope.getState($gridTasks).map((t) => t.id)).toEqual(["bank", "rent", "tap"]);
    await allSettled(taskListToggled, { scope, params: "home" });
    expect(scope.getState($gridTasks).map((t) => t.id)).toEqual(["bank", "rent"]);
    await allSettled(taskListToggled, { scope, params: "home" });
    expect(scope.getState($gridTasks).map((t) => t.id)).toEqual(["bank", "rent", "tap"]);
  });
});

describe("subtasks", () => {
  const list = [task("first", { position: "1" }), task("second", { position: "2" }), task("child", { position: "1", parent: "second" }), task("third", { position: "3" })];
  const withList = (handlers: unknown[] = [], accounts?: Account[]) =>
    started([[fetchTasksFx, async ({ id }: { id: number }) => ({ lists: [mine], tasks: list, failed: [], id })], ...handlers], accounts);

  it("a new subtask shows first under its task at once and goes to Google with its parent", async () => {
    const sent: unknown[] = [];
    const scope = await withList([[createTaskFx, async (c: { parent?: string; title: string }) => (sent.push(c.parent), task("t9", { title: c.title, parent: c.parent }))]]);
    await allSettled(taskCreated, { scope, params: { listId: "mine", title: "Photos", parent: "second" } });
    expect(sent).toEqual(["second"]);
    expect(byId(scope, "t9")).toMatchObject({ parent: "second" });
  });

  it("the new subtask line closes when another task opens and at a sign-out", async () => {
    const scope = await withList([[signOutFx, async () => undefined]]);
    await allSettled(subtaskStarted, { scope, params: "mine\u0000second" });
    expect(scope.getState($newSubtaskOf)).toBe("mine\u0000second");
    await allSettled(taskOpened, { scope, params: "mine\u0000first" });
    expect(scope.getState($newSubtaskOf)).toBeNull();
    await allSettled(subtaskStarted, { scope, params: "mine\u0000second" });
    await allSettled(signOutFx, { scope, params: undefined });
    expect(scope.getState($newSubtaskOf)).toBeNull();
  });

  it("a task goes under the task above it at once, last among its subtasks, then takes Google's answer", async () => {
    const answer = deferred<Task>();
    const asked: unknown[] = [];
    const scope = await withList([[moveTaskFx, (m: { task: Task; place: unknown }) => (asked.push([m.task.id, m.place]), answer.promise)]]);
    const move = allSettled(taskMoved, { scope, params: { key: "mine\u0000third", to: "in" } });
    await Promise.resolve();
    expect(byId(scope, "third")).toMatchObject({ parent: "second", position: "10" });
    expect(asked).toEqual([["third", { parent: "second", previous: "child" }]]);
    answer.resolve(task("third", { parent: "second", position: "7" }));
    await move;
    expect(byId(scope, "third")).toMatchObject({ parent: "second", position: "7" });
  });

  it("a task goes first under a task without subtasks; a completed subtask does not count", async () => {
    const asked: unknown[] = [];
    const tasks = [task("a", { position: "1" }), task("done", { position: "1", parent: "a", completed: true }), task("b", { position: "2" })];
    const scope = await started([
      [fetchTasksFx, async ({ id }: { id: number }) => ({ lists: [mine], tasks, failed: [], id })],
      [moveTaskFx, async (m: { task: Task; place: unknown }) => (asked.push(m.place), m.task)],
    ]);
    await allSettled(taskMoved, { scope, params: { key: "mine\u0000b", to: "in" } });
    expect(asked).toEqual([{ parent: "a" }]);
  });

  it("a subtask goes out right after its task", async () => {
    const asked: unknown[] = [];
    const scope = await withList([[moveTaskFx, async (m: { task: Task; place: unknown }) => (asked.push(m.place), { ...m.task, parent: undefined })]]);
    await allSettled(taskMoved, { scope, params: { key: "mine\u0000child", to: "out" } });
    expect(asked).toEqual([{ previous: "second" }]);
    expect(byId(scope, "child")?.parent).toBeUndefined();
  });

  it("a subtask going out shows right after its task at once, before Google answers", async () => {
    const scope = await withList([[moveTaskFx, () => new Promise(() => {})]]);
    void allSettled(taskMoved, { scope, params: { key: "mine\u0000child", to: "out" } });
    expect(rows(scope)).toEqual(["first", "second", "child", "third"]);
  });

  it("a subtask asked to go under another task stays: Google keeps one level", async () => {
    const sent = vi.fn(async (m: { task: Task }) => m.task);
    const scope = await withList([[moveTaskFx, sent]]);
    await allSettled(taskMoved, { scope, params: { key: "mine\u0000child", to: "in" } });
    expect(sent).not.toHaveBeenCalled();
    expect(rows(scope)).toEqual(["first", "second", "- child", "third"]);
  });

  it("a task moved under one without saved subtasks shows first there, above the one Google has just added", async () => {
    const created = deferred<Task>();
    const scope = await started([
      bringing([task("a", { position: "1" }), task("b", { position: "2" })]),
      [createTaskFx, () => created.promise],
      [moveTaskFx, () => new Promise(() => {})],
    ]);
    void allSettled(taskCreated, { scope, params: { listId: "mine", title: "x", parent: "a" } });
    void allSettled(taskMoved, { scope, params: { key: "mine\u0000b", to: "in" } });
    created.resolve(task("x", { parent: "a", position: "0" }));
    await nextTurn();
    expect(rows(scope)).toEqual(["a", "- b", "- x"]);
  });

  it("while Google has not answered a move, the task itself is not changed: the answer would undo it; other tasks are", async () => {
    const answer = deferred<Task>();
    const patched: string[] = [];
    const scope = await withList([
      [moveTaskFx, () => answer.promise],
      [patchTaskFx, async ({ task: t, changes }: { task: Task; changes: object }) => (patched.push(t.id), { ...t, ...changes })],
    ]);
    const all = [
      allSettled(taskMoved, { scope, params: { key: "mine\u0000third", to: "in" } }),
      allSettled(taskToggled, { scope, params: "mine\u0000third" }),
      allSettled(taskMoved, { scope, params: { key: "mine\u0000third", to: "out" } }),
      allSettled(taskToggled, { scope, params: "mine\u0000first" }),
    ];
    expect(patched).toEqual(["first"]);
    expect(scope.getState($movingTasks)).toEqual(["mine\u0000third"]);
    answer.resolve(task("third", { parent: "second", position: "7" }));
    await Promise.all(all);
    expect(byId(scope, "third")).toMatchObject({ parent: "second", completed: false });
    expect(scope.getState($movingTasks)).toEqual([]);
  });

  it("a move asked while a change of the task is on its way goes to Google after the change's answer", async () => {
    const saved = deferred<Task>();
    const moved: Task[] = [];
    const scope = await withList([
      [patchTaskFx, () => saved.promise],
      [moveTaskFx, async (m: { task: Task }) => (moved.push(m.task), { ...m.task, parent: "second", position: "7" })],
    ]);
    const all = [
      allSettled(taskChanged, { scope, params: { key: "mine\u0000third", changes: { title: "Third!" } } }),
      allSettled(taskMoved, { scope, params: { key: "mine\u0000third", to: "in" } }),
    ];
    expect(moved).toEqual([]);
    saved.resolve(task("third", { title: "Third!", position: "3" }));
    await Promise.all(all);
    expect(moved.map((x) => x.title)).toEqual(["Third!"]);
    expect(byId(scope, "third")).toMatchObject({ title: "Third!", parent: "second" });
  });

  it("a move asked while two changes of the task are on their way waits for the answer to both", async () => {
    const answers = [deferred<Task>(), deferred<Task>()];
    let n = 0;
    const moved: string[] = [];
    const scope = await withList([
      [patchTaskFx, () => answers[n++].promise],
      [moveTaskFx, async (m: { task: Task }) => (moved.push(m.task.title), { ...m.task, parent: "second", position: "7" })],
    ]);
    const all = [
      allSettled(taskChanged, { scope, params: { key: "mine\u0000third", changes: { title: "Third" } } }),
      allSettled(taskChanged, { scope, params: { key: "mine\u0000third", changes: { title: "Third!" } } }),
      allSettled(taskMoved, { scope, params: { key: "mine\u0000third", to: "in" } }),
    ];
    answers[0].resolve(task("third", { title: "Third", position: "3" }));
    await nextTurn();
    expect(moved).toEqual([]);
    answers[1].resolve(task("third", { title: "Third!", position: "3" }));
    await Promise.all(all);
    expect(moved).toEqual(["Third!"]);
  });

  it.each(["the move", "both"])("a move waited for a change, then %s failed: the task is as Google has it", async (failed) => {
    const saved = deferred<Task>();
    const offline = { kind: "network", message: "Can't reach Google" };
    const third = "mine\u0000third";
    const scope = await withList([[patchTaskFx, () => saved.promise], [moveTaskFx, () => Promise.reject(offline)]]);
    const before = byId(scope, "third");
    const answered = task("third", { title: "Third!", position: "3", updated: "2026-12-24T10:00:00.000Z" });
    const all = [
      allSettled(taskChanged, { scope, params: { key: third, changes: { title: "Third!" } } }),
      allSettled(taskMoved, { scope, params: { key: third, to: "in" } }),
    ];
    if (failed === "both") saved.reject(offline);
    else saved.resolve(answered);
    await Promise.all(all);
    expect(byId(scope, "third")).toEqual(failed === "both" ? before : answered);
  });

  it("a move that waited for a change goes once: a later change does not repeat it", async () => {
    const moved: unknown[] = [];
    const errors = consoleErrors();
    const third = "mine\u0000third";
    const scope = await withList([
      [patchTaskFx, async ({ task: t, changes }: { task: Task; changes: object }) => ({ ...t, ...changes })],
      [moveTaskFx, async ({ task: { parent: _, ...top }, place }: { task: Task; place: { parent?: string } }) => {
        moved.push(place);
        return place.parent ? { ...top, parent: place.parent, position: "7" } : { ...top, position: "20" };
      }],
    ]);
    const change = allSettled(taskChanged, { scope, params: { key: third, changes: { title: "Third!" } } });
    await Promise.all([change, allSettled(taskMoved, { scope, params: { key: third, to: "in" } })]);
    await allSettled(taskMoved, { scope, params: { key: third, to: "out" } });
    await allSettled(taskChanged, { scope, params: { key: third, changes: { title: "Third" } } });
    expect(moved).toEqual([{ parent: "second", previous: "child" }, { previous: "second" }]);
    expect(rows(scope)).toEqual(["first", "second", "- child", "Third"]);
    expect(errors).not.toHaveBeenCalled();
  });

  it("a move of a task deleted while the move waited for its change is not sent, without an error", async () => {
    const saved = deferred<Task>();
    const errors = consoleErrors();
    const sent = vi.fn(async (m: { task: Task }) => m.task);
    const scope = await withList([[patchTaskFx, () => saved.promise], [moveTaskFx, sent], [deleteTaskFx, async () => undefined]]);
    const all = [
      allSettled(taskChanged, { scope, params: { key: "mine\u0000third", changes: { title: "Third!" } } }),
      allSettled(taskMoved, { scope, params: { key: "mine\u0000third", to: "in" } }),
      allSettled(taskDeleted, { scope, params: "mine\u0000third" }),
    ];
    await nextTurn();
    saved.resolve(task("third", { title: "Third!", position: "3" }));
    await Promise.all(all);
    expect(sent).not.toHaveBeenCalled();
    expect(errors).not.toHaveBeenCalled();
  });

  it("a task being moved is deleted once Google answers the move, not before", async () => {
    const answer = deferred<Task>();
    const deleted: string[] = [];
    const scope = await withList([
      [moveTaskFx, () => answer.promise],
      [deleteTaskFx, async (t: Task) => void deleted.push(t.id)],
    ]);
    const all = [
      allSettled(taskMoved, { scope, params: { key: "mine\u0000third", to: "in" } }),
      allSettled(taskDeleted, { scope, params: "mine\u0000third" }),
    ];
    await nextTurn();
    expect(deleted).toEqual([]);
    expect(byId(scope, "third")).toBeDefined();
    answer.resolve(task("third", { parent: "second", position: "7" }));
    await Promise.all(all);
    expect(deleted).toEqual(["third"]);
    await allSettled(taskMoved, { scope, params: { key: "mine\u0000child", to: "out" } });
    expect(deleted).toEqual(["third"]);
  });

  it("a task moved under the parent of a subtask still being moved goes first: Google may not have that one there yet", async () => {
    const first = deferred<Task>();
    const asked: unknown[] = [];
    const tasks = [task("a", { position: "1" }), task("b", { position: "2" }), task("c", { position: "3" })];
    const scope = await started([
      [fetchTasksFx, async ({ id }: { id: number }) => ({ lists: [mine], tasks, failed: [], id })],
      [moveTaskFx, (m: { task: Task; place: unknown }) => (asked.push([m.task.id, m.place]), asked.length === 1 ? first.promise : Promise.resolve(m.task))],
    ]);
    const all = [
      allSettled(taskMoved, { scope, params: { key: "mine\u0000b", to: "in" } }),
      allSettled(taskMoved, { scope, params: { key: "mine\u0000c", to: "in" } }),
    ];
    await nextTurn();
    expect(asked).toEqual([
      ["b", { parent: "a" }],
      ["c", { parent: "a" }],
    ]);
    first.resolve(task("b", { parent: "a", position: "1" }));
    await Promise.all(all);
  });

  it("a task is deleted with its subtasks once Google answers a move of one of them under it, not before", async () => {
    const answer = deferred<Task>();
    const deleted: string[] = [];
    const scope = await withList([
      [moveTaskFx, () => answer.promise],
      [deleteTaskFx, async (t: Task) => void deleted.push(t.id)],
    ]);
    const all = [
      allSettled(taskMoved, { scope, params: { key: "mine\u0000third", to: "in" } }),
      allSettled(taskDeleted, { scope, params: "mine\u0000second" }),
    ];
    await nextTurn();
    expect(deleted).toEqual([]);
    expect(titles(scope)).toEqual(["first", "second", "child", "third"]);
    answer.resolve(task("third", { parent: "second", position: "7" }));
    await Promise.all(all);
    expect(deleted).toEqual(["second"]);
  });

  it("a deletion waits for every move on its way that needs the task", async () => {
    const answers = [deferred<Task>(), deferred<Task>()];
    const deleted: string[] = [];
    const scope = await withList([
      [moveTaskFx, (m: { task: Task }) => answers[m.task.id === "third" ? 0 : 1].promise],
      [deleteTaskFx, async (t: Task) => void deleted.push(t.id)],
    ]);
    const all = [
      allSettled(taskMoved, { scope, params: { key: "mine\u0000third", to: "in" } }),
      allSettled(taskMoved, { scope, params: { key: "mine\u0000child", to: "out" } }),
      allSettled(taskDeleted, { scope, params: "mine\u0000second" }),
    ];
    await nextTurn();
    answers[0].resolve(task("third", { parent: "second", position: "7" }));
    await nextTurn();
    expect(deleted).toEqual([]);
    answers[1].resolve(task("child", { position: "20" }));
    await Promise.all(all);
    expect(deleted).toEqual(["second"]);
  });

  it("a deletion the app sends once Google refused the move it waited for keeps the refusal in the bar", async () => {
    const answer = deferred<Task>();
    const scope = await withList([
      [moveTaskFx, () => answer.promise],
      [deleteTaskFx, () => new Promise(() => {})],
    ]);
    void allSettled(taskMoved, { scope, params: { key: "mine\u0000third", to: "in" } });
    void allSettled(taskDeleted, { scope, params: "mine\u0000second" });
    await nextTurn();
    answer.reject({ kind: "google", message: "Google returned error 400" });
    await nextTurn();
    await nextTurn();
    expect(scope.getState($actionError)).toContain("Google returned error 400");
  });

  it("a move the app sends once Google refused the change it waited for keeps the refusal in the bar", async () => {
    const saved = deferred<Task>();
    const scope = await withList([
      [patchTaskFx, () => saved.promise],
      [moveTaskFx, () => new Promise(() => {})],
    ]);
    void allSettled(taskChanged, { scope, params: { key: "mine\u0000third", changes: { title: "Third!" } } });
    void allSettled(taskMoved, { scope, params: { key: "mine\u0000third", to: "in" } });
    await nextTurn();
    saved.reject({ kind: "google", message: "Google returned error 400" });
    await nextTurn();
    await nextTurn();
    expect(scope.getState($actionError)).toContain("Google returned error 400");
  });

  it("a deletion that waits for a move goes also when Google refuses the move", async () => {
    const answer = deferred<Task>();
    const deleted: { id: string; third?: Task }[] = [];
    const scope = await withList([
      [moveTaskFx, () => answer.promise],
      [deleteTaskFx, async (t: Task) => void deleted.push({ id: t.id, third: byId(scope, "third") })],
    ]);
    await allSettled(taskOpened, { scope, params: "mine\u0000second" });
    const all = [
      allSettled(taskMoved, { scope, params: { key: "mine\u0000third", to: "in" } }),
      allSettled(taskDeleted, { scope, params: "mine\u0000second" }),
    ];
    await nextTurn();
    answer.reject({ kind: "google", message: "Google returned error 500" });
    await Promise.all(all);
    expect(deleted.map((d) => d.id)).toEqual(["second"]);
    expect(deleted[0].third).toMatchObject({ id: "third" });
    expect(deleted[0].third?.parent).toBeUndefined();
    expect(scope.getState($openTask)).toBeNull();
  });

  it("every deletion that waited for a move goes once Google answers it", async () => {
    const answer = deferred<Task>();
    const deleted: string[] = [];
    const scope = await withList([
      [moveTaskFx, () => answer.promise],
      [deleteTaskFx, async (t: Task) => void deleted.push(t.id)],
    ]);
    const all = [
      allSettled(taskMoved, { scope, params: { key: "mine\u0000child", to: "out" } }),
      allSettled(taskDeleted, { scope, params: "mine\u0000second" }),
      allSettled(taskDeleted, { scope, params: "mine\u0000child" }),
    ];
    await nextTurn();
    answer.resolve(task("child", { position: "20" }));
    await Promise.all(all);
    expect(deleted).toEqual(["second", "child"]);
  });

  it("a deletion that waits for a move is dropped at a sign-out", async () => {
    const answer = deferred<Task>();
    const deleted: string[] = [];
    const scope = await withList([
      [moveTaskFx, () => answer.promise],
      [deleteTaskFx, async (t: Task) => void deleted.push(t.id)],
      [signOutFx, async () => undefined],
    ]);
    const all: Promise<unknown>[] = [
      allSettled(taskMoved, { scope, params: { key: "mine\u0000third", to: "in" } }),
      allSettled(taskDeleted, { scope, params: "mine\u0000third" }),
    ];
    await nextTurn();
    all.push(allSettled(signOutFx, { scope, params: undefined }));
    await nextTurn();
    answer.resolve(task("third", { parent: "second", position: "7" }));
    await Promise.all(all);
    expect(deleted).toEqual([]);
  });

  it("a deletion that waits for a move still goes when another account signs out meanwhile", async () => {
    const answer = deferred<Task>();
    const deleted: string[] = [];
    const scope = await withList(
      [
        [moveTaskFx, () => answer.promise],
        [deleteTaskFx, async (t: Task) => void deleted.push(t.id)],
        [signOutFx, async () => undefined],
      ],
      [me, work],
    );
    const all: Promise<unknown>[] = [
      allSettled(taskMoved, { scope, params: { key: "mine\u0000third", to: "in" } }),
      allSettled(taskDeleted, { scope, params: "mine\u0000second" }),
    ];
    await nextTurn();
    all.push(allSettled(signOutFx, { scope, params: WORK }));
    await nextTurn();
    expect(deleted).toEqual([]);
    answer.resolve(task("third", { parent: "second", position: "7" }));
    await Promise.all(all);
    expect(deleted).toEqual(["second"]);
  });

  it("after another account signs out, a move on its way still holds its task and the task it goes after", async () => {
    const answer = deferred<Task>();
    const deleted: string[] = [];
    const scope = await withList(
      [
        [moveTaskFx, () => answer.promise],
        [deleteTaskFx, async (t: Task) => void deleted.push(t.id)],
        [signOutFx, async () => undefined],
      ],
      [me, work],
    );
    const all: Promise<unknown>[] = [allSettled(taskMoved, { scope, params: { key: "mine\u0000child", to: "out" } })];
    await nextTurn();
    all.push(allSettled(signOutFx, { scope, params: WORK }));
    await nextTurn();
    all.push(allSettled(taskDeleted, { scope, params: "mine\u0000second" }));
    await nextTurn();
    expect(deleted).toEqual([]);
    expect(scope.getState($movingTasks)).toEqual(["mine\u0000child"]);
    answer.resolve(task("child", { position: "20" }));
    await Promise.all(all);
    expect(deleted).toEqual(["second"]);
  });

  it("a move that waits for a change of the task still goes when another account signs out meanwhile", async () => {
    const saved = deferred<Task>();
    const moved: string[] = [];
    const scope = await withList(
      [
        [patchTaskFx, () => saved.promise],
        [moveTaskFx, async (m: { task: Task }) => (moved.push(m.task.title), { ...m.task, parent: "second", position: "7" })],
        [signOutFx, async () => undefined],
      ],
      [me, work],
    );
    const all: Promise<unknown>[] = [
      allSettled(taskChanged, { scope, params: { key: "mine\u0000third", changes: { title: "Third!" } } }),
      allSettled(taskMoved, { scope, params: { key: "mine\u0000third", to: "in" } }),
    ];
    await nextTurn();
    all.push(allSettled(signOutFx, { scope, params: WORK }));
    await nextTurn();
    saved.resolve(task("third", { title: "Third!", position: "3" }));
    await Promise.all(all);
    expect(moved).toEqual(["Third!"]);
  });

  it("a move asked after another account signed out still waits for a change of the task on its way", async () => {
    const saved = deferred<Task>();
    const moved: string[] = [];
    const scope = await withList(
      [
        [patchTaskFx, () => saved.promise],
        [moveTaskFx, async (m: { task: Task }) => (moved.push(m.task.title), { ...m.task, parent: "second", position: "7" })],
        [signOutFx, async () => undefined],
      ],
      [me, work],
    );
    const all: Promise<unknown>[] = [allSettled(taskChanged, { scope, params: { key: "mine\u0000third", changes: { title: "Third!" } } })];
    await nextTurn();
    all.push(allSettled(signOutFx, { scope, params: WORK }));
    await nextTurn();
    all.push(allSettled(taskMoved, { scope, params: { key: "mine\u0000third", to: "in" } }));
    await nextTurn();
    expect(moved).toEqual([]);
    saved.resolve(task("third", { title: "Third!", position: "3" }));
    await Promise.all(all);
    expect(moved).toEqual(["Third!"]);
  });

  it("a task a move on its way goes out after, or goes after under its task, is deleted once Google answers, not before", async () => {
    for (const [key, to, removed] of [
      ["mine\u0000child", "out", "mine\u0000second"],
      ["mine\u0000third", "in", "mine\u0000child"],
    ] as const) {
      const answer = deferred<Task>();
      const deleted: string[] = [];
      const scope = await withList([
        [moveTaskFx, () => answer.promise],
        [deleteTaskFx, async (t: Task) => void deleted.push(t.id)],
      ]);
      const all = [allSettled(taskMoved, { scope, params: { key, to } }), allSettled(taskDeleted, { scope, params: removed })];
      await nextTurn();
      expect(deleted).toEqual([]);
      expect(scope.getState($tasks).some((x) => x.key === removed)).toBe(true);
      answer.resolve(byId(scope, key.slice(5))!);
      await Promise.all(all);
      expect(deleted).toEqual([removed.slice(5)]);
    }
  });

  it("a task a subtask is being added to is deleted once Google has added it, with it", async () => {
    const created = deferred<Task>();
    const removed = deferred<void>();
    const deleted: string[] = [];
    const scope = await withList([
      [createTaskFx, () => created.promise],
      [deleteTaskFx, (t: Task) => (deleted.push(t.id), removed.promise)],
    ]);
    const all = [
      allSettled(taskCreated, { scope, params: { listId: "mine", title: "Photos", parent: "first" } }),
      allSettled(taskDeleted, { scope, params: "mine\u0000first" }),
    ];
    await nextTurn();
    expect(deleted).toEqual([]);
    expect(byId(scope, "first")).toBeDefined();
    created.resolve(task("photos", { parent: "first" }));
    await nextTurn();
    expect(deleted).toEqual(["first"]);
    expect(byId(scope, "first")).toBeUndefined();
    expect(byId(scope, "photos")).toBeUndefined();
    removed.resolve();
    await Promise.all(all);
  });

  it("a task a subtask is being added to is deleted also when Google refuses the subtask", async () => {
    const created = deferred<Task>();
    const deleted: string[] = [];
    const scope = await withList([
      [createTaskFx, () => created.promise],
      [deleteTaskFx, async (t: Task) => void deleted.push(t.id)],
    ]);
    const all = [
      allSettled(taskCreated, { scope, params: { listId: "mine", title: "Photos", parent: "first" } }),
      allSettled(taskDeleted, { scope, params: "mine\u0000first" }),
    ];
    await nextTurn();
    expect(deleted).toEqual([]);
    created.reject({ kind: "google", message: "Google returned error 500" });
    await Promise.all(all);
    expect(deleted).toEqual(["first"]);
  });

  it("a task waits for its own subtask on its way also while another task gets one", async () => {
    const answers: Record<string, ReturnType<typeof deferred<Task>>> = { first: deferred<Task>(), third: deferred<Task>() };
    const deleted: string[] = [];
    const scope = await withList([
      [createTaskFx, (c: { parent: string }) => answers[c.parent].promise],
      [deleteTaskFx, async (t: Task) => void deleted.push(t.id)],
    ]);
    const all = [
      allSettled(taskCreated, { scope, params: { listId: "mine", title: "Photos", parent: "first" } }),
      allSettled(taskCreated, { scope, params: { listId: "mine", title: "Music", parent: "third" } }),
      allSettled(taskDeleted, { scope, params: "mine\u0000first" }),
    ];
    await nextTurn();
    expect(deleted).toEqual([]);
    answers.third.resolve(task("music", { parent: "third" }));
    await nextTurn();
    expect(deleted).toEqual([]);
    answers.first.resolve(task("photos", { parent: "first" }));
    await Promise.all(all);
    expect(deleted).toEqual(["first"]);
  });

  it("a subtask being added elsewhere does not hold up deleting another task", async () => {
    const created = deferred<Task>();
    const deleted: string[] = [];
    const scope = await withList([
      [createTaskFx, () => created.promise],
      [deleteTaskFx, async (t: Task) => void deleted.push(t.id)],
    ]);
    const all = [
      allSettled(taskCreated, { scope, params: { listId: "mine", title: "Photos", parent: "first" } }),
      allSettled(taskDeleted, { scope, params: "mine\u0000third" }),
    ];
    await nextTurn();
    expect(deleted).toEqual(["third"]);
    created.resolve(task("photos", { parent: "first" }));
    await Promise.all(all);
    expect(deleted).toEqual(["third"]);
  });

  it("clearing the completed tasks deletes one a subtask is being added to once Google has added it", async () => {
    const created = deferred<Task>();
    const cleared: string[][] = [];
    const deleted: string[] = [];
    const tasks = [task("a", { position: "1", completed: true }), task("b", { position: "2", completed: true })];
    const scope = await started([
      [fetchTasksFx, async ({ id }: { id: number }) => ({ lists: [mine], tasks, failed: [], id })],
      [createTaskFx, () => created.promise],
      [clearCompletedFx, async (list: Task[]) => void cleared.push(list.map((t) => t.id))],
      [deleteTaskFx, async (t: Task) => void deleted.push(t.id)],
    ]);
    const all = [
      allSettled(taskCreated, { scope, params: { listId: "mine", title: "Photos", parent: "b" } }),
      allSettled(completedCleared, { scope, params: "mine" }),
    ];
    await nextTurn();
    expect(cleared).toEqual([["a"]]);
    expect(deleted).toEqual([]);
    created.resolve(task("photos", { parent: "b" }));
    await Promise.all(all);
    expect(deleted).toEqual(["b"]);
  });

  it("clearing the completed tasks deletes one a move on its way goes out after once Google answers, not before", async () => {
    const answer = deferred<Task>();
    const cleared: string[][] = [];
    const deleted: string[] = [];
    const tasks = [task("a", { position: "1", completed: true }), task("b", { position: "2", completed: true }), task("kid", { position: "1", parent: "b" })];
    const scope = await started([
      [fetchTasksFx, async ({ id }: { id: number }) => ({ lists: [mine], tasks, failed: [], id })],
      [moveTaskFx, () => answer.promise],
      [clearCompletedFx, async (list: Task[]) => void cleared.push(list.map((t) => t.id))],
      [deleteTaskFx, async (t: Task) => void deleted.push(t.id)],
    ]);
    const all = [
      allSettled(taskMoved, { scope, params: { key: "mine\u0000kid", to: "out" } }),
      allSettled(completedCleared, { scope, params: "mine" }),
    ];
    await nextTurn();
    expect(cleared).toEqual([["a"]]);
    expect(deleted).toEqual([]);
    expect(byId(scope, "b")).toBeDefined();
    answer.resolve(task("kid", { position: "3" }));
    await Promise.all(all);
    expect(deleted).toEqual(["b"]);
  });

  it("clearing when every completed task waits for a move on its way sends no clearing", async () => {
    const answer = deferred<Task>();
    let clears = 0;
    const deleted: string[] = [];
    const tasks = [task("b", { position: "2", completed: true }), task("kid", { position: "1", parent: "b" })];
    const scope = await started([
      [fetchTasksFx, async ({ id }: { id: number }) => ({ lists: [mine], tasks, failed: [], id })],
      [moveTaskFx, () => answer.promise],
      [clearCompletedFx, async () => void clears++],
      [deleteTaskFx, async (t: Task) => void deleted.push(t.id)],
    ]);
    const all = [
      allSettled(taskMoved, { scope, params: { key: "mine\u0000kid", to: "out" } }),
      allSettled(completedCleared, { scope, params: "mine" }),
    ];
    await nextTurn();
    expect(clears).toBe(0);
    answer.resolve(task("kid", { position: "3" }));
    await Promise.all(all);
    expect(clears).toBe(0);
    expect(deleted).toEqual(["b"]);
  });

  it("clearing leaves a task unticked while it waited for a move", async () => {
    const answer = deferred<Task>();
    const deleted: string[] = [];
    const tasks = [task("b", { position: "2", completed: true }), task("kid", { position: "1", parent: "b" })];
    const scope = await started([
      [fetchTasksFx, async ({ id }: { id: number }) => ({ lists: [mine], tasks, failed: [], id })],
      [moveTaskFx, () => answer.promise],
      [patchTaskFx, async ({ task: t, changes }: { task: Task; changes: object }) => ({ ...t, ...changes })],
      [clearCompletedFx, async () => undefined],
      [deleteTaskFx, async (t: Task) => void deleted.push(t.id)],
    ]);
    const all = [
      allSettled(taskMoved, { scope, params: { key: "mine\u0000kid", to: "out" } }),
      allSettled(completedCleared, { scope, params: "mine" }),
    ];
    await nextTurn();
    all.push(allSettled(taskToggled, { scope, params: "mine\u0000b" }));
    await nextTurn();
    answer.resolve(task("kid", { position: "3" }));
    await Promise.all(all);
    expect(deleted).toEqual([]);
    expect(byId(scope, "b")?.completed).toBe(false);
  });

  it("a task clearing left because it was unticked is not deleted later, when it is ticked again and another move ends", async () => {
    const answer = deferred<Task>();
    const deleted: string[] = [];
    const tasks = [task("b", { position: "2", completed: true }), task("kid", { position: "1", parent: "b" }), task("kid2", { position: "2", parent: "b" })];
    const scope = await started([
      bringing(tasks),
      [moveTaskFx, (m: { task: Task }) => (m.task.id === "kid" ? answer.promise : task("kid2", { position: "4" }))],
      [patchTaskFx, async ({ task: t, changes }: { task: Task; changes: object }) => ({ ...t, ...changes })],
      [deleteTaskFx, async (t: Task) => void deleted.push(t.id)],
    ]);
    const all = [
      allSettled(taskMoved, { scope, params: { key: "mine\u0000kid", to: "out" } }),
      allSettled(completedCleared, { scope, params: "mine" }),
      allSettled(taskToggled, { scope, params: "mine\u0000b" }),
    ];
    await nextTurn();
    answer.resolve(task("kid", { position: "3" }));
    await Promise.all(all);
    await allSettled(taskToggled, { scope, params: "mine\u0000b" });
    await allSettled(taskMoved, { scope, params: { key: "mine\u0000kid2", to: "out" } });
    expect(deleted).toEqual([]);
    expect(byId(scope, "b")?.completed).toBe(true);
  });

  it("completed tasks Google refused to clear stay: a move made later deletes none of them", async () => {
    const deleted: string[] = [];
    const tasks = [task("done", { position: "1", completed: true }), task("b", { position: "2" }), task("kid", { position: "1", parent: "b" })];
    const scope = await started([
      bringing(tasks),
      [clearCompletedFx, () => Promise.reject({ kind: "google", message: "No" })],
      [moveTaskFx, async () => task("kid", { position: "3" })],
      [deleteTaskFx, async (t: Task) => void deleted.push(t.id)],
    ]);
    await allSettled(completedCleared, { scope, params: "mine" });
    await allSettled(taskMoved, { scope, params: { key: "mine\u0000kid", to: "out" } });
    expect(deleted).toEqual([]);
    expect(rows(scope)).toEqual(["done", "b", "kid"]);
  });

  it("clearing deletes a completed task that waits for a move also when another task's deletion waits already", async () => {
    const answer = deferred<Task>();
    const deleted: string[] = [];
    const tasks = [
      task("a", { position: "1" }),
      task("kid", { position: "1", parent: "a" }),
      task("b", { position: "2", completed: true }),
      task("kid2", { position: "1", parent: "b" }),
    ];
    const scope = await started([
      bringing(tasks),
      [moveTaskFx, (m: { task: Task }) => answer.promise.then(() => ({ ...m.task, parent: undefined, position: "3" }))],
      [deleteTaskFx, async (t: Task) => void deleted.push(t.id)],
    ]);
    const all = [
      allSettled(taskMoved, { scope, params: { key: "mine\u0000kid", to: "out" } }),
      allSettled(taskMoved, { scope, params: { key: "mine\u0000kid2", to: "out" } }),
      allSettled(taskDeleted, { scope, params: "mine\u0000a" }),
      allSettled(completedCleared, { scope, params: "mine" }),
    ];
    await nextTurn();
    expect(deleted).toEqual([]);
    answer.resolve(bank);
    await Promise.all(all);
    expect(deleted).toEqual(["a", "b"]);
  });

  it("a task deleted while two moves need it goes, though clearing asked for it too and it was unticked between their answers", async () => {
    const answers = [deferred<Task>(), deferred<Task>()];
    const deleted: string[] = [];
    const tasks = [task("b", { position: "2", completed: true }), task("kid", { position: "1", parent: "b" }), task("kid2", { position: "2", parent: "b" })];
    const scope = await started([
      bringing(tasks),
      [moveTaskFx, (m: { task: Task }) => answers[m.task.id === "kid" ? 0 : 1].promise],
      [patchTaskFx, async ({ task: t, changes }: { task: Task; changes: object }) => ({ ...t, ...changes })],
      [deleteTaskFx, async (t: Task) => void deleted.push(t.id)],
    ]);
    const all = [
      allSettled(taskMoved, { scope, params: { key: "mine\u0000kid", to: "out" } }),
      allSettled(taskMoved, { scope, params: { key: "mine\u0000kid2", to: "out" } }),
      allSettled(taskDeleted, { scope, params: "mine\u0000b" }),
      allSettled(completedCleared, { scope, params: "mine" }),
    ];
    await nextTurn();
    answers[0].resolve(task("kid", { position: "3" }));
    await nextTurn();
    all.push(allSettled(taskToggled, { scope, params: "mine\u0000b" }));
    await nextTurn();
    answers[1].resolve(task("kid2", { position: "4" }));
    await Promise.all(all);
    expect(deleted).toEqual(["b"]);
  });

  it("clearing leaves a task unticked while it waited for a second move", async () => {
    const answers = [deferred<Task>(), deferred<Task>()];
    const deleted: string[] = [];
    const tasks = [
      task("b", { position: "2", completed: true }),
      task("kid", { position: "1", parent: "b" }),
      task("kid2", { position: "2", parent: "b" }),
    ];
    const scope = await started([
      [fetchTasksFx, async ({ id }: { id: number }) => ({ lists: [mine], tasks, failed: [], id })],
      [moveTaskFx, (m: { task: Task }) => answers[m.task.id === "kid" ? 0 : 1].promise],
      [patchTaskFx, async ({ task: t, changes }: { task: Task; changes: object }) => ({ ...t, ...changes })],
      [clearCompletedFx, async () => undefined],
      [deleteTaskFx, async (t: Task) => void deleted.push(t.id)],
    ]);
    const all = [
      allSettled(taskMoved, { scope, params: { key: "mine\u0000kid", to: "out" } }),
      allSettled(taskMoved, { scope, params: { key: "mine\u0000kid2", to: "out" } }),
      allSettled(completedCleared, { scope, params: "mine" }),
    ];
    await nextTurn();
    answers[0].resolve(task("kid", { position: "3" }));
    await nextTurn();
    expect(deleted).toEqual([]);
    all.push(allSettled(taskToggled, { scope, params: "mine\u0000b" }));
    await nextTurn();
    answers[1].resolve(task("kid2", { position: "4" }));
    await Promise.all(all);
    expect(deleted).toEqual([]);
    expect(byId(scope, "b")?.completed).toBe(false);
  });

  it("a task deleted while it waited for a move still goes after clearing asked for it too and it was unticked", async () => {
    for (const deleteFirst of [true, false]) {
      const answer = deferred<Task>();
      const deleted: string[] = [];
      const tasks = [task("b", { position: "2", completed: true }), task("kid", { position: "1", parent: "b" })];
      const scope = await started([
        [fetchTasksFx, async ({ id }: { id: number }) => ({ lists: [mine], tasks, failed: [], id })],
        [moveTaskFx, () => answer.promise],
        [patchTaskFx, async ({ task: t, changes }: { task: Task; changes: object }) => ({ ...t, ...changes })],
        [clearCompletedFx, async () => undefined],
        [deleteTaskFx, async (t: Task) => void deleted.push(t.id)],
      ]);
      const asks = [
        () => allSettled(taskDeleted, { scope, params: "mine\u0000b" }),
        () => allSettled(completedCleared, { scope, params: "mine" }),
      ];
      const all = [
        allSettled(taskMoved, { scope, params: { key: "mine\u0000kid", to: "out" } }),
        ...(deleteFirst ? asks : asks.reverse()).map((ask) => ask()),
      ];
      await nextTurn();
      all.push(allSettled(taskToggled, { scope, params: "mine\u0000b" }));
      await nextTurn();
      answer.resolve(task("kid", { position: "3" }));
      await Promise.all(all);
      expect(deleted).toEqual(["b"]);
    }
  });

  it("a subtask Google has not saved yet: its task stays on top, and a task moved beside it goes first", async () => {
    const created = deferred<Task>();
    const asked: unknown[] = [];
    const tasks = [task("a", { position: "1" }), task("b", { position: "2" }), task("c", { position: "3" })];
    const scope = await started([
      [fetchTasksFx, async ({ id }: { id: number }) => ({ lists: [mine], tasks, failed: [], id })],
      [createTaskFx, () => created.promise],
      [moveTaskFx, async (m: { task: Task; place: unknown }) => (asked.push([m.task.id, m.place]), m.task)],
    ]);
    const all = [
      allSettled(taskCreated, { scope, params: { listId: "mine", title: "x", parent: "a" } }),
      allSettled(taskCreated, { scope, params: { listId: "mine", title: "y", parent: "c" } }),
      allSettled(taskMoved, { scope, params: { key: "mine\u0000b", to: "in" } }),
      allSettled(taskMoved, { scope, params: { key: "mine\u0000c", to: "in" } }),
    ];
    await nextTurn();
    expect(asked).toEqual([["b", { parent: "a" }]]);
    created.resolve(task("t9"));
    await Promise.all(all);
  });

  it("of the moves asked while a change of the task is on its way, only the latest goes", async () => {
    const run = async (moves: ("in" | "out")[]) => {
      const saved = deferred<Task>();
      const moved: unknown[] = [];
      const scope = await withList([
        [patchTaskFx, () => saved.promise],
        [moveTaskFx, async (m: { task: Task; place: unknown }) => (moved.push(m.place), { ...m.task, parent: "second" })],
      ]);
      const all = [
        allSettled(taskChanged, { scope, params: { key: "mine\u0000third", changes: { title: "Third!" } } }),
        ...moves.map((to) => allSettled(taskMoved, { scope, params: { key: "mine\u0000third", to } })),
      ];
      saved.resolve(task("third", { title: "Third!", position: "3" }));
      await Promise.all(all);
      return moved;
    };
    expect(await run(["in", "in"])).toEqual([{ parent: "second", previous: "child" }]);
    // "out" is not possible for a task on the top level: only "in" counts
    expect(await run(["out", "in"])).toEqual([{ parent: "second", previous: "child" }]);
    expect(await run(["in", "out"])).toEqual([]);
  });

  it("a move Google refuses goes back and says why; one that is not possible is not sent", async () => {
    let sent = 0;
    const scope = await withList([[moveTaskFx, async () => (sent++, Promise.reject({ kind: "network", message: "Can't reach Google" }))]]);
    await allSettled(taskMoved, { scope, params: { key: "mine\u0000first", to: "in" } });
    expect(sent).toBe(0);
    await allSettled(taskMoved, { scope, params: { key: "mine\u0000child", to: "out" } });
    expect(byId(scope, "child")).toMatchObject({ parent: "second" });
    expect(scope.getState($actionError)).toContain("Can't reach Google");
  });
});

describe("reading while changes wait for Google", () => {
  it("a read on its way when a change goes to Google is dropped and done again after the answer", async () => {
    const { reads, handler } = heldReads();
    const saved = deferred<Task>();
    const scope = await started([handler, [patchTaskFx, () => saved.promise]]);
    const all = [allSettled(tasksRequested, { scope }), allSettled(taskToggled, { scope, params: bank.key })];
    await nextTurn();
    // read before the tick reached Google
    reads[0]([bank, rent, tap]);
    await nextTurn();
    expect(byId(scope, "bank")?.completed).toBe(true);
    expect(reads).toHaveLength(1);
    saved.resolve({ ...bank, completed: true, position: "9" });
    await nextTurn();
    expect(reads).toHaveLength(2);
    reads[1]([{ ...bank, completed: true, position: "9" }, rent, tap]);
    await Promise.all(all);
    expect(byId(scope, "bank")).toMatchObject({ completed: true, position: "9" });
  });

  it("reads asked while changes wait go as one, after the last answer", async () => {
    const { reads, handler } = heldReads();
    const answers = [deferred<Task>(), deferred<Task>()];
    let n = 0;
    const scope = await started([handler, [patchTaskFx, () => answers[n++].promise]]);
    const all = [
      allSettled(taskToggled, { scope, params: bank.key }),
      allSettled(taskToggled, { scope, params: tap.key }),
      allSettled(tasksRequested, { scope }),
      allSettled(tasksRequested, { scope }),
    ];
    await nextTurn();
    expect(reads).toHaveLength(0);
    answers[0].resolve({ ...bank, completed: true });
    await nextTurn();
    expect(reads).toHaveLength(0);
    // the second tick is still on screen while Google has not answered it
    expect(byId(scope, "tap")?.completed).toBe(true);
    answers[1].resolve({ ...tap, completed: true });
    await nextTurn();
    expect(reads).toHaveLength(1);
    reads[0]([{ ...bank, completed: true }, rent, { ...tap, completed: true }]);
    await Promise.all(all);
    expect(reads).toHaveLength(1);
  });

  it("a change with no read asked or dropped reads nothing after its answer", async () => {
    const { reads, handler } = heldReads();
    const scope = await started([handler, [patchTaskFx, async ({ task: t, changes }: { task: Task; changes: object }) => ({ ...t, ...changes })]]);
    await allSettled(taskToggled, { scope, params: bank.key });
    expect(reads).toHaveLength(0);
  });

  it("a new task stays through a read asked before Google saved it, and shows once", async () => {
    const { reads, handler } = heldReads();
    const created = deferred<Task>();
    const scope = await started([handler, [createTaskFx, () => created.promise]]);
    const all = [allSettled(taskCreated, { scope, params: { listId: "mine", title: "Book flights" } }), allSettled(tasksRequested, { scope })];
    await nextTurn();
    expect(reads).toHaveLength(0);
    expect(titles(scope)).toEqual(["Book flights", "bank", "rent", "tap"]);
    const flights = task("t9", { title: "Book flights", position: "0" });
    created.resolve(flights);
    await nextTurn();
    reads[0]([flights, bank, rent, tap]);
    await Promise.all(all);
    expect(titles(scope)).toEqual(["Book flights", "bank", "rent", "tap"]);
  });

  it("a deletion reads the list once after Google's answer, also when a read was asked meanwhile", async () => {
    const { reads, handler } = heldReads();
    const deleted = deferred<void>();
    const scope = await started([handler, [deleteTaskFx, () => deleted.promise]]);
    const all = [allSettled(taskDeleted, { scope, params: bank.key }), allSettled(tasksRequested, { scope })];
    await nextTurn();
    expect(reads).toHaveLength(0);
    deleted.resolve();
    await nextTurn();
    expect(reads).toHaveLength(1);
    reads[0]([rent, tap]);
    await Promise.all(all);
    expect(titles(scope)).toEqual(["rent", "tap"]);
  });
});

describe("reading while changes wait for Google: more cases", () => {
  const zoo = task("zoo");
  const changes: [string, unknown[], (scope: Scope) => Promise<unknown>, () => unknown][] = [
    ["new task", [createTaskFx], (scope) => allSettled(taskCreated, { scope, params: { listId: "mine", title: "x" } }), () => task("t9", { title: "x" })],
    ["move", [moveTaskFx], (scope) => allSettled(taskMoved, { scope, params: { key: zoo.key, to: "in" } }), () => ({ ...zoo, parent: "bank" })],
    ["deletion", [deleteTaskFx], (scope) => allSettled(taskDeleted, { scope, params: bank.key }), () => undefined],
    ["clearing", [clearCompletedFx], (scope) => allSettled(completedCleared, { scope, params: "mine" }), () => undefined],
  ];

  it.each(changes)("a read on its way when a %s goes to Google is dropped and done again after the answer", async (_, [fx], change, result) => {
    const { reads, handler } = heldReads([bank, rent, tap, zoo]);
    const answer = deferred<unknown>();
    const scope = await started([handler, [fx, () => answer.promise]]);
    const all = [allSettled(tasksRequested, { scope }), change(scope)];
    await nextTurn();
    reads[0]([bank, rent, tap, zoo, task("stale")]);
    await nextTurn();
    expect(byId(scope, "stale")).toBeUndefined();
    answer.resolve(result());
    await nextTurn();
    expect(reads).toHaveLength(2);
    reads[1]([bank, rent, tap, zoo]);
    await Promise.all(all);
  });

  it("a clearing Google refused reads the list again to show what is left; a refused deletion puts the task back without a read", async () => {
    const refusal = async () => Promise.reject({ kind: "google", message: "Google returned error 500" });
    const clearing = heldReads();
    const cleared = await started([clearing.handler, [clearCompletedFx, refusal]]);
    const done = allSettled(completedCleared, { scope: cleared, params: "mine" });
    await nextTurn();
    expect(clearing.reads).toHaveLength(1);
    clearing.reads[0]([bank, rent, tap]);
    await done;
    expect(titles(cleared)).toEqual(["bank", "rent", "tap"]);

    const deletion = heldReads();
    const deleted = await started([deletion.handler, [deleteTaskFx, refusal]]);
    await allSettled(taskDeleted, { scope: deleted, params: bank.key });
    expect(deletion.reads).toHaveLength(0);
    expect(titles(deleted)).toEqual(["bank", "rent", "tap"]);
  });

  it("a move asked while a change of the task is on its way: the list is read once, after the move's answer", async () => {
    const zooFirst = task("zoo", { position: "a" });
    const { reads, handler } = heldReads([zooFirst, bank, rent, tap]);
    const saved = deferred<Task>();
    const moved = deferred<Task>();
    const scope = await started([handler, [patchTaskFx, () => saved.promise], [moveTaskFx, () => moved.promise]]);
    const all = [
      allSettled(taskChanged, { scope, params: { key: bank.key, changes: { title: "Bank!" } } }),
      allSettled(taskMoved, { scope, params: { key: bank.key, to: "in" } }),
      allSettled(tasksRequested, { scope }),
    ];
    await nextTurn();
    saved.resolve({ ...bank, title: "Bank!" });
    await nextTurn();
    expect(reads).toHaveLength(0);
    moved.resolve({ ...bank, title: "Bank!", parent: "zoo" });
    await nextTurn();
    expect(reads).toHaveLength(1);
    reads[0]([zooFirst, { ...bank, title: "Bank!", parent: "zoo" }, rent, tap]);
    await Promise.all(all);
    expect(reads).toHaveLength(1);
  });

  it("a read waiting for a change's answer does not go while signing out: it goes once the accounts are known", async () => {
    const { reads, handler } = heldReads();
    const saved = deferred<Task>();
    const signedOut = deferred<void>();
    const scope = await started([handler, [patchTaskFx, () => saved.promise], [signOutFx, () => signedOut.promise]], [me, work]);
    const all = [allSettled(taskToggled, { scope, params: bank.key }), allSettled(tasksRequested, { scope })];
    await nextTurn();
    const signOut = allSettled(signOutFx, { scope, params: WORK });
    saved.resolve({ ...bank, completed: true });
    await nextTurn();
    expect(reads).toHaveLength(0);
    signedOut.resolve();
    await nextTurn();
    expect(reads).toHaveLength(1);
    reads[0]([{ ...bank, completed: true }, rent, tap]);
    await Promise.all([...all, signOut]);
  });

  it("a read asked while signing out goes once the accounts are known", async () => {
    const { reads, handler } = heldReads();
    const signedOut = deferred<void>();
    const scope = await started([handler, [signOutFx, () => signedOut.promise]], [me, work]);
    const signOut = allSettled(signOutFx, { scope, params: WORK });
    const read = allSettled(tasksRequested, { scope });
    await nextTurn();
    expect(reads).toHaveLength(0);
    signedOut.resolve();
    await nextTurn();
    expect(reads).toHaveLength(1);
    reads[0]([bank, rent, tap]);
    await Promise.all([read, signOut]);
  });

  it("a read asked while the only account signs out does not go for that account", async () => {
    const { reads, handler } = heldReads();
    const signedOut = deferred<void>();
    // the same answers every time: a new list of accounts would start the reading of calendars again
    const before = { clientSource: "file" as const, accounts: [me] };
    const after = { clientSource: "file" as const, accounts: [] as Account[] };
    const learned = deferred<typeof after>();
    let out = false;
    const scope = await started([
      handler,
      [signOutFx, () => signedOut.promise],
      [fetchStatusFx, () => (out ? learned.promise : Promise.resolve(before))],
    ]);
    const signOut = allSettled(signOutFx, { scope, params: ME });
    const read = allSettled(tasksRequested, { scope });
    await nextTurn();
    out = true;
    signedOut.resolve();
    await nextTurn();
    expect(reads).toHaveLength(0);
    learned.resolve(after);
    await Promise.all([read, signOut]);
    expect(reads).toHaveLength(0);
  });

  it("the read after a deletion is not lost when another account signs out meanwhile", async () => {
    const { reads, handler } = heldReads();
    const deleted = deferred<void>();
    const signedOut = deferred<void>();
    const changes = vi.fn(async ({ id }: { id: number }) => ({ synced: [{ account: ME, lists: [mine, home], tasks: [rent, tap] }], failed: [], id }));
    const scope = await started([handler, [syncTasksFx, changes], [deleteTaskFx, () => deleted.promise], [signOutFx, () => signedOut.promise]], [me, work]);
    const remove = allSettled(taskDeleted, { scope, params: bank.key });
    const signOut = allSettled(signOutFx, { scope, params: WORK });
    deleted.resolve();
    await nextTurn();
    expect(changes).not.toHaveBeenCalled();
    signedOut.resolve();
    await Promise.all([remove, signOut]);
    expect(changes).toHaveBeenCalledTimes(1);
    expect(reads).toHaveLength(0);
    expect(titles(scope)).toEqual(["rent", "tap"]);
  });
});

describe("telling the widget and the tray agenda", () => {
  it("every change is sent as the tasks they show, and nobody is told to read the tasks again", async () => {
    const cake = task("cake", { parent: "bank", due: "2026-11-09" });
    const scope = await started([
      [fetchTasksFx, async ({ id }: { id: number }) => ({ lists: [mine], tasks: [bank, cake, rent], failed: [], id })],
      [patchTaskFx, async ({ task: t }: { task: Task }) => ({ ...t, completed: true })],
      [createTaskFx, async () => task("t9", { due: "2026-11-09" })],
      [deleteTaskFx, async () => undefined],
    ]);
    const shared = () =>
      vi
        .mocked(broadcast)
        .mock.calls.filter(([name]) => name === "tasks-shared")
        .map(([, payload]) => (payload as { tasks: Task[] }).tasks.map((x) => x.id).sort());
    vi.mocked(broadcast).mockClear();
    await allSettled(taskToggled, { scope, params: cake.key });
    expect(shared().at(-1)).toEqual(["bank"]);
    await allSettled(taskCreated, { scope, params: { listId: "mine", title: "Book flights", due: "2026-11-09" } });
    expect(shared().at(-1)).toEqual(["bank", "t9"]);
    await allSettled(taskDeleted, { scope, params: bank.key });
    expect(shared().at(-1)).toEqual(["t9"]);
    expect(vi.mocked(broadcast).mock.calls.filter(([name]) => name === "tasks-changed")).toEqual([]);
  });
});

describe("a change of a task whose account signed out", () => {
  const paid = task("paid", { key: "job\u0000paid", listId: "job", account: OTHER, completed: true, position: "2" });
  const call = task("call", { key: "job\u0000call", listId: "job", account: OTHER, position: "z" });
  const refusal = { kind: "network", message: "Can't reach Google" } as const;
  const changes = [
    ["ticked", patchTaskFx, (scope: Scope) => allSettled(taskToggled, { scope, params: deal.key })],
    ["added", createTaskFx, (scope: Scope) => allSettled(taskCreated, { scope, params: { listId: "job", title: "Photos" } })],
    ["moved", moveTaskFx, (scope: Scope) => allSettled(taskMoved, { scope, params: { key: call.key, to: "in" } })],
    ["deleted", deleteTaskFx, (scope: Scope) => allSettled(taskDeleted, { scope, params: deal.key })],
    ["cleared", clearCompletedFx, (scope: Scope) => allSettled(completedCleared, { scope, params: "job" })],
  ] as const;

  it.each(changes)("a task %s and refused by Google after its account signed out says nothing", async (_, fx, change) => {
    const refused = deferred<never>();
    const scope = await started(
      [onlyFirstRead([bank, deal, paid, call]), [fx, () => refused.promise], [signOutFx, async () => undefined]],
      [me, otherWithTasks],
    );
    void change(scope);
    await nextTurn();
    void allSettled(signOutFx, { scope, params: OTHER });
    await nextTurn();
    refused.reject(refusal);
    await nextTurn();
    await nextTurn();
    expect(scope.getState($actionError)).toBeNull();
  });

  it.each(changes)("a task %s and refused by Google says why while its account is signed in", async (_, fx, change) => {
    const scope = await started(
      [onlyFirstRead([bank, deal, paid, call]), [fx, () => Promise.reject(refusal)], [signOutFx, async () => undefined]],
      [me, otherWithTasks, work],
    );
    void allSettled(signOutFx, { scope, params: WORK });
    await nextTurn();
    void change(scope);
    await nextTurn();
    await nextTurn();
    expect(scope.getState($actionError)).toContain("Can't reach Google");
  });

  it("a deletion waiting for a subtask of that account is dropped when Google adds the subtask", async () => {
    const created = deferred<Task>();
    const deleted: string[] = [];
    const scope = await started(
      [
        onlyFirstRead(),
        [createTaskFx, () => created.promise],
        [deleteTaskFx, async (t: Task) => void deleted.push(t.id)],
        [signOutFx, async () => undefined],
      ],
      [me, otherWithTasks],
    );
    void allSettled(taskCreated, { scope, params: { listId: "job", title: "Photos", parent: "deal" } });
    void allSettled(taskDeleted, { scope, params: deal.key });
    await nextTurn();
    void allSettled(signOutFx, { scope, params: OTHER });
    await nextTurn();
    created.resolve(task("photos", { key: "job\u0000photos", listId: "job", account: OTHER, parent: "deal" }));
    await nextTurn();
    await nextTurn();
    expect(deleted).toEqual([]);
  });

  it("a sign-out of an account without tasks leaves the tasks as they are", async () => {
    const scope = await started([onlyFirstRead(), [signOutFx, async () => undefined]], [me, otherWithTasks, work]);
    const shown = scope.getState($tasks);
    void allSettled(signOutFx, { scope, params: WORK });
    await nextTurn();
    await nextTurn();
    expect(scope.getState($tasks)).toBe(shown);
  });

  it("the task open for editing and the new subtask line close when the tasks are emptied", async () => {
    const status = statusAround([me], [{ ...me, signedIn: false }]);
    const scope = await started([status.handler]);
    await allSettled(taskOpened, { scope, params: bank.key });
    await allSettled(subtaskStarted, { scope, params: bank.key });
    status.signedOut();
    await allSettled(fetchStatusFx, { scope });
    expect(scope.getState($openTask)).toBeNull();
    expect(scope.getState($newSubtaskOf)).toBeNull();
  });

  it("the task open for editing and the new subtask line close when a read no longer brings their task", async () => {
    const status = statusAround([me, otherWithTasks], [me, { ...otherWithTasks, signedIn: false }]);
    const read = async ({ accounts, id }: { accounts: string[]; id: number }) =>
      accounts.includes(OTHER) ? { lists: [mine, job], tasks: [bank, deal], failed: [], id } : { lists: [mine], tasks: [bank], failed: [], id };
    const scope = await started([status.handler, [fetchTasksFx, read]]);
    await allSettled(taskOpened, { scope, params: deal.key });
    await allSettled(subtaskStarted, { scope, params: deal.key });
    status.signedOut();
    await allSettled(fetchStatusFx, { scope });
    expect(scope.getState($openTask)).toBeNull();
    expect(scope.getState($newSubtaskOf)).toBeNull();
  });

  it("the task open for editing and the new subtask line close when a read brings their task completed elsewhere", async () => {
    let completed = false;
    const read = async ({ id }: { id: number }) => ({ lists: [mine], tasks: [{ ...bank, completed }], failed: [], id });
    const scope = await started([[fetchTasksFx, read]]);
    await allSettled(taskOpened, { scope, params: bank.key });
    await allSettled(subtaskStarted, { scope, params: bank.key });
    completed = true;
    await allSettled(tasksRequested, { scope });
    expect(scope.getState($openTask)).toBeNull();
    expect(scope.getState($newSubtaskOf)).toBeNull();
  });

  it("a change refused by Google after the sign-in of the last account with tasks expired says nothing", async () => {
    const status = statusAround([me], [{ ...me, signedIn: false }]);
    const refused = deferred<never>();
    const scope = await started([status.handler, [patchTaskFx, () => refused.promise]]);
    void allSettled(taskToggled, { scope, params: bank.key });
    await nextTurn();
    status.signedOut();
    void allSettled(fetchStatusFx, { scope });
    await nextTurn();
    expect(scope.getState($taskLists)).toEqual([]);
    refused.reject({ kind: "network", message: "Can't reach Google" });
    await nextTurn();
    await nextTurn();
    expect(scope.getState($actionError)).toBeNull();
  });

  it("a read that brings the open task keeps it open, with its new subtask line", async () => {
    const scope = await started();
    await allSettled(taskOpened, { scope, params: bank.key });
    await allSettled(subtaskStarted, { scope, params: bank.key });
    await allSettled(tasksRequested, { scope });
    expect(scope.getState($openTask)).toBe(bank.key);
    expect(scope.getState($newSubtaskOf)).toBe(bank.key);
  });
});

describe("a deletion Google answered keeps no copy of the task", () => {
  const refusal = { kind: "network", message: "Can't reach Google" } as const;

  it("after Google deleted it", async () => {
    let calls = 0;
    const scope = await started([
      heldReads().handler,
      [deleteTaskFx, async () => {
        if (++calls > 1) throw refusal;
      }],
    ]);
    void allSettled(taskDeleted, { scope, params: bank.key });
    await nextTurn();
    void allSettled(deleteTaskFx, { scope, params: bank });
    await nextTurn();
    await nextTurn();
    expect(titles(scope)).toEqual(["rent", "tap"]);
  });

  it("after Google refused it", async () => {
    const scope = await started([heldReads().handler, [deleteTaskFx, () => Promise.reject(refusal)]]);
    void allSettled(taskDeleted, { scope, params: bank.key });
    await nextTurn();
    void allSettled(deleteTaskFx, { scope, params: bank });
    await nextTurn();
    await nextTurn();
    expect(titles(scope)).toEqual(["bank", "rent", "tap"]);
  });
});

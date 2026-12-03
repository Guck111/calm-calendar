import { allSettled, fork, type Scope } from "effector";
import { describe, expect, it, vi } from "vitest";
import { broadcast } from "../shared/api/bus";
import type { Task, TaskList } from "../shared/api/tasks";
import type { Account } from "../shared/api/types";
import { fetchStatusFx, signOutFx } from "./auth";
import { $loadError } from "./events";
import {
  $gridTasks,
  $movingTasks,
  $openTask,
  $taskLists,
  $tasks,
  $tasksError,
  clearCompletedFx,
  completedCleared,
  createTaskFx,
  deleteTaskFx,
  fetchTasksFx,
  moveTaskFx,
  patchTaskFx,
  taskChanged,
  taskCreated,
  taskDeleted,
  taskListToggled,
  taskMoved,
  taskOpened,
  taskToggled,
  tasksRequested,
} from "./tasks";

vi.mock("../shared/api/bus", async (original) => ({ ...(await original<typeof import("../shared/api/bus")>()), broadcast: vi.fn() }));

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

const deferred = <T>() => {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((ok, fail) => ((resolve = ok), (reject = fail)));
  return { promise, resolve, reject };
};

type Handlers = Parameters<typeof fork>[0] extends infer O ? (O extends { handlers?: infer H } ? H : never) : never;

/** a signed-in app with the tasks already on screen */
const started = async (handlers: unknown[] = [], accounts: Account[] = [me]): Promise<Scope> => {
  const scope = fork({
    handlers: [
      [fetchStatusFx, async () => ({ clientSource: "file" as const, accounts })],
      [fetchTasksFx, async ({ id }: { id: number }) => ({ lists: [mine, home], tasks: [bank, rent, tap], failed: [], id })],
      ...handlers,
    ] as Handlers,
  });
  await allSettled(fetchStatusFx, { scope });
  return scope;
};

const titles = (scope: Scope) => scope.getState($tasks).map((t) => t.title);
const byId = (scope: Scope, id: string) => scope.getState($tasks).find((t) => t.id === id);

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

  it("signing out empties the panel, and an answer still on the way stays out", async () => {
    const pending = deferred<unknown>();
    let calls = 0;
    const scope = await started([
      [fetchTasksFx, ({ id }: { id: number }) => (++calls === 1 ? Promise.resolve({ lists: [mine], tasks: [bank], failed: [], id }) : pending.promise)],
      [signOutFx, async () => undefined],
    ]);
    const request = allSettled(tasksRequested, { scope });
    const signOut = allSettled(signOutFx, { scope, params: undefined });
    pending.resolve({ lists: [mine], tasks: [bank], failed: [], id: 2 });
    await Promise.all([request, signOut]);
    expect(scope.getState($tasks)).toEqual([]);
    expect(scope.getState($taskLists)).toEqual([]);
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
    expect(scope.getState($loadError)).toContain("Can't reach Google");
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

  it("a change that changes nothing is not sent", async () => {
    let sent = 0;
    const scope = await started([[patchTaskFx, async ({ task: t }: { task: Task }) => (sent++, t)]]);
    await allSettled(taskChanged, { scope, params: { key: bank.key, changes: { title: "bank", due: "2026-11-09" } } });
    await allSettled(taskChanged, { scope, params: { key: tap.key, changes: { due: null, notes: "" } } });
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
    expect(scope.getState($loadError)).toContain("Can't reach Google");
  });
});

describe("a read while changes are on their way", () => {
  const list = [task("first", { position: "1" }), task("second", { position: "2" })];

  for (const [when, second] of [
    ["before Google saved it", list],
    ["that already has it", [...list, task("t9", { title: "Photos" })]],
  ] as const) {
    it(`keeps a task Google has not saved yet through a read ${when}, and shows it once when Google answers`, async () => {
      const created = deferred<Task>();
      let reads = 0;
      const scope = await started([
        [fetchTasksFx, async ({ id }: { id: number }) => ({ lists: [mine], tasks: reads++ ? second : list, failed: [], id })],
        [createTaskFx, () => created.promise],
      ]);
      const creating = allSettled(taskCreated, { scope, params: { listId: "mine", title: "Photos" } });
      const reading = allSettled(tasksRequested, { scope });
      await vi.waitFor(() => expect(reads).toBe(2));
      await new Promise((done) => setTimeout(done, 0));
      expect(scope.getState($tasks).map((x) => x.title)).toContain("Photos");
      created.resolve(task("t9", { title: "Photos" }));
      await Promise.all([creating, reading]);
      expect(scope.getState($tasks).filter((x) => x.title === "Photos")).toHaveLength(1);
    });
  }

  it("keeps a change Google has not answered yet", async () => {
    const saved = deferred<Task>();
    let reads = 0;
    const scope = await started([
      [fetchTasksFx, async ({ id }: { id: number }) => (reads++, { lists: [mine], tasks: list, failed: [], id })],
      [patchTaskFx, () => saved.promise],
    ]);
    const changing = allSettled(taskChanged, { scope, params: { key: "mine\u0000first", changes: { title: "First!" } } });
    const reading = allSettled(tasksRequested, { scope });
    await vi.waitFor(() => expect(reads).toBe(2));
    await new Promise((done) => setTimeout(done, 0));
    expect(byId(scope, "first")?.title).toBe("First!");
    saved.resolve(task("first", { title: "First!", position: "1" }));
    await Promise.all([changing, reading]);
  });

  /** reads: the start, one held until the test lets it go, then Google as it is after the change */
  const heldRead = (after: Task[]) => {
    const held = deferred<Task[]>();
    let reads = 0;
    const handler = async ({ id }: { id: number }) => {
      const n = reads++;
      const tasks = n === 0 ? list : n === 1 ? await held.promise : after;
      return { lists: [mine], tasks, failed: [], id };
    };
    return { held, handler, reads: () => reads };
  };

  it("a read started before Google saved a new task does not hide it when it comes after the answer", async () => {
    const photos = task("t9", { title: "Photos" });
    const read = heldRead([photos, ...list]);
    const scope = await started([
      [fetchTasksFx, read.handler],
      [createTaskFx, async () => photos],
    ]);
    const reading = allSettled(tasksRequested, { scope });
    await vi.waitFor(() => expect(read.reads()).toBe(2));
    const creating = allSettled(taskCreated, { scope, params: { listId: "mine", title: "Photos" } });
    await vi.waitFor(() => expect(byId(scope, "t9")).toBeDefined());
    read.held.resolve(list);
    await Promise.all([reading, creating]);
    await vi.waitFor(() => expect(read.reads()).toBe(3));
    await allSettled(scope);
    expect(titles(scope)).toEqual(["Photos", "first", "second"]);
  });

  it("a read started before Google answered a change does not undo it when it comes after the answer", async () => {
    const read = heldRead([task("first", { title: "First!", position: "1" }), list[1]]);
    const scope = await started([
      [fetchTasksFx, read.handler],
      [patchTaskFx, async () => task("first", { title: "First!", position: "1" })],
    ]);
    const reading = allSettled(tasksRequested, { scope });
    await vi.waitFor(() => expect(read.reads()).toBe(2));
    const changing = allSettled(taskChanged, { scope, params: { key: "mine\u0000first", changes: { title: "First!" } } });
    await vi.waitFor(() => expect(scope.getState(patchTaskFx.inFlight)).toBe(0));
    read.held.resolve(list);
    await Promise.all([reading, changing]);
    await allSettled(scope);
    expect(byId(scope, "first")?.title).toBe("First!");
  });

  it("a read that brings a new task before Google answers its creation shows it once", async () => {
    const created = deferred<Task>();
    const photos = task("t9", { title: "Photos" });
    let reads = 0;
    const scope = await started([
      [fetchTasksFx, async ({ id }: { id: number }) => ({ lists: [mine], tasks: reads++ ? [...list, photos] : list, failed: [], id })],
      [createTaskFx, () => created.promise],
    ]);
    const creating = allSettled(taskCreated, { scope, params: { listId: "mine", title: "Photos" } });
    const reading = allSettled(tasksRequested, { scope });
    await vi.waitFor(() => expect(byId(scope, "t9")).toBeDefined());
    expect(titles(scope).filter((x) => x === "Photos")).toHaveLength(1);
    created.resolve(photos);
    await Promise.all([creating, reading]);
    expect(titles(scope).filter((x) => x === "Photos")).toHaveLength(1);
  });

  it("a refused deletion puts the task back once when a read already brought it back", async () => {
    const refused = deferred<void>();
    const scope = await started([[deleteTaskFx, () => refused.promise]]);
    const deleting = allSettled(taskDeleted, { scope, params: bank.key });
    const reading = allSettled(tasksRequested, { scope });
    await vi.waitFor(() => expect(titles(scope)).toContain("bank"));
    refused.reject({ kind: "google", message: "Google returned error 500" });
    await Promise.all([deleting, reading]);
    expect(titles(scope)).toEqual(["bank", "rent", "tap"]);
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

  it("comes back when Google refuses", async () => {
    const scope = await started([[deleteTaskFx, async () => Promise.reject({ kind: "google", message: "Google returned error 500" })]]);
    await allSettled(taskDeleted, { scope, params: bank.key });
    expect(titles(scope)).toEqual(["bank", "rent", "tap"]);
    expect(scope.getState($loadError)).toContain("Google returned error 500");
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
  const withList = (handlers: unknown[] = []) =>
    started([[fetchTasksFx, async ({ id }: { id: number }) => ({ lists: [mine], tasks: list, failed: [], id })], ...handlers]);

  it("a new subtask shows first under its task at once and goes to Google with its parent", async () => {
    const sent: unknown[] = [];
    const scope = await withList([[createTaskFx, async (c: { parent?: string; title: string }) => (sent.push(c.parent), task("t9", { title: c.title, parent: c.parent }))]]);
    await allSettled(taskCreated, { scope, params: { listId: "mine", title: "Photos", parent: "second" } });
    expect(sent).toEqual(["second"]);
    expect(byId(scope, "t9")).toMatchObject({ parent: "second" });
  });

  it("a task goes under the task above it at once, last among its subtasks, then takes Google's answer", async () => {
    const answer = deferred<Task>();
    const asked: unknown[] = [];
    const scope = await withList([[moveTaskFx, (m: { task: Task; place: unknown }) => (asked.push([m.task.id, m.place]), answer.promise)]]);
    const move = allSettled(taskMoved, { scope, params: { key: "mine third", to: "in" } });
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
    await allSettled(taskMoved, { scope, params: { key: "mine child", to: "out" } });
    expect(asked).toEqual([{ previous: "second" }]);
    expect(byId(scope, "child")?.parent).toBeUndefined();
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

  it("a task being moved is not deleted: the delete would break the move", async () => {
    const answer = deferred<Task>();
    const deleted: string[] = [];
    const scope = await withList([[moveTaskFx, () => answer.promise], [deleteTaskFx, async (t: Task) => void deleted.push(t.id)]]);
    const all = [
      allSettled(taskMoved, { scope, params: { key: "mine\u0000third", to: "in" } }),
      allSettled(taskDeleted, { scope, params: "mine\u0000third" }),
    ];
    expect(byId(scope, "third")).toBeDefined();
    answer.resolve(task("third", { parent: "second", position: "7" }));
    await Promise.all(all);
    expect(deleted).toEqual([]);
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

  it("of two moves asked while a change of the task is on its way, only the latest goes to Google", async () => {
    const saved = deferred<Task>();
    const asked: unknown[] = [];
    const scope = await withList([
      [patchTaskFx, () => saved.promise],
      [moveTaskFx, async (m: { task: Task; place: unknown }) => (asked.push(m.place), { ...m.task, parent: "second", position: "7" })],
    ]);
    const all = [
      allSettled(taskChanged, { scope, params: { key: "mine third", changes: { title: "Third!" } } }),
      allSettled(taskMoved, { scope, params: { key: "mine third", to: "out" } }),
      allSettled(taskMoved, { scope, params: { key: "mine third", to: "in" } }),
    ];
    saved.resolve(task("third", { title: "Third!", position: "3" }));
    await Promise.all(all);
    expect(asked).toEqual([{ parent: "second", previous: "child" }]);
  });

  it("a move Google refuses goes back and says why; one that is not possible is not sent", async () => {
    let sent = 0;
    const scope = await withList([[moveTaskFx, async () => (sent++, Promise.reject({ kind: "network", message: "Can't reach Google" }))]]);
    await allSettled(taskMoved, { scope, params: { key: "mine first", to: "in" } });
    expect(sent).toBe(0);
    await allSettled(taskMoved, { scope, params: { key: "mine child", to: "out" } });
    expect(byId(scope, "child")).toMatchObject({ parent: "second" });
    expect(scope.getState($loadError)).toContain("Can't reach Google");
  });
});

describe("telling the widget and the tray agenda", () => {
  const told = () => vi.mocked(broadcast).mock.calls.filter(([name, payload]) => name === "tasks-changed" && (payload as { from: string }).from === "main").length;

  it("each change Google took and each clearing, even a failed one, is told to the other windows; a refused change is not", async () => {
    const list = [task("a", { position: "1" }), task("b", { position: "2" }), task("done", { position: "3", completed: true })];
    let refuse = false;
    const scope = await started([
      [fetchTasksFx, async ({ id }: { id: number }) => ({ lists: [mine], tasks: list, failed: [], id })],
      [patchTaskFx, async ({ task: t, changes }: { task: Task; changes: object }) => (refuse ? Promise.reject({ kind: "network", message: "refused" }) : { ...t, ...changes })],
      [createTaskFx, async (c: { title: string }) => task("t9", { title: c.title })],
      [moveTaskFx, async (m: { task: Task }) => ({ ...m.task, parent: "a" })],
      [deleteTaskFx, async () => undefined],
      [clearCompletedFx, async () => Promise.reject({ kind: "network", message: "offline" })],
    ]);
    vi.mocked(broadcast).mockClear();
    const steps = [
      () => allSettled(taskChanged, { scope, params: { key: "mine a", changes: { title: "A!" } } }),
      () => allSettled(taskCreated, { scope, params: { listId: "mine", title: "New" } }),
      () => allSettled(taskMoved, { scope, params: { key: "mine b", to: "in" } }),
      () => allSettled(completedCleared, { scope, params: "mine" }),
      () => allSettled(taskDeleted, { scope, params: "mine a" }),
    ];
    for (const [i, step] of steps.entries()) {
      await step();
      expect(told()).toBe(i + 1);
    }
    refuse = true;
    await allSettled(taskToggled, { scope, params: "mine b" });
    expect(scope.getState($loadError)).toContain("refused");
    expect(told()).toBe(steps.length);
  });
});

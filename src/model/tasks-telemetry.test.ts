import { allSettled, fork, scopeBind, type Scope } from "effector";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { markOnline, savedAnswerShown } from "@/shared/api/cache";
import type { Task, TaskList } from "@/shared/api/tasks";

const track = vi.hoisted(() => vi.fn());
vi.mock("@/shared/telemetry", async (real) => ({ ...(await real<object>()), track }));
vi.mock("@/shared/api/bus", async (real) => ({ ...(await real<object>()), broadcast: vi.fn() }));

const { clearCompletedFx, createTaskFx, deleteTaskFx, moveTaskFx, patchTaskFx } = await import("./tasks-changes");
const { fetchTasksFx, syncTasksFx } = await import("./tasks-requests");
const { sidebarModeChanged, tasksPanelRequested } = await import("./sidebar");
const { connectionChanged } = await import("./connection");
await import("./tasks-telemetry");
await import("./tasks-reading");
await import("./tasks-shared");

const list: TaskList = { id: "mine", googleId: "mine", account: "me@gmail.com", title: "My Tasks" };
const task = (id: string, completed = false): Task => ({
  key: `mine\u0000${id}`,
  id,
  listId: "mine",
  account: "me@gmail.com",
  title: id,
  completed,
  position: id,
});

const refused = () => Promise.reject({ kind: "google", message: "quota" });
const answered = () =>
  fork({
    handlers: [
      [patchTaskFx, async ({ task: t }: { task: Task }) => t],
      [createTaskFx, async () => task("new")],
      [moveTaskFx, async ({ task: t }: { task: Task }) => t],
      [deleteTaskFx, async () => {}],
      [clearCompletedFx, async () => {}],
    ],
  });
const refusing = () =>
  fork({
    handlers: [
      [patchTaskFx, refused],
      [createTaskFx, refused],
      [moveTaskFx, refused],
      [deleteTaskFx, refused],
      [clearCompletedFx, () => Promise.reject({ kind: "google", message: "quota", deleted: 0 })],
    ],
  });

const patched = (changes: Partial<Task>) => ({ task: task("bank"), changes, version: 1, alone: true });

beforeEach(() => {
  track.mockReset();
  markOnline();
});

/** a saved answer stands in for Google's (a time), or Google answers again (null), as the calendar is told */
const connection = (at: number | null) => {
  if (at === null) markOnline();
  else savedAnswerShown("me@x", at, true);
  scopeBind(connectionChanged)(at);
};

describe("usage statistics: task actions", () => {
  it("counts a new task and a new subtask apart, without anything from the task", async () => {
    const scope = answered();
    await allSettled(createTaskFx, { scope, params: { list, title: "Buy milk", tempKey: "t1" } });
    await allSettled(createTaskFx, { scope, params: { list, title: "Milk", parent: "bank", tempKey: "t2" } });
    expect(track.mock.calls).toEqual([
      ["task_created", { kind: "task" }],
      ["task_created", { kind: "subtask" }],
    ]);
  });

  it("counts a tick as completed and an edit as changed, and both when one save does both", async () => {
    const scope = answered();
    await allSettled(patchTaskFx, { scope, params: patched({ completed: true }) });
    await allSettled(patchTaskFx, { scope, params: patched({ title: "Pay the bank", due: "2026-12-16" }) });
    await allSettled(patchTaskFx, { scope, params: patched({ completed: true, notes: "online" }) });
    expect(track.mock.calls).toEqual([
      ["task_completed", {}],
      ["task_changed", {}],
      ["task_completed", {}],
      ["task_changed", {}],
    ]);
  });

  it("does not count unticking", async () => {
    await allSettled(patchTaskFx, { scope: answered(), params: patched({ completed: false }) });
    expect(track).not.toHaveBeenCalled();
  });

  it("counts a move under another task, a deletion and clearing the completed ones as changed", async () => {
    const scope = answered();
    await allSettled(moveTaskFx, { scope, params: { task: task("bank"), place: { parent: "rent" } } });
    await allSettled(deleteTaskFx, { scope, params: task("bank") });
    await allSettled(clearCompletedFx, { scope, params: [task("rent", true), task("tap", true)] });
    expect(track.mock.calls).toEqual([
      ["task_changed", {}],
      ["task_changed", {}],
      ["task_changed", {}],
    ]);
  });

  it("counts clearing the completed ones as changed when Google deleted some of them before refusing the rest", async () => {
    const scope = fork({ handlers: [[clearCompletedFx, () => Promise.reject({ kind: "google", message: "500", deleted: 1 })]] });
    await allSettled(clearCompletedFx, { scope, params: [task("rent", true), task("tap", true)] });
    expect(track.mock.calls).toEqual([["task_changed", {}]]);
  });

  it("does not count what Google refused", async () => {
    const scope = refusing();
    await allSettled(createTaskFx, { scope, params: { list, title: "Buy milk", tempKey: "t1" } });
    await allSettled(patchTaskFx, { scope, params: patched({ completed: true, title: "x" }) });
    await allSettled(moveTaskFx, { scope, params: { task: task("bank"), place: { parent: "rent" } } });
    await allSettled(deleteTaskFx, { scope, params: task("bank") });
    await allSettled(clearCompletedFx, { scope, params: [task("rent", true)] });
    expect(track).not.toHaveBeenCalled();
  });
});

describe("usage statistics: the tasks panel", () => {
  it("counts switching the side panel to the tasks, not staying on them or going back to the calendars", async () => {
    const scope = fork();
    await allSettled(sidebarModeChanged, { scope, params: "tasks" });
    await allSettled(tasksPanelRequested, { scope });
    await allSettled(sidebarModeChanged, { scope, params: "calendars" });
    await allSettled(tasksPanelRequested, { scope });
    expect(track.mock.calls).toEqual([["tasks_panel_opened", {}], ["tasks_panel_opened", {}]]);
  });
});

describe("usage statistics: the tasks of the day", () => {
  const loaded = (tasks: Task[]) => fork({ handlers: [[fetchTasksFx, async ({ id }: { id: number }) => ({ lists: [list], tasks, failed: [], id })]] });
  const read = async (tasks: Task[], mode: "tasks" | "calendars" = "calendars") => {
    const scope = loaded(tasks);
    await allSettled(sidebarModeChanged, { scope, params: mode });
    track.mockReset();
    await allSettled(fetchTasksFx, { scope, params: { accounts: ["me@gmail.com"], id: 1 } });
    return track.mock.calls;
  };
  const open = (count: number) => Array.from({ length: count }, (_, i) => task(`t${i}`));

  it("tells after a read only roughly how many tasks are open in every list and what the panel shows", async () => {
    expect(await read([task("done", true)])).toEqual([["tasks_state", { open: "none", panel: "calendars" }]]);
    expect(await read([...open(1), task("done", true)], "tasks")).toEqual([["tasks_state", { open: "1-9", panel: "tasks" }]]);
    expect(await read(open(9))).toEqual([["tasks_state", { open: "1-9", panel: "calendars" }]]);
    expect(await read(open(10))).toEqual([["tasks_state", { open: "10+", panel: "calendars" }]]);
  });

  it("tells nothing when an account's tasks failed to load: its open tasks are not known", async () => {
    const scope = fork({ handlers: [[fetchTasksFx, async ({ id }: { id: number }) => ({ lists: [list], tasks: [], failed: ["work@company.com"], id })]] });
    await allSettled(fetchTasksFx, { scope, params: { accounts: ["me@gmail.com", "work@company.com"], id: 1 } });
    expect(track).not.toHaveBeenCalled();
  });

  it("tells nothing from an older read that finished after a newer one", async () => {
    let finishOlder!: () => void;
    const older = new Promise<void>((done) => (finishOlder = done));
    const scope = fork({
      handlers: [
        [
          fetchTasksFx,
          async ({ id }: { id: number }) => {
            if (id === 1) await older;
            return { lists: [list], tasks: id === 1 ? [] : open(10), failed: [], id };
          },
        ],
      ],
    });
    const read = scopeBind(fetchTasksFx, { scope });
    const first = read({ accounts: ["me@gmail.com"], id: 1 });
    await read({ accounts: ["me@gmail.com"], id: 2 });
    finishOlder();
    await first;
    await allSettled(scope);
    expect(track.mock.calls).toEqual([["tasks_state", { open: "10+", panel: "calendars" }]]);
  });

  describe("from saved answers", () => {
    const SAVED_AT = Date.parse("2026-12-14T09:00:00Z");
    const reading = (steps: (number | null)[]) =>
      fork({
        handlers: [
          [
            fetchTasksFx,
            async ({ id }: { id: number }) => {
              steps.forEach(connection);
              return { lists: [list], tasks: open(3), failed: [], id };
            },
          ],
        ],
      });
    const readIn = async (scope: Scope) => {
      await allSettled(fetchTasksFx, { scope, params: { accounts: ["me@gmail.com"], id: 1 } });
      return track.mock.calls;
    };

    it("tells nothing when a part of the read came from a saved answer, even if Google answered the rest", async () => {
      expect(await readIn(reading([SAVED_AT]))).toEqual([]);
      expect(await readIn(reading([SAVED_AT, null]))).toEqual([]);
    });

    it("tells nothing when the app was on saved answers before the read and still is", async () => {
      const scope = reading([]);
      await allSettled(connectionChanged, { scope, params: SAVED_AT });
      expect(await readIn(scope)).toEqual([]);
    });

    it("tells the read that brought the app back to Google's answers", async () => {
      const scope = reading([null]);
      await allSettled(connectionChanged, { scope, params: SAVED_AT });
      expect(await readIn(scope)).toEqual([["tasks_state", { open: "1-9", panel: "calendars" }]]);
    });

    it("tells nothing when a saved answer stood in while the app already said it was offline, even if Google answered the rest", async () => {
      const scope = fork({
        handlers: [
          [
            fetchTasksFx,
            async ({ id }: { id: number }) => {
              savedAnswerShown("me@x", SAVED_AT, true);
              connection(null);
              return { lists: [list], tasks: open(3), failed: [], id };
            },
          ],
        ],
      });
      await allSettled(connectionChanged, { scope, params: SAVED_AT });
      expect(await readIn(scope)).toEqual([]);
    });
  });

  it("tells nothing when the read failed", async () => {
    const scope = fork({ handlers: [[fetchTasksFx, refused]] });
    await allSettled(fetchTasksFx, { scope, params: { accounts: ["me@gmail.com"], id: 1 } });
    expect(track).not.toHaveBeenCalled();
  });

  describe("after a reading of the changes, as an app left open for days reads only those", () => {
    const SAVED_AT = Date.parse("2026-12-14T09:00:00Z");
    const changes = (tasks: Task[], steps: { whole?: (number | null)[]; changes?: (number | null)[] } = {}) =>
      fork({
        handlers: [
          [
            fetchTasksFx,
            async ({ id }: { id: number }) => {
              (steps.whole ?? []).forEach(connection);
              return { lists: [list], tasks: open(3), failed: [], id };
            },
          ],
          [
            syncTasksFx,
            async ({ id }: { id: number }) => {
              (steps.changes ?? []).forEach(connection);
              return { synced: [{ account: "me@gmail.com", lists: [list], tasks, gone: [], whole: false }], id };
            },
          ],
        ],
      });
    const readChanges = async (scope: Scope, accounts = ["me@gmail.com"]) => {
      await allSettled(fetchTasksFx, { scope, params: { accounts, id: 1 } });
      track.mockReset();
      await allSettled(syncTasksFx, { scope, params: { accounts, known: {}, kind: "changes", id: 2 } });
      return track.mock.calls;
    };

    it("tells the tasks on screen with the changes merged", async () => {
      expect(await readChanges(changes(open(10)))).toEqual([["tasks_state", { open: "10+", panel: "calendars" }]]);
    });

    it("tells nothing when an account did not answer", async () => {
      expect(await readChanges(changes([]), ["me@gmail.com", "work@company.com"])).toEqual([]);
    });

    it("tells nothing when a part of it came from a saved answer", async () => {
      expect(await readChanges(changes([], { changes: [SAVED_AT, null] }))).toEqual([]);
    });

    it("tells it when Google answered it all, though the read before came from saved answers", async () => {
      expect(await readChanges(changes([], { whole: [SAVED_AT, null] }))).toEqual([["tasks_state", { open: "1-9", panel: "calendars" }]]);
    });
  });
});

import { describe, expect, it } from "vitest";
import type { Task } from "@/shared/api/tasks";
import { isOverdue, lastOpenSubtask, mergeTasks, nesting, orderTasks, tasksForDay } from "./tasks";

const task = (id: string, over: Partial<Task> = {}): Task => ({
  key: `l\u0000${id}`,
  id,
  listId: "l",
  account: "me@gmail.com",
  title: id,
  completed: false,
  position: "5",
  ...over,
});

describe("order in a list", () => {
  it("follows Google's positions, subtasks right under their task", () => {
    const tasks = [
      task("cake", { parent: "party", position: "2" }),
      task("bank", { position: "3" }),
      task("party", { position: "1" }),
      task("invites", { parent: "party", position: "1" }),
    ];
    expect(orderTasks(tasks).map((r) => `${"  ".repeat(r.depth)}${r.task.id}`)).toEqual([
      "party",
      "  invites",
      "  cake",
      "bank",
    ]);
  });

  it("a subtask whose task is not in the list stands on its own", () => {
    // the parent was completed: it lives in another part of the panel
    const rows = orderTasks([task("cake", { parent: "party", position: "2" }), task("bank", { position: "1" })]);
    expect(rows).toEqual([
      { task: expect.objectContaining({ id: "bank" }), depth: 0 },
      { task: expect.objectContaining({ id: "cake" }), depth: 0 },
    ]);
  });
});

describe("a task on its day", () => {
  const tasks = [task("a", { due: "2026-11-11" }), task("b", { due: "2026-11-12" }), task("c")];

  it("stands on the day of its date", () => {
    expect(tasksForDay(tasks, new Date(2026, 10, 11, 15, 30)).map((t) => t.id)).toEqual(["a"]);
    expect(tasksForDay(tasks, new Date(2026, 10, 13))).toEqual([]);
  });

  it("is overdue from the next day, unless it is done or has no day", () => {
    const now = new Date(2026, 10, 12, 0, 5);
    expect(isOverdue(task("a", { due: "2026-11-11" }), now)).toBe(true);
    expect(isOverdue(task("b", { due: "2026-11-12" }), now)).toBe(false);
    expect(isOverdue(task("a", { due: "2026-11-11", completed: true }), now)).toBe(false);
    expect(isOverdue(task("c"), now)).toBe(false);
    // a month boundary compares as dates, not as text of a different length
    expect(isOverdue(task("d", { due: "2026-10-31" }), new Date(2026, 10, 1))).toBe(true);
  });
});

describe("where a task can move", () => {
  const first = task("first", { position: "1" });
  const second = task("second", { position: "2" });
  const child = task("child", { position: "1", parent: "second" });
  const done = task("done", { position: "3", completed: true });
  const third = task("third", { position: "4" });
  const tasks = [first, second, child, done, third];

  it("a task goes under the open task above it, unless it has subtasks or is the first", () => {
    expect(nesting(tasks, third).into).toBe(second);
    expect(nesting(tasks, second).into).toBeUndefined();
    expect(nesting(tasks, first).into).toBeUndefined();
  });

  it("a subtask goes out after its task and gets no subtasks of its own; a task can get them", () => {
    expect(nesting(tasks, child)).toEqual({ outOf: second, canHaveSubtasks: false });
    expect(nesting(tasks, first).canHaveSubtasks).toBe(true);
    expect(nesting(tasks, first).outOf).toBeUndefined();
  });

  it("a task with completed subtasks only does not go under another one either", () => {
    const withDone = [first, second, task("old", { parent: "second", completed: true })];
    expect(nesting(withDone, second).into).toBeUndefined();
  });

  it("a task Google has not saved yet takes no part: it is no parent and gets no subtasks", () => {
    const fresh = task("tmp-1", { position: "" });
    expect(nesting([fresh, first, second], first).into).toBeUndefined();
    expect(nesting([fresh, first, second], second).into).toBe(first);
    expect(nesting([fresh, first, second], fresh)).toEqual({ canHaveSubtasks: false });
  });

  it("a subtask Google has not saved yet counts: its task stays on top, and no task goes after it", () => {
    const making = task("tmp-2", { position: "", parent: "first" });
    expect(nesting([first, making, second], second).into).toBe(first);
    expect(nesting([first, second, task("tmp-4", { position: "", parent: "second" })], second).into).toBeUndefined();
    expect(nesting([first, second, making, task("b", { position: "3" })], task("b", { position: "3" })).into).toBe(second);
    expect(lastOpenSubtask([first, making], first)).toBeUndefined();
    expect(lastOpenSubtask([second, child, task("tmp-3", { position: "", parent: "second" })], second)).toBe(child);
  });

  it("a task being moved is no parent and gets nothing until Google answers", () => {
    expect(nesting(tasks, third, [second.key]).into).toBeUndefined();
    expect(nesting(tasks, third, [first.key]).into).toBe(second);
    expect(nesting(tasks, third, [third.key])).toEqual({ canHaveSubtasks: false });
    expect(nesting(tasks, child, [child.key])).toEqual({ canHaveSubtasks: false });
  });

  it("a subtask being moved is not the last one: no task goes after it until Google answers", () => {
    const later = task("later", { position: "2", parent: "second" });
    expect(lastOpenSubtask([second, child, later], second, [later.key])).toBe(child);
    expect(lastOpenSubtask([second, later], second, [later.key])).toBeUndefined();
  });
});

describe("changes read from Google", () => {
  const bank = task("bank");
  const rent = task("rent");
  const tap = task("tap");

  it("replace the tasks they changed in their place, add new ones after the rest and take the gone ones away", () => {
    const paid = { ...rent, completed: true, title: "Pay rent" };
    const fresh = task("fresh");
    expect(mergeTasks([bank, rent, tap], [paid, fresh], [tap.key])).toEqual([bank, paid, fresh]);
  });

  it("a task gone that was never shown changes nothing, a changed one read twice is there once", () => {
    const renamed = { ...bank, title: "Call the bank" };
    expect(mergeTasks([bank, rent], [renamed, renamed], [task("unknown").key])).toEqual([renamed, rent]);
  });

  it("a task moved to another list in Google's apps leaves its old list, as Google reports no deletion there", () => {
    const moved = { ...rent, key: "home\u0000rent", listId: "home" };
    const sameIdElsewhere = { ...rent, account: "work@gmail.com", key: "w\u0000rent" };
    expect(mergeTasks([bank, rent, sameIdElsewhere], [moved], [])).toEqual([bank, sameIdElsewhere, moved]);
  });
});

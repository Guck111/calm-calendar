import { describe, expect, it } from "vitest";
import type { Task } from "../shared/api/tasks";
import { dueTasks } from "./tasks";

const task = (title: string, over: Partial<Task> = {}): Task => ({
  key: `l ${title}`,
  id: title,
  listId: "l",
  account: "me@x",
  title,
  completed: false,
  position: "1",
  ...over,
});

describe("tasks due by a day", () => {
  it("open tasks due on the day or before, the oldest first, then in Google's order", () => {
    const tasks = [
      task("Today B", { due: "2026-11-11", position: "2" }),
      task("Today A", { due: "2026-11-11", position: "1" }),
      task("Overdue", { due: "2026-11-02" }),
      task("Tomorrow", { due: "2026-11-12" }),
      task("No date"),
      task("Done", { due: "2026-11-10", completed: true }),
    ];
    expect(dueTasks(tasks, {}, "2026-11-11").map((x) => x.title)).toEqual(["Overdue", "Today A", "Today B"]);
    expect(dueTasks(tasks, {}, "2026-11-12").map((x) => x.title)).toContain("Tomorrow");
  });

  it("tasks of one day keep together by list, a subtask right under its parent", () => {
    const day = { due: "2026-11-11" };
    const tasks = [
      task("Work B", { ...day, listId: "w", position: "2" }),
      task("Home sub", { ...day, parent: "Home A", position: "1" }),
      task("Home B", { ...day, position: "3" }),
      task("Work A", { ...day, listId: "w", position: "1" }),
      task("Home A", { ...day, position: "2" }),
    ];
    expect(dueTasks(tasks, {}, "2026-11-11").map((x) => x.title)).toEqual(["Home A", "Home sub", "Home B", "Work A", "Work B"]);
  });

  it("a list switched off in the calendar is left out", () => {
    const tasks = [task("Home", { due: "2026-11-11" }), task("Work", { due: "2026-11-11", listId: "w" })];
    expect(dueTasks(tasks, { w: false, l: true }, "2026-11-11").map((x) => x.title)).toEqual(["Home"]);
  });
});

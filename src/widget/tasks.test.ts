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

  it("a list switched off in the calendar is left out", () => {
    const tasks = [task("Home", { due: "2026-11-11" }), task("Work", { due: "2026-11-11", listId: "w" })];
    expect(dueTasks(tasks, { w: false, l: true }, "2026-11-11").map((x) => x.title)).toEqual(["Home"]);
  });
});

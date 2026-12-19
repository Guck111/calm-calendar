// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { TASK_VISIBILITY_KEY } from "../shared/api/tasks";

it("hides sample tasks for this run only and keeps real list preferences", async () => {
  const real = { ["me@example.com\u0000home"]: false };
  const id = "demo\u0000sample";
  localStorage.setItem(TASK_VISIBILITY_KEY, JSON.stringify(real));
  try {
    const { taskListToggled, $taskListVisibility } = await import("./tasks");
    taskListToggled(id);
    expect($taskListVisibility.getState()[id]).toBe(false);
    expect(JSON.parse(localStorage.getItem(TASK_VISIBILITY_KEY)!)).toEqual(real);
    vi.resetModules();
    expect((await import("./tasks")).$taskListVisibility.getState()).toEqual(real);
  } finally {
    localStorage.clear();
  }
});

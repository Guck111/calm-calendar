import { createEffect, sample } from "effector";
import type { ClearRefused, Task } from "../shared/api/tasks";
import { track } from "../shared/telemetry";
import { $sidebarMode, type SidebarMode } from "./sidebar";
import { clearCompletedFx, createTaskFx, deleteTaskFx, fetchTasksFx, moveTaskFx, patchTaskFx } from "./tasks";

createTaskFx.done.watch(({ params }) => track("task_created", { kind: params.parent ? "subtask" : "task" }));

patchTaskFx.done.watch(({ params }) => {
  const { completed, ...edited } = params.changes;
  if (completed) track("task_completed", {});
  if (Object.keys(edited).length) track("task_changed", {});
});

for (const fx of [moveTaskFx, deleteTaskFx, clearCompletedFx]) fx.done.watch(() => track("task_changed", {}));
clearCompletedFx.failData
  .filter({ fn: (error) => ((error as Partial<ClearRefused>).deleted ?? 0) > 0 })
  .watch(() => track("task_changed", {}));

$sidebarMode.updates.filter({ fn: (mode) => mode === "tasks" }).watch(() => track("tasks_panel_opened", {}));

const roughly = (count: number) => (count === 0 ? "none" : count < 10 ? "1-9" : "10+");

const tellTasksFx = createEffect(({ tasks, panel }: { tasks: Task[]; panel: SidebarMode }) =>
  track("tasks_state", { open: roughly(tasks.filter((task) => !task.completed).length), panel }),
);

sample({
  clock: fetchTasksFx.doneData,
  source: $sidebarMode,
  filter: (_, { failed }) => failed.length === 0,
  fn: (panel, { tasks }) => ({ tasks, panel }),
  target: tellTasksFx,
});

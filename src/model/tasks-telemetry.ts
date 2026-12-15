import { createEffect, createStore, sample } from "effector";
import type { ClearRefused, Task } from "../shared/api/tasks";
import { track } from "../shared/telemetry";
import { $offlineSince, connectionChanged } from "./connection";
import { $sidebarMode, type SidebarMode } from "./sidebar";
import {
  clearCompletedFx,
  createTaskFx,
  deleteTaskFx,
  fetchTasksFx,
  moveTaskFx,
  patchTaskFx,
  syncTasksFx,
  tasksLoaded,
  tasksMerged,
} from "./tasks";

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

/** a saved answer stood in for Google's during the latest read: the network failed and the tasks may be old */
const $savedAnswerRead = createStore(false)
  .on(connectionChanged, (seen, offlineSince) => seen || offlineSince !== null)
  .reset([fetchTasksFx, syncTasksFx]);

sample({
  clock: [tasksLoaded, tasksMerged],
  source: { panel: $sidebarMode, saved: $savedAnswerRead, offlineSince: $offlineSince },
  filter: ({ saved, offlineSince }, { failed }) => failed.length === 0 && !saved && offlineSince === null,
  fn: ({ panel }, { tasks }) => ({ tasks, panel }),
  target: tellTasksFx,
});

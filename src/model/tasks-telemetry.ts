import { createEffect, createStore, sample } from "effector";
import { savedAnswersShown } from "@/shared/api/cache";
import type { ClearRefused, Task } from "@/shared/api/tasks";
import { track } from "@/shared/telemetry";
import { $offlineSince } from "./connection";
import { $sidebarMode, type SidebarMode } from "./sidebar";
import { clearCompletedFx, createTaskFx, deleteTaskFx, moveTaskFx, patchTaskFx } from "./tasks-changes";
import { fetchTasksFx, syncTasksFx } from "./tasks-requests";
import { tasksLoaded, tasksMerged } from "./tasks";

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

/** saved answers shown when the latest read started: one more since, and a saved answer stood in for Google's in it */
const $savedShownBefore = createStore(0).on([fetchTasksFx, syncTasksFx], () => savedAnswersShown());

sample({
  clock: [tasksLoaded, tasksMerged],
  source: { panel: $sidebarMode, savedBefore: $savedShownBefore, offlineSince: $offlineSince },
  filter: ({ savedBefore, offlineSince }, { failed }) => failed.length === 0 && savedAnswersShown() === savedBefore && offlineSince === null,
  fn: ({ panel }, { tasks }) => ({ tasks, panel }),
  target: tellTasksFx,
});

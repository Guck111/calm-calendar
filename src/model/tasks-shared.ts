// The tasks the main window gives to the widget and the tray agenda.
import { combine, createEffect, createEvent, createStore, sample } from "effector";
import { broadcast } from "@/shared/api/bus";
import type { SharedTasks, Task } from "@/shared/api/tasks";
import { isTemp } from "@/shared/lib/tasks";
import { $taskListVisibility, $taskLists, $tasks, tasksEmptied, tasksFailed, tasksLoaded, tasksMerged } from "./tasks";

/** the widget or the tray agenda asks for the tasks it shows */
export const tasksShareAsked = createEvent();

/** open tasks with a day, from the lists shown in the calendar, list by list */
const $sharedTasks = combine($taskLists, $tasks, $taskListVisibility, (lists, tasks, visibility) => {
  const order = lists.map((x) => x.id);
  return tasks
    .filter((x) => !x.completed && x.due !== undefined && !isTemp(x) && visibility[x.listId] !== false)
    .sort((a, b) => order.indexOf(a.listId) - order.indexOf(b.listId));
});
/** before the first reading the widget waits rather than shows no tasks; a failed one ends the wait too */
const $sharing = createStore(false).on([tasksLoaded, tasksMerged], () => true).reset(tasksEmptied);
const firstReadFailed = sample({ clock: tasksFailed, source: $sharing, filter: (sharing) => !sharing });
$sharing.on(firstReadFailed, () => true);

export const shareTasksFx = createEffect((tasks: Task[]) => broadcast("tasks-shared", { tasks } satisfies SharedTasks));
sample({
  clock: [$sharedTasks.updates, tasksShareAsked, firstReadFailed],
  source: { sharing: $sharing, tasks: $sharedTasks },
  filter: ({ sharing }) => sharing,
  fn: ({ tasks }) => tasks,
  target: shareTasksFx,
});

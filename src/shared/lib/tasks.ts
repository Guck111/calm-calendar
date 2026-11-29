// Tasks on screen: their order in a list and their day in the calendar.
import type { Task } from "../api/tasks";
import { toDateKey } from "./date";

export type TaskRow = { task: Task; depth: 0 | 1 };

const byPosition = (a: Task, b: Task): number => (a.position < b.position ? -1 : a.position > b.position ? 1 : 0);

/** Google's order: tasks by position, each followed by its subtasks. A subtask whose task is not among
 *  the given ones (it is completed, or the other way round) stands on its own */
export const orderTasks = (tasks: Task[]): TaskRow[] => {
  const ids = new Set(tasks.map((t) => t.id));
  const isChild = (t: Task) => t.parent !== undefined && ids.has(t.parent);
  return tasks
    .filter((t) => !isChild(t))
    .sort(byPosition)
    .flatMap((t): TaskRow[] => [
      { task: t, depth: 0 },
      ...tasks
        .filter((c) => c.parent === t.id)
        .sort(byPosition)
        .map((c): TaskRow => ({ task: c, depth: 1 })),
    ]);
};

export const tasksForDay = (tasks: Task[], day: Date): Task[] => {
  const key = toDateKey(day);
  return tasks.filter((t) => t.due === key);
};

/** the day has passed and the task is still open */
export const isOverdue = (task: Task, now: Date): boolean =>
  !task.completed && task.due !== undefined && task.due < toDateKey(now);

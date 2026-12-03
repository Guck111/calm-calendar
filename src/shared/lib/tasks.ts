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

/** shown at once, but Google has not saved it yet: it has no id of its own */
export const isTemp = (task: Task) => task.id.startsWith("tmp-");

/** the open subtask shown last under the task: a task moved under it goes after this one. One Google has not
 *  saved yet has no id to name */
export const lastOpenSubtask = (tasks: Task[], parent: Task): Task | undefined =>
  tasks
    .filter((x) => x.listId === parent.listId && x.parent === parent.id && !x.completed && !isTemp(x))
    .sort(byPosition)
    .at(-1);

/** into: the task this one can go under; outOf: the task it is a subtask of. Google keeps one level:
 *  a subtask has no subtasks, and a task that has them stays on the top level */
export type Nesting = { into?: Task; outOf?: Task; canHaveSubtasks: boolean };

/** moving: keys of tasks whose move Google has not answered yet; until then their place is not known */
export const nesting = (tasks: Task[], task: Task, moving: string[] = []): Nesting => {
  if (isTemp(task) || moving.includes(task.key)) return { canHaveSubtasks: false };
  const sameList = tasks.filter((x) => x.listId === task.listId);
  const inList = sameList.filter((x) => !isTemp(x));
  if (task.parent !== undefined) return { outOf: inList.find((x) => x.id === task.parent), canHaveSubtasks: false };
  const above = inList
    .filter((x) => !x.completed && x.parent === undefined && byPosition(x, task) < 0)
    .sort(byPosition)
    .at(-1);
  // a subtask being created counts too: its task stays on the top level
  const hasSubtasks = sameList.some((x) => x.parent === task.id);
  return { ...(above && !hasSubtasks && !moving.includes(above.key) ? { into: above } : {}), canHaveSubtasks: true };
};

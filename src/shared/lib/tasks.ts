// Tasks on screen: their order in a list and their day in the calendar.
import type { Task } from "@/shared/api/tasks";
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
 *  saved yet has no id to go after, and one still being moved (its key) may not be there at Google yet */
export const lastOpenSubtask = (tasks: Task[], parent: Task, moving: string[] = []): Task | undefined =>
  tasks
    .filter((x) => x.listId === parent.listId && x.parent === parent.id && !x.completed && !isTemp(x) && !moving.includes(x.key))
    .sort(byPosition)
    .at(-1);

/** into: the task this one can go under; outOf: the task it is a subtask of. Google keeps one level:
 *  a subtask has no subtasks, and a task that has them, saved or not yet, stays on the top level.
 *  Tasks being moved (their keys) take no part until Google answers: their level may still change */
export type Nesting = { into?: Task; outOf?: Task; canHaveSubtasks: boolean };

export const nesting = (tasks: Task[], task: Task, moving: string[] = []): Nesting => {
  if (isTemp(task) || moving.includes(task.key)) return { canHaveSubtasks: false };
  const inList = tasks.filter((x) => x.listId === task.listId);
  const saved = inList.filter((x) => !isTemp(x));
  if (task.parent !== undefined) return { outOf: saved.find((x) => x.id === task.parent), canHaveSubtasks: false };
  const above = saved
    .filter((x) => !x.completed && x.parent === undefined && byPosition(x, task) < 0)
    .sort(byPosition)
    .at(-1);
  const hasSubtasks = inList.some((x) => x.parent === task.id);
  return { ...(above && !hasSubtasks && !moving.includes(above.key) ? { into: above } : {}), canHaveSubtasks: true };
};

/** The tasks with Google's changes: a changed task stays in its place, a new one goes after the rest */
export const mergeTasks = (tasks: Task[], changed: Task[], gone: string[]): Task[] => {
  const latest = new Map(changed.map((x) => [x.key, x]));
  const placeOf = (x: Task) => `${x.account}\u0000${x.id}`;
  const keyNow = new Map(changed.map((x) => [placeOf(x), x.key]));
  const movedAway = (x: Task) => (keyNow.get(placeOf(x)) ?? x.key) !== x.key;
  const dropped = new Set(gone);
  const kept = tasks.filter((x) => !dropped.has(x.key) && !movedAway(x)).map((x) => latest.get(x.key) ?? x);
  const known = new Set(tasks.map((x) => x.key));
  return [...kept, ...[...latest.values()].filter((x) => !known.has(x.key) && !dropped.has(x.key))];
};

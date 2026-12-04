// Tasks for the widget and the tray agenda: open ones that are due, from the lists shown in the calendar.
import type { Task } from "../shared/api/tasks";

/** after any position Google gives */
const LAST = "\uffff";

/** The oldest day first; within a day Google's order: list by list as Google gives them, each task followed by its
 *  subtasks. A position means something only among the tasks of one list and one parent, so a subtask goes by its
 *  task's position, and one whose task is not due goes after the tasks of its list, with the other subtasks of that task */
export const dueTasks = (tasks: Task[], visibility: Record<string, boolean>, lastDay: string): Task[] => {
  const key = (listId: string, id: string) => `${listId}\u0000${id}`;
  const positions = new Map(tasks.map((x) => [key(x.listId, x.id), x.position]));
  const lists = [...new Set(tasks.map((x) => x.listId))];
  const top = (x: Task) => (x.parent ? (positions.get(key(x.listId, x.parent)) ?? `${LAST}${x.parent}`) : x.position);
  return tasks
    .filter((x) => !x.completed && x.due !== undefined && x.due <= lastDay && visibility[x.listId] !== false)
    .sort(
      (a, b) =>
        a.due!.localeCompare(b.due!) ||
        lists.indexOf(a.listId) - lists.indexOf(b.listId) ||
        top(a).localeCompare(top(b)) ||
        Number(a.parent !== undefined) - Number(b.parent !== undefined) ||
        a.position.localeCompare(b.position),
    );
};

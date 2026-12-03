// Tasks for the widget and the tray agenda: open ones that are due, from the lists shown in the calendar.
import type { Task } from "../shared/api/tasks";

/** after any position Google gives */
const LAST = "￿";

export const dueTasks = (tasks: Task[], visibility: Record<string, boolean>, lastDay: string): Task[] => {
  const positions = new Map(tasks.map((x) => [`${x.listId}\u0000${x.id}`, x.position]));
  const listOrder = new Map<string, number>();
  for (const x of tasks) if (!listOrder.has(x.listId)) listOrder.set(x.listId, listOrder.size);
  // Google's position means something only among the tasks of one list and one parent: a subtask goes by its parent,
  // and one whose parent is not due goes after the list's tasks, with the other subtasks of that parent
  const top = (x: Task) => (x.parent ? (positions.get(`${x.listId}\u0000${x.parent}`) ?? `${LAST}${x.parent}`) : x.position);
  return tasks
    .filter((x) => !x.completed && x.due !== undefined && x.due <= lastDay && visibility[x.listId] !== false)
    .sort(
      (a, b) =>
        a.due!.localeCompare(b.due!) ||
        listOrder.get(a.listId)! - listOrder.get(b.listId)! ||
        top(a).localeCompare(top(b)) ||
        Number(Boolean(a.parent)) - Number(Boolean(b.parent)) ||
        a.position.localeCompare(b.position),
    );
};

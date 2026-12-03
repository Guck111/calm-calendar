// Tasks for the widget and the tray agenda: open ones that are due, from the lists shown in the calendar.
import type { Task } from "../shared/api/tasks";

export const dueTasks = (tasks: Task[], visibility: Record<string, boolean>, lastDay: string): Task[] => {
  const positions = new Map(tasks.map((x) => [`${x.listId}\u0000${x.id}`, x.position]));
  // Google's position means something only among the tasks of one list and one parent: a subtask goes by its parent
  const top = (x: Task) => (x.parent && positions.get(`${x.listId}\u0000${x.parent}`)) || x.position;
  return tasks
    .filter((x) => !x.completed && x.due !== undefined && x.due <= lastDay && visibility[x.listId] !== false)
    .sort(
      (a, b) =>
        a.due!.localeCompare(b.due!) ||
        a.listId.localeCompare(b.listId) ||
        top(a).localeCompare(top(b)) ||
        Number(Boolean(a.parent)) - Number(Boolean(b.parent)) ||
        a.position.localeCompare(b.position),
    );
};

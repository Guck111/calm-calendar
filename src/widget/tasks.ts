// Tasks for the widget and the tray agenda: open ones that are due, from the lists shown in the calendar.
import type { Task } from "../shared/api/tasks";

export const dueTasks = (tasks: Task[], visibility: Record<string, boolean>, lastDay: string): Task[] =>
  tasks
    .filter((x) => !x.completed && x.due !== undefined && x.due <= lastDay && visibility[x.listId] !== false)
    .sort((a, b) => a.due!.localeCompare(b.due!) || a.position.localeCompare(b.position));

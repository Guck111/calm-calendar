import { useUnit } from "effector-react";
import { broadcast, openMain } from "../shared/api/bus";
import type { Task } from "../shared/api/tasks";
import { t } from "../shared/i18n";
import { titleOf } from "../shared/lib/title";
import { formatShortDate, fromDateKey } from "../shared/lib/date";
import { isOverdue } from "../shared/lib/tasks";
import { TaskCheck } from "../ui/TaskCheck";
import { $taskError, taskCompleted } from "./model";
import "./tasks-telemetry";
import s from "./DueTasks.module.css";

/** the calendar with its task panel; with a key, that task open for editing */
export const openTasks = (key?: string): void => {
  openMain();
  broadcast("open-tasks", key ? { key } : {});
};

type Props = {
  tasks: Task[];
  today: Date;
  /** the rest are counted in "N more", which opens the task panel */
  max?: number;
  /** after a task or the panel was opened: the tray agenda hides */
  onOpen?: () => void;
};

/** why the last tick did not reach Google, once under all the tasks */
export const TaskError = () => {
  const error = useUnit($taskError);
  return error ? (
    <p role="alert" className={s.error}>
      {t.tasks.saveFailed(error)}
    </p>
  ) : null;
};

/** Tasks in the widget and the tray agenda: the tick completes one, the title opens it in the calendar */
export const DueTasks = ({ tasks, today, max = tasks.length, onOpen }: Props) => {
  const complete = useUnit(taskCompleted);
  if (!tasks.length) return null;
  const open = (key?: string) => {
    openTasks(key);
    onOpen?.();
  };
  const more = tasks.length - max;
  return (
    <ul className={s.list} aria-label={t.tasks.title}>
      {tasks.slice(0, max).map((task) => (
        <li key={task.key} className={s.row}>
          <TaskCheck task={task} onToggle={() => complete(task.key)} />
          {isOverdue(task, today) && <span className={s.late}>{formatShortDate(fromDateKey(task.due!), today)}</span>}
          <button type="button" className={s.title} onClick={() => open(task.key)}>
            {titleOf(task)}
          </button>
        </li>
      ))}
      {more > 0 && (
        <li className={s.row}>
          <button type="button" className={s.more} onClick={() => open()}>
            {t.month.more(more)}
          </button>
        </li>
      )}
    </ul>
  );
};

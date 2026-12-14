import type { Task } from "../shared/api/tasks";
import { t } from "../shared/i18n";
import { titleOf } from "../shared/lib/title";
import { cx } from "./Button";
import { Check } from "./icons";
import s from "./TaskCheck.module.css";

/** the round tick of a task: in the side panel, on its day in the calendar, in the widget and the tray agenda */
export const TaskCheck = ({ task, onToggle, disabled }: { task: Task; onToggle: () => void; disabled?: boolean }) => (
  <button
    type="button"
    role="checkbox"
    aria-checked={task.completed}
    aria-label={(task.completed ? t.tasks.undone : t.tasks.done)(titleOf(task))}
    className={cx(s.check, task.completed && s.checked)}
    onClick={onToggle}
    disabled={disabled}
  >
    {task.completed && <Check size={10} />}
  </button>
);

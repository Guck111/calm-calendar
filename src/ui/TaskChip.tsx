import { useUnit } from "effector-react";
import { $movingTasks, taskToggled } from "@/model/tasks-changes";
import { openTaskRequested, taskOpened } from "@/model/tasks";
import type { Task } from "@/shared/api/tasks";
import { isTemp } from "@/shared/lib/tasks";
import { t } from "@/shared/i18n";
import { titleOf } from "@/shared/lib/title";
import { cx } from "./Button";
import { openTaskIsValid } from "./openTaskIsValid";
import { TaskCheck } from "./TaskCheck";
import { useTaskDrag } from "./useTaskDrag";
import s from "./TaskChip.module.css";

type Props = {
  task: Task;
  /** Schedule: a line as wide as the list, with "task" where an event has its time */
  line?: boolean;
};

/** A task on its day in Week, Day, Month and Schedule: the tick completes it, a click on the title opens it
 *  in the side panel. Unlike an event it has no fill: it is something to do, not time that is taken */
export const TaskChip = ({ task, line }: Props) => {
  const [toggle, open, showOpenTask, movingTasks] = useUnit([taskToggled, taskOpened, openTaskRequested, $movingTasks]);
  // until Google answers a move the task is not changed: the answer would undo the change. Nor is a task just added:
  // it changes its key with the answer
  const moving = movingTasks.includes(task.key) || isTemp(task);
  const startDrag = useTaskDrag();
  const title = titleOf(task);
  return (
    <div className={cx(s.chip, line && s.line, task.completed && s.done)} data-task-key={task.key} data-done={task.completed}>
      <TaskCheck task={task} onToggle={() => toggle(task.key)} disabled={moving} />
      {line && <span className={s.kind}>{t.tasks.label}</span>}
      <button
        type="button"
        className={s.title}
        disabled={moving}
        onClick={() => (openTaskIsValid() ? open(task.key) : showOpenTask())}
        onPointerDown={moving ? undefined : startDrag(task)}
        title={title}
      >
        {title}
      </button>
    </div>
  );
};

/** open tasks first, then the completed ones */
export const byDone = (a: Task, b: Task): number => Number(a.completed) - Number(b.completed);

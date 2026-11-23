import { useUnit } from "effector-react";
import { useEffect } from "react";
import { $taskDrag } from "../model/task-drag";
import { t } from "../shared/i18n";
import s from "./TaskChip.module.css";

/** The task that follows the pointer while it is dragged */
export const TaskDragLayer = () => {
  const drag = useUnit($taskDrag);
  const dragging = drag !== null;
  // dragging across the page must not select its text
  useEffect(() => {
    if (!dragging) return;
    document.body.classList.add(s.draggingTask);
    return () => document.body.classList.remove(s.draggingTask);
  }, [dragging]);
  if (!drag) return null;
  return (
    <div className={s.dragged} data-task-drag="" style={{ translate: `${drag.x + 12}px ${drag.y + 10}px` }}>
      {drag.task.title || t.common.untitled}
    </div>
  );
};

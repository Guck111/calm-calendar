import { useUnit } from "effector-react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { taskDragCancelled, taskDragMoved, taskDragStarted, taskDropped } from "../model/task-drag";
import type { Task } from "../shared/api/tasks";
import { minutesAt, type Drop } from "../shared/lib/task-drop";

/** mouse movement after which a press counts as a drag, as for events */
const DRAG_THRESHOLD = 4;

/** What a task would land on at this point: a day ([data-drop-day]: an all-day cell, a Month cell)
 *  or a time in a day column ([data-drop-time]) */
const dropAt = (x: number, y: number): Drop | null => {
  const under = document.elementFromPoint(x, y);
  const day = under?.closest<HTMLElement>("[data-drop-day]");
  if (day?.dataset.dropDay) return { kind: "day", day: day.dataset.dropDay };
  const column = under?.closest<HTMLElement>("[data-drop-time]");
  if (column?.dataset.dropTime) {
    return { kind: "time", day: column.dataset.dropTime, minutes: minutesAt(column.getBoundingClientRect(), y) };
  }
  return null;
};

/** The click that ends a drag must not open the task or create an event under the pointer */
const swallowNextClick = () => {
  const swallow = (e: MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
  };
  window.addEventListener("click", swallow, { capture: true, once: true });
  // no click came (the button went up outside the window): the next real one must work
  window.setTimeout(() => window.removeEventListener("click", swallow, { capture: true }), 0);
};

/** Dragging a task by its title, from the side panel or from its day in the calendar. Returns the pointer-down
 *  handler for a task. A press without movement stays a click. Completed tasks stay where they are */
export const useTaskDrag = () => {
  const [start, move, drop, cancel] = useUnit([taskDragStarted, taskDragMoved, taskDropped, taskDragCancelled]);

  return (task: Task) => (down: ReactPointerEvent) => {
    if (down.button !== 0 || task.completed || task.id.startsWith("tmp-")) return;
    const { clientX: x0, clientY: y0 } = down;
    let state: "pressed" | "dragging" | "cancelled" = "pressed";

    const onMove = (e: PointerEvent) => {
      if (state === "cancelled") return;
      if (state === "pressed") {
        if (Math.hypot(e.clientX - x0, e.clientY - y0) <= DRAG_THRESHOLD) return;
        state = "dragging";
        start(task);
      }
      move({ x: e.clientX, y: e.clientY, drop: dropAt(e.clientX, e.clientY) });
    };
    const stop = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onLost);
      window.removeEventListener("keydown", onKey, true);
    };
    const onUp = () => {
      stop();
      if (state === "pressed") return;
      swallowNextClick();
      if (state === "dragging") drop();
    };
    const onLost = () => {
      stop();
      if (state === "dragging") cancel();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || state !== "dragging") return;
      // Esc belongs to the drag: the panel and the windows under it stay
      e.stopPropagation();
      state = "cancelled";
      cancel();
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onLost);
    window.addEventListener("keydown", onKey, true);
  };
};

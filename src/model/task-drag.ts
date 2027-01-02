// A task dragged from the side panel or from its day in the calendar. Dropped on a day, it gets that day;
// dropped on a time, an event is made from it and the task gets the day of the event.
import { createEffect, createEvent, createStore, merge, sample } from "effector";
import { mayBeMade } from "@/shared/api/create-once";
import { saveEvent } from "@/shared/api/event-save";
import type { Task } from "@/shared/api/tasks";
import type { AppError, EventDraft } from "@/shared/api/types";
import { t } from "@/shared/i18n";
import { calendarForTask, eventFromTask, sameDrop, type Drop } from "@/shared/lib/task-drop";
import { sessionLost, signOutFx } from "./auth";
import { $calendars } from "./calendars";
import { actionFailed, actionStarted, rereadRequested } from "./events";
import { taskChanged, taskScheduled } from "./tasks-changes";
import { soundPlayed } from "./ui-sound";

/** the pointer moved far enough with a task under it */
export const taskDragStarted = createEvent<Task>();
/** where the pointer is and what is under it: a day, a time, or nothing to drop on */
export const taskDragMoved = createEvent<{ x: number; y: number; drop: Drop | null }>();
export const taskDropped = createEvent();
/** Esc, or the pointer was lost */
export const taskDragCancelled = createEvent();

export type TaskDrag = { task: Task; x: number; y: number; drop: Drop | null };

export const $taskDrag = createStore<TaskDrag | null>(null)
  .on(taskDragStarted, (_, task) => ({ task, x: 0, y: 0, drop: null }))
  // the same place keeps the same object: the calendar redraws only when the target changes
  .on(taskDragMoved, (drag, move) => drag && { ...drag, ...move, drop: sameDrop(drag.drop, move.drop) ? drag.drop : move.drop })
  .reset([taskDragCancelled, signOutFx.done]);

export const $taskDragging = $taskDrag.map((drag) => drag !== null);
/** what the dragged task is over right now */
export const $taskDrop = $taskDrag.map((drag) => drag?.drop ?? null);

type Scheduling = { draft: EventDraft; task: Task; day: string };
export const scheduleTaskFx = createEffect<Scheduling, void, AppError>(({ draft }) => saveEvent(draft));

/** the drag as it was at the moment of the drop; only then the store is emptied (emptied by the drop itself,
 *  it would be gone before it could be read) */
const released = sample({ clock: taskDropped, source: $taskDrag });
$taskDrag.reset(released);
const dropped = released.filterMap((drag) => (drag?.drop ? { task: drag.task, drop: drag.drop } : undefined));

// the same sounds as dragging an event: picked up, over a new place to drop on, dropped there
sample({ clock: taskDragStarted, fn: () => "pick" as const, target: soundPlayed });
sample({ clock: $taskDrop.updates, filter: Boolean, fn: () => "tick" as const, target: soundPlayed });
sample({ clock: dropped, fn: () => "drop" as const, target: soundPlayed });

sample({
  clock: dropped,
  filter: ({ drop }) => drop.kind === "day",
  fn: ({ task, drop }) => ({ key: task.key, changes: { due: drop.day } }),
  target: taskChanged,
});

const timed = sample({
  clock: dropped,
  source: $calendars,
  filter: (_, { drop }) => drop.kind === "time",
  fn: (calendars, { task, drop }) => {
    const calendar = calendarForTask(task, calendars);
    return calendar && drop.kind === "time"
      ? { draft: eventFromTask(task, drop, calendar.id), task, day: drop.day }
      : null;
  },
});

sample({ clock: timed, fn: () => undefined, target: actionStarted });
sample({ clock: timed.filterMap((s) => s ?? undefined), target: scheduleTaskFx });
sample({ clock: timed, filter: (s) => s === null, fn: () => t.tasks.noCalendar, target: actionFailed });

// the event exists: the task now belongs to its day, and the calendar shows the new event
sample({
  clock: scheduleTaskFx.done,
  fn: ({ params }) => ({ key: params.task.key, changes: { due: params.day } }),
  target: taskScheduled,
});
const mayBeInGoogle = merge([scheduleTaskFx.done, scheduleTaskFx.failData.filter({ fn: (e) => Boolean(e.draft) })]);
sample({ clock: mayBeInGoogle, fn: () => undefined, target: rereadRequested });

sample({
  clock: scheduleTaskFx.failData,
  // without an answer the event may be there, and the message says so
  fn: (e) => (mayBeMade(e) ? e.message : `${t.errors.createFailed}: ${e.message}`),
  target: actionFailed,
});
sample({ clock: scheduleTaskFx.failData, filter: (e) => e.kind === "not_signed_in", target: sessionLost });

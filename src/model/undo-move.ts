// "Undo" after a move. The move is already saved in Google: undo saves the previous time
import { createEffect, createStore, sample } from "effector";
import { moveEvent } from "@/shared/api/event-save";
import type { AppError, CalendarEvent } from "@/shared/api/types";
import { t } from "@/shared/i18n";
import { logError } from "@/shared/lib/log";
import { signOutFx } from "./auth";
import { unlessDeleted } from "./deletions";
import { moveFx } from "./editor";
import { fromEvent } from "./event-draft";
import { $events, actionFailed, actionStarted, eventShifted, rereadRequested } from "./events";
import { $pending, $token, started, undone, type Moved, type Pending } from "./undo-bar";

/** Undo move: the previous time is saved the same way as a move, but gives no new "Undo" bar */
export const restoreMoveFx = createEffect<{ event: CalendarEvent; start: Date; end: Date }, void, AppError>(
  async ({ event, start, end }) => {
    await unlessDeleted(event);
    await moveEvent({ ...fromEvent({ ...event, start, end }), id: event.id });
  },
);

/** the moves on their way, but those of accounts signed out since: an answer that comes later brings no bar with their title */
// Stryker disable next-line ArrayDeclaration: the text Stryker puts in is no event
const $moved = createStore<CalendarEvent[]>([])
  .on(moveFx, (list, { event }) => [...list, event])
  .on(signOutFx.done, (list, { params: account }) => list.filter((event) => account && event.account !== account));

// The "Undo" bar appears when Google confirms the move: otherwise the undo would go out together with it and could overtake it.
// While the move was being saved, another event could have been deleted: the newer action wins, the "Deleted" bar
// stays (otherwise the deletion wouldn't reach Google and the event would stay hidden)
const moveStarted = sample({
  clock: moveFx.done,
  source: { token: $token, pending: $pending, moved: $moved },
  filter: ({ pending, moved }, { params }) => pending?.kind !== "deleted" && moved.includes(params.event),
  fn: ({ token }, { params, result }): { prev: Pending | null; next: Pending } => ({
    prev: null,
    next: { kind: "moved", token: token + 1, title: params.event.title, event: result ?? params.event },
  }),
});
sample({ clock: moveStarted, target: started });
// after the step above, which looks for the move there. Without it the bars are the same, the list only grows
// Stryker disable next-line all: nothing but the memory of the app tells the difference
sample({ clock: moveFx.finally, source: $moved, fn: (list, { params }) => list.filter((event) => event !== params.event), target: $moved });

// undo move: of the current event only the time (and its time zone) changes — edits made
// after the move (color, place) stay
const restoredMove = sample({
  clock: undone,
  source: $events,
  filter: (_, p) => p.kind === "moved",
  fn: (events, p) => {
    const before = (p as Moved).event;
    const now = events.find((e) => e.key === before.key) ?? before;
    const event: CalendarEvent = { ...now, timeZone: before.timeZone, endTimeZone: before.endTimeZone };
    return { event, start: before.start, end: before.end };
  },
});
sample({ clock: restoredMove, target: restoreMoveFx });
sample({ clock: restoredMove, fn: ({ event, start, end }) => ({ key: event.key, start, end }), target: eventShifted });

// after undoing a move the list is reloaded: the screen shows what is in Google
sample({ clock: restoreMoveFx.finally, target: rereadRequested });
restoreMoveFx.failData.watch((e) => e.kind === "other" && logError("undo move failed", e));
sample({ clock: restoreMoveFx, fn: () => undefined, target: actionStarted });
sample({ clock: restoreMoveFx.failData, fn: (e) => t.errors.moveFailed(e.message), target: actionFailed });

// The "Undo" bar after a move and a deletion: one bar for both, the newer action takes the place of the older one.
// What "Undo" does and what goes to Google afterwards is told by src/model/undo-move.ts and src/model/deletions-send.ts
import { combine, createEffect, createEvent, createStore, sample } from "effector";
import { onQuit } from "@/shared/api/quit";
import type { CalendarEvent } from "@/shared/api/types";
import { signOutFx } from "./auth";

/** how long the "Undo" bar is visible */
export const UNDO_MS = 8000;
/** after the mouse left the bar or focus left it */
export const UNDO_RESUME_MS = 4000;

export type Pending =
  /** id: of the deletion in the list (src/model/deletions.ts) */
  | { kind: "deleted"; token: number; title: string; id: string; account: string }
  | { kind: "moved"; token: number; title: string; event: CalendarEvent };
export type Deleted = Extract<Pending, { kind: "deleted" }>;
export type Moved = Extract<Pending, { kind: "moved" }>;

export const undoClicked = createEvent();
/** the bar's timer expired; token tells the current bar's timer from previous ones */
export const undoExpired = createEvent<number>();
/** mouse or focus on the bar: it doesn't disappear while the person works with it */
export const undoPaused = createEvent();
export const undoResumed = createEvent();
/** close the bar without undoing; the deletion goes to Google right away */
export const undoDismissed = createEvent();

/** waits ms and returns its bar's token */
export const undoTimerFx = createEffect<{ ms: number; token: number }, number>(
  ({ ms, token }) => new Promise<number>((done) => setTimeout(() => done(token), ms)),
);

export const $token = createStore(0);
export const $pending = createStore<Pending | null>(null);
/** one for each action, while a pause gives the bar a new token */
const $bar = createStore(0);

/** "Undo" bar: id changes with each new timer, bar with each new action */
export const $undo = combine($pending, $bar, (p, bar) => (p ? { id: p.token, bar, kind: p.kind, title: p.title } : null));

const eventAccount = (p: Pending): string => (p.kind === "moved" ? p.event.account : p.account);

/** the action can no longer be undone: a newer one took its bar, or the bar is gone */
export const committed = createEvent<Pending | null>();
/** an action that can be undone, and the one whose bar it takes */
export const started = createEvent<{ prev: Pending | null; next: Pending }>();
sample({ clock: started, fn: ({ prev }) => prev, target: committed });
$pending.on(started, (_, { next }) => next);
$token.on(started, (n) => n + 1);
// Stryker disable next-line ArithmeticOperator: the number only has to be another one than before
$bar.on(started, (n) => n + 1);
sample({ clock: started, fn: ({ next }) => ({ ms: UNDO_MS, token: next.token }), target: undoTimerFx });

// time ran out or the bar was closed: the deletion goes to Google
const finished = sample({
  clock: [
    sample({ clock: undoTimerFx.doneData, source: $pending, filter: (p, token) => p?.token === token }),
    sample({ clock: undoExpired, source: $pending, filter: (p, token) => p?.token === token }),
    sample({ clock: undoDismissed, source: $pending }),
  ],
});
// Quit in the tray: the deletion is sent while the app still runs
onQuit(() => undoDismissed());
sample({ clock: finished, target: committed });
$pending.reset(finished);

export const undone = sample({ clock: undoClicked, source: $pending, filter: Boolean });
$pending.reset(undone);

// while it is being used, the bar doesn't disappear (a new token invalidates the previous timer);
// then a little more time
sample({
  clock: undoPaused,
  source: { p: $pending, token: $token },
  filter: ({ p }) => Boolean(p),
  // counted below already, as a store changes before a step reads it
  fn: ({ p, token }) => ({ ...(p as Pending), token }),
  target: $pending,
});
$token.on(undoPaused, (n) => n + 1);
sample({
  clock: undoResumed,
  source: $pending,
  filter: Boolean,
  fn: (p) => ({ ms: UNDO_RESUME_MS, token: p.token }),
  target: undoTimerFx,
});

/** a save of the series has sent the deletion: there is nothing to undo any more */
export const barTaken = createEvent<string>();
// Stryker disable next-line OptionalChaining: an error in a step leaves no bar either
$pending.on(barTaken, (p, id) => ((p as Partial<Deleted> | null)?.id === id ? null : p));

/** the bar goes with its account */
const barSignedOut = sample({
  clock: signOutFx.done,
  source: $pending,
  fn: (p, { params: account }) => (p && (!account || eventAccount(p) === account) ? p : undefined),
}).filterMap((p) => p);
$pending.reset(barSignedOut);

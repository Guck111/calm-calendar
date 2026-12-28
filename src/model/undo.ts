// "Undo" after move and delete. A move is already saved in Google: undo saves the previous time.
// A deletion first only hides the event on screen and goes to Google when the "Undo" bar has disappeared,
// the next action came or the window is closing — so undo doesn't recreate the event and doesn't email guests
import { combine, createEffect, createEvent, createStore, merge, sample } from "effector";
import { DEMO } from "@/shared/api/demo";
import { t } from "@/shared/i18n";
import type { AppError, CalendarEvent, EventDraft, Scope } from "@/shared/api/types";
import { $accounts, $activeAccounts, $signOutHeld, signedInAgain, signOutClicked, signOutFx, signOutResumed } from "./auth";
import { readJson, removeJson, saveJson } from "@/shared/lib/storage";
import { deleteFailure, deleteFx, deleteRequested, deletionKey as keyOf, eventMoved, hiddenFor, moveFx, patchFx, rsvpFx, saveFx, saveOver } from "./editor";
import { fromEvent } from "./event-draft";
import { wholeDeletions } from "./saved-deletions";
import { copyDraft, deletedCopies } from "@/shared/api/meeting-copies";
import { laterOccurrence } from "@/shared/api/series/plan";
import { moveEvent, sendsNothing } from "@/shared/api/event-save";
import { draftFromJson, movedTo } from "@/shared/api/google-events";
import { onQuit } from "@/shared/api/quit";
import { sameCalendar, splitRef } from "@/shared/api/ref";
import { isTransient, overLimit, triedAgainLater } from "@/shared/api/bridge";
import { $visibility, accountsAnswered } from "./calendars";
import { logError } from "@/shared/lib/log";
import { track } from "@/shared/telemetry";
import { maybeMoved } from "./moved-meanwhile";
import { $events, $hidden, actionErrorsCleared, actionFailed, actionRecovered, actionStarted, eventShifted, rereadRequested, savedElsewhere, deleteKey, eventsHidden, eventsRestored, hidingEnded, hides, type Hidden } from "./events";

/** how long the "Undo" bar is visible */
export const UNDO_MS = 8000;
/** after the mouse left the bar or focus left it */
export const UNDO_RESUME_MS = 4000;

type Change = { draft: EventDraft; scope: Scope };

type Pending =
  | { kind: "deleted"; token: number; title: string; change: Change; hidden: Hidden; removed: CalendarEvent[] }
  | { kind: "moved"; token: number; title: string; event: CalendarEvent };
type Deleted = Extract<Pending, { kind: "deleted" }>;
type Moved = Extract<Pending, { kind: "moved" }>;

export const undoClicked = createEvent();
/** the bar's timer expired; token tells the current bar's timer from previous ones */
export const undoExpired = createEvent<number>();
/** mouse or focus on the bar: it doesn't disappear while the person works with it */
export const undoPaused = createEvent();
export const undoResumed = createEvent();
/** close the bar without undoing; the deletion goes to Google right away */
export const undoDismissed = createEvent();

/** Undo move: the previous time is saved the same way as a move, but gives no new "Undo" bar */
export const restoreMoveFx = createEffect<{ event: CalendarEvent; start: Date; end: Date }, void, AppError>(
  async ({ event, start, end }) => void (await moveEvent({ ...fromEvent({ ...event, start, end }), id: event.id })),
);

/** waits ms and returns its bar's token */
export const undoTimerFx = createEffect<{ ms: number; token: number }, number>(
  ({ ms, token }) => new Promise<number>((done) => setTimeout(() => done(token), ms)),
);

const $token = createStore(0);
const $pending = createStore<Pending | null>(null);

/** "Undo" bar: id changes with each new timer */
export const $undo = $pending.map((p) => (p ? { id: p.token, kind: p.kind, title: p.title } : null));

const eventAccount = (p: Pending): string =>
  p.kind === "moved" ? p.event.account : splitRef(p.hidden.calendarId).account;

// new action: the previous deletion can no longer be undone — send it to Google now
const committed = createEvent<Pending | null>();
sample({
  clock: committed,
  filter: (p: Pending | null) => p?.kind === "deleted",
  fn: (p) => (p as Deleted).change,
  target: deleteFx,
});

const deleteStarted = sample({
  clock: deleteRequested,
  source: { prev: $pending, events: $events, token: $token },
  fn: ({ prev, events, token }, request): { prev: Pending | null; next: Pending } => {
    const hidden = hiddenFor(request);
    return {
      prev,
      next: {
        kind: "deleted",
        token: token + 1,
        title: request.event.title,
        change: { draft: request.draft, scope: request.scope },
        hidden,
        removed: events.filter((e) => hides(hidden, e)),
      },
    };
  },
});

// new move: the previous deletion goes to Google right away. The "Undo" bar appears when Google
// confirms the move: otherwise the undo would go out together with it and could overtake it
const movedOverDelete = sample({ clock: eventMoved, source: $pending, filter: (p) => p?.kind === "deleted" });
sample({ clock: movedOverDelete, target: committed });
$pending.reset(movedOverDelete);
// while the move was being saved, another event could have been deleted: the newer action wins, the "Deleted" bar
// stays (otherwise the deletion wouldn't reach Google and the event would stay hidden)
const moveStarted = sample({
  clock: moveFx.done,
  source: { token: $token, pending: $pending },
  filter: ({ pending }) => pending?.kind !== "deleted",
  fn: ({ token }, { params, result }): { prev: Pending | null; next: Pending } => ({
    prev: null,
    next: { kind: "moved", token: token + 1, title: params.event.title, event: result ?? params.event },
  }),
});

const started = sample({ clock: [deleteStarted, moveStarted] });
sample({ clock: started, fn: ({ prev }) => prev, target: committed });
$pending.on(started, (_, { next }) => next);
$token.on(started, (n) => n + 1);
sample({
  clock: deleteStarted,
  fn: ({ next }) => [(next as Deleted).hidden],
  target: eventsHidden,
});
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

// undo delete: the event returns to the screen, nothing goes to Google
const undone = sample({ clock: undoClicked, source: $pending, filter: Boolean });
// a calendar hidden meanwhile is not shown; the list is reloaded — that also brings back occurrences
// loaded after the deletion (another week)
sample({
  clock: undone,
  source: $visibility,
  filter: (_, p) => p.kind === "deleted",
  fn: (visibility, p) => ({
    hidden: (p as Deleted).hidden,
    events: (p as Deleted).removed.filter((e) => visibility[e.calendarId] !== false),
  }),
  target: eventsRestored,
});
sample({ clock: undone, filter: (p) => p.kind === "deleted", target: rereadRequested });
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
$pending.reset(undone);
// "Undo" shows the event where a save has taken it since
$pending.on(savedElsewhere, (p, { was, calendarId }) =>
  p?.kind === "deleted" ? { ...p, removed: p.removed.map((e) => (e.key === was ? movedTo(e, calendarId) : e)) } : p);

// while it is being used, the bar doesn't disappear (a new token invalidates the previous timer);
// then a little more time
sample({
  clock: undoPaused,
  source: { p: $pending, token: $token },
  filter: ({ p }) => Boolean(p),
  fn: ({ p, token }) => ({ ...(p as Pending), token: token + 1 }),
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

// after undoing a move the list is reloaded: the screen shows what is in Google
sample({ clock: restoreMoveFx.finally, target: rereadRequested });
restoreMoveFx.failData.watch((e) => e.kind === "other" && logError("undo move failed", e));
sample({ clock: restoreMoveFx, fn: () => undefined, target: actionStarted });
sample({ clock: restoreMoveFx.failData, fn: (e) => t.errors.moveFailed(e.message), target: actionFailed });

// the deletion didn't reach Google: stop hiding the event, the list will be reloaded. One refused for too many requests
// stays hidden: it goes again by itself once Google answers
sample({ clock: deleteFx.fail.filter({ fn: ({ error }) => !overLimit(error) }), fn: ({ params }) => [keyOf(params)], target: hidingEnded });

// --- deletion is not lost ---

// Deletion log on disk: a deletion goes into it as soon as it is chosen and leaves it only when
// Google has responded. If the app is closed earlier (Quit in the tray waits 5 seconds at most, the end of a Windows
// session does not wait, and the "this and following" request takes two steps), the deletion goes to Google after the next sign-in to its account
const STORAGE_KEY = "calm.pendingDeletes";
export const persistDeleteFx = createEffect<Change[], void>((list) => {
  try {
    saveJson(STORAGE_KEY, list);
  } catch {
    // No space: drop the old copy and write again. If that fails too, the log is gone from disk: a deletion undone
    // here must not reach Google on the next start, while a pending one is reported below
    removeJson(STORAGE_KEY);
    saveJson(STORAGE_KEY, list);
  }
});
const journalOnDisk = wholeDeletions(readJson<unknown>(STORAGE_KEY, null)).map((c) => ({ ...c, draft: draftFromJson(c.draft) }));
/** deletions not yet confirmed by Google */
export const $deleteJournal = createStore<Change[]>(journalOnDisk);
/** deletions from the previous run that still need to be sent: they wait for a sign-in to their account */
export const $leftoverDeletes = createStore<Change[]>(journalOnDisk);

/** accounts a deletion goes to: the event's own and those of the meeting's copies deleted with it */
const accountsOf = (c: Change) => [
  splitRef(c.draft.originalCalendarId ?? c.draft.calendarId).account,
  ...deletedCopies(c.draft).map((copy) => splitRef(copy.calendarId).account),
];

const spansFollowing = (c: Change) => c.scope === "following" && Boolean(c.draft.recurringEventId);
/** The edit may be of a copy the deletion goes to: which copy of a meeting is on screen changes with the accounts that
 *  answer, and with the version of the app */
const goesTo = (c: Change): string[] => [keyOf(c), ...deletedCopies(c.draft).map((copy) => deleteKey(copy.calendarId, copy.id))];
/** A calendar two accounts have is one calendar: the event may be changed through either */
const reaches = (c: Change, key: string): boolean => goesTo(c).some((copy) => sameCalendar(copy, key));
const ofSameEvent = (chosen: Change) => (c: Change) => goesTo(c).some((key) => reaches(chosen, key));
const undoneBy = (edit: Change) => (c: Change) => ofSameEvent(edit)(c) && (spansFollowing(edit) || !spansFollowing(c));
/** The person decides about the event anew. A deletion that also goes to a copy the new one does not know of, as the account
 *  of that copy has not answered yet, still waits, for the days chosen now */
const decidedAnew = (list: Change[], chosen: Change): Change[] => [
  ...list.flatMap((c) => {
    if (!ofSameEvent(chosen)(c)) return [c];
    return keyOf(c) === keyOf(chosen) || goesTo(c).every((key) => reaches(chosen, key)) ? [] : [{ ...c, scope: chosen.scope }];
  }),
  chosen,
];
const calendarOf = (draft: EventDraft) => draft.originalCalendarId ?? draft.calendarId;
/** the event and the copies of the meeting deleted with it, each in its calendar and series */
const targetsOf = ({ draft }: Change): EventDraft[] => [draft, ...deletedCopies(draft).map((copy) => copyDraft(draft, copy))];
export const deletesFrom = (deletion: Change, series: EventDraft): boolean =>
  targetsOf(deletion).some((d) => d.recurringEventId === series.recurringEventId && sameCalendar(calendarOf(d), calendarOf(series)));
const isLaterInSeries = (draft: EventDraft, from: EventDraft) =>
  draft.recurringEventId === from.recurringEventId &&
  sameCalendar(calendarOf(draft), calendarOf(from)) &&
  laterOccurrence(draft, from.originalStart ?? null);
/** the deletion would take the event the person changes: the change is the newer choice, and takes the deletion back */
export const takesAlong = (deletion: Change, changed: EventDraft): boolean =>
  ofSameEvent({ ...deletion, draft: changed })(deletion) || (spansFollowing(deletion) && targetsOf(deletion).some((d) => isLaterInSeries(changed, d)));
const laterInSeries = (from: EventDraft) => (c: Change) => isLaterInSeries(c.draft, from);

/** The save on its way and the ones of the same form that failed before it: the form is still open and can send them again,
 *  for other days too */
// Stryker disable next-line ArrayDeclaration: the text Stryker puts in is the save of no event
const $edits = createStore<Change[]>([]).on(saveFx, (list, { draft, scope }) => [...list, { draft, scope }]);
const editsOver = sample({ clock: [saveFx.done.map(() => undefined), saveOver], source: $edits });
$edits.reset(editsOver);
/** Such a save takes the deletion back, or needs the day the deletion takes: the deletion waits until the save is over */
const isHeldBy = (edit: Change) => (c: Change) => undoneBy(edit)(c) || (spansFollowing(edit) && takesAlong(c, edit.draft));
const notHeldBy = (edits: Change[]) => (c: Change) => !edits.some((edit) => isHeldBy(edit)(c));

const confirmedEdit = sample({
  clock: [
    saveFx.done.filterMap(({ params }) =>
      params.draft.id && !sendsNothing(params.draft, params.scope)
        ? { draft: params.draft, scope: params.scope }
        : undefined,
    ),
    patchFx.done.map(({ params: { draft } }) => ({ draft, scope: "this" as const })),
    sample({
      clock: [moveFx.done, restoreMoveFx.done, rsvpFx.done],
      // Stryker disable next-line StringLiteral: every scope but "following" is one day
      fn: ({ params: { event } }): Change => ({ draft: fromEvent(event), scope: "this" }),
    }),
  ],
});
const $resending = createStore<Change[]>([]);
const retiredRetry = sample({
  clock: confirmedEdit,
  source: { left: $leftoverDeletes, resending: $resending },
  filter: ({ left, resending }, edit) => [...left, ...resending].some(undoneBy(edit)),
  fn: ({ left, resending }, edit) => {
    const undone = [...left, ...resending].filter(undoneBy(edit));
    return { keys: undone.map(keyOf), holder: undone.some(spansFollowing) };
  },
});
const retiredHolder = retiredRetry.filter({ fn: ({ holder }) => holder });
const seriesSplit = saveFx.done.filterMap(({ params, result: { newSeries } = {} }) => (newSeries ? params.draft : undefined));
/** the deletions of examples are in no log: only the one of the bar still waits */
const exampleOf = (p: Pending | null): Change[] => (p?.kind === "deleted" && accountsOf(p.change).includes(DEMO) ? [p.change] : []);
const droppedBySplit = sample({
  clock: seriesSplit,
  source: { journal: $deleteJournal, pending: $pending },
  fn: ({ journal, pending }, splitFrom) => [...journal, ...exampleOf(pending)].filter(laterInSeries(splitFrom)),
}).filter({ fn: (dropped) => dropped.length > 0 });
droppedBySplit.watch((dropped) => dropped.forEach(() => track("pending_delete", { outcome: "dropped_after_split" })));
const trimmedHere = merge([deleteFx.done.filterMap(({ params }) => (spansFollowing(params) ? params.draft : undefined)), seriesSplit]);
const keptWhileEarlierWaits = (trimmed: EventDraft[], journal: Change[]) =>
  trimmed.filter((from) => journal.some((waiting) => isLaterInSeries(from, waiting.draft)));
/** where this app cut a series itself, kept while an earlier deletion of that series still waits to meet it */
// Stryker disable next-line ArrayDeclaration: the text Stryker puts in is in no series, so no deletion is ever later than it
const $trimmedHere = createStore<EventDraft[]>([]).on($deleteJournal.updates, keptWhileEarlierWaits);
sample({
  clock: trimmedHere,
  source: { trimmed: $trimmedHere, journal: $deleteJournal },
  fn: ({ trimmed, journal }, from) => keptWhileEarlierWaits([...trimmed, from], journal),
  target: $trimmedHere,
});
sample({
  clock: deleteFx.done,
  source: $trimmedHere,
  filter: (trimmed, { params, result }) =>
    Boolean(result?.seriesChanged) && !trimmed.some((from) => isLaterInSeries(from, params.draft)),
}).watch(() => track("pending_delete", { outcome: "sent_to_changed_series" }));
sample({
  clock: droppedBySplit,
  fn: (dropped) => {
    const following = dropped.find((c) => c.scope === "following");
    return (following ? t.errors.deleteDroppedBySplit : t.errors.occurrenceDeleteDroppedBySplit)((following ?? dropped[0]).draft.title);
  },
  target: actionFailed,
});
const deletionConfirmed = sample({
  clock: deleteFx.done,
  source: $deleteJournal,
  fn: (journal, { params }) => ({ key: keyOf(params), covered: spansFollowing(params) ? journal.filter(laterInSeries(params.draft)) : [] }),
});
const barRetired = sample({
  clock: [droppedBySplit, deletionConfirmed.map(({ covered }) => covered)],
  source: $pending,
  filter: (p, retired) => p?.kind === "deleted" && retired.some((c) => keyOf(c) === keyOf(p.change)),
});
$pending.reset(barRetired);

/** the deletions Google has not taken yet: those of the log and the one of the bar */
export const $waitingDeletions = combine($deleteJournal, $pending, (journal, pending) => [...journal, ...exampleOf(pending)]);
// a save of its series has sent the deletion of the bar: there is nothing to undo any more
$pending.on(deleteFx, (p, { draft }) => (p?.kind === "deleted" && p.change.draft === draft ? null : p));

/** Google gave a final answer or the person chose to keep the event. An error of the app itself is no answer. */
const settled = merge([
  retiredRetry.map(({ keys }) => keys),
  droppedBySplit.map((dropped) => dropped.map(keyOf)),
  deletionConfirmed.map(({ key, covered }) => [key, ...covered.map(keyOf)]),
  deleteFx.fail.filter({ fn: ({ error }) => !triedAgainLater(error) }).map(({ params }) => [keyOf(params)]),
]);

sample({ clock: settled, target: hidingEnded });

/** the deletion of an event an earlier save took to another calendar meanwhile: it is looked for there, after a restart too */
const followed = (list: Change[], { was, calendarId }: { was: string; calendarId: string }): Change[] =>
  list.map((c) => (deleteKey(c.draft.movingTo ?? calendarOf(c.draft), c.draft.id as string) === was ? { ...c, draft: { ...c.draft, movingTo: calendarId } } : c));

/** the same list when there is nothing to leave out: it is not written to the disk again */
const without = (list: Change[], isGone: (c: Change) => boolean) => (list.some(isGone) ? list.filter((c) => !isGone(c)) : list);
const withoutKeys = (list: Change[], keys: string[]) => without(list, (c) => keys.includes(keyOf(c)));

const deletionUndone = undone.filterMap((p) => (p as Partial<Deleted>).change);
$deleteJournal
  .on(deleteStarted, (list, { next }) => {
    const { change } = next as Deleted;
    return accountsOf(change).includes(DEMO) ? list : decidedAnew(list, change);
  })
  .on(deletionUndone, (list, change) => without(list, ofSameEvent(change)))
  .on([savedElsewhere, maybeMoved], followed)
  .on(settled, withoutKeys);
sample({ clock: $deleteJournal.updates, target: persistDeleteFx });
// an earlier deletion of the event, taken back with it, may hide another copy. The deletions of examples are in no log
sample({
  clock: deletionUndone,
  source: { hidden: $hidden, journal: $deleteJournal },
  fn: ({ hidden, journal }) =>
    hidden.filter((h) => splitRef(h.calendarId).account !== DEMO && !journal.some((c) => keyOf(c) === h.key)).map(({ key }) => key),
  target: hidingEnded,
});
// the log didn't reach the disk: a deletion still waiting for Google would be lost if the app closed now
sample({
  clock: persistDeleteFx.fail,
  filter: ({ params }) => params.length > 0,
  fn: () => t.errors.deleteNotSaved,
  target: actionFailed,
});
persistDeleteFx.failData.watch((e) => logError("saving the deletion log failed", e));

// retry only what is still in the log: a deletion that was later undone, replaced by a new one, or that
// Google has already answered leaves the retry queue
$leftoverDeletes
  .on(deleteStarted, (left, { next }) => without(left, ofSameEvent((next as Deleted).change)))
  .on(deletionUndone, (left, change) => without(left, ofSameEvent(change)))
  .on(settled, (left, keys) => left.filter((c) => !keys.includes(keyOf(c))));

/** the other deletion of the event, to a copy the one of the bar does not know of: it goes only once "Undo" is over */
const stillWaits = sample({
  clock: committed,
  source: $deleteJournal,
  filter: (_, p) => p?.kind === "deleted",
  fn: (journal, p) => {
    const { change } = p as Deleted;
    return journal.filter((c) => ofSameEvent(change)(c) && keyOf(c) !== keyOf(change));
  },
}).filter({ fn: (others) => others.length > 0 });
$leftoverDeletes.on(stillWaits, (left, others) => [...left, ...others]);

/** the deletion without the meeting's copies in accounts no longer in the app: nothing can reach them */
const withoutRemovedAccounts = (c: Change, known: string[]): Change => ({
  ...c,
  draft: { ...c.draft, alsoIn: c.draft.alsoIn?.filter((copy) => known.includes(splitRef(copy.calendarId).account)) },
});

// resend: when the sign-in to every account of the deletion is valid (not just any account); one still signed out
// would answer "not signed in" again, and each status check that follows would resend it again
const heldBy = (journal: Change[]) => (c: Change) => journal.some((d) => spansFollowing(d) && laterInSeries(d.draft)(c));
const holdEnded = merge([
  stillWaits,
  retiredHolder,
  deleteFx.fail.filter({ fn: ({ params, error }) => spansFollowing(params) && !triedAgainLater(error) }),
  deletionUndone.filter({ fn: spansFollowing }),
  sample({ clock: editsOver, source: $leftoverDeletes, filter: (left, edits) => !left.every(notHeldBy(edits)) }),
]);
// One that did not reach Google, or that Google refused for too many requests, goes once Google gives the calendars of
// its accounts again. A reload of the events alone does not send it: every deletion that fails asks for one
// Stryker disable next-line ArrayDeclaration: the text Stryker puts in is the key of no deletion
const $sentOnceAnswered = createStore<string[]>([]).on(deleteFx.fail, (keys, { params, error }) => {
  const others = keys.filter((key) => key !== keyOf(params));
  return overLimit(error) || (isTransient(error) && error.kind !== "google") ? [...others, keyOf(params)] : others;
});
const leftoverDue = sample({
  clock: [merge([$activeAccounts.updates, signedInAgain, holdEnded]).map(() => undefined), accountsAnswered],
  source: { left: $leftoverDeletes, journal: $deleteJournal, accounts: $accounts, active: $activeAccounts, failed: $sentOnceAnswered, edits: $edits },
  fn: ({ left, journal, accounts, active, failed, edits }, answered) =>
    left
      .filter(notHeldBy(edits))
      .filter((c) => !answered || failed.includes(keyOf(c)))
      // as the log has it: an event saved to another calendar since is looked for there
      .flatMap((c) => journal.filter((j) => keyOf(j) === keyOf(c) && !heldBy(journal)(j)))
      .map((c) => withoutRemovedAccounts(c, accounts.map((a) => a.email)))
      .filter((c) => accountsOf(c).every((a) => (answered ?? active).includes(a))),
}).filter({ fn: (due) => due.length > 0 });
$leftoverDeletes.on(leftoverDue, (left, due) => left.filter((c) => !due.some((d) => keyOf(d) === keyOf(c))));
// They go one after another, so many of them do not use up Google's limit at once; the events are read again after the last.
// Once Google refuses one for too many requests, the rest of its account waits with it
const refusedByLimit = sample({
  clock: deleteFx.fail.filter({ fn: ({ error }) => overLimit(error) }),
  source: $resending,
  fn: (list, { params }) => list.filter((c) => accountsOf(c).some((a) => accountsOf(params).includes(a))),
});
$resending
  .on(leftoverDue, (list, due) => [...list, ...due])
  // the one on its way to Google cannot be stopped, the ones behind it can
  .on(deleteStarted, (list, { next }) => without(list, ofSameEvent((next as Deleted).change)))
  .on(deletionUndone, (list, change) => without(list, ofSameEvent(change)))
  .on(settled, withoutKeys)
  .on(refusedByLimit, (list, waiting) => withoutKeys(list, waiting.map(keyOf)))
  .on(deleteFx.finally, (list, { params }) => withoutKeys(list, [keyOf(params)]));
$leftoverDeletes.on(refusedByLimit, (left, waiting) => [...left, ...waiting]);
$sentOnceAnswered.on(refusedByLimit, (keys, waiting) => [...keys, ...waiting.map(keyOf)]);
sample({ clock: leftoverDue, fn: (due) => due.map(hiddenFor), target: eventsHidden });

const $resend = createStore<Change | null>(null).on(deleteFx.finally, (sent, { params }) => (params.resent ? null : sent));
const nextResend = sample({
  clock: [$resending, $resend, $edits],
  source: { list: $resending, sent: $resend, edits: $edits },
  fn: ({ list, sent, edits }) => (sent ? undefined : list.find(notHeldBy(edits))),
}).filterMap((next) => next);
$resend.on(nextResend, (_, c) => c);
sample({ clock: nextResend, fn: (c) => ({ ...c, resent: true as const }), target: deleteFx });
const allResent = sample({
  clock: deleteFx.finally,
  source: $resending,
  filter: (list, { params }) => Boolean(params.resent) && !list.length,
  fn: () => undefined,
});
sample({ clock: allResent, target: rereadRequested });

// didn't go through (offline, sign-in expired, too many requests): waits as above. A final answer has already taken the
// deletion out of the log
sample({
  clock: deleteFx.fail,
  source: { left: $leftoverDeletes, journal: $deleteJournal },
  filter: ({ left, journal }, { params }) =>
    journal.some((c) => keyOf(c) === keyOf(params)) && !left.some((c) => keyOf(c) === keyOf(params)),
  fn: ({ left }, { params: { draft, scope } }) => [...left, { draft, scope }],
  target: $leftoverDeletes,
});

/** the bar's messages of each deletion whose attempts failed, while the bar can still show them */
const $deleteFailures = createStore<Record<string, string[]>>({})
  .on(deleteFx.fail, (failures, { params, error }) => ({
    ...failures,
    [keyOf(params)]: [...new Set(failures[keyOf(params)]).add(deleteFailure(error))],
  }))
  .reset(actionErrorsCleared);
const failedDeleteWentThrough = sample({
  clock: deleteFx.done,
  source: $deleteFailures,
  filter: (failures, { params }) => keyOf(params) in failures,
  fn: (failures, { params }) => ({ key: keyOf(params), failures }),
});
$deleteFailures.on(failedDeleteWentThrough, (failures, { key }) =>
  Object.fromEntries(Object.entries(failures).filter(([k]) => k !== key)),
);
// a message stays while another deletion still fails with the same words
sample({
  clock: failedDeleteWentThrough,
  fn: ({ key, failures }) =>
    failures[key].filter((m) => !Object.entries(failures).some(([k, others]) => k !== key && others.includes(m))),
  target: actionRecovered,
});

// Signing out of an account while the "Deleted" bar is visible: first the deletion goes to Google, then the sign-out
$signOutHeld.on($pending, (_, p) => p?.kind === "deleted");
type HeldSignOut = { account: string | void; key: string };
// Stryker disable next-line ArrayDeclaration: the text Stryker puts in has no key, so no deletion ever ends its wait
const $heldSignOuts = createStore<HeldSignOut[]>([]);
const signOutWithDelete = sample({
  clock: signOutClicked,
  source: $pending,
  filter: (p) => p?.kind === "deleted",
  fn: (p, account) => ({ account, key: keyOf((p as Deleted).change), pending: p }),
});
sample({ clock: signOutWithDelete, fn: ({ pending }) => pending, target: committed });
$heldSignOuts.on(signOutWithDelete, (held, { account, key }) => [...held, { account, key }]);
$pending.reset(signOutWithDelete);
const resumed = sample({
  clock: deleteFx.finally,
  source: $heldSignOuts,
  fn: (held, { params }) => held.find(({ key }) => key === keyOf(params)),
}).filterMap((held) => held);
sample({ clock: resumed, fn: ({ account }) => account, target: signOutResumed });
$heldSignOuts.on(resumed, (held, gone) => held.filter((h) => h !== gone));

// The bar goes with its account. A deletion chosen while that account was signing out waits for the next sign-in to it
const barSignedOut = sample({
  clock: signOutFx.done,
  source: $pending,
  fn: (p, { params: account }) => (p && (!account || eventAccount(p) === account) ? p : undefined),
}).filterMap((p) => p);
$pending.reset(barSignedOut);
$leftoverDeletes.on(barSignedOut.filterMap((p) => (p as Partial<Deleted>).change), (left, change) => [...left, change]);
// Until then the event is still in Google: another account that has its calendar shows it
sample({
  clock: signOutFx.done,
  source: $deleteJournal,
  fn: (journal, { params: account }) => journal.filter((c) => !account || splitRef(calendarOf(c.draft)).account === account).map(keyOf),
  target: hidingEnded,
});

// The event card and form: what is open, saving, deleting, moving, the answer to an invitation.
import { combine, createEffect, createEvent, createStore, merge, sample } from "effector";
import { respondToEvent, type ResponseStatus, withResponse } from "@/shared/api/attendance";
import { mayBeMade } from "@/shared/api/create-once";
import { alreadyGone } from "@/shared/api/event-requests";
import { moveEvent, patchEvent, saveEditedEvent, type SaveOutcome, sendsNothing } from "@/shared/api/event-save";
import { instant, movedTo, withLeft } from "@/shared/api/google-events";
import type { CopyNotMarked } from "@/shared/api/meeting-copies";
import { splitRef } from "@/shared/api/ref";
import { laterOccurrence, recurrenceEdited } from "@/shared/api/series/plan";
import { type Day, loadSeriesOf, type SeriesInfo } from "@/shared/api/series/read";
import { keepWindowWhile } from "@/shared/api/session";
import type { AppError, CalendarEvent, EventDraft, EventTime, Scope } from "@/shared/api/types";
import { t } from "@/shared/i18n";
import { formatDayMonth, formatDayMonthYear, startOfDay } from "@/shared/lib/date";
import { logError } from "@/shared/lib/log";
import { titleOf } from "@/shared/lib/title";
import { track } from "@/shared/telemetry";
import { $accounts, $activeAccounts, sessionLost, signInFx } from "./auth";
import { accountsListed, $calendarById, $writableCalendars } from "./calendars";
import type { Placed } from "./deletion";
import { ofDraft, unlessDeleted } from "./deletions";
import { applyChange, duplicateDraft, fromEvent, newDraft, nextHalfHour, seriesEndsBeforeStart, validate } from "./event-draft";
import {
  actionFailed,
  actionRecovered,
  actionStarted,
  changePutIn,
  eventShifted,
  rereadRequested,
} from "./events";
import { languageChanged } from "./locale";

export const eventOpened = createEvent<CalendarEvent>();
export const slotClicked = createEvent<{ start: Date; allDay?: boolean }>();
export const createClicked = createEvent();
export const draftChanged = createEvent<Partial<EventDraft>>();
export const editorClosed = createEvent();
export const editClicked = createEvent();
/** open the form with a ready draft (from quick add) */
export const draftOpened = createEvent<EventDraft>();
export const editCancelled = createEvent();
export const saveClicked = createEvent();
export const deleteClicked = createEvent();
/** answer to the question "only this event or this and following" */
export const scopeChosen = createEvent<Scope>();
export const scopeCancelled = createEvent();
/** response to an invitation in the card of someone else's meeting */
export const rsvpClicked = createEvent<ResponseStatus>();
export const rsvpFx = createEffect<{ event: CalendarEvent; status: ResponseStatus }, void, AppError>(async ({ event, status }) => {
  await unlessDeleted(event);
  return respondToEvent(event, status);
});
/** "Duplicate" in the event card */
export const duplicateClicked = createEvent();
/** Delete on a selected event: the card opens with the "Press again to delete" button */
export const deleteArmed = createEvent();

type Change = { draft: EventDraft; scope: Scope };

/** done with the copies of the meeting its mark did not reach: the event itself is saved */
export const saveFx = createEffect<Change, SaveOutcome | undefined, AppError>(({ draft, scope }) => saveEditedEvent(draft, scope));
const copiesNotMarked = saveFx.doneData.filterMap(({ notMarked }: SaveOutcome = {}) => notMarked);
/** an expired sign-in first: it asks to sign in again */
const shownError = (errors: AppError[]): AppError => errors.find((e) => e.kind === "not_signed_in") ?? errors[0];
const markCopyError = copiesNotMarked.map((failed) => shownError(failed.map((f) => f.error)));
/** one text per reason, naming the accounts of the copies it stopped; the shown error first */
const notMarkedText = (failed: CopyNotMarked[]) => {
  const reasons = new Set([shownError(failed.map((f) => f.error)).message, ...failed.map((f) => f.error.message)]);
  return [...reasons]
    .map((message) => {
      const copies = failed.filter((f) => f.error.message === message);
      return t.errors.markNotCopied([...new Set(copies.map((c) => c.account))], message, copies.length);
    })
    .join(" · ");
};

/** dragging in the grid: save the new time right away, without the form; for a series — only this occurrence */
export const eventMoved = createEvent<{ event: CalendarEvent; start: Date; end: Date }>();
export const moveFx = createEffect<{ event: CalendarEvent; start: Date; end: Date }, CalendarEvent | undefined, AppError>(
  async ({ event, start, end }) => {
    await unlessDeleted(event);
    return moveEvent({ ...fromEvent({ ...event, start, end }), id: event.id });
  },
);
/** Deletion chosen, of the event as the screen has it, whatever is typed in the form: the card closes, the event disappears from the screen, and goes to Google
 *  when the "Undo" bar disappears (model/deletions-send.ts) */
export const deleteRequested = createEvent<{ event: CalendarEvent; scope: Scope }>();

/** a single field without the form (Ctrl+K menu: Google Meet, color); for a series — only this occurrence */
export const eventPatched = createEvent<{ event: CalendarEvent; patch: Partial<EventDraft> }>();
export const patchFx = createEffect<{ draft: EventDraft & { id: string }; patch: Partial<EventDraft> }, void, AppError>(
  async ({ draft, patch }) => {
    await unlessDeleted(ofDraft(draft) as Placed);
    return patchEvent(draft, Object.keys(patch) as (keyof EventDraft)[]);
  },
);

type SeriesAsked = { calendarId: string; id: string; day: Day };
/** the series rule and start are stored on the master event: load them when an occurrence is opened */
export const loadSeriesFx = createEffect<SeriesAsked, SeriesInfo, AppError>(({ day }) => loadSeriesOf(day));

/** Only the answer to the last question counts. The days of a series this app has split are of different series by now,
 *  and the same day may have been opened before the split and after it */
const $seriesAsked = createStore<SeriesAsked | null>(null).on(loadSeriesFx, (_, asked) => asked);
const isLast = (last: SeriesAsked | null, { params }: { params: SeriesAsked }): boolean => params === last;
const seriesCame = sample({ clock: loadSeriesFx.done, source: $seriesAsked, filter: isLast, fn: (_, answer) => answer });
const seriesFailed = sample({ clock: loadSeriesFx.fail, source: $seriesAsked, filter: isLast, fn: () => undefined });

/** Series id alone doesn't tell series apart: copies of one invitation in calendars of different accounts share it */
export const sameSeries = (a: { calendarId: string; id: string }, b: { calendarId: string; id: string }): boolean =>
  a.calendarId === b.calendarId && a.id === b.id;

type OpenSeries = { calendarId: string; id: string; lines: string[] | null; start: EventTime | null; failed: boolean };
/** rule and start of the currently open series: lines and start are null while loading and on error */
export const $series = createStore<OpenSeries | null>(null)
  .on(loadSeriesFx, (_, { calendarId, id }) => ({ calendarId, id, lines: null, start: null, failed: false }))
  .on(seriesCame, (state, { result }) => ({ ...(state as OpenSeries), lines: result.recurrence, start: result.start }))
  .on(seriesFailed, (state) => ({ ...(state as OpenSeries), failed: true }));

/** Number of the card or form on screen: grows each time one opens or closes. The form can be closed while a save is
 *  on the way and another event opened: the end of that save must not close or mark the new form */
export const $editorSession = createStore(0).on(
  [eventOpened, slotClicked, createClicked, draftOpened, editorClosed, deleteRequested],
  (n) => n + 1,
);
/** form whose save is on the way (one at a time: $busy blocks the next) */
const $savingSession = createStore(0);
sample({ clock: saveFx, source: $editorSession, target: $savingSession });

const sameForm = ({ session, saving }: { session: number; saving: number }) => session === saving;
/** the save finished while its form is still open */
const saved = sample({
  clock: saveFx.done,
  source: { session: $editorSession, saving: $savingSession },
  filter: sameForm,
});
const saveFailedHere = sample({
  clock: saveFx.failData,
  source: { session: $editorSession, saving: $savingSession },
  filter: sameForm,
  fn: (_, e) => e,
});
/** the save was refused until another repeat is chosen */
export const repeatRefused = saveFailedHere.filter({ fn: (e) => e.field === "repeat" });
/** left: what the save tells its form; sent: the form as it was saved */
const leftByFailedSave = sample({
  clock: saveFx.fail,
  source: { session: $editorSession, saving: $savingSession },
  filter: sameForm,
  fn: (_, { params, error }) => ({ left: error.draft, sent: params.draft }),
}).filterMap(({ left, sent }) => left && { left, sent });
/** the form on screen is the one of the last save, not one opened since */
export const $isOfLastSave = combine($editorSession, $savingSession, (session, saving) => sameForm({ session, saving }));
const saveFailedAfterForm = sample({
  clock: saveFx.fail,
  source: { session: $editorSession, saving: $savingSession },
  filter: (s) => !sameForm(s),
  fn: (_, failure) => failure,
});
// the form is already closed: the error goes to the bar above the calendar. A new event may be there all the same, and its
// message says so
sample({
  clock: saveFailedAfterForm,
  fn: ({ params, error }) => (!params.draft.id && mayBeMade(error) ? error.message : t.errors.changeFailed(error.message)),
  target: actionFailed,
});
/** no save is on the way, and the form that could send the last one again is closed */
export const saveOver = merge([
  sample({ clock: $editorSession.updates, source: saveFx.pending, filter: (isSaving) => !isSaving }),
  saveFailedAfterForm,
]).map(() => undefined);

/** event opened for viewing (before switching to edit) */
export const $opened = createStore<CalendarEvent | null>(null)
  .on(eventOpened, (_, e) => e)
  // the answer to the move was lost, so savedElsewhere has not told of it: it has the reminders of its new calendar
  .on(leftByFailedSave, (e, { left: { originalCalendarId } }) =>
    (e && originalCalendarId && originalCalendarId !== e.calendarId ? { ...movedTo(e, originalCalendarId), reminders: "default" as const, emailReminders: undefined } : e))
  .reset([slotClicked, createClicked, draftOpened, editorClosed, saved, deleteRequested]);

/** viewing an existing event or the edit/create form */
export const $mode = createStore<"view" | "edit">("view")
  .on(eventOpened, () => "view")
  .on([slotClicked, createClicked, editClicked, draftOpened], () => "edit")
  .on(editCancelled, () => "view");

export const $draft = createStore<EventDraft | null>(null)
  .on(eventOpened, (_, e) => fromEvent(e))
  .on(draftOpened, (_, d) => d)
  .on(draftChanged, (d, patch) => (d ? applyChange(d, patch) : d))
  // series rule arrived: fill it in if the user hasn't started changing it yet
  .on(seriesCame, (d, { params, result }) =>
    d &&
    d.recurringEventId &&
    sameSeries({ calendarId: d.originalCalendarId ?? d.calendarId, id: d.recurringEventId }, params) &&
    d.originalRecurrence === undefined
      ? { ...d, recurrence: result.recurrence, originalRecurrence: result.recurrence }
      : d,
  )
  .on(leftByFailedSave, (d, { left, sent }) => withLeft(d as EventDraft, left, sent))
  .reset([editorClosed, saved, deleteRequested]);

// the card of a holiday: its calendar is another one in each language
sample({
  clock: languageChanged,
  source: { opened: $opened, mode: $mode, byId: $calendarById },
  filter: ({ opened, mode, byId }) => opened !== null && mode === "view" && !byId.has(opened.calendarId),
  fn: () => undefined,
  target: editorClosed,
});

/** The card or form is open. Components that only need this subscribe to it, not to the whole draft:
 *  every typed letter changes the draft */
export const $editorOpen = $draft.map(Boolean);

keepWindowWhile(() => $editorOpen.getState() && $mode.getState() === "edit");

/** card opened with the Delete key: the delete button is already focused, Enter deletes */
export const $deleteArmed = createStore(false)
  .on(deleteArmed, () => true)
  .reset([eventOpened, editorClosed, editClicked, duplicateClicked, deleteRequested]);

/** copy draft: take the open event before the card closes */
const duplicated = sample({
  clock: duplicateClicked,
  source: { opened: $opened, writable: $writableCalendars, byId: $calendarById },
  filter: ({ opened, writable, byId }) => Boolean(opened && writable.length > 0 && !byId.get(opened.calendarId)?.holiday),
  fn: ({ opened, writable }) => duplicateDraft(opened as CalendarEvent, writable.map((c) => c.id)),
});
$draft.on(duplicated, (_, d) => d);
$editorSession.on(duplicated, (n) => n + 1);

sample({
  clock: rsvpClicked,
  source: $opened,
  filter: (opened) => Boolean(opened),
  fn: (event, status) => ({ event: event as CalendarEvent, status }),
  target: rsvpFx,
});
// the card shows the new response right away, events are reloaded after
$opened.on(rsvpFx.done, (e, { params }) => (e && e.key === params.event.key ? withResponse(e, params.status) : e));
$opened.reset(duplicated);
$mode.on(duplicated, () => "edit");

sample({
  clock: eventOpened,
  filter: (e) => Boolean(e.recurringEventId),
  // Stryker disable next-line StringLiteral: the filter above lets through only an event with a series
  fn: (e) => ({ calendarId: e.calendarId, id: e.recurringEventId ?? "", day: e }),
  target: loadSeriesFx,
});

/** what earlier saves left in Google: the form needs it, whatever is typed there */
const leftInGoogle = (d: EventDraft | null): Partial<EventDraft> =>
  d ? { creation: d.creation, splitSeries: d.splitSeries, movingTo: d.movingTo, unanswered: d.unanswered, answersBack: d.answersBack, mayBeBack: d.mayBeBack, sentRecurrences: d.sentRecurrences } : {};

// "Cancel" in the form of an existing event restores the original values
sample({
  clock: editCancelled,
  source: { opened: $opened, series: $series, draft: $draft },
  filter: ({ opened }) => Boolean(opened),
  fn: ({ opened, series, draft }) => {
    const e = opened as CalendarEvent;
    const own = series && e.recurringEventId && sameSeries(series, { calendarId: e.calendarId, id: e.recurringEventId });
    return { ...fromEvent(e, own ? series.lines : null), ...leftInGoogle(draft) };
  },
  target: $draft,
});

const $defaultCalendarId = $writableCalendars.map((list) => list[0]?.id ?? "");

/** The form of a new event was opened before the calendars came: it goes to the one it shows, the first */
const calendarCame = combine($draft, $defaultCalendarId, (draft, first) => (draft && !draft.calendarId ? first : "")).updates.filter({ fn: Boolean });
sample({ clock: calendarCame, fn: (calendarId) => ({ calendarId }), target: draftChanged });

/** The form of a new event waited for a new sign-in, and it was to another account: the calendar of the expired one is
 *  no longer in the list, so the form goes to one of the account signed in to, once its calendars are here, unless the
 *  person chooses one first */
const $formGoesTo = createStore<string | null>(null)
  .on(sample({
    clock: signInFx.doneData,
    source: { draft: $draft, active: $activeAccounts },
    fn: ({ draft, active }, email) => {
      const account = draft && !draft.id ? splitRef(draft.calendarId).account : "";
      return account && account.toLowerCase() !== email.toLowerCase() && !active.includes(account) ? email.toLowerCase() : null;
    },
  }), (_, email) => email)
  .reset([slotClicked, createClicked, draftOpened, editorClosed, saved, draftChanged.filter({ fn: ({ calendarId }) => calendarId !== undefined })]);
sample({
  clock: sample({
    clock: accountsListed,
    source: { draft: $draft, goesTo: $formGoesTo, writable: $writableCalendars },
    fn: ({ draft, goesTo, writable }) =>
      draft && !writable.some((c) => c.id === draft.calendarId) ? writable.find((c) => c.account.toLowerCase() === goesTo) : undefined,
  }).filterMap((calendar) => calendar && { calendarId: calendar.id }),
  target: draftChanged,
});

sample({
  clock: slotClicked,
  source: $defaultCalendarId,
  fn: (calendarId, { start, allDay }) => newDraft(calendarId, start, Boolean(allDay)),
  target: $draft,
});

sample({
  clock: createClicked,
  source: $defaultCalendarId,
  fn: (calendarId) => newDraft(calendarId, nextHalfHour(), false),
  target: $draft,
});

/** the question of which series occurrences to apply save or delete to is open */
export const $askScope = createStore<"save" | "delete" | null>(null)
  // not via scopeChosen: the answer is still needed to pick save or delete.
  // A change in the form withdraws the question: Save checks the form again
  .reset([saveFx, deleteRequested, scopeCancelled, draftChanged, eventOpened, slotClicked, createClicked, draftOpened, editClicked, editCancelled, editorClosed, duplicated]);

/** the rule in the form was changed: then editing is possible only for "this and following" */
export const $recurrenceEdited = $draft.map((d) => (d ? recurrenceEdited(d) : false));

/** Where the open occurrence of a meeting that is also in another account's calendar stands in its series: "unknown"
 *  while the series start is loading or failed to load; null for any other event */
export const $sharedOccurrence = combine($draft, $series, (d, series): "first" | "later" | "unknown" | null => {
  if (!d?.recurringEventId || !d.alsoIn?.length) return null;
  const own = series && sameSeries(series, { calendarId: d.originalCalendarId ?? d.calendarId, id: d.recurringEventId });
  if (!own || !series.start) return "unknown";
  return laterOccurrence(d, series.start) ? "later" : "first";
});

/** "This and following" from a later occurrence of such a meeting would start a new series in this account only, the
 *  other account would keep the old one, and the meeting would show twice. Only this event is changed from it, the whole
 *  series from the first one; while the series start is unknown the occurrence counts as a later one */
export const $onlyThisOccurrence = $sharedOccurrence.map((at) => at === "later" || at === "unknown");

export const $editorError = createStore<string | null>(null)
  .on([saveFailedHere, rsvpFx.failData], (_, e) => e.message)
  .reset([eventOpened, slotClicked, createClicked, draftOpened, editClicked, editCancelled, editorClosed, saveFx, deleteRequested, duplicated, languageChanged, calendarCame]);

// deletion goes to Google when the card is already closed: its error goes to the bar above the calendar
export const $busy = sample({
  source: { save: saveFx.pending, rsvp: rsvpFx.pending },
  fn: ({ save, rsvp }) => save || rsvp,
});

// the text is in the language of the moment Save is pressed
sample({
  clock: sample({ clock: saveClicked, source: $draft, fn: (d) => d && validate(d) }),
  filter: Boolean,
  target: $editorError,
});

const $valid = $draft.map((d) => Boolean(d) && validate(d as EventDraft) === null);
const $canSave = combine($valid, $busy, (valid, busy) => valid && !busy);

// series occurrence: first ask which occurrences to apply to
sample({
  clock: saveClicked,
  source: { draft: $draft, ok: $canSave },
  // Stryker disable next-line OptionalChaining: a form that can be saved has a draft
  filter: ({ draft, ok }) => ok && Boolean(draft?.recurringEventId),
  fn: () => "save" as const,
  target: $askScope,
});

sample({
  clock: saveClicked,
  source: { draft: $draft, ok: $canSave },
  // Stryker disable next-line OptionalChaining: a form that can be saved has a draft
  filter: ({ draft, ok }) => ok && !draft?.recurringEventId,
  fn: ({ draft }) => ({ draft: draft as EventDraft, scope: "this" as const }),
  target: saveFx,
});

sample({
  clock: deleteClicked,
  source: { draft: $draft, busy: $busy },
  filter: ({ draft, busy }) => Boolean(draft?.id && draft.recurringEventId) && !busy,
  fn: () => "delete" as const,
  target: $askScope,
});

sample({
  clock: deleteClicked,
  source: { draft: $draft, busy: $busy, event: $opened },
  filter: ({ draft, busy, event }) => Boolean(draft?.id && event && !draft.recurringEventId) && !busy,
  fn: ({ event }) => ({ scope: "this" as const, event: event as CalendarEvent }),
  target: deleteRequested,
});

const $followingEndsBeforeStart = $draft.map((d) => Boolean(d && seriesEndsBeforeStart(d)));

sample({
  clock: scopeChosen,
  source: { ask: $askScope, late: $followingEndsBeforeStart },
  filter: ({ ask, late }, scope) => ask === "save" && scope === "following" && late,
  fn: () => t.errors.repeatEndsBeforeStart,
  target: $editorError,
});

// the draft is checked again: the question doesn't let an invalid form through
sample({
  clock: scopeChosen,
  source: { ask: $askScope, draft: $draft, ok: $canSave, onlyThis: $onlyThisOccurrence, late: $followingEndsBeforeStart },
  filter: ({ ask, draft, ok, onlyThis, late }, scope) =>
    ask === "save" && Boolean(draft) && ok && !(scope === "following" && (onlyThis || late)),
  fn: ({ draft }, scope) => ({ draft: draft as EventDraft, scope }),
  target: saveFx,
});

sample({
  clock: scopeChosen,
  source: { ask: $askScope, event: $opened },
  filter: ({ ask, event }) => ask === "delete" && event !== null,
  fn: ({ event }, scope) => ({ scope, event: event as CalendarEvent }),
  target: deleteRequested,
});

sample({ clock: eventMoved, target: moveFx });
sample({ clock: [saveFx, deleteRequested, moveFx, patchFx, rsvpFx], fn: () => undefined, target: actionStarted });
sample({
  clock: eventMoved,
  fn: ({ event, start, end }) => ({ key: event.key, start, end }),
  target: eventShifted,
});
// on error the event returns to its place after reloading
sample({
  clock: moveFx.failData,
  fn: (e) => t.errors.moveFailed(e.message),
  target: actionFailed,
});

sample({
  clock: eventPatched,
  fn: ({ event, patch }) => ({ draft: { ...fromEvent(event), ...patch, id: event.id }, patch }),
  target: patchFx,
});
sample({ clock: patchFx.failData, fn: (e) => t.errors.changeFailed(e.message), target: actionFailed });
sample({
  clock: copiesNotMarked,
  fn: notMarkedText,
  target: actionFailed,
});
/** days deleted from the series that the save could not keep away for certain: the nearest ones ahead are named */
const NAMED = 3;
const inWords = (day: Date): string => (day.getFullYear() === new Date().getFullYear() ? formatDayMonth : formatDayMonthYear)(day);
const daysInWords = (days: Date[]): string => {
  const today = startOfDay(new Date());
  const ahead = [...new Set(days.filter((day) => day >= today).sort((a, b) => a.getTime() - b.getTime()).map(inWords))];
  return ahead.slice(0, NAMED).join(", ") + (ahead.length > NAMED ? ` +${ahead.length - NAMED}` : "");
};
type Doubts = { draft: EventDraft; days: Date[] };
const doubtsOf = (draft: EventDraft, error: AppError): Doubts => {
  // Stryker disable next-line ArrayDeclaration: the text Stryker puts in is no day
  const days = { ...draft, ...error.draft }.mayBeBack ?? [];
  return { draft, days: days.map((day) => instant(day) as Date) };
};
const isSignedIn = (accounts: { email: string }[], draft: EventDraft): boolean => accounts.some(({ email }) => email === splitRef(draft.calendarId).account);
/** a failed save may have reached Google: its days are told by the one sent again, or once its form is gone */
const $doubts = createStore<Doubts | null>(null)
  .on(saveFx.fail, (_, { params, error }) => doubtsOf(params.draft, error))
  .on($accounts, (doubts, accounts) => (doubts && isSignedIn(accounts, doubts.draft) ? doubts : null))
  .reset(saveFx.done);
/** told now or never: by the time of another form the account may have signed out and in again */
const doubtsOver = sample({ clock: saveOver, source: $doubts });
const mayBeBack = sample({
  clock: merge([
    // Stryker disable next-line ArrayDeclaration: the text Stryker puts in is before any day
    saveFx.done.map(({ params, result: { mayBeBack: days = [] } = {} }): Doubts => ({ draft: params.draft, days })),
    doubtsOver.filterMap((doubts) => doubts ?? undefined),
  ]),
  source: $accounts,
  // the answer may come after the sign-out
  filter: (accounts, { draft }) => isSignedIn(accounts, draft),
  fn: (_, { draft, days }) => ({ account: splitRef(draft.calendarId).account, title: titleOf(draft), dates: daysInWords(days) }),
}).filterMap(({ account, title, dates }) => (dates ? { account, message: t.errors.deletedMayBeBack(title, dates) } : undefined));
$doubts.reset(doubtsOver);
sample({ clock: mayBeBack, fn: ({ message }) => message, target: actionFailed });
// signed out, the account may still be in the list when the answer comes
// Stryker disable next-line StringLiteral,ObjectLiteral: until a day is named there is no such account and no such message
const $named = createStore({ account: "", message: "" }).on(mayBeBack, (_, named) => named);
sample({
  clock: $accounts,
  source: $named,
  filter: ({ account }, accounts) => !accounts.some(({ email }) => email === account),
  fn: ({ message }) => [message],
  target: actionRecovered,
});
sample({ clock: [saveFx.done, moveFx.finally, rsvpFx.done, patchFx.finally], target: rereadRequested });
/** a write that failed has changed something before that */
const $partDone = createStore(false).on(changePutIn, () => true).reset([saveFx, rsvpFx]);
// a part of the save may be done, or Google has another event or series than the screen
sample({
  clock: merge([saveFx.failData, rsvpFx.failData]),
  source: $partDone,
  filter: (partDone, e) => partDone || Boolean(e.draft) || alreadyGone(e) || e.kind === "series_changed",
  fn: () => undefined,
  target: rereadRequested,
});
// UI errors during save (Rust logs Google responses) go to the log
for (const [name, fx] of [["save", saveFx], ["move", moveFx]] as const) {
  fx.failData.watch((e) => e.kind === "other" && logError(`${name} event failed`, e));
}
copiesNotMarked.watch((failed) => {
  for (const { error } of failed) if (error.kind === "other") logError("mark of a meeting copy failed", error);
});

saveFx.done.watch(({ params }) => {
  if (!params.draft.id) track("event_created", { via: "form" });
  else if (!sendsNothing(params.draft, params.scope)) track("event_changed", {});
});
moveFx.done.watch(() => track("event_changed", {}));
patchFx.done.watch(() => track("event_changed", {}));

sample({
  clock: [saveFx.failData, markCopyError, moveFx.failData, loadSeriesFx.failData, rsvpFx.failData],
  filter: (e) => e.kind === "not_signed_in",
  target: sessionLost,
});

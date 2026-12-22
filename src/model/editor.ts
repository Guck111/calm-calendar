import { keepWindowWhile } from "../shared/api/session";
import { combine, createEffect, createEvent, createStore, sample } from "effector";
import { logError } from "../shared/lib/log";
import { track } from "../shared/telemetry";
import { t } from "../shared/i18n";
import {
  bodyBaseline,
  deleteOccurrence,
  deletedCopies,
  draftInstant,
  draftRule,
  draftZone,
  laterOccurrence,
  loadSeries,
  moveEvent,
  occurrenceStart,
  movedTo,
  onlyCopiesFailed,
  patchEvent,
  recurrenceEdited,
  respondToEvent,
  saveEditedEvent,
  savedInQuiet,
  sendsNothing,
  splitRef,
  withChosenRecurrence,
  withResponse,
  type CopyNotMarked,
  type DeleteResult,
  type ResponseStatus,
  type SaveOutcome,
  type SeriesInfo,
} from "../shared/api/calendar";
import { wallClock } from "../shared/lib/tz";
import type { AppError, CalendarEvent, EventDraft, EventTime, Scope } from "../shared/api/types";
import {
  addDays,
  addMinutes,
  combineDateTime,
  daysBetween,
  fromDateKey,
  localTimeZone,
  toDateKey,
  toTimeKey,
} from "../shared/lib/date";
import { buildRecurrence, followStart, parseRecurrence } from "../shared/lib/rrule";
import { overLimit } from "../shared/api/bridge";
import { broadcast } from "../shared/api/bus";
import { $activeAccounts, sessionLost, signInFx } from "./auth";
import { $calendarById, $writableCalendars, accountsListed } from "./calendars";
import { actionFailed, actionStarted, calendarsTouched, deleteKey, deletionSaved, eventShifted, rereadRequested, type Hidden, type HiddenCopy } from "./events";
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
export const rsvpFx = createEffect<{ event: CalendarEvent; status: ResponseStatus }, void, AppError>(({ event, status }) =>
  respondToEvent(event, status),
);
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
export const moveFx = createEffect<{ event: CalendarEvent; start: Date; end: Date }, void, AppError>(
  ({ event, start, end }) => moveEvent({ ...fromEvent({ ...event, start, end }), id: event.id }),
);
/** resent: one of the deletions left from before, sent one after another: the events are read again after the last one */
type Deletion = Change & { resent?: true };
export const deleteFx = createEffect<Deletion, DeleteResult | undefined, AppError>(({ draft, scope }) => deleteOccurrence(draft, scope));
/** Deletion chosen: the card closes, the event disappears from the screen, and goes to Google
 *  when the "Undo" bar disappears (model/undo.ts) */
export const deleteRequested = createEvent<Change & { event: CalendarEvent }>();

/** a single field without the form (Ctrl+K menu: Google Meet, color); for a series — only this occurrence */
export const eventPatched = createEvent<{ event: CalendarEvent; patch: Partial<EventDraft> }>();
export const patchFx = createEffect<{ draft: EventDraft & { id: string }; patch: Partial<EventDraft> }, void, AppError>(
  ({ draft, patch }) => patchEvent(draft, Object.keys(patch) as (keyof EventDraft)[]),
);

/** the series rule and start are stored on the master event: load them when an occurrence is opened */
export const loadSeriesFx = createEffect<{ calendarId: string; id: string }, SeriesInfo, AppError>(({ calendarId, id }) =>
  loadSeries(calendarId, id),
);

/** Series id alone doesn't tell series apart: copies of one invitation in calendars of different accounts share it */
export const sameSeries = (a: { calendarId: string; id: string }, b: { calendarId: string; id: string }): boolean =>
  a.calendarId === b.calendarId && a.id === b.id;

/** rule and start of the currently open series: lines and start are null while loading and on error */
export const $series = createStore<{
  calendarId: string;
  id: string;
  lines: string[] | null;
  start: EventTime | null;
  failed: boolean;
} | null>(null)
  .on(loadSeriesFx, (_, { calendarId, id }) => ({ calendarId, id, lines: null, start: null, failed: false }))
  .on(loadSeriesFx.done, (state, { params, result }) =>
    state && sameSeries(state, params) ? { ...state, lines: result.recurrence, start: result.start } : state,
  )
  .on(loadSeriesFx.fail, (state, { params }) => (state && sameSeries(state, params) ? { ...state, failed: true } : state));

/** Draft from an event. Time in the form follows the event's time zone clock, so that on save
 *  and drag the time zone from Google isn't replaced with the system one */
export const fromEvent = (e: CalendarEvent, series?: string[] | null): EventDraft => {
  const draft = eventDraft(e, series);
  return { ...draft, baseline: bodyBaseline(draft) };
};

const eventDraft = (e: CalendarEvent, series?: string[] | null): EventDraft => {
  const zone = e.timeZone ?? localTimeZone();
  // all-day event — just dates, it needs no time zone
  const start = e.allDay ? e.start : wallClock(e.start, zone);
  const end = e.allDay ? addDays(e.end, -1) : wallClock(e.end, zone);
  return {
    id: e.id,
    originalCalendarId: e.calendarId,
    calendarId: e.calendarId,
    title: e.title,
    allDay: e.allDay,
    startDate: toDateKey(start),
    startTime: toTimeKey(start),
    // in the form the last day of an all-day event is shown inclusive
    endDate: toDateKey(end),
    endTime: toTimeKey(end),
    timeZone: zone,
    ...(e.allDay ? {} : { originalTimes: { zone, start: e.start, end: e.end } }),
    ...(e.endTimeZone ? { endTimeZone: e.endTimeZone } : {}),
    location: e.location ?? "",
    description: e.description ?? "",
    recurrence: e.recurringEventId ? (series ?? []) : [],
    originalRecurrence: e.recurringEventId ? (series ?? undefined) : [],
    recurringEventId: e.recurringEventId,
    originalStart: e.originalStart,
    htmlLink: e.htmlLink,
    // write the field to Google only if travel time exists or was changed
    ...(e.travelMinutes ? { travelMinutes: e.travelMinutes } : {}),
    ...(e.remindInQuiet ? { remindInQuiet: true } : {}),
    ...(e.alsoIn ? { alsoIn: e.alsoIn } : {}),
    // only the organizer changes the guest list; for someone else's meeting leave it alone
    ...(e.organizerSelf !== false ? { guests: e.attendees ?? [] } : {}),
    // attachments of someone else's meeting are changed by its organizer
    ...(e.organizerSelf !== false ? { attachments: e.attachments ?? [] } : {}),
    colorId: e.colorId ?? "",
    // a video meeting can be added only if there isn't one yet
    ...(e.meeting ? {} : { addMeet: false }),
    reminders: e.reminders ?? "default",
    ...(e.emailReminders?.length ? { emailReminders: e.emailReminders } : {}),
  };
};

/** Event copy is a new event with the same fields. A series occurrence is copied as one event,
 *  the old video meeting and guest responses are not carried over: the account itself becomes the organizer of the copy.
 *  An event from a read-only calendar is copied into the first writable calendar */
export const duplicateDraft = (e: CalendarEvent, writable: string[]): EventDraft => {
  const draft: EventDraft = { ...fromEvent(e) };
  delete draft.id;
  delete draft.originalCalendarId;
  delete draft.recurringEventId;
  delete draft.originalStart;
  delete draft.originalRecurrence;
  delete draft.htmlLink;
  delete draft.baseline;
  delete draft.alsoIn;
  return {
    ...draft,
    calendarId: writable.includes(e.calendarId) ? e.calendarId : (writable[0] ?? e.calendarId),
    recurrence: [],
    guests: (e.attendees ?? [])
      .filter((a) => !a.self)
      .map((a) => ({ email: a.email, ...(a.displayName ? { displayName: a.displayName } : {}) })),
    addMeet: false,
    // the copy has the same attachments; they must be sent along with the new event
    attachmentsChanged: Boolean(e.attachments?.length),
    attachments: e.attachments ?? [],
  };
};

const newDraft = (calendarId: string, start: Date, allDay: boolean): EventDraft => {
  const end = addMinutes(start, 60);
  return {
    calendarId,
    title: "",
    allDay,
    startDate: toDateKey(start),
    startTime: toTimeKey(start),
    endDate: toDateKey(allDay ? start : end),
    endTime: toTimeKey(end),
    timeZone: localTimeZone(),
    location: "",
    description: "",
    recurrence: [],
    guests: [],
    addMeet: false,
    attachments: [],
    reminders: "default",
  };
};

/** the nearest half hour from now */
const nextHalfHour = (): Date => {
  const d = new Date();
  d.setSeconds(0, 0);
  d.setMinutes(d.getMinutes() < 30 ? 30 : 60);
  return d;
};

export const draftStart = (d: EventDraft): Date =>
  d.allDay ? fromDateKey(d.startDate) : combineDateTime(d.startDate, d.startTime);

/** A regular event's rule follows its start: "every Wednesday" → "every Thursday".
 *  An unedited rule of a series occurrence is left alone: moving one occurrence doesn't change it */
const followRule = (prev: EventDraft, next: EventDraft): EventDraft => {
  if (next.recurringEventId && !recurrenceEdited(prev)) return next;
  const { rule, extra } = parseRecurrence(next.recurrence, draftStart(prev), draftZone(prev));
  if (!rule) return next;
  const start = draftStart(next);
  return withChosenRecurrence({
    ...next,
    recurrence: buildRecurrence(followStart(rule, draftStart(prev), start), extra, start, next.allDay, draftZone(next)),
  });
};

/** Unmarking writes "off" only for an event saved with the mark: otherwise Google has nothing to change */
export const remindInQuietChange = (draft: EventDraft, on: boolean): Pick<EventDraft, "remindInQuiet"> => ({
  remindInQuiet: on ? true : savedInQuiet(draft) ? false : undefined,
});

/** If the start is moved past the end, the end follows, keeping the duration.
 *  Changing the time zone keeps the clock in the form as is (as in Google), and the separate end time zone is dropped */
export const applyChange = (draft: EventDraft, patch: Partial<EventDraft>): EventDraft => {
  // minutes before a timed start and before the midnight of an all-day event are different times of day
  // (no reminder and the calendar's reminders mean the same for both kinds and stay)
  const ownTimes = Array.isArray(draft.reminders) && draft.reminders.length > 0;
  const otherKind = "allDay" in patch && patch.allDay !== draft.allDay && ownTimes && !("reminders" in patch);
  const next: EventDraft = {
    ...draft,
    ...patch,
    ...("attachments" in patch ? { attachmentsChanged: true } : {}),
    ...(otherKind ? { reminders: "default" } : {}),
  };
  if ("timeZone" in patch && patch.timeZone !== draft.timeZone) {
    delete next.endTimeZone;
    return followRule(draft, next);
  }
  if ("recurrence" in patch) return withChosenRecurrence(next);
  const startChanged = "startDate" in patch || "startTime" in patch;
  if (!startChanged) return "allDay" in patch ? followRule(draft, next) : next;

  if (next.allDay) {
    if (!validDate(next.startDate)) return next;
    const span = daysBetween(fromDateKey(draft.startDate), fromDateKey(draft.endDate));
    const start = fromDateKey(next.startDate);
    return followRule(draft, { ...next, endDate: toDateKey(addDays(start, Math.max(0, span))) });
  }
  // the start is being typed or was cleared: the end stays as is, validate() will show the error
  if (!validDate(next.startDate) || (!next.allDay && !validTime(next.startTime))) return next;
  const oldStart = combineDateTime(draft.startDate, draft.startTime);
  const oldEnd = combineDateTime(draft.endDate, draft.endTime);
  const span = (oldEnd.getTime() - oldStart.getTime()) / 60_000;
  const duration = Number.isFinite(span) ? Math.max(15, span) : 60;
  const end = addMinutes(combineDateTime(next.startDate, next.startTime), duration);
  return followRule(draft, { ...next, endDate: toDateKey(end), endTime: toTimeKey(end) });
};

/** "2026-02-30" is not a date: Date would quietly turn it into March 2 */
const validDate = (key: string): boolean => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
};

const validTime = (key: string): boolean => {
  const m = /^(\d{2}):(\d{2})$/.exec(key);
  return Boolean(m && +m[1] <= 23 && +m[2] <= 59);
};

/** the time zone clock never shows this time (the hour skipped when switching to summer time) */
const skippedTime = (d: EventDraft, bound: "start" | "end"): boolean => {
  // the form shows both start and end by the clock of the draft time zone
  const wall = wallClock(draftInstant(d, bound), draftZone(d));
  return toDateKey(wall) !== d[`${bound}Date`] || toTimeKey(wall) !== d[`${bound}Time`];
};

const seriesEndsBeforeStart = (d: EventDraft): boolean => {
  const { rule } = draftRule(d);
  return rule?.end.kind === "until" && rule.end.date < d.startDate;
};

export const validate = (d: EventDraft): string | null => {
  if (!d.calendarId) return t.errors.noWritableCalendar;
  if (!validDate(d.startDate) || !validDate(d.endDate)) return t.errors.checkDateTime;
  if (!d.allDay && (!validTime(d.startTime) || !validTime(d.endTime))) return t.errors.checkDateTime;
  if (!d.allDay && (skippedTime(d, "start") || skippedTime(d, "end"))) return t.errors.checkDateTime;
  const start = d.allDay ? fromDateKey(d.startDate) : draftInstant(d, "start");
  const end = d.allDay ? fromDateKey(d.endDate) : draftInstant(d, "end");
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return t.errors.checkDateTime;
  if (d.allDay ? end < start : end <= start) return t.errors.endBeforeStart;
  if ((!d.recurringEventId || recurrenceEdited(d)) && seriesEndsBeforeStart(d)) return t.errors.repeatEndsBeforeStart;
  return null;
};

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
const leftByFailedSave = saveFailedHere.filterMap((e) => e.draft);
// the form is already closed: the error goes to the bar above the calendar
sample({
  clock: saveFx.failData,
  source: { session: $editorSession, saving: $savingSession },
  filter: (s) => !sameForm(s),
  fn: (_, e) => t.errors.changeFailed(e.message),
  target: actionFailed,
});

/** event opened for viewing (before switching to edit) */
export const $opened = createStore<CalendarEvent | null>(null)
  .on(eventOpened, (_, e) => e)
  .on(leftByFailedSave, (e, { originalCalendarId }) => (e && originalCalendarId ? movedTo(e, originalCalendarId) : e))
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
  .on(loadSeriesFx.done, (d, { params, result }) =>
    d &&
    d.recurringEventId &&
    sameSeries({ calendarId: d.originalCalendarId ?? d.calendarId, id: d.recurringEventId }, params) &&
    d.originalRecurrence === undefined
      ? { ...d, recurrence: result.recurrence, originalRecurrence: result.recurrence }
      : d,
  )
  .on(leftByFailedSave, (d, left) => ({ ...(d as EventDraft), ...left }))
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
  fn: (e) => ({ calendarId: e.calendarId, id: e.recurringEventId ?? "" }),
  target: loadSeriesFx,
});

/** what earlier saves left in Google: the form needs it, whatever is typed there */
const leftInGoogle = (d: EventDraft | null): Partial<EventDraft> =>
  d ? { creation: d.creation, splitSeries: d.splitSeries, movingTo: d.movingTo, answersBack: d.answersBack } : {};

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
  .reset([eventOpened, slotClicked, createClicked, draftOpened, editClicked, editCancelled, editorClosed, saveFx, deleteRequested, duplicated, languageChanged]);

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
  filter: ({ draft, ok }) => ok && Boolean(draft?.recurringEventId),
  fn: () => "save" as const,
  target: $askScope,
});

sample({
  clock: saveClicked,
  source: { draft: $draft, ok: $canSave },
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
  filter: ({ draft, busy, event }) => Boolean(draft?.id && event) && !draft?.recurringEventId && !busy,
  fn: ({ draft, event }) => ({ draft: draft as EventDraft, scope: "this" as const, event: event as CalendarEvent }),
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
  source: { ask: $askScope, draft: $draft, event: $opened },
  filter: ({ ask, draft, event }) => ask === "delete" && Boolean(draft && event),
  fn: ({ draft, event }, scope) => ({ draft: draft as EventDraft, scope, event: event as CalendarEvent }),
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
// on delete error the event returns to the screen after reloading; one Google refused for too many requests goes again
// by itself (model/undo.ts), so nothing failed yet
export const deleteFailure = (e: AppError): string => {
  if (e.kind === "series_changed") return e.account ? t.errors.copySeriesChanged(e.account, e.message) : e.message;
  return e.account ? t.errors.deleteCopyFailed(e.account, e.message) : t.errors.deleteFailed(e.message);
};
/** deletion of one event in one calendar: key for the log, retry and hidden-on-screen */
export const deletionKey = (c: Change): string => deleteKey(c.draft.originalCalendarId ?? c.draft.calendarId, c.draft.id as string);

/** what to hide on screen: a single event or series occurrences from this time on, with the copies deleted along */
export const hiddenFor = ({ draft, scope }: Change): Hidden => {
  const inCalendar = (calendarId: string, id: string, recurringEventId?: string): HiddenCopy =>
    scope === "following" && recurringEventId
      ? { calendarId, recurringEventId, from: occurrenceStart({ start: draftStart(draft), originalStart: draft.originalStart, timeZone: draft.timeZone }) }
      : { calendarId, id };
  return {
    key: deletionKey({ draft, scope }),
    ...inCalendar(draft.originalCalendarId ?? draft.calendarId, draft.id as string, draft.recurringEventId),
    copies: deletedCopies(draft).map((copy) => inCalendar(copy.calendarId, copy.id, copy.recurringEventId)),
  };
};

const toldBySplit = (e: AppError): boolean => e.splitHere === true;
sample({ clock: deleteFx.failData.filter({ fn: (e) => !toldBySplit(e) && !overLimit(e) }), fn: deleteFailure, target: actionFailed });
// before the reload: it takes the events as they are now
sample({ clock: deleteFx.done, fn: ({ params }) => hiddenFor(params), target: deletionSaved });
sample({
  clock: deleteFx.fail.filter({ fn: ({ error }) => onlyCopiesFailed(error) }),
  // Stryker disable next-line ArrayDeclaration: the text Stryker puts in is a copy in no calendar, so it hides nothing
  fn: ({ params }) => ({ ...hiddenFor(params), copies: [] }),
  target: deletionSaved,
});
// Google may take the copies in the user's other accounts away too, and no event tells of it
sample({
  clock: deleteFx.finally,
  fn: ({ params }) => ({ calendarIds: (params.draft.alsoIn ?? []).map((copy) => copy.calendarId) }),
  target: calendarsTouched,
});
const sentAlone = ({ params }: { params: Deletion }): boolean => !params.resent;
sample({ clock: [saveFx.done, deleteFx.finally.filter({ fn: sentAlone }), moveFx.finally, rsvpFx.done, patchFx.finally], target: rereadRequested });
const mayHaveChanged = saveFx.failData.filter({ fn: (e) => Boolean(e.draft) });
sample({ clock: mayHaveChanged, fn: () => undefined, target: rereadRequested });
mayHaveChanged.watch(() => broadcast("events-changed", { from: "main" }));
patchFx.done.watch(() => broadcast("events-changed", { from: "main" }));
rsvpFx.done.watch(() => broadcast("events-changed", { from: "main" }));
moveFx.done.watch(() => broadcast("events-changed", { from: "main" }));
// UI errors during save (Rust logs Google responses) go to the log
for (const [name, fx] of [["save", saveFx], ["delete", deleteFx], ["move", moveFx]] as const) {
  fx.failData.watch((e) => e.kind === "other" && logError(`${name} event failed`, e));
}
copiesNotMarked.watch((failed) => {
  for (const { error } of failed) if (error.kind === "other") logError("mark of a meeting copy failed", error);
});

// the widget will reload events
saveFx.done.watch(() => broadcast("events-changed", { from: "main" }));
saveFx.done.watch(({ params }) => {
  if (!params.draft.id) track("event_created", { via: "form" });
  else if (!sendsNothing(params.draft, params.scope)) track("event_changed", {});
});
moveFx.done.watch(() => track("event_changed", {}));
patchFx.done.watch(() => track("event_changed", {}));
deleteFx.done.watch(() => track("event_deleted", {}));
deleteFx.failData.filter({ fn: onlyCopiesFailed }).watch(() => track("event_deleted", {}));
deleteFx.failData
  .filter({ fn: (e) => e.kind === "series_changed" && !e.account && !toldBySplit(e) })
  .watch(() => track("pending_delete", { outcome: "dropped_series_cut" }));
deleteFx.done.filter({ fn: sentAlone }).watch(() => broadcast("events-changed", { from: "main" }));
const someCopyMayBeGone = ({ params }: { params: Change }): boolean => deletedCopies(params.draft).length > 0;
deleteFx.fail.filter({ fn: someCopyMayBeGone }).watch(() => broadcast("events-changed", { from: "main" }));

sample({
  clock: [saveFx.failData, markCopyError, deleteFx.failData, moveFx.failData, loadSeriesFx.failData, rsvpFx.failData],
  filter: (e) => e.kind === "not_signed_in",
  target: sessionLost,
});

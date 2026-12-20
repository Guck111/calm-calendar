import { combine, createEffect, createEvent, createStore, merge, sample } from "effector";
import { t } from "../shared/i18n";
import { occurrenceStart, splitRef } from "../shared/api/calendar";
import { forgetFeeds } from "../shared/api/feeds";
import { loadEvents, type LoadedEvents } from "../shared/api/load";
import type { AppError, Calendar, CalendarEvent } from "../shared/api/types";
import type { DateRange } from "../shared/lib/date";
import { findConflicts, type Conflicts } from "../shared/lib/conflicts";
import { logError } from "../shared/lib/log";
import { track } from "../shared/telemetry";
import { DEMO } from "../shared/api/demo";
import { $demo, $signedIn, $statusError, $statusUnread, fetchStatusFx, sessionLost, signOutFx } from "./auth";
import { $calendarById, $failedAccounts, $visibleCalendars, calendarsFailed, calendarsRequested, fetchCalendarsFx } from "./calendars";
import { $cachedEventsAt, oldest } from "./connection";
import { $lang, languageChanged } from "./locale";
import { $range } from "./view";

/** reload calendars and events ("refresh" button, returning to the window) */
export const refreshRequested = createEvent();
/** reload events only (after save or delete) */
export const reloadRequested = createEvent();

type Request = { calendars: Calendar[]; range: DateRange; id: number };
type Result = LoadedEvents & { id: number };

export const fetchEventsFx = createEffect<Request, Result, AppError>(async ({ calendars, range, id }) => ({
  ...(await loadEvents(calendars, range)),
  id,
}));

/** an action on an event failed — show it in the error bar */
export const actionFailed = createEvent<string>();
/** an action on events, tasks or files started: the error of the previous one is no longer true */
export const actionStarted = createEvent();
/** the bar of an action error is closed */
export const actionErrorClosed = createEvent();
/** the failed action went through later: its error is no longer true */
export const actionRecovered = createEvent<string[]>();

/** the event is already moved on screen, before Google responds */
export const eventShifted = createEvent<{ key: string; start: Date; end: Date }>();

/** Events deleted on screen but not yet in Google (while "Undo" is visible):
 *  a single event or series occurrences from this time on ("this and following") */
export type Hidden = { key: string; calendarId: string } & ({ id: string } | { recurringEventId: string; from: Date });

/** Deletion key: calendar and event id. The id alone isn't enough: an invitation has copies in calendars of different
 *  accounts with the same id */
export const deleteKey = (calendarId: string, id: string): string => `${calendarId}\u0000${id}`;

export const hides = (h: Hidden, e: CalendarEvent): boolean =>
  e.calendarId === h.calendarId &&
  ("id" in h ? e.id === h.id : e.recurringEventId === h.recurringEventId && occurrenceStart(e) >= h.from);

export const eventsHidden = createEvent<Hidden>();
/** "Undo": events return to the screen, no need to hide them anymore */
export const eventsRestored = createEvent<{ hidden: Hidden; events: CalendarEvent[] }>();
/** the deletion reached Google (or didn't): from now on take the list as is */
export const hidingEnded = createEvent<string>();

/** What a sign-out of the account leaves; without one, of all, nothing */
const leftBy = <T>(account: string | void, list: T[], accountOf: (x: T) => string): T[] =>
  account ? list.filter((x) => accountOf(x) !== account) : [];

const $hidden = createStore<Hidden[]>([])
  .on(eventsHidden, (list, h) => [...list, h])
  .on(eventsRestored, (list, { hidden }) => list.filter((h) => h !== hidden))
  .on(hidingEnded, (list, key) => list.filter((h) => h.key !== key))
  .on(signOutFx.done, (list, { params: account }) => leftBy(account, list, (h) => splitRef(h.calendarId).account));

/** Number of the latest event request. A response to an older one is not applied: the week was already paged
 *  further, or the person signed out while it was on the way */
export const $eventsRequestId = createStore(0)
  .on(fetchEventsFx, (_, r) => r.id)
  .on(signOutFx, (id) => id + 1);

/** response to the latest request */
export const eventsLoaded = sample({
  clock: fetchEventsFx.doneData,
  source: $eventsRequestId,
  filter: (id, r) => r.id === id,
  fn: (_, r) => r,
});

const $cachedAt = createStore<Partial<Record<string, number>>>({})
  .on(eventsLoaded, (_, r) => r.cachedAt ?? {})
  .on(signOutFx.done, (ages, { params: account }) => (account ? { ...ages, [account]: undefined } : {}));
sample({ source: $cachedAt, fn: (ages) => oldest(...Object.values(ages)), target: $cachedEventsAt });

/** failure of the latest request; a late failure of an older one must not cover a week that already loaded */
export const eventsFailed = sample({
  clock: fetchEventsFx.fail,
  source: $eventsRequestId,
  filter: (id, { params }) => params.id === id,
  fn: (_, { error }) => error,
});

// hidden ones are not shown
const loaded = sample({
  clock: eventsLoaded,
  source: $hidden,
  fn: (hidden, r) => r.events.filter((e) => !hidden.some((h) => hides(h, e))),
});

export const $events = createStore<CalendarEvent[]>([])
  .on(eventShifted, (list, { key, start, end }) => list.map((e) => (e.key === key ? { ...e, start, end } : e)))
  .on(loaded, (_, events) => events)
  .on(eventsHidden, (list, h) => list.filter((e) => !hides(h, e)))
  .on(eventsRestored, (list, { events }) => [...list, ...events])
  .on(signOutFx.done, (list, { params: account }) => leftBy(account, list, (e) => e.account));

// the holidays of another language are another calendar: the old ones go before the new ones are loaded
$events.on(sample({ clock: languageChanged, source: $calendarById }), (list, byId) => list.filter((e) => byId.has(e.calendarId)));

/** overlaps of events from different accounts: event key → what it overlaps */
export const $conflicts = $events.map((list): Conflicts => findConflicts(list));

export const $loading = combine(fetchEventsFx.pending, fetchCalendarsFx.pending, (a, b) => a || b);

const $eventsError = createStore<string | null>(null)
  .on(eventsLoaded, (_, r) => (r.failed.length ? t.errors.calendarsFailed(r.failed.join(", ")) : null))
  .on(eventsFailed, (_, e) => e.message)
  .on(calendarsFailed, (_, e) => e.message)
  .reset([signOutFx.done, languageChanged]);

export const actionErrorsCleared = merge([actionStarted, actionErrorClosed, $range.updates, signOutFx.done, languageChanged]);
/** A failed action stays through the reloads and refreshes after it, until the next action starts, the bar is
 *  closed or the user moves to another period. Every failure of one action is kept, each once */
const $actionErrors = createStore<string[]>([])
  .on(actionFailed, (shown, m) => (shown.includes(m) ? shown : [...shown, m]))
  .on(actionRecovered, (shown, gone) => shown.filter((s) => !gone.includes(s)))
  .reset(actionErrorsCleared);
export const $actionError = $actionErrors.map((errors) => (errors.length ? errors.join(" · ") : null));

/** why the accounts could not be read, else the load error; if there is none but one of the accounts didn't respond,
 *  say which */
export const $loadError = combine($statusError, $eventsError, $failedAccounts, $lang, (status, error, accounts) =>
  status ?? error ?? (accounts.length ? t.errors.accountsFailed(accounts.join(", ")) : null),
);

sample({
  clock: [$range.updates, $visibleCalendars.updates, reloadRequested],
  source: { demo: $demo, signedIn: $signedIn, calendars: $visibleCalendars, range: $range, id: $eventsRequestId },
  filter: ({ signedIn, demo }) => signedIn || demo,
  fn: ({ calendars, range, id }) => ({ calendars, range, id: id + 1 }),
  target: fetchEventsFx,
});

// the new calendar list itself triggers event loading via $visibleCalendars
sample({ clock: refreshRequested, target: calendarsRequested });
sample({ clock: refreshRequested, source: $statusUnread, filter: Boolean, fn: () => undefined, target: fetchStatusFx });
// the names of the holidays and the order of the calendars are in the app language
sample({ clock: [languageChanged, signOutFx.fail], fn: () => undefined, target: refreshRequested });
// "Refresh" re-downloads .ics subscriptions too, without waiting for the cached copy to expire
refreshRequested.watch(forgetFeeds);
sample({ clock: signOutFx.failData, fn: (e) => t.errors.signOutFailed(e.message), target: actionFailed });
sample({ clock: signOutFx, fn: () => undefined, target: actionStarted });

sample({
  clock: [eventsFailed, calendarsFailed],
  filter: (e) => e.kind === "not_signed_in" || e.kind === "not_configured",
  target: sessionLost,
});

sample({ clock: eventsLoaded, filter: (r) => r.lost, target: sessionLost });

const $loadCounted = createStore(false);
const firstLoad = sample({
  clock: fetchEventsFx.done,
  source: $loadCounted,
  filter: (counted, { params, result }) =>
    !counted && result.failed.length < params.calendars.length && !result.lost && params.calendars[0].account !== DEMO,
});
$loadCounted.on(firstLoad, () => true);
firstLoad.watch(() => track("calendar_loaded", {}));

// failures of the UI itself (not Google responses — Rust logs those) go to the log
fetchEventsFx.failData.watch((e) => e.kind === "other" && logError("loading events failed", e));
fetchCalendarsFx.failData.watch((e) => e.kind === "other" && logError("loading calendars failed", e));

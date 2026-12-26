import { combine, createEffect, createEvent, createStore, merge, sample, type Store, type Unit } from "effector";
import { t } from "@/shared/i18n";
import { sameCalendar } from "@/shared/api/ref";
import type { TouchedCalendars } from "@/shared/api/event-requests";
import { isFrom, NO_VERSIONS, onEventsChanged, settled, versionsOf, type Come, type EventsChanged, type From } from "@/shared/api/changes";
import { keepInSaved, savedEvent } from "@/shared/api/saved-events";
import { onSameDays } from "@/shared/api/event-time";
import { forgetFeeds } from "@/shared/api/feeds";
import { changeEvents, covers, eventsFor, hasEventsFor, isIn, isRecent, loadEvents, type CalendarAnswers, type CalendarRange, type LoadedEvents, type Reading } from "@/shared/api/load";
import type { AppError, Calendar, CalendarEvent } from "@/shared/api/types";
import { affectedBy, affectedByWrite, placed, withChange, type EventsByCalendar } from "@/shared/api/written";
import { addDays, localTimeZone, type DateRange } from "@/shared/lib/date";
import { findConflicts, type Conflicts } from "@/shared/lib/conflicts";
import { whenPagingStops } from "@/shared/lib/paging";
import { logError } from "@/shared/lib/log";
import { track } from "@/shared/telemetry";
import { DEMO } from "@/shared/api/demo";
import { $accounts, $demo, $signedIn, $statusError, $statusUnread, fetchStatusFx, sessionLost, signOutFx } from "./auth";
import { $calendarById, $calendars, $failedAccounts, $visibleCalendars, calendarsFailed, calendarsRequested, fetchCalendarsFx } from "./calendars";
import { $cachedEventsAt, oldest } from "./connection";
import { $lang, languageChanged } from "./locale";
import { sameClock } from "@/shared/lib/tz";
import { $range, $view, systemZoneChanged } from "./view";

/** reload calendars and events ("refresh" button, returning to the window) */
export const refreshRequested = createEvent();
/** reload events only, of all calendars */
export const reloadRequested = createEvent();
/** an action on an event has ended: read again the calendars it may have changed, and those without an answer */
export const rereadRequested = createEvent();

type Request = { calendars: Calendar[]; range: DateRange; id: number; earlier?: CalendarAnswers; reading?: Reading };
type Result = LoadedEvents & { id: number; range?: DateRange };

export const fetchEventsFx = createEffect<Request, Result, AppError>(async ({ calendars, range, id, earlier, reading }) => ({
  ...(await loadEvents(calendars, range, earlier, reading)),
  id,
  range,
}));

/** an action on an event failed — show it in the error bar */
export const actionFailed = createEvent<string>();
/** an action on events, tasks or files started: the error of the previous one is no longer true */
export const actionStarted = createEvent();
/** the bar of an action error is closed */
export const actionErrorClosed = createEvent();
/** the failed action went through later: its error is no longer true */
export const actionRecovered = createEvent<string[]>();

type Shift = { key: string; start: Date; end: Date };
/** the event is already moved on screen, before Google responds */
export const eventShifted = createEvent<Shift>();
const shifted = (list: CalendarEvent[], { key, start, end }: Shift) => list.map((e) => (e.key === key ? { ...e, start, end } : e));

/** Events deleted on screen but not yet in Google (while "Undo" is visible):
 *  a single event or series occurrences from this time on ("this and following") */
export type Hidden = { key: string; copies: HiddenCopy[] } & HiddenCopy;
/** in one calendar; the copies of the meeting deleted with it are in others */
export type HiddenCopy = { calendarId: string } & ({ id: string } | { recurringEventId: string; from: From });

/** Deletion key: calendar and event id. The id alone isn't enough: an invitation has copies in calendars of different
 *  accounts with the same id */
export const deleteKey = (calendarId: string, id: string): string => `${calendarId}\u0000${id}`;

export const hides = (h: Hidden, e: CalendarEvent): boolean => [h, ...h.copies].some((copy) => hidesCopy(copy, e));

const hidesCopy = (h: HiddenCopy, e: CalendarEvent): boolean =>
  sameCalendar(e.calendarId, h.calendarId) &&
  ("id" in h ? e.id === h.id : e.recurringEventId === h.recurringEventId && isFrom(h.from, placed(e)));

const hidesAnyCopy = (h: Hidden, e: CalendarEvent): boolean =>
  hides(h, e) || (e.alsoIn ?? []).some(({ calendarId, id, recurringEventId }) => hides(h, { ...e, calendarId, id, recurringEventId }));

export const withoutHidden = (events: CalendarEvent[], hidden: Hidden[]) => events.filter((e) => !hidden.some((h) => hides(h, e)));

export const eventsHidden = createEvent<Hidden[]>();
/** "Undo": events return to the screen, no need to hide them anymore */
export const eventsRestored = createEvent<{ hidden: Hidden; events: CalendarEvent[] }>();
/** keys of the deletions that reached Google (or won't): from now on take the list as is */
export const hidingEnded = createEvent<string[]>();
/** what a write of the user did at Google, made in any window */
export const eventsChanged = createEvent<EventsChanged>();
onEventsChanged(eventsChanged);
/** something may have changed in these calendars, and no event tells what */
export const calendarsTouched = createEvent<TouchedCalendars>();

/** what each calendar gave last, with the changes Google has taken since: shown while Google refuses the calendar for a while */
const $answers = createStore<CalendarAnswers>({});
const entriesOf = (answers: CalendarAnswers) => Object.entries(answers as Record<string, CalendarRange>);
export const eventsIn = (answers: CalendarAnswers): EventsByCalendar => Object.fromEntries(entriesOf(answers).map(([id, a]) => [id, a.events]));
const $answeredEvents = $answers.map(eventsIn);
/** Events of each calendar for the reminders, from its last successful load (model/reminders.ts) */
export const $reminderEvents = createStore<EventsByCalendar>({});

const $known = combine({ shown: $answeredEvents, reminded: $reminderEvents, calendars: $calendars }, ({ shown, reminded, calendars }) =>
  ({ events: [shown, reminded].flatMap((known) => Object.values(known).flat()), calendars }));

const $signedInHere = $accounts.map((accounts) => accounts.map(({ email }) => email));
const $versions = createStore(NO_VERSIONS).on($signedInHere, versionsOf);
/** the message in the order of the answers at Google, with the calendars it may have altered by the events before it */
const changeSettled = sample({
  clock: eventsChanged,
  source: { versions: $versions, accounts: $signedInHere, known: $known },
  fn: ({ versions, accounts, known }, message) => {
    try {
      const { change, versions: now } = settled(versions, message, savedEvent);
      // an answer may come after the sign-out of its account
      return { change, versions: versionsOf(now, accounts), affected: affectedByWrite(message, known.events, known.calendars) };
    } catch (e) {
      // Google has the change: what cannot be put in is read
      logError("a write is not put in", e);
      // Stryker disable next-line ArrayDeclaration: the text Stryker puts in is no calendar
      return { versions, affected: { now: known.calendars.map(({ id }) => id), copies: [] } };
    }
  },
});
$versions.on(changeSettled, (_, { versions }) => versions);
const changeToPutIn = changeSettled.filterMap(({ change }) => change);
changeToPutIn.watch(keepInSaved);
/** a save took an event to another calendar; was: its key in the one before */
export const savedElsewhere = changeToPutIn
  .filterMap(({ comes }) => comes.find(({ from }) => from !== undefined))
  .map(({ from, calendarId, raw }) => ({ was: deleteKey(from as string, raw.id), calendarId, id: raw.id }));
/** something at Google is not as it was */
export const changePutIn = changeToPutIn.filter({ fn: ({ goes, comes }) => [...goes, ...comes].length > 0 });

const affectedCalendars = merge([
  changeSettled.map(({ affected }) => affected),
  sample({ clock: calendarsTouched, source: $known, fn: ({ events, calendars }, change) => affectedBy(change, events, calendars) }),
]);

/** Google brings a change to the copies of a meeting in other accounts seconds after its answer: an earlier read would
 *  bring them back as they were. They are read this long after the last change, ms */
const COPIES_LAG_MS = 10_000;
export const copiesLagFx = createEffect(() => new Promise<void>((done) => setTimeout(done, COPIES_LAG_MS)));
sample({ clock: affectedCalendars, filter: ({ copies }) => copies.length > 0, fn: () => undefined, target: copiesLagFx });
// Stryker disable next-line ArrayDeclaration: the text Stryker puts in is no calendar
const $copies = createStore<string[]>([]).on(affectedCalendars, (ids, { copies }) => [...ids, ...copies]);
const copiesDue = sample({ clock: copiesLagFx.pending.updates, source: $copies, filter: (_, waiting) => !waiting });
$copies.reset(copiesDue);

/** calendars that a change may have altered: what was read from them does not count any more */
export const affected = merge([affectedCalendars.map(({ now }) => now), copiesDue]);

const collectedDuring = <T>(clock: Unit<T>, read: Unit<unknown>) =>
  createStore<T[]>([]).on(clock, (list, item) => [...list, item]).reset(read);
/** the calendars altered while a read is on its way: its answer may be from before that */
export const affectedDuring = (read: Unit<unknown>) => collectedDuring(affected, read).map((lists) => lists.flat());

/** a change Google has taken, for the events read before it; shown: events it is already in */
export type SavedChange = (known: EventsByCalendar, shown?: EventsByCalendar) => EventsByCalendar;
export const changeSaved = changeToPutIn.map((change): SavedChange => (known, shown) => withChange(known, change, shown));
/** the changes taken while a read is on its way: its answer may be from before them; $known: the events they go into at once */
export const changesDuring = (read: Unit<unknown>, $known: Store<EventsByCalendar>) =>
  collectedDuring(sample({ clock: changeSaved, source: $known, fn: (shown, change): SavedChange => (known) => change(known, shown) }), read);

export const changed = (answers: CalendarAnswers, change: SavedChange): CalendarAnswers => {
  const now = change(eventsIn(answers));
  return Object.fromEntries(entriesOf(answers).map(([id, a]) => [id, { ...a, events: now[id].filter((e) => a.events.includes(e) || isIn(a.range)(e)) }]));
};

/** something may have changed in the calendars: until they are read again, their answers are only better than none */
export const outdated = (answers: CalendarAnswers, ids: string[]): CalendarAnswers =>
  Object.fromEntries(entriesOf(answers).map(([id, a]) => [id, ids.includes(id) ? { ...a, at: undefined } : a]));

/** without a network nothing new comes after a change of the zone: what was read is put right */
export const daysKept = systemZoneChanged.map(onSameDays);
$answers.on(daysKept, changeEvents);

export const $hidden = createStore<Hidden[]>([])
  // a deletion sent again hides the same events
  .on(eventsHidden, (list, hidden) => [...list.filter(({ key }) => !hidden.some((h) => h.key === key)), ...hidden])
  // deleted here before the answer to its move came: the key stays, as the deletion goes by it
  .on(savedElsewhere, (list, { was, ...place }) =>
    list.map((h) => ([h, ...h.copies].some((copy) => "id" in copy && deleteKey(copy.calendarId, copy.id) === was) ? { ...h, copies: [...h.copies, place] } : h)))
  // an earlier deletion of the event may hide another copy of it
  .on(eventsRestored, (list, { hidden, events }) => list.filter((h) => h.key !== hidden.key && !events.some((e) => hidesAnyCopy(h, e))))
  .on(hidingEnded, (list, keys) => list.filter(({ key }) => !keys.includes(key)));

/** Number of the latest event request. A response to an older one is not applied: the week was already paged
 *  further, or the person signed out while it was on the way */
export const $eventsRequestId = createStore(0)
  .on(fetchEventsFx, (_, r) => r.id)
  .on(signOutFx, (id) => id + 1);

/** response to the latest request */
export const eventsLoaded = sample({
  clock: fetchEventsFx.doneData,
  source: { id: $eventsRequestId, changes: changesDuring(fetchEventsFx, $answeredEvents), affected: affectedDuring(fetchEventsFx) },
  filter: ({ id }, r) => r.id === id,
  fn: ({ changes, affected }, r) => (r.answers ? { ...r, answers: outdated(changes.reduce(changed, r.answers), affected) } : r),
});

$answers
  // a load of everything means something may have changed in any of them
  .on(fetchEventsFx.filter({ fn: ({ reading }) => !reading }), (answers) => outdated(answers, Object.keys(answers)))
  .on(eventsLoaded, (_, r) => r.answers ?? {})
  .on(changeSaved, changed)
  .on(affected, outdated);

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

/** A step to another day or week reads this many days around it too: no more than the Month view reads. The next steps
 *  then need no request, also when they come one by one */
const DAYS_AROUND = 14;
/** what was read is as good as new for a step this long, ms; after a change or a refresh only the period on screen is */
const FRESH_MS = 60_000;

type Asked = Pick<CalendarRange, "range" | "at">;
/** Google gave the period, and nothing the app knows of has changed there since */
const isAnswered = (asked: Asked | undefined, range: DateRange): asked is Asked & { at: number } =>
  asked?.at !== undefined && covers(asked.range, range);
const isFresh = (asked: Asked | undefined, range: DateRange): boolean => isAnswered(asked, range) && isRecent(asked.at, FRESH_MS);

/** what the load on its way will give for each calendar; null: none is */
const $onTheWay = createStore<Record<string, Asked> | null>(null)
  .on(fetchEventsFx, (_, { calendars, range, earlier = {}, reading = {} }) => {
    const asked = { range: reading.read ?? range, at: Date.now() };
    return Object.fromEntries(calendars.map(({ id }) => [id, (reading.fresh?.includes(id) && earlier[id]) || asked]));
  })
  .reset([eventsLoaded, eventsFailed, signOutFx]);

const $forScreen = combine({ hidden: $hidden, range: $range, calendars: $visibleCalendars });
// the period may have changed since it was asked for: an answer that does not cover the new one changes nothing on
// screen, the next one is on its way
const loaded = sample({
  clock: eventsLoaded,
  source: $forScreen,
  filter: ({ range, calendars }, { answers, range: asked = range }) =>
    !answers || asked === range || calendars.some(({ id }) => hasEventsFor(answers[id], range)),
  fn: ({ hidden, range, calendars }, { answers, events }) =>
    withoutHidden(answers ? eventsFor(answers, calendars, range) : events, hidden),
});
// the kept events are there at the step itself, before the period is read again if it has to be
const turnedToKept = sample({
  clock: $range.updates,
  source: { answers: $answers, screen: $forScreen },
  filter: ({ answers, screen: { calendars } }, range) => calendars.some(({ id }) => hasEventsFor(answers[id], range)),
  fn: ({ answers, screen: { hidden, calendars } }, range) => withoutHidden(eventsFor(answers, calendars, range), hidden),
});

export const $events = createStore<CalendarEvent[]>([])
  .on(eventShifted, shifted)
  .on(daysKept, (list, keep) => keep(list))
  .on([loaded, turnedToKept], (_, events) => events)
  // no answer came to replace the events of a calendar hidden meanwhile
  .on(sample({ clock: eventsFailed, source: $visibleCalendars }), (list, visible) => list.filter((e) => visible.some(({ id }) => id === e.calendarId)))
  .on(eventsHidden, withoutHidden)
  .on(eventsRestored, (list, { events }) => [...list, ...events])
  .on(signOutFx.done, (list, { params: account }) => list.filter((e) => account && e.account !== account));

// the holidays of another language are another calendar: the old ones go before the new ones are loaded
$events.on(sample({ clock: languageChanged, source: $calendarById }), (list, byId) => list.filter((e) => byId.has(e.calendarId)));

/** overlaps of events from different accounts: event key → what it overlaps */
export const $conflicts = $events.map((list): Conflicts => findConflicts(list));

const paging = whenPagingStops($range);

export const $loading = combine(fetchEventsFx.pending, fetchCalendarsFx.pending, paging.$turning, (a, b, c) => a || b || c);

const $eventsError = createStore<string | null>(null)
  .on(eventsLoaded, (_, r) => r.error?.message ?? (r.failed.length ? t.errors.calendarsFailed(r.failed.join(", ")) : null))
  .on(eventsFailed, (_, e) => e.message)
  .on(calendarsFailed, (_, e) => e.message)
  .reset([signOutFx.done, languageChanged]);

/** Calendars with a saved change that is not on screen: a series, whose occurrences only Google can tell, or a period
 *  the calendar has not answered for. They wait until the calendar is read again */
const $unseenIn = createStore<string[]>([])
  .on(sample({
    clock: changeToPutIn,
    source: { answers: $answers, range: $range },
    fn: ({ answers, range }, { comes, goes }) => {
      // the days of a cut series are off the screen, though Google answers with the whole series
      const cut = goes.filter((gone) => "series" in gone);
      const isUnseen = ({ calendarId, raw }: Come) =>
        raw.recurrence?.length ? !cut.some(({ series }) => series === raw.id) : !answers[calendarId] || !covers(answers[calendarId].range, range);
      return { cut: cut.map(({ calendarId }) => calendarId), unseen: comes.filter(isUnseen).map(({ calendarId }) => calendarId) };
    },
  }), (list, { cut, unseen }) => [...list.filter((id) => !cut.includes(id)), ...unseen])
  .on(eventsLoaded, (list, { waiting }) => list.filter((id) => waiting?.includes(id)));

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
export const $loadError = combine($statusError, $eventsError, $unseenIn, $failedAccounts, $lang, (status, error, unseen, accounts) =>
  status ?? (error && unseen.length ? `${error} · ${t.errors.savedShownLater}` : error) ?? (accounts.length ? t.errors.accountsFailed(accounts.join(", ")) : null),
);

const $toLoad = combine({ demo: $demo, signedIn: $signedIn, calendars: $visibleCalendars, range: $range, id: $eventsRequestId, earlier: $answers });

/** a step made while a load for another period was on its way: that load may not have brought everything for it */
const loadedForEarlierStep = sample({
  clock: eventsLoaded,
  source: { range: $range, turning: paging.$turning },
  filter: ({ range, turning }, r) => !turning && r.range !== undefined && r.range !== range,
  fn: () => undefined,
});
sample({
  clock: [paging.stopped, loadedForEarlierStep],
  source: { load: $toLoad, onTheWay: $onTheWay, view: $view },
  filter: ({ load: { signedIn, demo, calendars, range, earlier }, onTheWay }) =>
    (signedIn || demo) && !calendars.every(({ id }) => isFresh((onTheWay ?? earlier)[id], range)),
  fn: ({ load: { calendars, range, id, earlier }, view }) => ({
    calendars, range, id: id + 1, earlier,
    reading: {
      fresh: calendars.map((c) => c.id).filter((c) => isFresh(earlier[c], range)),
      ...(view === "day" || view === "week" ? { read: { start: addDays(range.start, -DAYS_AROUND), end: addDays(range.end, DAYS_AROUND) } } : {}),
    },
  }),
  target: fetchEventsFx,
});
sample({
  clock: [$visibleCalendars.updates, reloadRequested],
  source: $toLoad,
  filter: ({ signedIn, demo }) => signedIn || demo,
  fn: ({ calendars, range, id, earlier }) => ({ calendars, range, id: id + 1, earlier }),
  target: fetchEventsFx,
});
// from Berlin to Paris nothing has to be read again
sample({ clock: systemZoneChanged, filter: (before) => !sameClock(before, localTimeZone()), fn: () => undefined, target: reloadRequested });
sample({ clock: copiesDue, fn: () => undefined, target: rereadRequested });
sample({
  clock: rereadRequested,
  source: $toLoad,
  filter: ({ signedIn, demo }) => signedIn || demo,
  fn: ({ calendars, range, id, earlier }) => ({
    calendars, range, id: id + 1, earlier,
    reading: { fresh: calendars.map((c) => c.id).filter((c) => isAnswered(earlier[c], range)) },
  }),
  target: fetchEventsFx,
});

// the new calendar list itself triggers event loading via $visibleCalendars
sample({ clock: refreshRequested, target: calendarsRequested });
sample({ clock: refreshRequested, source: $statusUnread, filter: Boolean, fn: () => undefined, target: fetchStatusFx });
// the names of the holidays and the order of the calendars are in the app language
sample({ clock: [languageChanged, signOutFx.fail], fn: () => undefined, target: refreshRequested });
// "Refresh" re-downloads .ics subscriptions too, without waiting for the cached copy to expire
refreshRequested.watch(forgetFeeds);
sample({ clock: signOutFx.failData, fn: () => t.errors.signOutFailed, target: actionFailed });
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

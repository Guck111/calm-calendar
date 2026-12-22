// Connection to Google: time of the last successful load and retry when Google didn't respond.
// Retries — after 5 seconds, 15 seconds and a minute; after that the event is reloaded by the regular refresh every 5 minutes.
// When all that is missing are accounts Google refused for too many requests, the next retry comes when the first of their pauses ends,
// however many there were.
// Accounts that could not be read are tried every minute: the regular refresh runs only once the calendar is shown.
import { combine, createEffect, createEvent, createStore, merge, sample } from "effector";
import { worthRetrying } from "../shared/api/bridge";
import { t } from "../shared/i18n";
import { formatShortDate, formatTime, isSameDay } from "../shared/lib/date";
import { $statusUnread, fetchStatusFx } from "./auth";
import { $retryCalendarList, calendarsFailed } from "./calendars";
import { $displayedOfflineSince, oldest } from "./connection";
import { eventsFailed, eventsLoaded, refreshRequested } from "./events";
import { $scheduleWaits, scheduleTried } from "./schedule";

const DELAYS = [5_000, 15_000, 60_000];

/** delay before retry number attempt (zero-based); null — no more retries */
export const retryDelay = (attempt: number): number | null => DELAYS[attempt] ?? null;

/** "Retry" in the error bar */
export const retryClicked = createEvent();

export const retryFx = createEffect<number, void>((ms) => new Promise<void>((done) => setTimeout(done, ms)));

/** what a load still waits for, each with the ms until the end of its pause, if it is a pause */
type Awaited = (number | undefined)[];

/** saved data is shown without network, an account's calendar list still waits for Google, or the accounts were not read */
const $awaitingGoogle = combine($displayedOfflineSince, $retryCalendarList, $statusUnread, (offline, list, unread): Awaited => [
  ...(offline !== null || unread ? [undefined] : []),
  ...(list ? [list.retryIn] : []),
]);

/** load finished: from Google, every calendar answered or refused for good */
const loaded = sample({
  clock: eventsLoaded,
  source: $awaitingGoogle,
  filter: (awaiting, r) => !awaiting.length && !r.temporarilyFailed?.length,
  // a calendar not asked this time is as old as its answer
  fn: (_, { answers = {} }) => oldest(Date.now(), ...Object.values(answers).map((a) => a?.at)) as number,
});

/** something failed to load or saved data is shown without network; empty: nothing to wait for, so no retry */
const screenTrouble = merge([
  fetchStatusFx.fail.map((): Awaited => [undefined]),
  sample({
    clock: [eventsFailed, calendarsFailed],
    source: $awaitingGoogle,
    fn: (awaiting, e) => (worthRetrying(e) ? [...awaiting, e.retryIn] : awaiting),
  }),
  sample({
    clock: eventsLoaded,
    source: $awaitingGoogle,
    fn: (awaiting, r) => (r.temporarilyFailed?.length ? [...awaiting, r.retryIn] : awaiting),
  }),
]);
/** the same for the events of the small windows */
const scheduleTrouble = sample({ clock: scheduleTried.filterMap((waiting) => waiting ?? undefined), source: $awaitingGoogle, fn: (awaiting, { retryIn }): Awaited => [...awaiting, retryIn] });
const trouble = merge([screenTrouble, scheduleTrouble]);

const $screenWaits = createStore(false).on(screenTrouble, (waits, awaited) => waits || awaited.length > 0).reset(loaded);
/** neither the screen nor the small windows wait for Google, whichever came last */
const allLoaded = sample({
  clock: [loaded, scheduleTried],
  source: combine($screenWaits, $scheduleWaits, (screen, schedule) => !screen && !schedule),
  filter: Boolean,
});

/** how many retries in a row there have been */
const $attempt = createStore(0)
  .on(retryFx.done, (n) => n + 1)
  .reset([allLoaded, retryClicked, sample({ clock: $statusUnread, filter: (unread) => !unread })]);

const $nextDelay = combine($attempt, $statusUnread, (attempt, unread) => retryDelay(unread ? Math.min(attempt, DELAYS.length - 1) : attempt));

/** when the retries already set are due, the soonest first; a sooner one does not wait for them */
const $retriesDue = createStore<number[]>([]).on(retryFx.finally, (due) => due.slice(1));
/** the end of one pause comes a little different each time it is told, ms */
const SAME_TIME = 1_000;

const nextRetry = sample({
  clock: trouble,
  source: { delay: $nextDelay, due: $retriesDue },
  fn: ({ delay, due: [soonest = Infinity] }, awaited) => {
    const pauses = awaited.filter((ms) => ms !== undefined);
    const wait = pauses.length === awaited.length || (delay === null && pauses.length) ? Math.min(...pauses) : delay;
    return Date.now() + (wait ?? 0) < soonest - SAME_TIME ? wait : null;
  },
}).filterMap((wait) => wait ?? undefined);
$retriesDue.on(nextRetry, (due, wait) => [Date.now() + wait, ...due]);
sample({ clock: nextRetry, target: retryFx });

sample({ clock: [retryFx.done, retryClicked], target: refreshRequested });

/** time of the last successful load from Google, ms; null — none yet */
export const $lastSynced = createStore<number | null>(null).on(loaded, (_, at) => at);

/** "Updated 10:42", for yesterday and earlier — with the date */
export const syncedText = (at: number, now = new Date()): string => {
  const d = new Date(at);
  return t.sync.updated(isSameDay(d, now) ? formatTime(d) : `${formatShortDate(d, now)}, ${formatTime(d)}`);
};

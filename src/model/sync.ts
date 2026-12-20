// Connection to Google: time of the last successful load and retry when Google didn't respond.
// Retries — after 5 seconds, 15 seconds and a minute; after that the event is reloaded by the regular refresh every 5 minutes.
// Accounts that could not be read are tried every minute: the regular refresh runs only once the calendar is shown.
import { combine, createEffect, createEvent, createStore, merge, sample } from "effector";
import { worthRetrying } from "../shared/api/bridge";
import { t } from "../shared/i18n";
import { formatShortDate, formatTime, isSameDay } from "../shared/lib/date";
import { $statusUnread, fetchStatusFx } from "./auth";
import { $retryCalendarList, calendarsFailed } from "./calendars";
import { $displayedOfflineSince } from "./connection";
import { eventsFailed, eventsLoaded, refreshRequested } from "./events";

const DELAYS = [5_000, 15_000, 60_000];

/** delay before retry number attempt (zero-based); null — no more retries */
export const retryDelay = (attempt: number): number | null => DELAYS[attempt] ?? null;

/** "Retry" in the error bar */
export const retryClicked = createEvent();

export const retryFx = createEffect<number, void>((ms) => new Promise<void>((done) => setTimeout(done, ms)));

/** saved data is shown without network, an account's calendar list still waits for Google, or the accounts were not read */
const $awaitingGoogle = combine($displayedOfflineSince, $retryCalendarList, $statusUnread, (offline, retryList, unread) =>
  offline !== null || retryList || unread);

/** load finished: from Google, every calendar answered or refused for good */
const loaded = sample({
  clock: eventsLoaded,
  source: $awaitingGoogle,
  filter: (awaiting, r) => !awaiting && !r.temporarilyFailed?.length,
  fn: () => Date.now(),
});

/** something failed to load or saved data is shown without network */
const trouble = merge([
  fetchStatusFx.fail,
  sample({
    clock: [eventsFailed, calendarsFailed],
    source: $awaitingGoogle,
    filter: (awaiting, e) => awaiting || worthRetrying(e),
  }),
  sample({
    clock: eventsLoaded,
    source: $awaitingGoogle,
    filter: (awaiting, r) => awaiting || Boolean(r.temporarilyFailed?.length),
  }),
]);

/** how many retries in a row there have been */
const $attempt = createStore(0)
  .on(retryFx.done, (n) => n + 1)
  .reset([loaded, retryClicked, sample({ clock: $statusUnread, filter: (unread) => !unread })]);

const $nextDelay = combine($attempt, $statusUnread, (attempt, unread) => retryDelay(unread ? Math.min(attempt, DELAYS.length - 1) : attempt));

sample({
  clock: trouble,
  source: { delay: $nextDelay, waiting: retryFx.pending },
  filter: ({ delay, waiting }) => !waiting && delay !== null,
  fn: ({ delay }) => delay as number,
  target: retryFx,
});

sample({ clock: [retryFx.done, retryClicked], target: refreshRequested });

/** time of the last successful load from Google, ms; null — none yet */
export const $lastSynced = createStore<number | null>(null).on(loaded, (_, at) => at);

/** "Updated 10:42", for yesterday and earlier — with the date */
export const syncedText = (at: number, now = new Date()): string => {
  const d = new Date(at);
  return t.sync.updated(isSameDay(d, now) ? formatTime(d) : `${formatShortDate(d, now)}, ${formatTime(d)}`);
};

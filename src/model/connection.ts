// Connection to Google: if data is shown from saved copies, the UI says how old it is.
// Shared model for the main window and the widget.
import { combine, createEvent, createStore } from "effector";
import { onConnectionChange } from "../shared/api/cache";
import { t } from "../shared/i18n";
import { formatShortDate, formatTime, isSameDay } from "../shared/lib/date";
import { $lang, $uses12h } from "./locale";

export const connectionChanged = createEvent<number | null>();

export const $offlineSince = createStore<number | null>(null).on(connectionChanged, (_, at) => at);

export const $cachedCalendarsAt = createStore<number | null>(null);
export const $cachedEventsAt = createStore<number | null>(null);

export const oldest = (...times: (number | null | undefined)[]): number | null => {
  const first = Math.min(...times.map((at) => at ?? Infinity));
  return first === Infinity ? null : first;
};

/** time of the oldest saved data shown; null — everything is fresh */
export const $displayedOfflineSince = combine($offlineSince, $cachedCalendarsAt, $cachedEventsAt, oldest);

onConnectionChange(connectionChanged);

const savedTime = (at: number, now: Date): string => {
  const d = new Date(at);
  return isSameDay(d, now) ? formatTime(d) : `${formatShortDate(d, now)}, ${formatTime(d)}`;
};

export const offlineText = (at: number, now = new Date()): string => t.errors.offline(savedTime(at, now));

/** saved data is shown while the latest request was answered by Google: Google failed for a while for its account */
export const savedDataText = (at: number, now = new Date()): string => t.errors.savedData(savedTime(at, now));

export const $offlineText = combine($displayedOfflineSince, $offlineSince, $lang, $uses12h, (at, networkDown) =>
  at === null ? null : networkDown === null ? savedDataText(at) : offlineText(at));

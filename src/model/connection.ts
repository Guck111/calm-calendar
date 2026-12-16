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

export const offlineText = (at: number, now = new Date()): string => {
  const d = new Date(at);
  return t.errors.offline(isSameDay(d, now) ? formatTime(d) : `${formatShortDate(d, now)}, ${formatTime(d)}`);
};

export const $offlineText = combine($displayedOfflineSince, $lang, $uses12h, (at) => (at === null ? null : offlineText(at)));

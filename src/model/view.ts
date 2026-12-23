import { combine, createEvent, createStore, sample } from "effector";
import { fromDateKey, localTimeZone, shiftCursor, startOfDay, toDateKey, viewRange, type ViewMode } from "../shared/lib/date";
import { sameClock } from "../shared/lib/tz";
import { inDemo } from "../shared/api/active-account";
import { track } from "../shared/telemetry";
import { readJson, writeJson } from "../shared/lib/storage";
import { $weekStart } from "./locale";

const VIEW_KEY = "calm.view";
const isView = (v: unknown): v is ViewMode => v === "month" || v === "week" || v === "day" || v === "agenda";

export const viewChanged = createEvent<ViewMode>();
export const prevClicked = createEvent();
export const nextClicked = createEvent();
export const todayClicked = createEvent();
export const dateSelected = createEvent<Date>();
/** open a specific day in the "day" view */
export const dayOpened = createEvent<Date>();
export const minuteTicked = createEvent<Date>();

const storedView = readJson<unknown>(VIEW_KEY, "week");

export const $view = createStore<ViewMode>(isView(storedView) ? storedView : "week")
  .on(viewChanged, (_, v) => v)
  .on(dayOpened, () => "day");

const $cursorKey = createStore(toDateKey(new Date()))
  .on(todayClicked, () => toDateKey(new Date()))
  .on([dateSelected, dayOpened], (_, d) => toDateKey(d));

const $systemZone = createStore(localTimeZone())
  .on([minuteTicked, todayClicked, dateSelected, dayOpened, prevClicked, nextClicked, viewChanged], localTimeZone);

/** the zone before the one Windows has now */
export const systemZoneChanged = sample({
  clock: $systemZone.updates,
  source: createStore({ now: $systemZone.getState(), before: $systemZone.getState() }).on($systemZone, ({ now }, next) => ({ now: next, before: now })),
  fn: ({ before }) => before,
});

const $asked = combine({ key: $cursorKey, zone: $systemZone });
/** The day chosen, with the zone it was reckoned in. A zone with the same clock around that day leaves it as it is: a new
 *  one would count as a step to another period, which is read again */
const $chosen = createStore({ day: fromDateKey($cursorKey.getState()), zone: $systemZone.getState() }).on($asked, (last, { key, zone }) => {
  const day = fromDateKey(key);
  return +day === +last.day && sameClock(last.zone, zone, +day) ? last : { day, zone };
});
export const $cursor = $chosen.map(({ day }) => day);

sample({
  clock: prevClicked,
  source: { view: $view, key: $cursorKey },
  fn: ({ view, key }) => toDateKey(shiftCursor(view, fromDateKey(key), -1)),
  target: $cursorKey,
});

sample({
  clock: nextClicked,
  source: { view: $view, key: $cursorKey },
  fn: ({ view, key }) => toDateKey(shiftCursor(view, fromDateKey(key), 1)),
  target: $cursorKey,
});

$view.updates.watch(() => { if (inDemo()) track("demo_used", {}); });
$view.watch((v) => writeJson(VIEW_KEY, v));

export const $range = combine($view, $cursor, $weekStart, (view, cursor) => viewRange(view, cursor));

/** current time to the minute: for the "now" line and highlighting today */
export const $now = createStore(new Date()).on(minuteTicked, (_, d) => d);
/** start of today; changes only when the day changes, not on every minute tick */
export const $today = createStore(startOfDay($now.getState()), {
  updateFilter: (next, previous) => next.getTime() !== previous.getTime(),
}).on($now, (_, now) => startOfDay(now));

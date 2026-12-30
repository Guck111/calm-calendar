// The events of the widget and the tray agenda. Google limits the requests of a user a minute, so only this window, the
// main one, reads them, and only while one of those windows is on screen. It sends them whenever they change and when
// a small window asks; quick add gets its calendars the same way.
import { combine, createEffect, createEvent, createStore, merge, sample, type Store, type Unit } from "effector";
import { worthRetrying } from "@/shared/api/bridge";
import { broadcast, inTauri } from "@/shared/api/bus";
import { invoke } from "@/shared/api/invoke";
import { changeEvents, covers, isIn, isRecent, loadEvents, withoutAnswersOf, oneCopyPerMeeting, type CalendarAnswers, type LoadedEvents, type Reading } from "@/shared/api/load";
import { gridOf, schedulePeriod, shownPart, type ScheduleAsked, type SharedSchedule } from "@/shared/api/schedule";
import type { AppError, Calendar } from "@/shared/api/types";
import { fromDateKey, type DateRange } from "@/shared/lib/date";
import { $activeAccounts, sessionLost, signOutFx } from "./auth";
import { $missingAccounts, $visibleCalendars, accountsListed, calendarsFailed } from "./calendars";
import { $cachedCalendarsAt, $offlineSince, oldest } from "./connection";
import { affected, affectedDuring, changeSaved, daysKept, changed, changesDuring, eventsIn, outdated, reloadRequested, rereadRequested } from "./events";
import { $deletions, withoutDeleted } from "./deletions";
import { $weekStart } from "./locale";
import { $today } from "./view";

/** number: they grow while the app runs, as a message may overtake the one before it */
export type WindowsShown = { widget: boolean; agenda: boolean; number: number };
/** Rust tells which of the windows are on screen: a page cannot see that its own window is hidden */
export const windowsShown = createEvent<WindowsShown>();
/** a small window listens now, or the widget is turned to another month */
export const scheduleAsked = createEvent<ScheduleAsked>();
/** Rust tells again. A message of its own may be lost while the windows are made, and then nothing is read for them */
export const askShownWindowsFx = createEffect(async () => {
  if (inTauri) await invoke("ask_shown_windows");
});
// the question itself does not tell that its window is on screen: the page of a hidden one asks too
sample({ clock: scheduleAsked, fn: () => undefined, target: askShownWindowsFx });

// Stryker disable next-line ObjectLiteral: a window nothing was told of is not shown either
const $windows = createStore<WindowsShown>({ widget: false, agenda: false, number: 0 })
  .on(windowsShown, (last, next) => (next.number < last.number ? last : next));
const $widgetShown = $windows.map(({ widget }) => widget);
const $agendaShown = $windows.map(({ agenda }) => agenda);
const cameOnScreen = merge([$widgetShown.updates, $agendaShown.updates]).filter({ fn: Boolean });

/** a window that comes on screen gets the events read this recently as they are, ms */
const FRESH_MS = 60_000;

const noAccounts = $activeAccounts.updates.filter({ fn: (accounts) => accounts.length === 0 });
const $listed = createStore(false).on(accountsListed, () => true).reset(noAccounts);
const $listFailed = createStore(false).on(calendarsFailed, () => true).reset([accountsListed, noAccounts]);

type Request = { calendars: Calendar[]; range: DateRange; earlier: CalendarAnswers; reading: Reading };

/** The events of the shown calendars for a period, read while they are needed. A change made in the app goes into them
 *  at once, and then only the calendars it may have altered are read again, as for the screen (model/events.ts) */
const keptEvents = ($period: Store<DateRange | null>, $shown: Store<boolean>, $neededDay: Store<Date | null>) => {
  const fetchFx = createEffect<Request, LoadedEvents, AppError>(({ calendars, range, earlier, reading }) =>
    loadEvents(calendars, range, earlier, reading),
  );
  /** only its answer counts: none after a sign-out */
  const $latest = createStore<Request | null>(null).on(fetchFx, (_, request) => request).reset([signOutFx, noAccounts]);
  const $answers = createStore<CalendarAnswers>({});

  const mayHaveChanged = merge([$visibleCalendars.updates, reloadRequested]);
  const toRead = merge([mayHaveChanged, rereadRequested, $period.updates]);
  const whileHidden = <T>(clock: Unit<T>) => createStore(false).on(sample({ clock, source: $shown, filter: (shown) => !shown }), () => true).reset(fetchFx);
  /** something was to be read again while no window showed the events, and the read on its way began before that */
  const $overdue = whileHidden(toRead);
  /** so was everything: what that read brings does not count as new */
  const $allOverdue = whileHidden(mayHaveChanged);

  const loaded = sample({
    clock: fetchFx.done,
    source: { latest: $latest, changes: changesDuring(fetchFx, $answers.map(eventsIn)), affected: affectedDuring(fetchFx), allOverdue: $allOverdue },
    filter: ({ latest }, { params }) => params === latest,
    fn: ({ changes, affected, allOverdue }, { result }) => {
      const answers = changes.reduce(changed, result.answers ?? {});
      return { ...result, answers: outdated(answers, allOverdue ? Object.keys(answers) : affected) };
    },
  });
  const failed = sample({ clock: fetchFx.fail, source: $latest, filter: (latest, { params }) => params === latest, fn: (_, { error }) => error });

  $answers
    .on(mayHaveChanged, (answers) => outdated(answers, Object.keys(answers)))
    .on(loaded, (_, r) => r.answers)
    .on(changeSaved, changed)
    .on(affected, outdated)
    .on(daysKept, changeEvents)
    .on(signOutFx.done, (answers, { params }) => withoutAnswersOf(answers, params))
    .reset(noAccounts);

  const asked = sample({
    clock: merge([
      toRead.map(() => Infinity),
      // else the events on their way are new enough
      sample({ clock: cameOnScreen, source: { pending: fetchFx.pending, overdue: $overdue }, filter: ({ pending, overdue }) => !pending || overdue, fn: () => FRESH_MS }),
    ]),
    source: { shown: $shown, needed: $neededDay, listed: $listed, range: $period, calendars: $visibleCalendars, earlier: $answers },
    fn: ({ shown, needed, listed, range, calendars, earlier }, maxAge) => {
      if (!shown || !listed || !range) return null;
      const isFresh = (calendar: string) => {
        const answer = earlier[calendar];
        return answer !== undefined && covers(answer.range, range) && isRecent(answer.at, maxAge);
      };
      return { calendars, range, earlier, reading: { fresh: calendars.map((c) => c.id).filter(isFresh), needed: needed ?? undefined } };
    },
  });
  sample({ clock: asked.filterMap((request) => request ?? undefined), target: fetchFx });

  sample({ clock: failed, filter: (e) => e.kind === "not_signed_in", fn: () => undefined, target: sessionLost });
  sample({ clock: loaded, filter: (r) => r.lost, fn: () => undefined, target: sessionLost });

  // an answer for a little less than the period, as on a new day, is better than none until the next one comes
  const $events = combine($answers, $visibleCalendars, $period, $deletions, (answers, calendars, range, deletions) =>
    // Stryker disable next-line ArrayDeclaration: the text Stryker puts in is in no period, so the filter drops it
    range ? withoutDeleted(oneCopyPerMeeting(calendars.flatMap(({ id }) => answers[id]?.events ?? []), calendars).filter(isIn(range)), deletions) : [],
  );
  const $savedAt = createStore<LoadedEvents["cachedAt"]>({})
    .on(loaded, (_, { cachedAt = {} }) => cachedAt)
    .on(signOutFx.done, (ages, { params: account }) => (account ? { ...ages, [account]: undefined } : {}));
  return { loaded, failed, $events, $savedAt };
};

const $upcomingPeriod = combine($today, $weekStart, schedulePeriod);
/** the month the widget is turned to */
const $month = createStore<string | null>(null).on(scheduleAsked, (shown, { month }) => month ?? shown);
/** its grid, when the coming days do not have it */
const $monthPeriod = combine($month, $upcomingPeriod, (month, upcoming) => {
  const grid = month ? gridOf(fromDateKey(month)) : null;
  return grid && !covers(upcoming, grid) ? grid : null;
});

const $scheduleShown = combine($widgetShown, $agendaShown, (widget, agenda) => widget || agenda);
const upcoming = keptEvents($upcomingPeriod, $scheduleShown, $today);
const month = keptEvents($monthPeriod, $widgetShown, createStore(null));
month.$savedAt.reset($monthPeriod.updates);

const $read = createStore(false).on(upcoming.loaded, () => true).reset(noAccounts);

type Waiting = { retryIn?: number };
/** the last read left something to try again soon: a calendar refused for a while, or saved data without a network */
export const scheduleTried = merge([
  upcoming.loaded.map((r): Waiting | null =>
    r.temporarilyFailed?.length || oldest(...Object.values(r.cachedAt ?? {})) !== null ? { retryIn: r.retryIn } : null,
  ),
  upcoming.failed.map((e): Waiting | null => (worthRetrying(e) ? { retryIn: e.retryIn } : null)),
]);
const $waiting = createStore<Waiting | null>(null).on(scheduleTried, (_, waiting) => waiting).reset(noAccounts);
/** events of a window on screen still wait for Google */
export const $scheduleWaits = combine($waiting, $scheduleShown, (waiting, shown) => shown && waiting !== null);

const $eventsFailed = createStore(false)
  .on(upcoming.loaded, (_, { temporarilyFailed = [] }) => temporarilyFailed.length > 0)
  .on(upcoming.failed, () => true)
  .reset(noAccounts);

const $shared = combine(
  {
    accounts: $activeAccounts,
    listed: $listed,
    calendars: $visibleCalendars,
    read: $read,
    events: upcoming.$events,
    monthEvents: month.$events,
    listFailed: $listFailed,
    missing: $missingAccounts,
    eventsFailed: $eventsFailed,
    offlineSince: $offlineSince,
    calendarsSavedAt: $cachedCalendarsAt,
    savedAt: upcoming.$savedAt,
    monthSavedAt: month.$savedAt,
    monthPeriod: $monthPeriod,
  },
  ({ accounts, listed, calendars, read, events, monthEvents, listFailed, missing, eventsFailed, offlineSince, calendarsSavedAt, savedAt, monthSavedAt, monthPeriod }): SharedSchedule => ({
    accounts,
    calendars: listed ? calendars : null,
    events: read ? events.map(shownPart) : null,
    monthEvents: monthEvents.map(shownPart),
    failed: listFailed || missing.length > 0 || eventsFailed,
    offlineSince,
    calendarsSavedAt,
    eventsSavedAt: oldest(...Object.values(savedAt ?? {})),
    // a read may end after the widget is back at the current month
    monthSavedAt: monthPeriod && oldest(...Object.values(monthSavedAt ?? {})),
  }),
);

const run = Date.now();
let number = 0;
export const shareScheduleFx = createEffect((schedule: SharedSchedule) =>
  broadcast("events-shared", { ...schedule, order: { run, number: ++number } } satisfies SharedSchedule),
);
sample({
  clock: [$shared.updates, scheduleAsked],
  source: $shared,
  filter: ({ calendars, failed }) => calendars !== null || failed,
  target: shareScheduleFx,
});

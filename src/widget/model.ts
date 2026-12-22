// Widget model. The widget window is a separate page with its own state,
// so it has its own lightweight model on top of the same Google requests.
import { attach, combine, createEffect, createEvent, createStore, merge, sample, type Event, type Store } from "effector";
import { $cachedCalendarsAt, $cachedEventsAt, oldest } from "../model/connection";
import { $weekStart, languageChanged } from "../model/locale";
import { getAuthStatus } from "../shared/api/bridge";
import { DEMO, isDemo } from "../shared/api/demo";
import { keepOfflineOf } from "../shared/api/cache";
import { t } from "../shared/i18n";
import { broadcast, inTauri } from "../shared/api/bus";
import { VISIBILITY_KEY, calendarVisible, listAllCalendars, splitRef } from "../shared/api/calendar";
import { forgetFeeds } from "../shared/api/feeds";
import { NOTHING_LISTED, composeCalendars, keepTemporarilyFailed, loadEvents, type CalendarAnswers, type ListedCalendars, type LoadedEvents } from "../shared/api/load";
import { listTaskLists, listTasks, patchTask, type SharedTasks, type Task } from "../shared/api/tasks";
import type { AppError, AuthStatus, Calendar, CalendarEvent } from "../shared/api/types";
import { addDays, addMonths, isSameMonth, monthGrid, startOfDay, startOfMonth, toDateKey } from "../shared/lib/date";
import { whenPagingStops } from "../shared/lib/paging";
import { HOLIDAYS_KEY, holidayCalendar } from "../shared/lib/holidays";
import { readJson } from "../shared/lib/storage";
import { FEEDS_KEY, FEED_ACCOUNT, parseFeeds } from "../shared/lib/feeds";
import { dueTasks } from "./tasks";

const LOOK_AHEAD_DAYS = 45;

export const widgetStarted = createEvent();
export const authChanged = createEvent();
export const refreshRequested = createEvent();
export const minuteTicked = createEvent<Date>();
export const monthShifted = createEvent<1 | -1>();
export const monthReset = createEvent();
/** the round tick of a task: the task's key */
export const taskCompleted = createEvent<string>();
/** the tasks the main window sends */
export const tasksShared = createEvent<SharedTasks>();
/** the window listens for the tasks now: what the main window sent before is asked for */
export const tasksAsked = createEvent();
/** the window shows events and tasks (the widget, the tray agenda): only then they are read; quick add, which needs only the calendars, does not */
export const scheduleShown = createEvent();
const $showsSchedule = createStore(false, { serialize: "ignore" }).on(scheduleShown, () => true);
/** the window shows the month grid with its dots (the widget): only then is the month read */
export const monthShown = createEvent();
const $showsMonth = createStore(false, { serialize: "ignore" }).on(monthShown, () => true);

// widget refresh re-downloads .ics subscriptions too
refreshRequested.watch(forgetFeeds);

export const fetchStatusFx = createEffect<void, AuthStatus, AppError>(getAuthStatus);

/** calendars of all accounts, holidays and subscriptions from settings, but only those enabled in the main window */
const $listed = createStore(NOTHING_LISTED);
const readCalendarsFx = attach({
  source: $listed,
  mapParams: (accounts: string[], previous) => ({ accounts, previous }),
  effect: createEffect(async ({ accounts, previous }: { accounts: string[]; previous: ListedCalendars }) =>
    keepTemporarilyFailed(previous, accounts, await listAllCalendars(accounts))),
});

export const fetchCalendarsFx = createEffect<string[], Calendar[], AppError>(async (accounts) => {
  const { calendars } = await readCalendarsFx(accounts);
  if (accounts.includes(DEMO)) return calendars;
  const holidays = holidayCalendar(readJson<string | null>(HOLIDAYS_KEY, null), accounts, calendars);
  const visibility = readJson<Record<string, boolean>>(VISIBILITY_KEY, {});
  const feeds = parseFeeds(readJson<unknown>(FEEDS_KEY, []));
  return composeCalendars(calendars, holidays, feeds).filter((c) => calendarVisible(c, visibility));
});

type LoadedRange = Pick<LoadedEvents, "answers" | "events" | "cachedAt" | "failed" | "temporarilyFailed">;

/** nearest events for the list at the bottom */
export const fetchUpcomingFx = createEffect<{ calendars: Calendar[]; today: Date; earlier?: CalendarAnswers }, LoadedRange, AppError>(
  ({ calendars, today, earlier }) => loadEvents(calendars, { start: today, end: addDays(today, LOOK_AHEAD_DAYS) }, earlier),
);

/** events of the shown month's grid — for the dots */
export const fetchMonthFx = createEffect<
  { calendars: Calendar[]; month: Date; earlier?: CalendarAnswers },
  LoadedRange & { month: Date },
  AppError
>(async ({ calendars, month, earlier }) => {
  const grid = monthGrid(month);
  return { month, ...(await loadEvents(calendars, { start: grid[0], end: addDays(grid[41], 1) }, earlier)) };
});

export const $now = createStore(new Date()).on(minuteTicked, (_, d) => d);
export const $today = createStore(startOfDay($now.getState()), {
  updateFilter: (next, previous) => next.getTime() !== previous.getTime(),
}).on($now, (_, now) => startOfDay(now));

export const $month = createStore(startOfMonth(new Date()))
  .on(monthShifted, (m, step) => addMonths(m, step))
  .on(monthReset, () => startOfMonth(new Date()));

export const $isCurrentMonth = combine($month, $today, isSameMonth);

export const $status = createStore<AuthStatus | null>(null);
/** accounts with valid sign-in */
const activeAccounts = (s: AuthStatus | null): string[] =>
  s && (isDemo(s) || s.clientSource !== "none") ? s.accounts.filter((a) => a.signedIn).map((a) => a.email) : [];

export const $accounts = $status.map(activeAccounts);
export const $signedIn = $accounts.map((list) => list.length > 0);

/** a request came back as signed out: the sign-ins are read again, and a read that finds the same accounts signed in
 *  changes and loads nothing, so Google refusing even a fresh token does not make the window ask without end */
const recheckStatusFx = createEffect<void, AuthStatus, AppError>(getAuthStatus);
const signInsChanged = sample({
  clock: recheckStatusFx.doneData,
  source: $accounts,
  filter: (before, status) => JSON.stringify(activeAccounts(status)) !== JSON.stringify(before),
  fn: (_, status) => status,
});
const statusRead = merge([fetchStatusFx.doneData, signInsChanged]);
$status.on(statusRead, (_, s) => s);

const signedOut = statusRead.filter({ fn: (s) => activeAccounts(s).length === 0 });
const signedInOrFeed = (account: string, accounts: string[]) => account === FEED_ACCOUNT || accounts.includes(account);
type Ages = Partial<Record<string, number>>;
const agesOfSignedIn = (ages: Ages, accounts: string[]): Ages =>
  Object.fromEntries(Object.entries(ages).filter(([account]) => signedInOrFeed(account, accounts)));
const separateRequest = (accounts: string[]) => [...accounts];

const keepOfflineOfFx = createEffect((accounts: string[]) => keepOfflineOf((account) => accounts.includes(account)));
sample({ clock: $accounts.updates, target: keepOfflineOfFx });

// Responses are applied only for the latest request: two refreshes may finish in either order, and the month may
// return to one shown before (A → B → A), so neither the order nor the month tells a stale response apart.
// Effector hands the same params object to .done, so the latest one is kept and compared by reference.
const ofLatest = <P, D extends { params: P }>(clock: Event<D>, latest: Store<P | null>) =>
  sample({ clock, source: latest, filter: (last, done) => last === done.params, fn: (_, done) => done });

const $calendarsRequest = createStore<string[] | null>(null)
  .on(fetchCalendarsFx, (_, accounts) => accounts)
  .reset(signedOut);

const calendarsRead = ofLatest(readCalendarsFx.done, $calendarsRequest).map(({ result }) => result);
const calendarsLoaded = ofLatest(fetchCalendarsFx.done, $calendarsRequest).map(({ result }) => result);
const calendarsFailed = ofLatest(fetchCalendarsFx.fail, $calendarsRequest).map(({ error }) => error);

$listed
  .on(calendarsRead, (_, r) => r)
  .on($accounts.updates, (listed, accounts) => ({ ...listed, cachedAt: agesOfSignedIn(listed.cachedAt, accounts) }))
  .reset(signedOut);
sample({ source: $listed, fn: (listed) => oldest(...Object.values(listed.cachedAt)), target: $cachedCalendarsAt });
export const $calendars = createStore<Calendar[]>([])
  .on(calendarsLoaded, (_, c) => c)
  .on($accounts.updates, (list, accounts) => list.filter((c) => signedInOrFeed(c.account, accounts)))
  .reset(signedOut);
/** the calendar list has already been requested (successfully or not): before that "no calendars" means nothing yet */
export const $calendarsTried = createStore(false).on([calendarsLoaded, calendarsFailed], () => true).reset(signedOut);

export const $colors = $calendars.map((list) => Object.fromEntries(list.map((c) => [c.id, c.color])));

type UpcomingRequest = Parameters<typeof fetchUpcomingFx>[0];
type MonthRequest = Parameters<typeof fetchMonthFx>[0];

const keepSignedIn = (events: CalendarEvent[], accounts: string[]) =>
  events.filter((e) => signedInOrFeed(e.account, accounts) || e.alsoIn?.some((c) => accounts.includes(splitRef(c.calendarId).account)));
const unlessForSignedOut = <R extends { calendars: Calendar[] }>(request: R | null, accounts: string[]) =>
  // Stryker disable next-line OptionalChaining: with no request a reducer that throws leaves the store null as well
  request?.calendars.every((c) => signedInOrFeed(c.account, accounts)) ? request : null;

// Stryker disable next-line ObjectLiteral,StringLiteral: the widget's scope is never serialized
const $upcomingRequest = createStore<UpcomingRequest | null>(null, { serialize: "ignore" })
  .on(fetchUpcomingFx, (_, p) => p)
  .on($accounts.updates, unlessForSignedOut)
  .reset(signedOut);
// Stryker disable next-line ObjectLiteral,StringLiteral: the widget's scope is never serialized
const $monthRequest = createStore<MonthRequest | null>(null, { serialize: "ignore" })
  .on(fetchMonthFx, (_, p) => p)
  .on($accounts.updates, unlessForSignedOut)
  .reset(signedOut);

const upcomingLoaded = ofLatest(fetchUpcomingFx.done, $upcomingRequest).map(({ result }) => result);
const upcomingFailed = ofLatest(fetchUpcomingFx.fail, $upcomingRequest).map(({ error }) => error);

export const $upcoming = createStore<CalendarEvent[]>([])
  .on(upcomingLoaded, (_, r) => r.events)
  .on($accounts.updates, keepSignedIn)
  .reset(signedOut);

export const $monthEvents = createStore<CalendarEvent[]>([]).on($accounts.updates, keepSignedIn).reset(signedOut);

// while a new month is loading, the old month's dots are not shown
sample({ clock: $month.updates, fn: () => [], target: $monthEvents });

export const $error = createStore<string | null>(null)
  .on(
    sample({ clock: upcomingLoaded, source: $listed, fn: ({ missing = [] }, { temporarilyFailed = [] }) => [...missing, ...temporarilyFailed] }),
    (_, names) => (names.length ? t.errors.calendarsFailed(names.join(", ")) : null),
  )
  .on([calendarsFailed, upcomingFailed], (_, e) => e.message)
  .reset(signedOut);

// Stryker disable next-line ObjectLiteral,StringLiteral: the widget's scope is never serialized
const $upcomingSettled = createStore<UpcomingRequest | null>(null, { serialize: "ignore" }).on(
  ofLatest(fetchUpcomingFx.finally, $upcomingRequest),
  (_, { params }) => params,
);
export const $loading = combine($upcomingRequest, $upcomingSettled, (request, settled) => request !== null && request !== settled);

sample({ clock: [widgetStarted, authChanged], target: fetchStatusFx });
/** the last read of the accounts failed: what the window knows may be out of date */
export const $statusUnread = createStore(false)
  .on(fetchStatusFx.fail, () => true)
  .reset(fetchStatusFx.done);
sample({ clock: refreshRequested, source: $statusUnread, filter: Boolean, fn: () => undefined, target: fetchStatusFx });

sample({
  clock: [statusRead, refreshRequested],
  source: $accounts,
  filter: (accounts) => accounts.length > 0,
  fn: separateRequest,
  target: fetchCalendarsFx,
});

/** what each calendar gave last: shown while Google refuses it for a while */
const $upcomingAnswers = createStore<CalendarAnswers>({}).on(upcomingLoaded, (_, r) => r.answers ?? {});

sample({
  clock: calendarsLoaded,
  source: { today: $today, shows: $showsSchedule, earlier: $upcomingAnswers },
  filter: ({ shows }) => shows,
  fn: ({ today, earlier }, calendars) => ({ calendars, today, earlier }),
  target: fetchUpcomingFx,
});

const $monthAnswers = createStore<CalendarAnswers>({});

sample({
  clock: [calendarsLoaded, whenPagingStops($month).stopped, $weekStart.updates],
  source: { calendars: $calendars, month: $month, signedIn: $signedIn, shows: $showsMonth, earlier: $monthAnswers },
  filter: ({ signedIn, shows }) => signedIn && shows,
  fn: ({ calendars, month, earlier }) => ({ calendars, month, earlier }),
  target: fetchMonthFx,
});

// a response for a month already paged past, or for an older load of the same month, is not applied
const monthLoaded = sample({
  clock: fetchMonthFx.done,
  source: { month: $month, latest: $monthRequest },
  filter: ({ month, latest }, { params, result }) => latest === params && month.getTime() === result.month.getTime(),
  fn: (_, { result }) => result,
});
sample({ clock: monthLoaded, fn: (r) => r.events, target: $monthEvents });
$monthAnswers.on(monthLoaded, (_, r) => r.answers ?? {});

const $upcomingCachedAt = createStore<Ages>({})
  .on(upcomingLoaded, (_, r) => r.cachedAt ?? {})
  .on($accounts.updates, agesOfSignedIn);
const $monthCachedAt = createStore<Ages>({})
  .on(monthLoaded, (_, r) => r.cachedAt ?? {})
  .on($accounts.updates, agesOfSignedIn)
  .reset($month.updates);
sample({
  source: combine($upcomingCachedAt, $monthCachedAt, (upcoming, month) => oldest(...Object.values(upcoming), ...Object.values(month))),
  target: $cachedEventsAt,
});

// when a new day starts, go back to the current month and reload
sample({ clock: $today.updates, target: monthReset });
// the names of the holidays are in the app language
sample({
  clock: [$today.updates, languageChanged],
  source: $signedIn,
  filter: Boolean,
  target: refreshRequested,
});

sample({
  clock: [calendarsFailed, upcomingFailed],
  filter: (e) => e.kind === "not_signed_in",
  target: recheckStatusFx,
});

// --- tasks: open ones due by tomorrow, for the widget (today and overdue) and the tray agenda (today, tomorrow).
// Google limits the Tasks requests of the whole app a day, so only the main window reads them: it sends them here
// whenever they change and when asked. Only the tick goes to Google from here ---

/** Ask the main window for its tasks: it sends them once it has read them. In a browser without Tauri (the demo, the
 *  Store pictures) no main window answers, so the demo tasks are read here */
export const askTasksFx = createEffect(async (accounts: string[]): Promise<SharedTasks | null> => {
  if (inTauri) {
    broadcast("tasks-asked");
    return null;
  }
  const lists = (await Promise.all(accounts.map((account) => listTaskLists(account)))).flat();
  return { tasks: (await Promise.all(lists.map((list) => listTasks(list)))).flat() };
});
sample({ clock: askTasksFx.doneData.filterMap((shared) => shared ?? undefined), target: tasksShared });

export const completeTaskFx = createEffect<Task, Task, AppError>((task) => patchTask(task, { completed: true }));

const taskAccounts = (s: AuthStatus | null): string[] =>
  s && (isDemo(s) || s.clientSource !== "none") ? s.accounts.filter((a) => a.signedIn && a.features.includes("tasks")).map((a) => a.email) : [];
const $taskAccounts = $status.map(taskAccounts);
const noTaskAccounts = statusRead.filter({ fn: (status) => taskAccounts(status).length === 0 });

// A delayed message from another session must neither replace this list nor provide a task to tick.
const currentTasks = sample({
  clock: tasksShared,
  source: $taskAccounts,
  filter: (accounts, { tasks }) => !tasks.length || tasks.some((task) => accounts.includes(task.account)),
  fn: (accounts, { tasks }) => tasks.filter((task) => accounts.includes(task.account)),
});

/** what the main window sent last; null until it has */
// Stryker disable next-line ObjectLiteral,StringLiteral: the widget's scope is never serialized
const $shared = createStore<Task[] | null>(null, { serialize: "ignore" })
  .on(currentTasks, (_, tasks) => tasks)
  .reset(noTaskAccounts);
/** the main window has not sent its tasks yet: no tasks means nothing yet */
export const $tasksWaiting = combine($taskAccounts, $shared, (accounts, shared) => accounts.length > 0 && shared === null);
// A list received before the account change was confirmed did not include the new account here.
sample({
  clock: [tasksAsked, $taskAccounts.map((accounts) => String(accounts)).updates],
  source: { accounts: $taskAccounts, shows: $showsSchedule },
  filter: ({ accounts, shows }) => shows && accounts.length > 0,
  fn: ({ accounts }) => accounts,
  target: askTasksFx,
});

/** tasks whose tick waits for Google: hidden, and back in their place if Google refuses */
const $ticking = createStore<string[]>([], { serialize: "ignore" })
  .on(completeTaskFx, (keys, task) => [...keys, task.key])
  .on(completeTaskFx.finally, (keys, { params }) => keys.filter((k) => k !== params.key));
/** tasks Google completed from here, hidden while the main window still sends them open */
// Stryker disable next-line ObjectLiteral,StringLiteral,ArrayDeclaration: the widget's scope is never serialized, and no task has the key Stryker puts in
const $completedHere = createStore<string[]>([], { serialize: "ignore" })
  .on(completeTaskFx.done, (keys, { params }) => [...keys, params.key])
  .on(currentTasks, (keys, tasks) => keys.filter((k) => tasks.some((x) => x.key === k)))
  .reset(noTaskAccounts);

const $lastDay = $today.map((day) => toDateKey(addDays(day, 1)));

export const $tasks = combine($shared, $lastDay, $ticking, $completedHere, $taskAccounts, (shared, lastDay, ticking, completed, accounts) =>
  // Stryker disable next-line ArrayDeclaration: what Stryker puts in is no task with a day
  dueTasks(shared ?? [], lastDay).filter((x) => accounts.includes(x.account) && !ticking.includes(x.key) && !completed.includes(x.key)),
);

const completing = sample({
  clock: taskCompleted,
  source: $tasks,
  fn: (tasks, key) => tasks.find((x) => x.key === key) ?? null,
}).filterMap((task) => task ?? undefined);
sample({ clock: completing, target: completeTaskFx });
completeTaskFx.doneData.watch((task) => broadcast("tasks-changed", { from: "widget", task }));

/** why the last tick did not reach Google: Google's message, until the next tick or the main window sends its tasks again */
export const $taskError = createStore<string | null>(null)
  .on(completeTaskFx.failData, (_, e) => e.message)
  .reset([taskCompleted, noTaskAccounts, currentTasks, languageChanged]);
sample({ clock: completeTaskFx.failData, filter: (e) => e.kind === "not_signed_in", target: recheckStatusFx });

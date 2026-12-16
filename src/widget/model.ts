// Widget model. The widget window is a separate page with its own state,
// so it has its own lightweight model on top of the same Google requests.
import { attach, combine, createEffect, createEvent, createStore, merge, sample } from "effector";
import { $cachedCalendarsAt, $cachedEventsAt, oldest } from "../model/connection";
import { $weekStart, languageChanged } from "../model/locale";
import { getAuthStatus } from "../shared/api/bridge";
import { broadcast, inTauri } from "../shared/api/bus";
import { VISIBILITY_KEY, calendarVisible, listAllCalendars } from "../shared/api/calendar";
import { forgetFeeds } from "../shared/api/feeds";
import { composeCalendars, keepTemporarilyFailed, loadEvents, type LoadedEvents } from "../shared/api/load";
import { listTaskLists, listTasks, patchTask, type SharedTasks, type Task } from "../shared/api/tasks";
import type { AppError, AuthStatus, Calendar, CalendarEvent } from "../shared/api/types";
import { addDays, addMonths, isSameMonth, monthGrid, startOfDay, startOfMonth, toDateKey } from "../shared/lib/date";
import { HOLIDAYS_KEY, holidayCalendar } from "../shared/lib/holidays";
import { readJson } from "../shared/lib/storage";
import { FEEDS_KEY, parseFeeds } from "../shared/lib/feeds";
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
// Stryker disable next-line ArrayDeclaration: the previous calendars are taken by account, and what Stryker puts in has none
const $googleCalendars = createStore<Calendar[]>([]);
const readCalendarsFx = attach({
  source: $googleCalendars,
  mapParams: (accounts: string[], previous) => ({ accounts, previous }),
  effect: createEffect(async ({ accounts, previous }: { accounts: string[]; previous: Calendar[] }) => {
    const loaded = await listAllCalendars(accounts);
    return { calendars: keepTemporarilyFailed(previous, accounts, loaded), cachedAt: loaded.cachedAt };
  }),
});

export const fetchCalendarsFx = createEffect<string[], Calendar[], AppError>(async (accounts) => {
  const { calendars } = await readCalendarsFx(accounts);
  const holidays = holidayCalendar(readJson<string | null>(HOLIDAYS_KEY, null), accounts, calendars);
  const visibility = readJson<Record<string, boolean>>(VISIBILITY_KEY, {});
  const feeds = parseFeeds(readJson<unknown>(FEEDS_KEY, []));
  return composeCalendars(calendars, holidays, feeds).filter((c) => calendarVisible(c, visibility));
});

type LoadedRange = Pick<LoadedEvents, "events" | "cachedAt">;

/** nearest events for the list at the bottom */
export const fetchUpcomingFx = createEffect<{ calendars: Calendar[]; today: Date }, LoadedRange, AppError>(
  ({ calendars, today }) => loadEvents(calendars, { start: today, end: addDays(today, LOOK_AHEAD_DAYS) }),
);

/** events of the shown month's grid — for the dots */
export const fetchMonthFx = createEffect<
  { calendars: Calendar[]; month: Date },
  LoadedRange & { month: Date },
  AppError
>(async ({ calendars, month }) => {
  const grid = monthGrid(month);
  return { month, ...(await loadEvents(calendars, { start: grid[0], end: addDays(grid[41], 1) })) };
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
  s && s.clientSource !== "none" ? s.accounts.filter((a) => a.signedIn).map((a) => a.email) : [];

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

// Responses are applied only for the latest request: two refreshes may finish in either order, and the month may
// return to one shown before (A → B → A), so neither the order nor the month tells a stale response apart.
// Effector hands the same params object to .done, so the latest one is kept and compared by reference: each
// calendar refresh sends its own copy of the accounts, and a sign-out leaves no request whose answer is awaited.
const $calendarsRequest = createStore<string[] | null>(null, { serialize: "ignore" })
  .on(fetchCalendarsFx, (_, accounts) => accounts)
  .reset(signedOut);

const calendarsRead = sample({
  clock: readCalendarsFx.done,
  source: $calendarsRequest,
  filter: (latest, { params }) => latest === params,
  fn: (_, { result }) => result,
});
const calendarsLoaded = sample({
  clock: fetchCalendarsFx.done,
  source: $calendarsRequest,
  filter: (latest, { params }) => latest === params,
  fn: (_, { result }) => result,
});
const calendarsFailed = sample({
  clock: fetchCalendarsFx.fail,
  source: $calendarsRequest,
  filter: (latest, { params }) => latest === params,
  fn: (_, { error }) => error,
});

$googleCalendars.on(calendarsRead, (_, r) => r.calendars).reset(signedOut);
$cachedCalendarsAt.on(calendarsRead, (_, r) => r.cachedAt ?? null).reset(signedOut);
export const $calendars = createStore<Calendar[]>([]).on(calendarsLoaded, (_, c) => c).reset(signedOut);
/** the calendar list has already been requested (successfully or not): before that "no calendars" means nothing yet */
export const $calendarsTried = createStore(false).on(fetchCalendarsFx.finally, () => true).reset(signedOut);

export const $colors = $calendars.map((list) => Object.fromEntries(list.map((c) => [c.id, c.color])));

type UpcomingRequest = Parameters<typeof fetchUpcomingFx>[0];
type MonthRequest = Parameters<typeof fetchMonthFx>[0];
const $upcomingRequest = createStore<UpcomingRequest | null>(null, { serialize: "ignore" }).on(fetchUpcomingFx, (_, p) => p);
const $monthRequest = createStore<MonthRequest | null>(null, { serialize: "ignore" }).on(fetchMonthFx, (_, p) => p);

const upcomingLoaded = sample({
  clock: fetchUpcomingFx.done,
  source: $upcomingRequest,
  filter: (latest, { params }) => latest === params,
  fn: (_, { result }) => result,
});
const upcomingFailed = sample({
  clock: fetchUpcomingFx.fail,
  source: $upcomingRequest,
  filter: (latest, { params }) => latest === params,
  fn: (_, { error }) => error,
});

export const $upcoming = createStore<CalendarEvent[]>([])
  .on(upcomingLoaded, (_, r) => r.events)
  .reset(signedOut);

export const $monthEvents = createStore<CalendarEvent[]>([]).reset(signedOut);

// while a new month is loading, the old month's dots are not shown
sample({ clock: $month.updates, fn: () => [], target: $monthEvents });

export const $error = createStore<string | null>(null)
  .on(upcomingLoaded, () => null)
  .on([calendarsFailed, upcomingFailed], (_, e) => e.message);

export const $loading = fetchUpcomingFx.pending;

sample({ clock: [widgetStarted, authChanged], target: fetchStatusFx });

sample({
  clock: [statusRead, refreshRequested],
  source: $accounts,
  filter: (accounts) => accounts.length > 0,
  fn: (accounts) => [...accounts],
  target: fetchCalendarsFx,
});

sample({
  clock: calendarsLoaded,
  source: { today: $today, shows: $showsSchedule },
  filter: ({ shows }) => shows,
  fn: ({ today }, calendars) => ({ calendars, today }),
  target: fetchUpcomingFx,
});

sample({
  clock: [calendarsLoaded, $month.updates, $weekStart.updates],
  source: { calendars: $calendars, month: $month, signedIn: $signedIn, shows: $showsMonth },
  filter: ({ signedIn, shows }) => signedIn && shows,
  fn: ({ calendars, month }) => ({ calendars, month }),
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

const $upcomingCachedAt = createStore<number | null>(null).on(upcomingLoaded, (_, r) => r.cachedAt ?? null).reset(signedOut);
const $monthCachedAt = createStore<number | null>(null)
  .on(monthLoaded, (_, r) => r.cachedAt ?? null)
  .reset([signedOut, $month.updates]);
sample({ source: combine($upcomingCachedAt, $monthCachedAt, oldest), target: $cachedEventsAt });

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
  s && s.clientSource !== "none" ? s.accounts.filter((a) => a.signedIn && a.features.includes("tasks")).map((a) => a.email) : [];
const $taskAccounts = $status.map(taskAccounts);
const noTaskAccounts = statusRead.filter({ fn: (status) => taskAccounts(status).length === 0 });

/** what the main window sent last; null until it has */
// Stryker disable next-line ObjectLiteral,StringLiteral: the widget's scope is never serialized
const $shared = createStore<Task[] | null>(null, { serialize: "ignore" })
  .on(tasksShared, (_, { tasks }) => tasks)
  .reset(noTaskAccounts);
/** the main window has not sent its tasks yet: no tasks means nothing yet */
export const $tasksWaiting = combine($taskAccounts, $shared, (accounts, shared) => accounts.length > 0 && shared === null);
// waiting again after a sign-out seen here, the main window may have nothing new to send by itself
sample({
  clock: [tasksAsked, $tasksWaiting.updates.filter({ fn: Boolean })],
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
  .on(tasksShared, (keys, { tasks }) => keys.filter((k) => tasks.some((x) => x.key === k)))
  .reset(noTaskAccounts);

const $lastDay = $today.map((day) => toDateKey(addDays(day, 1)));

export const $tasks = combine($shared, $lastDay, $ticking, $completedHere, (shared, lastDay, ticking, completed) =>
  // Stryker disable next-line ArrayDeclaration: what Stryker puts in is no task with a day
  dueTasks(shared ?? [], lastDay).filter((x) => !ticking.includes(x.key) && !completed.includes(x.key)),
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
  .reset([taskCompleted, noTaskAccounts, tasksShared, languageChanged]);
sample({ clock: completeTaskFx.failData, filter: (e) => e.kind === "not_signed_in", target: recheckStatusFx });

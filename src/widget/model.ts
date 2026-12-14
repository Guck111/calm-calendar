// Widget model. The widget window is a separate page with its own state,
// so it has its own lightweight model on top of the same Google requests.
import { combine, createEffect, createEvent, createStore, merge, sample } from "effector";
import { $weekStart, languageChanged } from "../model/locale";
import { getAuthStatus } from "../shared/api/bridge";
import { broadcast } from "../shared/api/bus";
import { VISIBILITY_KEY, calendarVisible, listAllCalendars } from "../shared/api/calendar";
import { forgetFeeds } from "../shared/api/feeds";
import { composeCalendars, loadEvents } from "../shared/api/load";
import { TASK_VISIBILITY_KEY, listDueTasks, listTaskLists, patchTask, type Task } from "../shared/api/tasks";
import type { AppError, AuthStatus, Calendar, CalendarEvent } from "../shared/api/types";
import { addDays, addMonths, isSameMonth, monthGrid, startOfDay, startOfMonth, toDateKey, type DateRange } from "../shared/lib/date";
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
/** a task changed in another window: read only the tasks again */
export const tasksRefreshRequested = createEvent();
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
export const fetchCalendarsFx = createEffect<string[], Calendar[], AppError>(async (accounts) => {
  const { calendars } = await listAllCalendars(accounts);
  const holidays = holidayCalendar(readJson<string | null>(HOLIDAYS_KEY, null), accounts, calendars);
  const visibility = readJson<Record<string, boolean>>(VISIBILITY_KEY, {});
  const feeds = parseFeeds(readJson<unknown>(FEEDS_KEY, []));
  return composeCalendars(calendars, holidays, feeds).filter((c) => calendarVisible(c, visibility));
});

const loadRange = async (calendars: Calendar[], range: DateRange): Promise<CalendarEvent[]> =>
  (await loadEvents(calendars, range)).events;

/** nearest events for the list at the bottom */
export const fetchUpcomingFx = createEffect<{ calendars: Calendar[]; today: Date }, CalendarEvent[], AppError>(
  ({ calendars, today }) => loadRange(calendars, { start: today, end: addDays(today, LOOK_AHEAD_DAYS) }),
);

/** events of the shown month's grid — for the dots */
export const fetchMonthFx = createEffect<
  { calendars: Calendar[]; month: Date },
  { month: Date; events: CalendarEvent[] },
  AppError
>(async ({ calendars, month }) => {
  const grid = monthGrid(month);
  const events = await loadRange(calendars, { start: grid[0], end: addDays(grid[41], 1) });
  return { month, events };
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

export const $calendars = createStore<Calendar[]>([]).on(fetchCalendarsFx.doneData, (_, c) => c).reset(signedOut);
/** the calendar list has already been requested (successfully or not): before that "no calendars" means nothing yet */
export const $calendarsTried = createStore(false).on(fetchCalendarsFx.finally, () => true).reset(signedOut);

export const $colors = $calendars.map((list) => Object.fromEntries(list.map((c) => [c.id, c.color])));

// Responses are applied only for the latest request: two refreshes may finish in either order, and the month may
// return to one shown before (A → B → A), so neither the order nor the month tells a stale response apart.
// Effector hands the same params object to .done, so the latest one is kept and compared by reference.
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
  .on(upcomingLoaded, (_, e) => e)
  .reset(signedOut);

export const $monthEvents = createStore<CalendarEvent[]>([]).reset(signedOut);

// while a new month is loading, the old month's dots are not shown
sample({ clock: $month.updates, fn: () => [], target: $monthEvents });

export const $error = createStore<string | null>(null)
  .on(upcomingLoaded, () => null)
  .on([fetchCalendarsFx.failData, upcomingFailed], (_, e) => e.message);

export const $loading = fetchUpcomingFx.pending;

sample({ clock: [widgetStarted, authChanged], target: fetchStatusFx });

sample({
  clock: [statusRead, refreshRequested],
  source: $accounts,
  filter: (accounts) => accounts.length > 0,
  target: fetchCalendarsFx,
});

sample({
  clock: fetchCalendarsFx.doneData,
  source: { today: $today, shows: $showsSchedule },
  filter: ({ shows }) => shows,
  fn: ({ today }, calendars) => ({ calendars, today }),
  target: fetchUpcomingFx,
});

sample({
  clock: [fetchCalendarsFx.doneData, $month.updates, $weekStart.updates],
  source: { calendars: $calendars, month: $month, signedIn: $signedIn, shows: $showsMonth },
  filter: ({ signedIn, shows }) => signedIn && shows,
  fn: ({ calendars, month }) => ({ calendars, month }),
  target: fetchMonthFx,
});

// a response for a month already paged past, or for an older load of the same month, is not applied
sample({
  clock: fetchMonthFx.done,
  source: { month: $month, latest: $monthRequest },
  filter: ({ month, latest }, { params, result }) => latest === params && month.getTime() === result.month.getTime(),
  fn: (_, { result }) => result.events,
  target: $monthEvents,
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
  clock: [fetchCalendarsFx.failData, upcomingFailed],
  filter: (e) => e.kind === "not_signed_in",
  target: recheckStatusFx,
});

// --- tasks: open ones due by tomorrow, for the widget (today and overdue) and the tray agenda (today, tomorrow) ---

const readTasks = async (account: string, lastDay: string): Promise<Task[]> => {
  const lists = await listTaskLists(account);
  return (await Promise.all(lists.map((l) => listDueTasks(l, lastDay)))).flat();
};

type TasksRead = { accounts: string[]; today: Date; id: number };

export const fetchTasksFx = createEffect<TasksRead, Task[], AppError>(async ({ accounts, today }) => {
  const lastDay = toDateKey(addDays(today, 1));
  const results = await Promise.allSettled(accounts.map((a) => readTasks(a, lastDay)));
  if (results.every((r) => r.status === "rejected")) throw (results[0] as PromiseRejectedResult).reason as AppError;
  const tasks = results.flatMap((r) => (r.status === "fulfilled" ? r.value : []));
  return dueTasks(tasks, readJson<Record<string, boolean>>(TASK_VISIBILITY_KEY, {}), lastDay);
});

export const completeTaskFx = createEffect<Task, Task, AppError>((task) => patchTask(task, { completed: true }));

const taskAccounts = (s: AuthStatus | null): string[] =>
  s && s.clientSource !== "none" ? s.accounts.filter((a) => a.signedIn && a.features.includes("tasks")).map((a) => a.email) : [];
const $taskAccounts = $status.map(taskAccounts);
const noTaskAccounts = statusRead.filter({ fn: (status) => taskAccounts(status).length === 0 });

/** Number of the latest read: only its answer is used. A read on its way when the last account with tasks left,
 *  or when Google completed a ticked task, could bring back what is gone, so it is dropped */
const $readId = createStore(0, { serialize: "ignore" }).on(fetchTasksFx, (_, r) => r.id);
const tasksLoaded = sample({
  clock: fetchTasksFx.done,
  source: $readId,
  filter: (id, { params }) => params.id === id,
  fn: (_, { result }) => result,
});

/** the tasks as Google gave them, those being ticked included */
const $read = createStore<Task[]>([], { serialize: "ignore" }).on(tasksLoaded, (_, list) => list).reset(noTaskAccounts);
/** tasks whose tick waits for Google: hidden, and back in their place if Google refuses */
const $ticking = createStore<string[]>([], { serialize: "ignore" })
  .on(completeTaskFx, (keys, task) => [...keys, task.key])
  .on(completeTaskFx.finally, (keys, { params }) => keys.filter((k) => k !== params.key));
$read.on(completeTaskFx.done, (list, { params }) => list.filter((x) => x.key !== params.key));

export const $tasks = combine($read, $ticking, (list, ticking) => list.filter((x) => !ticking.includes(x.key)));

const completing = sample({
  clock: taskCompleted,
  source: $tasks,
  fn: (tasks, key) => tasks.find((x) => x.key === key) ?? null,
}).filterMap((task) => task ?? undefined);
sample({ clock: completing, target: completeTaskFx });
completeTaskFx.done.watch(() => broadcast("tasks-changed", { from: "widget" }));

const readAsked = createEvent();
sample({
  clock: [statusRead, refreshRequested, tasksRefreshRequested, readAsked],
  source: { accounts: $taskAccounts, today: $today, id: $readId, shows: $showsSchedule },
  filter: ({ accounts, shows }) => shows && accounts.length > 0,
  fn: ({ accounts, today, id }) => ({ accounts, today, id: id + 1 }),
  target: fetchTasksFx,
});
$readId.on(noTaskAccounts, (id) => id + 1);
const readDropped = sample({ clock: completeTaskFx.done, source: fetchTasksFx.pending, filter: Boolean });
sample({ clock: readDropped, target: readAsked });

/** the latest read started when a tick failed: only a read started after it tells what is true now */
const $readAtTickFailure = createStore(0, { serialize: "ignore" }).on(
  sample({ clock: completeTaskFx.fail, source: $readId }),
  (_, id) => id,
);
const readAfterTickFailure = sample({ clock: tasksLoaded, source: { failedAt: $readAtTickFailure, id: $readId }, filter: ({ failedAt, id }) => id > failedAt });

/** why the last tick did not reach Google: Google's message, until the next tick or a read started after it */
export const $taskError = createStore<string | null>(null)
  .on(completeTaskFx.failData, (_, e) => e.message)
  .reset([taskCompleted, noTaskAccounts, readAfterTickFailure, languageChanged]);
sample({ clock: completeTaskFx.failData, filter: (e) => e.kind === "not_signed_in", target: recheckStatusFx });

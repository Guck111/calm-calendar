// The model of the small windows: the widget, the tray agenda and quick add. Each is a page of its own. The main window
// reads the calendars, the events and the tasks from Google and sends them here
import { combine, createEffect, createEvent, createStore, merge, sample } from "effector";
import { $cachedCalendarsAt, $cachedEventsAt, $offlineSince, oldest } from "@/model/connection";
import { languageChanged, localeChanged } from "@/model/locale";
import { getAuthStatus } from "@/shared/api/bridge";
import { DEMO, isDemo } from "@/shared/api/demo";
import { broadcast, inTauri } from "@/shared/api/bus";
import { VISIBILITY_KEY, calendarVisible, listAllCalendars } from "@/shared/api/calendar";
import { splitRef } from "@/shared/api/ref";
import { composeCalendars, isIn, loadEvents } from "@/shared/api/load";
import { comingDays, gridOf, schedulePeriod, sentBefore, type ScheduleAsked, type SharedSchedule, type ShownEvent } from "@/shared/api/schedule";
import { listTaskLists, listTasks, patchTask, type SharedTasks, type Task } from "@/shared/api/tasks";
import type { AppError, AuthStatus } from "@/shared/api/types";
import { addDays, addMonths, isSameMonth, startOfDay, startOfMonth, toDateKey } from "@/shared/lib/date";
import { whenPagingStops } from "@/shared/lib/paging";
import { HOLIDAYS_KEY, holidayCalendar } from "@/shared/lib/holidays";
import { readJson } from "@/shared/lib/storage";
import { FEEDS_KEY, FEED_ACCOUNT, parseFeeds } from "@/shared/lib/feeds";
import { dueTasks } from "./tasks";

export const widgetStarted = createEvent();
export const authChanged = createEvent();
/** the window came on screen again: nothing is read from Google for that */
export const windowShown = createEvent();
export const $timesShown = createStore(0).on(windowShown, (times) => times + 1);
/** "Could not load" was clicked: the main window reads everything again */
export const refreshRequested = createEvent();
export const minuteTicked = createEvent<Date>();
export const monthShifted = createEvent<1 | -1>();
export const monthReset = createEvent();
/** the round tick of a task: the task's key */
export const taskCompleted = createEvent<string>();
/** the calendars and events the main window sends */
export const scheduleShared = createEvent<SharedSchedule>();
/** the window listens for them now: what the main window sent before is asked for */
export const scheduleAsked = createEvent();
/** the tasks the main window sends */
export const tasksShared = createEvent<SharedTasks>();
/** the window listens for the tasks now: what the main window sent before is asked for */
export const tasksAsked = createEvent();
/** the window shows tasks (the widget, the tray agenda): only then they are asked for */
export const scheduleShown = createEvent();
const $showsSchedule = createStore(false, { serialize: "ignore" }).on(scheduleShown, () => true);
/** the window shows the month grid with its dots (the widget): only then is the month asked for */
export const monthShown = createEvent();
const $showsMonth = createStore(false, { serialize: "ignore" }).on(monthShown, () => true);

export const fetchStatusFx = createEffect<void, AuthStatus, AppError>(getAuthStatus);

export const $now = createStore(new Date()).on(minuteTicked, (_, d) => d);
export const $today = createStore(startOfDay($now.getState()), {
  updateFilter: (next, previous) => next.getTime() !== previous.getTime(),
}).on($now, (_, now) => startOfDay(now));

export const $month = createStore(startOfMonth(new Date()))
  .on(monthShifted, (m, step) => addMonths(m, step))
  .on(monthReset, () => startOfMonth(new Date()));
// when a new day starts, go back to the current month
sample({ clock: $today.updates, target: monthReset });

export const $isCurrentMonth = combine($month, $today, isSameMonth);

export const $status = createStore<AuthStatus | null>(null);
/** accounts with valid sign-in */
const activeAccounts = (s: AuthStatus | null): string[] =>
  s && (isDemo(s) || s.clientSource !== "none") ? s.accounts.filter((a) => a.signedIn).map((a) => a.email) : [];

export const $accounts = $status.map(activeAccounts);
export const $signedIn = $accounts.map((list) => list.length > 0);

/** the sign-ins may differ from what this window knows: they are read again, and a read that finds the same accounts
 *  signed in changes nothing, so Google refusing even a fresh token does not make the window ask without end */
const recheckStatusFx = createEffect<void, AuthStatus, AppError>(getAuthStatus);
const signInsChanged = sample({
  clock: recheckStatusFx.doneData,
  source: $accounts,
  filter: (before, status) => JSON.stringify(activeAccounts(status)) !== JSON.stringify(before),
  fn: (_, status) => status,
});
const statusRead = merge([fetchStatusFx.doneData, signInsChanged]);
$status.on(statusRead, (_, s) => s);

sample({ clock: [widgetStarted, authChanged], target: fetchStatusFx });
/** the last read of the accounts failed: what the window knows may be out of date */
export const $statusUnread = createStore(false)
  .on(fetchStatusFx.fail, () => true)
  .reset(fetchStatusFx.done);
sample({
  clock: [refreshRequested, windowShown, minuteTicked],
  source: { unread: $statusUnread, reading: fetchStatusFx.pending },
  filter: ({ unread, reading }) => unread && !reading,
  fn: () => undefined,
  target: fetchStatusFx,
});

// --- calendars and events. Google limits the requests of a user a minute, so only the main window reads them: it sends
// them here whenever they change and when asked ---

/** In a browser without Tauri (the demo, the Store pictures) no main window answers, so they are read here */
const readHere = async (accounts: string[], month?: Date): Promise<SharedSchedule> => {
  const { calendars: google } = await listAllCalendars(accounts);
  const holidays = holidayCalendar(readJson<string | null>(HOLIDAYS_KEY, null), accounts, google);
  const all = accounts.includes(DEMO) ? google : composeCalendars(google, holidays, parseFeeds(readJson<unknown>(FEEDS_KEY, null)));
  const visibility = readJson<Record<string, boolean>>(VISIBILITY_KEY, {});
  const calendars = all.filter((c) => calendarVisible(c, visibility));
  const { events, temporarilyFailed = [] } = await loadEvents(calendars, schedulePeriod(startOfDay(new Date())));
  // Stryker disable next-line ArrayDeclaration: the text Stryker puts in is an event of no account, so it is left out
  const monthEvents = month ? (await loadEvents(calendars, gridOf(month))).events : [];
  return { accounts, calendars, events, monthEvents, failed: temporarilyFailed.length > 0, offlineSince: null, calendarsSavedAt: null, eventsSavedAt: null, monthSavedAt: null };
};

type Asked = { accounts: string[]; month?: Date };
export const askScheduleFx = createEffect(async ({ accounts, month }: Asked): Promise<SharedSchedule | null> => {
  if (inTauri) {
    broadcast("events-asked", { month: month && toDateKey(month) } satisfies ScheduleAsked);
    return null;
  }
  return accounts.length ? readHere(accounts, month) : null;
});
sample({ clock: askScheduleFx.doneData.filterMap((shared) => shared ?? undefined), target: scheduleShared });

const askAgainFx = createEffect(() => broadcast("refresh-asked"));
sample({ clock: refreshRequested, target: askAgainFx });

/** the start of the main window that sent the last message */
// Stryker disable next-line ObjectLiteral,StringLiteral: the scope of a small window is never serialized
const $mainRun = createStore<number | null>(null, { serialize: "ignore" }).on(scheduleShared.filterMap(({ order }) => order), (_, { run }) => run);

sample({
  clock: [scheduleAsked, whenPagingStops($month).stopped, statusRead, refreshRequested, localeChanged],
  source: { accounts: $accounts, month: $month, showsMonth: $showsMonth },
  fn: ({ accounts, month, showsMonth }) => ({ accounts, ...(showsMonth ? { month } : {}) }),
  target: askScheduleFx,
});

// a main window started again does not know which month the grid is turned to
sample({
  clock: $mainRun.updates,
  source: $isCurrentMonth,
  filter: (isCurrent) => !isCurrent,
  fn: () => undefined,
  target: scheduleAsked,
});

// a sign-in that expired is found by the main window: Google answers it alone
sample({
  clock: scheduleShared,
  source: { status: $status, accounts: $accounts },
  filter: ({ status, accounts }, shared) => status !== null && JSON.stringify(shared.accounts) !== JSON.stringify(accounts),
  fn: () => undefined,
  target: recheckStatusFx,
});

const signedOut = statusRead.filter({ fn: (s) => activeAccounts(s).length === 0 });
/** what the main window sent last */
// Stryker disable next-line ObjectLiteral,StringLiteral: the scope of a small window is never serialized
const $sent = createStore<SharedSchedule | null>(null, { serialize: "ignore" })
  .on(scheduleShared, (last, sent) => (last && sentBefore(sent, last) ? last : sent))
  .reset(signedOut);

const signedInOrFeed = (account: string, accounts: string[]) => account === FEED_ACCOUNT || accounts.includes(account);
const keepSignedIn = (events: ShownEvent[], accounts: string[]) =>
  events.filter((e) => signedInOrFeed(e.account, accounts) || e.alsoIn?.some((c) => accounts.includes(splitRef(c.calendarId).account)));

/** A message of another session, delayed or ahead, shows nothing. Of the accounts signed out here since, nothing stays */
const $schedule = combine($sent, $accounts, (sent, accounts): SharedSchedule | null =>
  sent?.accounts.some((a) => accounts.includes(a))
    ? {
        ...sent,
        calendars: sent.calendars?.filter((c) => signedInOrFeed(c.account, accounts)) ?? null,
        events: sent.events && keepSignedIn(sent.events, accounts),
        monthEvents: keepSignedIn(sent.monthEvents, accounts),
      }
    : null,
);

export const $calendars = $schedule.map((schedule) => schedule?.calendars ?? []);
/** the main window has read the calendars, or could not: before that "no calendars" means nothing yet */
export const $calendarsTried = $schedule.map((schedule) => schedule !== null);
export const $colors = $calendars.map((list) => Object.fromEntries(list.map((c) => [c.id, c.color])));

/** nearest events for the list at the bottom */
export const $upcoming = combine($schedule, $today, (schedule, today) => schedule?.events?.filter(isIn(comingDays(today))) ?? []);
/** events for the dots of the month grid */
export const $monthEvents = $schedule.map((schedule) => (schedule ? [...(schedule.events ?? []), ...schedule.monthEvents] : []));

/** some calendars could not be read */
export const $loadFailed = $schedule.map((schedule) => schedule?.failed ?? false);
/** the events have not come yet: no events means nothing yet */
export const $loading = combine($schedule, $signedIn, (schedule, signedIn) => signedIn && !schedule?.events && !schedule?.failed);

/** what this window shows has not come from the main one: quick add shows the calendars alone */
export const $waiting = combine($loading, $signedIn, $calendarsTried, $showsSchedule, (loading, signedIn, tried, showsSchedule) =>
  showsSchedule ? loading : signedIn && !tried,
);

sample({ source: $schedule, fn: (schedule) => schedule?.offlineSince ?? null, target: $offlineSince });
sample({ source: $schedule, fn: (schedule) => schedule?.calendarsSavedAt ?? null, target: $cachedCalendarsAt });
sample({
  source: { schedule: $schedule, showsMonth: $showsMonth },
  fn: ({ schedule, showsMonth }) => oldest(schedule?.eventsSavedAt, showsMonth ? schedule?.monthSavedAt : null),
  target: $cachedEventsAt,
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

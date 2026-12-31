// Google Tasks of every account that gave the "tasks" permission: the lists and tasks on screen, what is open and
// hidden, and what became of the last reading. Reading is in tasks-reading.ts, changing in tasks-changes.ts.
import { combine, createEvent, createStore, merge, sample, type Effect } from "effector";
import { TASK_COLLAPSED_KEY, TASK_VISIBILITY_KEY, listOfKey, type Task, type TaskList } from "@/shared/api/tasks";
import type { AppError } from "@/shared/api/types";
import { DEMO } from "@/shared/api/demo";
import { splitRef } from "@/shared/api/ref";
import { t } from "@/shared/i18n";
import { readJson, writeJson } from "@/shared/lib/storage";
import { mergeTasks } from "@/shared/lib/tasks";
import { $accounts, sessionLost, signOutFx } from "./auth";
import { languageChanged } from "./locale";
import { fetchTasksFx, syncTasksFx, type AccountSync, type Loaded } from "./tasks-requests";

/** show or hide the tasks of a list in the calendar */
export const taskListToggled = createEvent<string>();
/** the line for a new subtask under a task: the task's key; null closes it */
export const subtaskStarted = createEvent<string | null>();
/** the task open for editing in the side panel; null closes it */
export const taskOpened = createEvent<string | null>();
export const openTaskRequested = createEvent();
/** a task with unsaved text is back after a new sign-in: its editor opens again, the panel stays as it is */
export const taskResumed = createEvent<string>();
/** the same for the line of a new subtask: its task's key */
export const subtaskResumed = createEvent<string>();
/** the task or the line on screen came back by itself: nobody asked for it, so it does not take the focus */
// Stryker disable next-line BooleanLiteral: every way to open a task or a line sets it
export const $cameBack = createStore(false)
  .on([taskResumed, subtaskResumed], () => true)
  .on([taskOpened, subtaskStarted], () => false);

/** accounts with a valid sign-in that allowed tasks, as one text: the tasks are read again only when it changes */
export const $taskAccountsKey = $accounts.map((list) =>
  list
    .filter((a) => a.signedIn && a.features.includes("tasks"))
    .map((a) => a.email)
    .join("\n"),
);
export const $taskAccounts = $taskAccountsKey.map((key) => (key ? key.split("\n") : []));

/** Number of the latest request: an answer to an older one, or one that arrives after a sign-out, is dropped */
export const $requestId = createStore(0)
  .on([fetchTasksFx, syncTasksFx], (_, r) => r.id)
  .on(signOutFx, (id) => id + 1);

/** every list and task after a whole reading, the accounts that failed as they were */
export const tasksLoaded = createEvent<Loaded>();

/** the last account that allowed tasks is gone: nothing to read, nothing to show */
export const tasksEmptied = createEvent();
$requestId.on(tasksEmptied, (id) => id + 1);

const failedNow = <P extends { id: number }, D>(fx: Effect<P, D, AppError>) =>
  sample({ clock: fx.fail, source: $requestId, filter: (id, { params }) => params.id === id, fn: (_, { error }) => error });
const wholeReadFailed = failedNow(fetchTasksFx);
const changesReadFailed = failedNow(syncTasksFx);
export const readFailed = merge([wholeReadFailed, changesReadFailed]);
/** a reading of the changes without a network leaves the tasks on screen: the calendar says it is offline */
export const tasksFailed = merge([wholeReadFailed, changesReadFailed.filter({ fn: (e) => e.kind !== "network" })]);

export const tasksSynced = sample({
  clock: syncTasksFx.done,
  source: $requestId,
  filter: (id, { params }) => params.id === id,
  fn: (_, { params, result }) => ({ accounts: params.accounts, withLists: params.kind === "lists", ...result }),
});
/** some accounts answered and the others failed: their tasks may be behind Google */
export const readPartlyFailed = merge([tasksLoaded, tasksSynced]).filterMap((r) => r.refusal);

/** the account signed out, or null when every account did; a failed sign-out leaves the account */
export const accountGone = signOutFx.done.map(({ params }) => params || null);
/** a sign-out takes off what belongs to that account; the rest stays until the read after it */
export const isGone = (x: { account: string }, gone: string | null) => gone === null || x.account === gone;

/** the lists and tasks of every account after a reading of the changes, the accounts that failed as they were */
export const tasksMerged = createEvent<{ lists: TaskList[]; tasks: Task[]; failed: string[] }>();

export const $taskLists = createStore<TaskList[]>([])
  .on(tasksLoaded, (_, r) => r.lists)
  .on(tasksMerged, (_, r) => r.lists)
  .on(accountGone, (lists, gone) => lists.filter((x) => !isGone(x, gone)))
  .reset(tasksEmptied);

/** the task is replaced or put back: the screen was changed before Google answered */
export const taskSet = createEvent<Task>();
export const tasksRemoved = createEvent<string[]>();
export const tasksRestored = createEvent<{ task: Task; index: number }[]>();
export const taskAdded = createEvent<Task>();
export const taskReplaced = createEvent<{ key: string; task: Task }>();

export const $tasks = createStore<Task[]>([])
  .on(tasksLoaded, (_, r) => r.tasks)
  .on(tasksMerged, (_, r) => r.tasks)
  .on(taskSet, (list, task) => list.map((x) => (x.key === task.key ? task : x)))
  .on(taskAdded, (list, task) => [task, ...list])
  .on(taskReplaced, (list, { key, task }) => list.map((x) => (x.key === key ? task : x)))
  .on(tasksRemoved, (list, keys) => list.filter((x) => !keys.includes(x.key)))
  .on(tasksRestored, (list, removed) => {
    const next = [...list];
    for (const { task, index } of removed) next.splice(Math.min(index, next.length), 0, task);
    return next;
  })
  .reset(tasksEmptied);

sample({
  clock: fetchTasksFx.done,
  source: { id: $requestId, lists: $taskLists, tasks: $tasks },
  filter: ({ id }, { result }) => result.id === id,
  fn: ({ lists, tasks }, { params, result: r }) => {
    const byAccount = <T extends { account: string }>(before: T[], read: T[]) =>
      params.accounts.flatMap((a) => (r.failed.includes(a) ? before : read).filter((x) => x.account === a));
    return { ...r, lists: byAccount(lists, r.lists), tasks: byAccount(tasks, r.tasks) };
  },
  target: tasksLoaded,
});

const withSynced = (lists: TaskList[], tasks: Task[], { accounts, synced }: { accounts: string[]; synced: AccountSync[] }) => {
  const of = (account: string) => synced.find((x) => x.account === account);
  let next = tasks.filter((x) => accounts.includes(x.account));
  for (const read of synced) {
    next = read.gone ? mergeTasks(next, read.tasks, read.gone) : [...next.filter((x) => x.account !== read.account), ...read.tasks];
    const listIds = new Set(read.lists.map((x) => x.id));
    next = next.filter((x) => x.account !== read.account || listIds.has(x.listId));
  }
  return {
    lists: accounts.flatMap((a) => of(a)?.lists ?? lists.filter((x) => x.account === a)),
    tasks: next,
    failed: accounts.filter((a) => !of(a)),
  };
};

sample({
  clock: tasksSynced,
  source: { lists: $taskLists, tasks: $tasks },
  fn: ({ lists, tasks }, synced) => withSynced(lists, tasks, synced),
  target: tasksMerged,
});

/** per account, Google's latest time among what was read; own changes never move it */
export const $marks = createStore<Record<string, string>>({})
  .on(tasksLoaded, (_, r) => r.marks ?? {})
  .on(tasksSynced, (marks, { accounts, synced }) => ({
    ...Object.fromEntries(Object.entries(marks).filter(([account]) => accounts.includes(account))),
    ...Object.fromEntries(synced.flatMap((x) => (x.mark ? [[x.account, x.mark]] : []))),
  }))
  .on(accountGone, (marks, gone) => Object.fromEntries(Object.entries(marks).filter(([account]) => !isGone({ account }, gone))))
  .reset(tasksEmptied);

/** when the last reading of the lists came back */
export const $listsReadAt = createStore(0)
  .on([tasksLoaded, tasksSynced.filter({ fn: (r) => r.withLists })], () => Date.now())
  .reset(tasksEmptied);
/** the last reading failed or showed saved answers: what is on screen may be behind Google */
// Stryker disable next-line BooleanLiteral: the first read sets it, and before it every account counts as never read anyway
export const $readBehind = createStore(false)
  .on(readFailed, () => true)
  .on([tasksLoaded, tasksSynced], (_, r) => r.refusal !== undefined || Boolean(r.saved))
  .reset(tasksEmptied);

sample({
  clock: accountGone,
  source: $tasks,
  filter: (tasks, gone) => tasks.some((x) => isGone(x, gone)),
  fn: (tasks, gone) => tasks.filter((x) => isGone(x, gone)).map((x) => x.key),
  target: tasksRemoved,
});

/** why the tasks could not be read; a failed change goes to the error bar instead */
export const $tasksError = createStore<string | null>(null)
  .on(tasksFailed, (_, e) => t.tasks.loadFailed(e.message))
  .reset([tasksLoaded, tasksMerged, signOutFx.done, languageChanged]);

export const $reading = combine(fetchTasksFx.pending, syncTasksFx.pending, (whole, changes) => whole || changes);

/** a choice made per task list, kept over restarts; the preview's lists are not saved */
const keptPerList = (key: string) => {
  const $choice = createStore<Record<string, boolean>>(readJson(key, {}) ?? {});
  $choice.updates.watch((v) => writeJson(key, Object.fromEntries(Object.entries(v).filter(([id]) => !id.startsWith(DEMO + "\u0000")))));
  return $choice;
};

/** lists switched off in the calendar; a list not mentioned is on */
export const $taskListVisibility = keptPerList(TASK_VISIBILITY_KEY).on(taskListToggled, (v, id) => ({ ...v, [id]: v[id] === false }));

/** collapse or expand a list in the side panel */
export const taskListFolded = createEvent<string>();
/** lists collapsed in the side panel; the calendar, the widget and the tray agenda show their tasks all the same */
export const $collapsedTaskLists = keptPerList(TASK_COLLAPSED_KEY)
  .on(taskListFolded, (v, id) => ({ ...v, [id]: !v[id] }))
  .on(accountGone, (v, gone) => Object.fromEntries(Object.entries(v).filter(([id]) => !isGone(splitRef(id), gone))));

/** tasks shown in Week, Day, Month and Schedule */
export const $gridTasks = combine($tasks, $taskListVisibility, (tasks, visibility) =>
  tasks.filter((x) => x.due !== undefined && visibility[x.listId] !== false),
);

const closedIfRemoved = (key: string | null, removed: string[]) => (key !== null && removed.includes(key) ? null : key);
/** a read without the task still to do: its sign-in expired, or it was deleted or completed elsewhere */
const closedIfNotRead = (key: string | null, { tasks }: { tasks: Task[] }) =>
  tasks.some((x) => x.key === key && !x.completed) ? key : null;

export const $newSubtaskOf = createStore<string | null>(null)
  .on([subtaskStarted, subtaskResumed], (_, key) => key)
  .on(taskOpened, (line, opened) => (opened === null ? line : null))
  .on(tasksRemoved, closedIfRemoved)
  .on([tasksLoaded, tasksMerged], closedIfNotRead)
  .reset(tasksEmptied);

export const $openTask = createStore<string | null>(null)
  .on([taskOpened, taskResumed], (_, key) => key)
  .on(tasksRemoved, closedIfRemoved)
  .on([tasksLoaded, tasksMerged], closedIfNotRead)
  .reset(tasksEmptied);

// what is opened or comes back must be seen: its list expands
const askedAgain = sample({ clock: openTaskRequested, source: $openTask });
const toBeSeen = merge([taskOpened, taskResumed, subtaskResumed, askedAgain]).filterMap((key) => key ?? undefined);
/** a collapsed list expands; any other id changes nothing */
export const expanded = (v: Record<string, boolean>, id: string) => (v[id] ? { ...v, [id]: false } : v);
// a completed task opens nowhere: there is nothing to see
$collapsedTaskLists.on(
  sample({ clock: toBeSeen, source: $tasks, filter: (tasks, key) => tasks.some((x) => x.key === key && !x.completed), fn: (_, key) => key }),
  (v, key) => expanded(v, listOfKey(key)),
);

// --- reading ---

sample({ clock: $taskAccountsKey.updates, filter: (key) => key === "", target: tasksEmptied });

sample({ clock: tasksFailed, filter: (e) => e.kind === "not_signed_in", target: sessionLost });

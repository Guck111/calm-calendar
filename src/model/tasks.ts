// Google Tasks of every account that gave the "tasks" permission. A change shows on screen at once and goes
// to Google after; a refusal puts the screen back and says why.
import { combine, createEffect, createEvent, createStore, merge, sample, type Effect, type Event } from "effector";
import { isTransient, toAppError } from "../shared/api/bridge";
import { pageBatch } from "../shared/api/calendar";
import { broadcast } from "../shared/api/bus";
import {
  clearCompleted,
  createTask,
  deleteTask,
  latestOf,
  listChangedTasks,
  listTaskLists,
  listTasks,
  moveTask,
  patchTask,
  taskKey,
  type SharedTasks,
  type Task,
  type TaskChanges,
  type TaskList,
  type TaskPlace,
  TASK_VISIBILITY_KEY,
} from "../shared/api/tasks";
import type { AppError } from "../shared/api/types";
import { t } from "../shared/i18n";
import { toDateKey } from "../shared/lib/date";
import { readJson, writeJson } from "../shared/lib/storage";
import { isTemp, lastOpenSubtask, mergeTasks, nesting } from "../shared/lib/tasks";
import { DEMO } from "../shared/api/demo";
import { $demo, $accounts, fetchStatusFx, sessionLost, signedInAgain, signOutFx } from "./auth";
import { actionFailed, actionStarted } from "./events";
import { languageChanged } from "./locale";
import { $offlineSince } from "./connection";
import { retryClicked, retryFx } from "./sync";
import { soundPlayed } from "./ui-sound";

/** read the lists and tasks again */
export const tasksRequested = createEvent();
sample({ clock: languageChanged, filter: $demo, target: tasksRequested });
/** the timer checks every 5 minutes whether the hourly reading of what changed is due */
export const tasksSyncDue = createEvent();
/** the main window is shown or gets the focus */
export const tasksWindowShown = createEvent();
/** the Refresh button */
export const tasksRefreshClicked = createEvent();
/** the widget or the tray agenda asks for the tasks it shows */
export const tasksShareAsked = createEvent();
/** a task the widget changed, as Google answered */
export const taskSavedElsewhere = createEvent<Task>();
/** tick or un-tick: the task's key */
export const taskToggled = createEvent<string>();
export const taskChanged = createEvent<{ key: string; changes: TaskChanges }>();
/** the app gives a task the day of the event made from it */
export const taskScheduled = createEvent<{ key: string; changes: TaskChanges }>();
/** with a parent (its Google id) the new task is a subtask */
export const taskCreated = createEvent<{ listId: string; title: string; due?: string; parent?: string }>();
/** in: under the open task above it; out: a subtask goes to the list right after its task */
export const taskMoved = createEvent<{ key: string; to: "in" | "out" }>();
export const taskDeleted = createEvent<string>();
/** delete the completed tasks of a list: the list's id */
export const completedCleared = createEvent<string>();
/** show or hide the tasks of a list in the calendar */
export const taskListToggled = createEvent<string>();
/** the line for a new subtask under a task: the task's key; null closes it */
export const subtaskStarted = createEvent<string | null>();
/** the task open for editing in the side panel; null closes it */
export const taskOpened = createEvent<string | null>();
export const openTaskRequested = createEvent();

type Request = { accounts: string[]; id: number };
/** marks: per account, Google's latest time among what was read; the next reading asks what changed after it */
/** saved: some account showed its saved answers */
type Loaded = { lists: TaskList[]; tasks: Task[]; failed: string[]; id: number; marks?: Record<string, string>; refusal?: AppError; saved?: boolean };

type AccountRead = { lists: TaskList[]; tasks: Task[]; mark?: string; saved?: boolean };

/** While Google cannot be asked the saved answers are shown: then the account gets no mark and counts as not read */
const readAccount = async (account: string): Promise<AccountRead> => {
  const pages = pageBatch();
  const { lists, tasks } = await pages.whole(async (read) => {
    const lists = await listTaskLists(account, read);
    return { lists, tasks: (await Promise.all(lists.map((l) => listTasks(l, new Date(), read)))).flat() };
  });
  return { lists, tasks, ...(pages.ageByAccount().cachedAt ? { saved: true } : { mark: latestOf([...lists, ...tasks].map((x) => x.updated)) }) };
};

/** what each account gave, the accounts that failed and why the first did; throws when every account failed */
const readEach = async <R>(accounts: string[], read: (account: string) => Promise<R>) => {
  const results = await Promise.allSettled(accounts.map(read));
  const refusals = results.flatMap((r) => (r.status === "rejected" ? [toAppError(r.reason)] : []));
  const [refusal] = refusals;
  if (refusal && refusals.length === results.length) throw refusal;
  return {
    read: results.flatMap((r, i) => (r.status === "fulfilled" ? [{ account: accounts[i], ...r.value }] : [])),
    failed: accounts.filter((_, i) => results[i].status === "rejected"),
    ...(refusal ? { refusal } : {}),
  };
};

const shownSaved = (read: AccountRead[]) => (read.some((r) => r.saved) ? { saved: true } : {});

export const fetchTasksFx = createEffect<Request, Loaded, AppError>(async ({ accounts, id }) => {
  const { read, ...failure } = await readEach(accounts, readAccount);
  const marks = Object.fromEntries(read.flatMap((r) => (r.mark ? [[r.account, r.mark]] : [])));
  return { lists: read.flatMap((r) => r.lists), tasks: read.flatMap((r) => r.tasks), id, marks, ...shownSaved(read), ...failure };
});

/** what an account showed after its last reading */
type Known = { lists: TaskList[]; mark: string };
type SyncRequest = { accounts: string[]; known: Record<string, Known>; kind: ReadKind; id: number };
/** gone, the keys of the tasks taken away, comes with the changed tasks only; without it the tasks are all the tasks of the account */
type AccountSync = AccountRead & { account: string; gone?: string[] };
type Synced = { synced: AccountSync[]; failed: string[]; refusal?: AppError; saved?: boolean; id: number };

const isNotFound = (e: unknown) => toAppError(e).status === 404;

/** One request per list for what changed, and with the lists one more. A list new since the last reading
 *  is read whole; an account never read, or with a list deleted in Google, is read whole */
const syncAccount = async (account: string, known: Known | undefined, kind: ReadKind): Promise<AccountSync> => {
  const whole = async (): Promise<AccountSync> => ({ account, ...(await readAccount(account)) });
  if (!known) return whole();
  // Stryker disable next-line ArrayDeclaration: no task has the key Stryker puts in, so nothing goes
  if (kind === "unread") return { account, ...known, tasks: [], gone: [] };
  try {
    return await pageBatch().whole(async (read) => {
      const lists = kind === "lists" ? await listTaskLists(account, read) : known.lists;
      const isKnown = (list: TaskList) => known.lists.some((x) => x.id === list.id);
      const reads = await Promise.all(
        lists.map(async (list) => {
          if (isKnown(list)) return listChangedTasks(list, known.mark);
          const tasks = await listTasks(list, new Date(), read);
          // Stryker disable next-line ArrayDeclaration: no task has the key Stryker puts in, so nothing more goes
          return { changed: tasks, gone: [], mark: latestOf(tasks.map((x) => x.updated)) };
        }),
      );
      const mark = latestOf([known.mark, ...lists.map((x) => x.updated), ...reads.map((r) => r.mark)]);
      return { account, lists, tasks: reads.flatMap((r) => r.changed), gone: reads.flatMap((r) => r.gone), mark };
    });
  } catch (e) {
    if (isNotFound(e)) return whole();
    throw e;
  }
};

export const syncTasksFx = createEffect<SyncRequest, Synced, AppError>(async ({ accounts, known, kind, id }) => {
  const { read, ...failure } = await readEach(accounts, (a) => syncAccount(a, known[a], kind));
  return { synced: read, id, ...shownSaved(read), ...failure };
});

type Patch = { task: Task; changes: TaskChanges; version: number };
export const patchTaskFx = createEffect<Patch, Task, AppError>(({ task, changes }) => patchTask(task, changes));
type Creation = { list: TaskList; title: string; due?: string; parent?: string; tempKey: string };
export const createTaskFx = createEffect<Creation, Task, AppError>(({ list, title, due, parent }) =>
  createTask(list, { title, due, parent }),
);
type Move = { task: Task; place: TaskPlace };
export const moveTaskFx = createEffect<Move, Task, AppError>(({ task, place }) => moveTask(task, place));
export const deleteTaskFx = createEffect<Task, void, AppError>(deleteTask);
export const clearCompletedFx = createEffect<Task[], void, AppError>(clearCompleted);

/** accounts with a valid sign-in that allowed tasks, as one text: the tasks are read again only when it changes */
const $taskAccountsKey = $accounts.map((list) =>
  list
    .filter((a) => a.signedIn && a.features.includes("tasks"))
    .map((a) => a.email)
    .join("\n"),
);
const $taskAccounts = $taskAccountsKey.map((key) => (key ? key.split("\n") : []));

/** Number of the latest request: an answer to an older one, or one that arrives after a sign-out, is dropped */
const $requestId = createStore(0)
  .on([fetchTasksFx, syncTasksFx], (_, r) => r.id)
  .on(signOutFx, (id) => id + 1);

export const tasksLoaded = sample({
  clock: fetchTasksFx.doneData,
  source: $requestId,
  filter: (id, r) => r.id === id,
  fn: (_, r) => r,
});

/** the last account that allowed tasks is gone: nothing to read, nothing to show */
const tasksEmptied = createEvent();
$requestId.on(tasksEmptied, (id) => id + 1);

const failedNow = <P extends { id: number }, D>(fx: Effect<P, D, AppError>) =>
  sample({ clock: fx.fail, source: $requestId, filter: (id, { params }) => params.id === id, fn: (_, { error }) => error });
const wholeReadFailed = failedNow(fetchTasksFx);
const changesReadFailed = failedNow(syncTasksFx);
const readFailed = merge([wholeReadFailed, changesReadFailed]);
/** a reading of the changes without a network leaves the tasks on screen: the calendar says it is offline */
const tasksFailed = merge([wholeReadFailed, changesReadFailed.filter({ fn: (e) => e.kind !== "network" })]);

const tasksSynced = sample({
  clock: syncTasksFx.done,
  source: $requestId,
  filter: (id, { params }) => params.id === id,
  fn: (_, { params, result }) => ({ accounts: params.accounts, withLists: params.kind === "lists", ...result }),
});
/** some accounts answered and the others failed: their tasks may be behind Google */
const readPartlyFailed = merge([tasksLoaded, tasksSynced]).filterMap((r) => r.refusal);

/** the account signed out, or null when every account did; a failed sign-out leaves the account */
const accountGone = signOutFx.done.map(({ params }) => params || null);
/** a sign-out takes off what belongs to that account; the rest stays until the read after it */
const isGone = (x: { account: string }, gone: string | null) => gone === null || x.account === gone;

/** the lists and tasks of every account after a reading of the changes, the accounts that failed as they were */
export const tasksMerged = createEvent<{ lists: TaskList[]; tasks: Task[]; failed: string[] }>();

export const $taskLists = createStore<TaskList[]>([])
  .on(tasksLoaded, (_, r) => r.lists)
  .on(tasksMerged, (_, r) => r.lists)
  .on(accountGone, (lists, gone) => lists.filter((x) => !isGone(x, gone)))
  .reset(tasksEmptied);

/** Google's refusal of a change says why only while the account of the task is still signed in */
const refusedWhileSignedIn = <P, D>(fx: Effect<P, D, AppError>, accountOf: (params: P) => string) =>
  sample({
    clock: fx.fail,
    source: $taskLists,
    filter: (lists, { params }) => lists.some((x) => x.account === accountOf(params)),
    fn: (_, { error }) => t.tasks.saveFailed(error.message),
    target: actionFailed,
  });

/** the task is replaced or put back: the screen was changed before Google answered */
const taskSet = createEvent<Task>();
const tasksRemoved = createEvent<string[]>();
const tasksRestored = createEvent<{ task: Task; index: number }[]>();
const taskAdded = createEvent<Task>();
const taskReplaced = createEvent<{ key: string; task: Task }>();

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
const $marks = createStore<Record<string, string>>({})
  .on(tasksLoaded, (_, r) => r.marks ?? {})
  .on(tasksSynced, (marks, { accounts, synced }) => ({
    ...Object.fromEntries(Object.entries(marks).filter(([account]) => accounts.includes(account))),
    ...Object.fromEntries(synced.flatMap((x) => (x.mark ? [[x.account, x.mark]] : []))),
  }))
  .on(accountGone, (marks, gone) => Object.fromEntries(Object.entries(marks).filter(([account]) => !isGone({ account }, gone))))
  .reset(tasksEmptied);

/** when the last reading of the lists came back */
const $listsReadAt = createStore(0)
  .on([tasksLoaded, tasksSynced.filter({ fn: (r) => r.withLists })], () => Date.now())
  .reset(tasksEmptied);
/** the last reading failed or showed saved answers: what is on screen may be behind Google */
// Stryker disable next-line BooleanLiteral: the first read sets it, and before it every account counts as never read anyway
const $readBehind = createStore(false)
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

const $reading = combine(fetchTasksFx.pending, syncTasksFx.pending, (whole, changes) => whole || changes);

/** lists switched off in the calendar; a list not mentioned is on */
export const $taskListVisibility = createStore<Record<string, boolean>>(readJson(TASK_VISIBILITY_KEY, {})).on(
  taskListToggled,
  (v, id) => ({ ...v, [id]: v[id] === false }),
);
$taskListVisibility.updates.watch((v) => writeJson(TASK_VISIBILITY_KEY, Object.fromEntries(
  Object.entries(v).filter(([id]) => !id.startsWith(DEMO + "\u0000")),
)));

/** tasks shown in Week, Day, Month and Schedule */
export const $gridTasks = combine($tasks, $taskListVisibility, (tasks, visibility) =>
  tasks.filter((x) => x.due !== undefined && visibility[x.listId] !== false),
);

const closedIfRemoved = (key: string | null, removed: string[]) => (key !== null && removed.includes(key) ? null : key);
/** a read without the task still to do: its sign-in expired, or it was deleted or completed elsewhere */
const closedIfNotRead = (key: string | null, { tasks }: { tasks: Task[] }) =>
  key !== null && !tasks.some((x) => x.key === key && !x.completed) ? null : key;

export const $newSubtaskOf = createStore<string | null>(null)
  .on(subtaskStarted, (_, key) => key)
  .on(taskOpened, () => null)
  .on(tasksRemoved, closedIfRemoved)
  .on([tasksLoaded, tasksMerged], closedIfNotRead)
  .reset(tasksEmptied);

export const $openTask = createStore<string | null>(null)
  .on(taskOpened, (_, key) => key)
  .on(tasksRemoved, closedIfRemoved)
  .on([tasksLoaded, tasksMerged], closedIfNotRead)
  .reset(tasksEmptied);

// --- reading ---

sample({ clock: $taskAccountsKey.updates, filter: (key) => key === "", target: tasksEmptied });

sample({ clock: tasksFailed, filter: (e) => e.kind === "not_signed_in", target: sessionLost });

// --- changing ---

/** Each change of a task gets a number. Google's answer to a change is used only while no newer change
 *  of the same task was made: otherwise the answer to the first tick would undo the second.
 *  This and what waits for Google's answers below outlive a sign-out: the tasks of the other accounts stay */
const $versions = createStore<Record<string, number>>({});
const versionBumped = createEvent<string>();
$versions.on(versionBumped, (v, key) => ({ ...v, [key]: (v[key] ?? 0) + 1 }));

const withOne = (all: Record<string, number>, key: string) => ({ ...all, [key]: (all[key] ?? 0) + 1 });
const withoutOne = (all: Record<string, number>, key: string) => {
  const { [key]: count = 0, ...rest } = all;
  return count > 1 ? { ...rest, [key]: count - 1 } : rest;
};

/** Changes and moves of a task waiting for Google's answer. An answer to a move carries the whole task and
 *  a failed move puts the whole task back, so the task is not changed meanwhile; a move asked while a change
 *  is on its way waits for the change's answer, which also carries the whole task */
const $saving = createStore<Record<string, number>>({})
  .on(patchTaskFx, (all, { task }) => withOne(all, task.key))
  .on(patchTaskFx.finally, (all, { params }) => withoutOne(all, params.task.key));
const $moving = createStore<Record<string, number>>({})
  .on(moveTaskFx, (all, { task }) => withOne(all, task.key))
  .on(moveTaskFx.finally, (all, { params }) => withoutOne(all, params.task.key));
/** tasks that cannot be ticked or edited until Google answers their move */
export const $movingTasks = $moving.map((all) => Object.keys(all));
/** the tasks a move on its way goes under or after: Google needs them until it answers */
const anchorsOf = ({ task, place }: Move) => [place.parent, place.previous].flatMap((id) => (id ? [taskKey(task.listId, id)] : []));
const $moveAnchors = createStore<Record<string, number>>({})
  .on(moveTaskFx, (all, move) => anchorsOf(move).reduce(withOne, all))
  .on(moveTaskFx.finally, (all, { params }) => anchorsOf(params).reduce(withoutOne, all));

/** only what really differs from the task, with the title trimmed; an empty title is not a change */
const realChanges = (task: Task, changes: TaskChanges): TaskChanges => {
  const out: TaskChanges = {};
  const title = changes.title?.trim();
  if (title && title !== task.title) out.title = title;
  if (changes.notes !== undefined && changes.notes !== (task.notes ?? "")) out.notes = changes.notes;
  if (changes.due !== undefined && (changes.due ?? undefined) !== task.due) out.due = changes.due;
  if (changes.completed !== undefined && changes.completed !== task.completed) out.completed = changes.completed;
  return out;
};

const applyChanges = (task: Task, changes: TaskChanges): Task => {
  const { due, notes, ...rest } = changes;
  const next: Task = { ...task, ...rest };
  if (notes !== undefined) {
    if (notes) next.notes = notes;
    else delete next.notes;
  }
  if (due !== undefined) {
    if (due) next.due = due;
    else delete next.due;
  }
  return next;
};

const changeRequested = createEvent<{ key: string; changes: TaskChanges }>();

sample({
  clock: taskToggled,
  source: $tasks,
  filter: (tasks, key) => tasks.some((x) => x.key === key),
  // Stryker disable next-line OptionalChaining: the filter above lets through only a task that is there
  fn: (tasks, key) => ({ key, changes: { completed: !tasks.find((x) => x.key === key)?.completed } }),
  target: changeRequested,
});
sample({ clock: taskChanged, target: changeRequested });
sample({ clock: taskToggled, fn: () => "switch" as const, target: soundPlayed });

const acceptedOf = (asked: Event<{ key: string; changes: TaskChanges }>) =>
  sample({
    clock: asked,
    source: { tasks: $tasks, versions: $versions, moving: $moving },
    fn: ({ tasks, versions, moving }, { key, changes }) => {
      const task = tasks.find((x) => x.key === key);
      if (!task || isTemp(task) || moving[key]) return null;
      const real = realChanges(task, changes);
      return Object.keys(real).length ? { task, changes: real, version: (versions[key] ?? 0) + 1 } : null;
    },
  }).filterMap((p) => p ?? undefined);
const askedChangeAccepted = acceptedOf(changeRequested);
const changeAccepted = merge([askedChangeAccepted, acceptedOf(taskScheduled)]);

sample({ clock: changeAccepted, fn: ({ task }) => task.key, target: versionBumped });
sample({ clock: changeAccepted, fn: ({ task, changes }) => applyChanges(task, changes), target: taskSet });
sample({ clock: changeAccepted, target: patchTaskFx });

const isCurrent = (versions: Record<string, number>, { task, version }: Patch) => versions[task.key] === version;

// Google's answer carries what only it knows (the new position of a completed task)
sample({
  clock: patchTaskFx.done,
  source: $versions,
  filter: (versions, { params }) => isCurrent(versions, params),
  fn: (_, { result }) => result,
  target: taskSet,
});
sample({
  clock: patchTaskFx.fail,
  source: $versions,
  filter: (versions, { params }) => isCurrent(versions, params),
  fn: (_, { params }) => params.task,
  target: taskSet,
});
const askedByPerson = [askedChangeAccepted, taskCreated, taskMoved, taskDeleted, completedCleared];
sample({ clock: askedByPerson, fn: () => undefined, target: actionStarted });
refusedWhileSignedIn(patchTaskFx, ({ task }) => task.account);

// --- creating ---

let tempSeq = 0;

const creation = sample({
  clock: taskCreated,
  source: $taskLists,
  fn: (lists, { listId, title, due, parent }): Creation | null => {
    const list = lists.find((l) => l.id === listId);
    const clean = title.trim();
    // Stryker disable next-line UpdateOperator: counting down gives keys as different from each other as counting up
    return list && clean ? { list, title: clean, due, parent, tempKey: taskKey(listId, `tmp-${++tempSeq}`) } : null;
  },
}).filterMap((c) => c ?? undefined);

sample({
  clock: creation,
  fn: ({ list, title, due, parent, tempKey }): Task => ({
    key: tempKey,
    id: tempKey.slice(tempKey.lastIndexOf("tmp-")),
    listId: list.id,
    account: list.account,
    title,
    ...(due ? { due } : {}),
    ...(parent ? { parent } : {}),
    completed: false,
    // Google puts a new task first in its list, a new subtask first under its task
    position: "",
  }),
  target: taskAdded,
});
sample({ clock: creation, target: createTaskFx });
sample({ clock: createTaskFx.done, fn: ({ params, result }) => ({ key: params.tempKey, task: result }), target: taskReplaced });
sample({ clock: createTaskFx.fail, fn: ({ params }) => [params.tempKey], target: tasksRemoved });
refusedWhileSignedIn(createTaskFx, ({ list }) => list.account);

// --- moving under another task and out ---

type MoveAsked = { key: string; to: "in" | "out" };
const moveAsked = sample({ clock: taskMoved, source: $moving, filter: (moving, { key }) => !moving[key], fn: (_, m) => m });
const moveStarted = createEvent<MoveAsked>();
sample({ clock: moveAsked, source: $saving, filter: (saving, { key }) => !saving[key], fn: (_, m) => m, target: moveStarted });
const moveWaits = sample({ clock: moveAsked, source: $saving, filter: (saving, { key }) => Boolean(saving[key]), fn: (_, m) => m });
/** moves asked while a change of the task was on its way: the latest one per task */
const $movesAfterSave = createStore<Record<string, MoveAsked>>({})
  .on(moveWaits, (all, m) => ({ ...all, [m.key]: m }))
  .on(moveStarted, (all, { key }) => {
    const { [key]: _, ...rest } = all;
    return rest;
  });

const moving = sample({
  clock: moveStarted,
  source: { tasks: $tasks, movingTasks: $movingTasks },
  fn: ({ tasks, movingTasks }, { key, to }): (Move & { shown: Task }) | null => {
    const task = tasks.find((x) => x.key === key);
    if (!task || isTemp(task)) return null;
    const { into, outOf } = nesting(tasks, task, movingTasks);
    const { parent: _, ...top } = task;
    // until Google answers: last under the new task, or right after the old one
    if (to === "in" && into) {
      const after = lastOpenSubtask(tasks, into, movingTasks);
      const place = after ? { parent: into.id, previous: after.id } : { parent: into.id };
      return { task, place, shown: { ...task, parent: into.id, position: after ? `${after.position}0` : "" } };
    }
    if (to === "out" && outOf) return { task, place: { previous: outOf.id }, shown: { ...top, position: `${outOf.position}0` } };
    return null;
  },
}).filterMap((m) => m ?? undefined);

sample({
  clock: patchTaskFx.finally,
  source: { saving: $saving, waiting: $movesAfterSave },
  filter: ({ saving, waiting }, { params }) => !saving[params.task.key] && params.task.key in waiting,
  fn: ({ waiting }, { params }) => waiting[params.task.key],
  target: moveStarted,
});

sample({ clock: moving, fn: (m) => m.shown, target: taskSet });
sample({ clock: moving, fn: ({ task, place }) => ({ task, place }), target: moveTaskFx });
sample({ clock: moveTaskFx.doneData, target: taskSet });
sample({ clock: moveTaskFx.fail, fn: ({ params }) => params.task, target: taskSet });
refusedWhileSignedIn(moveTaskFx, ({ task }) => task.account);

// --- reading after changes ---

// A read while a change waits for Google could bring the list as it was before the change, so it is not
// started then, and one already on its way is dropped. The tasks are read once after the last answer, as
// much as was asked. Nor is anything read while signing out or while the accounts are being learned: the
// read waits until it knows whose tasks to read
const changeFxs = [patchTaskFx, createTaskFx, moveTaskFx, deleteTaskFx, clearCompletedFx];
/** changes sent to Google and not answered yet */
const $changing = combine(
  changeFxs.map((fx) => fx.inFlight),
  (counts) => counts.reduce((sum, n) => sum + n, 0),
);
/** a read now could bring the list before a change, or ask for an account that has just signed out */
const $readHeld = combine(
  $changing,
  signOutFx.pending,
  fetchStatusFx.pending,
  (changing, signingOut, learningAccounts) => changing > 0 || signingOut || learningAccounts,
);

/** unread: only the accounts Google has not answered for yet; changes: what changed in the lists known; lists: the
 *  lists too; whole: every task again */
type ReadKind = "unread" | "changes" | "lists" | "whole";
const KINDS: ReadKind[] = ["unread", "changes", "lists", "whole"];
const CHANGES: ReadKind = "changes";
const rank = (kind: ReadKind | null) => KINDS.indexOf(kind as ReadKind);
const stronger = (waiting: ReadKind | null, kind: ReadKind): ReadKind => KINDS[Math.max(rank(waiting), rank(kind))];

const readResumed = createEvent<ReadKind>();
const readKindAsked = createEvent<ReadKind>();
const readAsked = merge([
  // an account that left changes nothing in the tasks of the others
  sample({
    clock: $taskAccountsKey.updates,
    source: { accounts: $taskAccounts, marks: $marks },
    fn: ({ accounts, marks }): ReadKind => (accounts.every((a) => marks[a]) ? CHANGES : "whole"),
  }),
  merge([signedInAgain, tasksRequested]).map((): ReadKind => "whole"),
  readKindAsked,
  readResumed,
]);

const readStarted = sample({
  clock: readAsked,
  source: { accounts: $taskAccounts, id: $requestId, held: $readHeld },
  filter: ({ accounts, held }) => accounts.length > 0 && !held,
  fn: ({ accounts, id }, kind) => ({ accounts, id: id + 1, kind }),
});
sample({
  clock: readStarted,
  filter: ({ kind }) => kind === "whole",
  fn: ({ accounts, id }): Request => ({ accounts, id }),
  target: fetchTasksFx,
});
const knownOf = (accounts: string[], lists: TaskList[], marks: Record<string, string>): Record<string, Known> =>
  Object.fromEntries(
    accounts.flatMap((a) => (marks[a] ? [[a, { lists: lists.filter((x) => x.account === a), mark: marks[a] }]] : [])),
  );
sample({
  clock: readStarted,
  source: { lists: $taskLists, marks: $marks },
  filter: (_, { kind }) => kind !== "whole",
  fn: ({ lists, marks }, { accounts, id, kind }): SyncRequest => ({
    accounts,
    known: knownOf(accounts, lists, marks),
    kind,
    id,
  }),
  target: syncTasksFx,
});

/** what the read on its way asks for */
// Stryker disable next-line StringLiteral: it is read only while a read or after one, which sets it
const $readKind = createStore<ReadKind>("whole").on(readStarted, (_, { kind }) => kind);
/** when the last reading started, by the computer's clock: a failed one counts too */
const $triedAt = createStore(0).on(readStarted, (at, { kind }) => (kind === "unread" ? at : Date.now())).reset(tasksEmptied);

const readDropped = sample({ clock: merge(changeFxs), source: { reading: $reading, asked: $readKind }, filter: ({ reading }) => reading, fn: ({ asked }) => asked });
$requestId.on(readDropped, (id) => id + 1);

/** A read asked while held, or dropped by a change: it goes once nothing holds it. It is read again after
 *  a sign-out too: the sign-out empties the list, and when the accounts with tasks stay the same nothing
 *  else asks for a read */
const $readWaiting = createStore<ReadKind | null>(null)
  .on(sample({ clock: readAsked, source: $readHeld, filter: Boolean, fn: (_, kind) => kind }), stronger)
  .on(readDropped, stronger)
  .on(signOutFx, (waiting) => stronger(waiting, CHANGES))
  .reset(readStarted);

sample({
  clock: $readHeld.updates,
  source: $readWaiting,
  filter: (waiting, held) => waiting !== null && !held,
  fn: (waiting) => waiting as ReadKind,
  target: readResumed,
});

// a clearing that stopped halfway: the list is read again to show what is left
sample({ clock: clearCompletedFx.fail, target: tasksRequested });

/** within this time of the last attempt to read, the timer reads nothing: checked every 5 minutes, it reads once an hour */
const FRESH_ON_TIMER_MS = 55 * 60_000;
/** within this time of the last attempt to read, showing the window reads nothing */
const FRESH_ON_SHOW_MS = 15 * 60_000;
/** within this time of the last reading of the lists, the Refresh button shows what it brought */
const FRESH_ON_CLICK_MS = 30_000;
/** a refusal that passes by itself is tried once more after this */
const RETRY_MS = 60_000;
/** pauses of 1, 2, 4, 8 and 16 minutes, then the hourly read */
const MAX_TRIES = 5;

/** a clock set back since counts as long ago */
const readAgo = (at: number) => {
  const ago = Date.now() - at;
  return ago < 0 ? Infinity : ago;
};

const timedRead = sample({ clock: tasksSyncDue, source: $triedAt, filter: (at) => readAgo(at) >= FRESH_ON_TIMER_MS });
/** the day of the last whole reading: completed tasks leave the 30 days, and a start without a network finds the saved answers, by the day */
const $wholeReadOn = createStore<string | null>(null).on(tasksLoaded, () => toDateKey(new Date())).reset(tasksEmptied);
sample({
  clock: timedRead,
  source: $wholeReadOn,
  fn: (day): ReadKind => (day === toDateKey(new Date()) ? CHANGES : "whole"),
  target: readKindAsked,
});
sample({
  clock: tasksWindowShown,
  source: { at: $triedAt, reading: $reading },
  filter: ({ at, reading }) => !reading && readAgo(at) > FRESH_ON_SHOW_MS,
  fn: () => CHANGES,
  target: readKindAsked,
});
// a click while only the changes are read, as right after coming back to the window, reads the lists too
sample({
  clock: tasksRefreshClicked,
  source: { at: $listsReadAt, reading: $reading, asked: $readKind },
  filter: ({ at, reading, asked }) => (reading ? rank(asked) < rank("lists") : readAgo(at) >= FRESH_ON_CLICK_MS),
  fn: (): ReadKind => "lists",
  target: readKindAsked,
});

// The tasks on screen may be behind Google: the last reading failed, or an account was never read or only from
// the saved answers of a start without a network. They are read once Google answers the calendar again
const googleAnswersAgain = $offlineSince.updates.filter({ fn: (at) => at === null });
sample({
  clock: [retryFx.done, retryClicked, googleAnswersAgain],
  source: { accounts: $taskAccounts, marks: $marks, behind: $readBehind, reading: $reading },
  filter: ({ accounts, marks, behind, reading }) => !reading && (behind || accounts.some((a) => !marks[a])),
  fn: () => CHANGES,
  target: readKindAsked,
});

/** Google busy or down (429, 5xx), or the computer did not give out the saved sign-in: the reading is tried once more a
 *  little later, once until one succeeds or the timer reads. While saved tasks are shown, only their accounts are read
 *  again, with growing pauses, MAX_TRIES times until the timer reads. Without a network it waits for Google to answer again */
export const tasksRetryFx = createEffect(({ after }: { after: number; kind?: ReadKind }) => new Promise<void>((done) => setTimeout(done, after)));
const $tries = createStore(0)
  .on(tasksRetryFx, (tries) => tries + 1)
  .on([tasksLoaded, tasksSynced], (tries, r) => (r.refusal !== undefined || r.saved ? tries : 0))
  .reset(timedRead);
const mayAnswerSoon = (e: AppError) => e.kind !== "network" && isTransient(e);
sample({
  clock: [readFailed, readPartlyFailed],
  source: { tries: $tries, waiting: tasksRetryFx.pending },
  filter: ({ tries, waiting }, e) => !tries && !waiting && mayAnswerSoon(e),
  fn: () => ({ after: RETRY_MS }),
  target: tasksRetryFx,
});
sample({
  clock: merge([tasksLoaded, tasksSynced]),
  source: { offlineSince: $offlineSince, tries: $tries, waiting: tasksRetryFx.pending },
  filter: ({ offlineSince, tries, waiting }, { saved, refusal }) =>
    Boolean(saved) && !(refusal && mayAnswerSoon(refusal)) && offlineSince === null && tries < MAX_TRIES && !waiting,
  fn: ({ tries }) => ({ after: RETRY_MS * 2 ** tries, kind: "unread" as const }),
  target: tasksRetryFx,
});
sample({
  clock: tasksRetryFx.done,
  source: { behind: $readBehind, reading: $reading, asked: $readKind },
  filter: ({ behind, reading }) => behind && !reading,
  fn: ({ asked }, { params }) => params.kind ?? asked,
  target: readKindAsked,
});

// the read on its way, or the answer to a change made here before, could bring the task as it was before the widget changed it
sample({ clock: taskSavedElsewhere, fn: (task) => task.key, target: versionBumped });
sample({ clock: taskSavedElsewhere, target: taskSet });
sample({ clock: taskSavedElsewhere, source: { reading: $reading, asked: $readKind }, filter: ({ reading }) => reading, fn: ({ asked }) => asked, target: readKindAsked });

// --- deleting ---

type Removal = { task: Task; removed: { task: Task; index: number }[] };

/** a deletion clearing asked for goes only if the task is still completed */
type AskedDeletion = { key: string; cleared: boolean };

/** a task a move goes under or after, or one a subtask is being added to: Google needs it until it answers */
const $heldTasks = combine($tasks, $moveAnchors, (tasks, anchors) => {
  const held = new Set(Object.keys(anchors));
  for (const x of tasks) if (isTemp(x) && x.parent) held.add(taskKey(x.listId, x.parent));
  return held;
});

/** a deletion asked again once Google answers a move or an added subtask it waited for */
const deletionRetried = createEvent<AskedDeletion>();
const retryDeletionsFx = createEffect((asked: AskedDeletion[]) => asked.forEach((d) => deletionRetried(d)));

/** a task goes with its subtasks: Google deletes them too. A task being moved, or one Google needs for a move or
 *  an added subtask, waits until Google answers */
const deletion = sample({
  clock: [taskDeleted.map((key): AskedDeletion => ({ key, cleared: false })), deletionRetried],
  source: { tasks: $tasks, moving: $moving, held: $heldTasks },
  fn: ({ tasks, moving, held }, { key, cleared }) => {
    const task = tasks.find((x) => x.key === key);
    if (!task || isTemp(task) || (cleared && !task.completed)) return { key, cleared, waits: false };
    const removed = tasks
      .map((x, index) => ({ task: x, index }))
      .filter(({ task: x }) => x.key === key || (x.listId === task.listId && x.parent === task.id));
    const waits = removed.some(({ task: x }) => moving[x.key] || held.has(x.key));
    return { key, cleared, waits, removal: waits ? undefined : { task, removed } };
  },
});
const removal = deletion.filterMap((d): Removal | undefined => d.removal);

/** deletions waiting for Google to answer a move or an added subtask */
const $waitingDeletions = createStore<AskedDeletion[]>([]).on(deletion, (asked, { key, cleared, waits }) => [
  ...asked.filter((d) => d.key !== key),
  ...(waits ? [{ key, cleared }] : []),
]);
sample({ clock: [moveTaskFx.finally, createTaskFx.finally], source: $waitingDeletions, target: retryDeletionsFx });

const $removals = createStore<Record<string, Removal["removed"]>>({})
  .on(removal, (all, r) => ({ ...all, [r.task.key]: r.removed }))
  .on(accountGone, (all, gone) =>
    Object.fromEntries(Object.entries(all).filter(([, removed]) => !isGone(removed[0].task, gone))),
  );

sample({ clock: removal, fn: (r) => r.removed.map((x) => x.task.key), target: tasksRemoved });
sample({ clock: removal, fn: (r) => r.task, target: deleteTaskFx });
const deletionRefused = sample({
  clock: deleteTaskFx.fail,
  source: $removals,
  fn: (all, { params }) => ({ key: params.key, removed: all[params.key] ?? [] }),
});
sample({ clock: deletionRefused, fn: (r) => r.removed, target: tasksRestored });
$removals.on([deleteTaskFx.done.map(({ params }) => params.key), deletionRefused.map((r) => r.key)], (all, key) => {
  const { [key]: _, ...rest } = all;
  return rest;
});
refusedWhileSignedIn(deleteTaskFx, (task) => task.account);

// a completed task Google needs for a move or an added subtask is deleted once Google answers
const clearingAsked = sample({
  clock: completedCleared,
  source: { tasks: $tasks, held: $heldTasks },
  fn: ({ tasks, held }, listId) => {
    const done = tasks.filter((x) => x.listId === listId && x.completed && !isTemp(x));
    return { cleared: done.filter((x) => !held.has(x.key)), waiting: done.filter((x) => held.has(x.key)).map((x) => x.key) };
  },
});
$waitingDeletions.on(clearingAsked, (asked, { waiting }) => [
  ...asked,
  ...waiting.filter((key) => !asked.some((d) => d.key === key)).map((key) => ({ key, cleared: true })),
]);
const clearing = clearingAsked.map(({ cleared }) => cleared).filter({ fn: (cleared) => cleared.length > 0 });
sample({ clock: clearing, target: clearCompletedFx });
// Google deletes the subtasks of a task with it, open ones too
sample({
  clock: clearCompletedFx,
  source: $tasks,
  fn: (tasks, cleared) =>
    tasks.filter((x) => cleared.some((c) => c.key === x.key || c.id === x.parent)).map((x) => x.key),
  target: tasksRemoved,
});
refusedWhileSignedIn(clearCompletedFx, ([first]) => first.account);

// --- the tasks of the widget and the tray agenda ---

/** open tasks with a day, from the lists shown in the calendar, list by list */
const $sharedTasks = combine($taskLists, $tasks, $taskListVisibility, (lists, tasks, visibility) => {
  const order = lists.map((x) => x.id);
  return tasks
    .filter((x) => !x.completed && x.due !== undefined && !isTemp(x) && visibility[x.listId] !== false)
    .sort((a, b) => order.indexOf(a.listId) - order.indexOf(b.listId));
});
/** before the first reading the widget waits rather than shows no tasks; a failed one ends the wait too */
const $sharing = createStore(false).on([tasksLoaded, tasksMerged], () => true).reset(tasksEmptied);
const firstReadFailed = sample({ clock: tasksFailed, source: $sharing, filter: (sharing) => !sharing });
$sharing.on(firstReadFailed, () => true);

export const shareTasksFx = createEffect((tasks: Task[]) => broadcast("tasks-shared", { tasks } satisfies SharedTasks));
sample({
  clock: [$sharedTasks.updates, tasksShareAsked, firstReadFailed],
  source: { sharing: $sharing, tasks: $sharedTasks },
  filter: ({ sharing }) => sharing,
  fn: ({ tasks }) => tasks,
  target: shareTasksFx,
});

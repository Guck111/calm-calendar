// Google Tasks of every account that gave the "tasks" permission. A change shows on screen at once and goes
// to Google after; a refusal puts the screen back and says why.
import { combine, createEffect, createEvent, createStore, merge, sample, type Effect, type Event } from "effector";
import { toAppError } from "../shared/api/bridge";
import { broadcast } from "../shared/api/bus";
import {
  clearCompleted,
  createTask,
  deleteTask,
  listTaskLists,
  listTasks,
  moveTask,
  patchTask,
  taskKey,
  type Task,
  type TaskChanges,
  type TaskList,
  type TaskPlace,
  TASK_VISIBILITY_KEY,
} from "../shared/api/tasks";
import type { AppError } from "../shared/api/types";
import { t } from "../shared/i18n";
import { reloadHolder } from "../shared/lib/reload";
import { readJson, writeJson } from "../shared/lib/storage";
import { isTemp, lastOpenSubtask, nesting } from "../shared/lib/tasks";
import { $accounts, fetchStatusFx, sessionLost, signedInAgain, signOutFx } from "./auth";
import { actionFailed, actionStarted, refreshRequested } from "./events";
import { soundPlayed } from "./ui-sound";

/** read the lists and tasks again */
export const tasksRequested = createEvent();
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
type Loaded = { lists: TaskList[]; tasks: Task[]; failed: string[]; id: number };

const readAccount = async (account: string): Promise<{ lists: TaskList[]; tasks: Task[] }> => {
  const lists = await listTaskLists(account);
  const tasks = await Promise.all(lists.map((l) => listTasks(l)));
  return { lists, tasks: tasks.flat() };
};

export const fetchTasksFx = createEffect<Request, Loaded, AppError>(async ({ accounts, id }) => {
  const results = await Promise.allSettled(accounts.map(readAccount));
  const failed = accounts.filter((_, i) => results[i].status === "rejected");
  const firstError = results.find((r) => r.status === "rejected");
  if (accounts.length && failed.length === accounts.length && firstError?.status === "rejected") {
    throw toAppError(firstError.reason);
  }
  const read = results.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
  return { lists: read.flatMap((r) => r.lists), tasks: read.flatMap((r) => r.tasks), failed, id };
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
  .on(fetchTasksFx, (_, r) => r.id)
  .on(signOutFx, (id) => id + 1);

const tasksLoaded = sample({
  clock: fetchTasksFx.doneData,
  source: $requestId,
  filter: (id, r) => r.id === id,
  fn: (_, r) => r,
});

/** the last account that allowed tasks is gone: nothing to read, nothing to show */
const tasksEmptied = createEvent();
$requestId.on(tasksEmptied, (id) => id + 1);

const tasksFailed = sample({
  clock: fetchTasksFx.fail,
  source: $requestId,
  filter: (id, { params }) => params.id === id,
  fn: (_, { error }) => error,
});

/** the account signed out, or null when every account did; a failed sign-out leaves the account */
const accountGone = signOutFx.done.map(({ params }) => params || null);
/** a sign-out takes off what belongs to that account; the rest stays until the read after it */
const isGone = (x: { account: string }, gone: string | null) => gone === null || x.account === gone;

export const $taskLists = createStore<TaskList[]>([])
  .on(tasksLoaded, (_, r) => r.lists)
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
  clock: accountGone,
  source: $tasks,
  filter: (tasks, gone) => tasks.some((x) => isGone(x, gone)),
  fn: (tasks, gone) => tasks.filter((x) => isGone(x, gone)).map((x) => x.key),
  target: tasksRemoved,
});

/** why the tasks could not be read; a failed change goes to the error bar instead */
export const $tasksError = createStore<string | null>(null)
  .on(tasksFailed, (_, e) => t.tasks.loadFailed(e.message))
  .reset([tasksLoaded, signOutFx.finally]);

export const $tasksLoading = fetchTasksFx.pending;

/** lists switched off in the calendar; a list not mentioned is on */
export const $taskListVisibility = createStore<Record<string, boolean>>(readJson(TASK_VISIBILITY_KEY, {})).on(
  taskListToggled,
  (v, id) => ({ ...v, [id]: v[id] === false }),
);
$taskListVisibility.updates.watch((v) => writeJson(TASK_VISIBILITY_KEY, v));

/** tasks shown in Week, Day, Month and Schedule */
export const $gridTasks = combine($tasks, $taskListVisibility, (tasks, visibility) =>
  tasks.filter((x) => x.due !== undefined && visibility[x.listId] !== false),
);

const closedIfRemoved = (key: string | null, removed: string[]) => (key !== null && removed.includes(key) ? null : key);
/** a read without the task still to do: its sign-in expired, or it was deleted or completed elsewhere */
const closedIfNotRead = (key: string | null, { tasks }: Loaded) =>
  key !== null && !tasks.some((x) => x.key === key && !x.completed) ? null : key;

export const $newSubtaskOf = createStore<string | null>(null)
  .on(subtaskStarted, (_, key) => key)
  .on(taskOpened, () => null)
  .on(tasksRemoved, closedIfRemoved)
  .on(tasksLoaded, closedIfNotRead)
  .reset(tasksEmptied);

export const $openTask = createStore<string | null>(null)
  .on(taskOpened, (_, key) => key)
  .on(tasksRemoved, closedIfRemoved)
  .on(tasksLoaded, closedIfNotRead)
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
// started then, and one already on its way is dropped. The tasks are read once after the last answer.
// Nor is anything read while signing out or while the accounts are being learned: the read waits until it
// knows whose tasks to read
const changeFxs = [patchTaskFx, createTaskFx, moveTaskFx, deleteTaskFx, clearCompletedFx];
/** changes sent to Google and not answered yet */
const $changing = combine(
  changeFxs.map((fx) => fx.inFlight),
  (counts) => counts.reduce((sum, n) => sum + n, 0),
);
const holdReloadFx = createEffect(reloadHolder());
sample({ clock: $changing.map((n) => n > 0), target: holdReloadFx });
/** a read now could bring the list before a change, or ask for an account that has just signed out */
const $readHeld = combine(
  $changing,
  signOutFx.pending,
  fetchStatusFx.pending,
  (changing, signingOut, learningAccounts) => changing > 0 || signingOut || learningAccounts,
);
const readResumed = createEvent();
const readAsked = merge([$taskAccountsKey.updates, signedInAgain, refreshRequested, tasksRequested, readResumed]);

sample({
  clock: readAsked,
  source: { accounts: $taskAccounts, id: $requestId, held: $readHeld },
  filter: ({ accounts, held }) => accounts.length > 0 && !held,
  fn: ({ accounts, id }) => ({ accounts, id: id + 1 }),
  target: fetchTasksFx,
});

const readDropped = sample({ clock: merge(changeFxs), source: fetchTasksFx.pending, filter: Boolean });
$requestId.on(readDropped, (id) => id + 1);

/** A read asked while held, or dropped by a change: it goes once nothing holds it. After a deletion the list
 *  is read again too: Google decides what happened to subtasks, and a clearing that stopped halfway shows
 *  what is left. It is read again after a sign-out too: the sign-out empties the list, and when the accounts
 *  with tasks stay the same nothing else asks for a read */
const $readWaiting = createStore(false)
  .on(sample({ clock: readAsked, source: $readHeld, filter: Boolean }), () => true)
  .on([readDropped, deleteTaskFx, clearCompletedFx, signOutFx], () => true)
  .reset(fetchTasksFx);

sample({ clock: $readHeld.updates, source: $readWaiting, filter: (waiting, held) => waiting && !held, target: readResumed });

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
sample({ clock: clearCompletedFx, fn: (tasks) => tasks.map((x) => x.key), target: tasksRemoved });
refusedWhileSignedIn(clearCompletedFx, ([first]) => first.account);

// the widget and the tray agenda show today's tasks: they read them again
for (const fx of [patchTaskFx.done, createTaskFx.done, moveTaskFx.done, deleteTaskFx.done, clearCompletedFx.finally]) {
  fx.watch(() => broadcast("tasks-changed", { from: "main" }));
}

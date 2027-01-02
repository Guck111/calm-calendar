// What a person changes in the tasks: ticking, editing, adding, moving, deleting. A change shows on screen at once
// and goes to Google after; a refusal puts the screen back and says why.
import { createEffect, createEvent, createStore, combine, merge, sample, type Event } from "effector";
import { clearCompleted, createTask, deleteTask, moveTask, patchTask, taskKey, type Task, type TaskChanges, type TaskList, type TaskPlace } from "@/shared/api/tasks";
import { overLimit } from "@/shared/api/bridge";
import { answerLost } from "@/shared/api/create-once";
import { alreadyGone } from "@/shared/api/event-requests";
import type { AppError } from "@/shared/api/types";
import { t } from "@/shared/i18n";
import { isTemp, lastOpenSubtask, nesting } from "@/shared/lib/tasks";
import { titleOf } from "@/shared/lib/title";
import { actionFailed, actionStarted } from "./events";
import { sessionLost } from "./auth";
import { $taskLists, $tasks, accountGone, isGone, taskAdded, taskReplaced, taskSet, tasksRemoved, tasksRestored } from "./tasks";
import { soundPlayed } from "./ui-sound";

/** tick or un-tick: the task's key */
export const taskToggled = createEvent<string>();
/** typed: a save of the editor, whose text must not be lost; a day a task is dragged to is not */
type Change = { key: string; changes: TaskChanges; typed?: boolean };
export const taskChanged = createEvent<Change>();
/** the app gives a task the day of the event made from it */
export const taskScheduled = createEvent<{ key: string; changes: TaskChanges }>();
/** with a parent (its Google id) the new task is a subtask; doubted: an earlier try may have added it */
export const taskCreated = createEvent<{ listId: string; title: string; due?: string; parent?: string; doubted?: boolean }>();
/** in: under the open task above it; out: a subtask goes to the list right after its task */
export const taskMoved = createEvent<{ key: string; to: "in" | "out" }>();
export const taskDeleted = createEvent<string>();
/** delete the completed tasks of a list: the list's id */
export const completedCleared = createEvent<string>();

/** alone: no other change of the task is on its way, so the task on screen is as Google has it */
type Patch = { task: Task; changes: TaskChanges; version: number; alone: boolean; typed?: boolean };
export const patchTaskFx = createEffect<Patch, Task, AppError>(({ task, changes }) => patchTask(task, changes));
type Creation = { list: TaskList; title: string; due?: string; parent?: string; doubted?: boolean; tempKey: string };
export const createTaskFx = createEffect<Creation, Task, AppError>(({ list, title, due, parent }) =>
  createTask(list, { title, due, parent }),
);
type Move = { task: Task; place: TaskPlace };
export const moveTaskFx = createEffect<Move, Task, AppError>(({ task, place }) => moveTask(task, place));
export const deleteTaskFx = createEffect<Task, void, AppError>(deleteTask);
export const clearCompletedFx = createEffect<Task[], void, AppError>(clearCompleted);

/** Google's refusal of a change says why only while the account of the task is still signed in */
const refusedWhileSignedIn = <P>(
  refused: Event<{ params: P; error: AppError }>, accountOf: (params: P) => string, text = ({ message }: AppError, _params: P, _tasks: Task[]) => t.tasks.saveFailed(message),
) =>
  sample({
    clock: refused,
    source: { lists: $taskLists, tasks: $tasks },
    filter: ({ lists }, { params }) => lists.some((x) => x.account === accountOf(params)),
    fn: ({ tasks }, { params, error }) => text(error, params, tasks),
    target: actionFailed,
  });

/** Each change of a task gets a number. Google's answer to a change is used only while no newer change
 *  of the same task was made: otherwise the answer to the first tick would undo the second.
 *  This and what waits for Google's answers below outlive a sign-out: the tasks of the other accounts stay */
const $versions = createStore<Record<string, number>>({});
export const versionBumped = createEvent<string>();
$versions.on(versionBumped, (v, key) => ({ ...v, [key]: (v[key] ?? 0) + 1 }));

/** the number of the latest change of each field of a task */
const $newest = createStore<Record<string, Partial<Record<keyof TaskChanges, number>>>>({}).on(patchTaskFx, (all, { task, changes, version }) => ({
  ...all,
  [task.key]: { ...all[task.key], ...Object.fromEntries(Object.keys(changes).map((field) => [field, version])) },
}));
/** a refused change, without the fields a later change of the task has: those are newer */
export const changeRefused = sample({
  clock: patchTaskFx.fail,
  source: $newest,
  fn: (newest, { params, error }) => ({
    ...params, error,
    changes: Object.fromEntries(Object.entries(params.changes).filter(([field]) => newest[params.task.key][field as keyof TaskChanges] === params.version)) as TaskChanges,
  }),
});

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
/** The task as Google last answered, or as it was before the changes on their way: a refused change goes back to it, not
 *  to what the change before it showed. Changes of one task go one after another (write-queue.ts), so no earlier answer
 *  is still to come then */
export const $inGoogle = createStore<Record<string, Task>>({})
  .on(patchTaskFx, (all, { task, alone }) => (alone ? { ...all, [task.key]: task } : all))
  // an answer that comes after the sign-out of its account is of no task here
  .on(sample({
    clock: patchTaskFx.doneData,
    source: $taskLists,
    filter: (lists, { account }) => lists.some((x) => x.account === account),
    fn: (_, task) => task,
  }), (all, task) => ({ ...all, [task.key]: task }))
  // Stryker disable next-line ArrowFunction: it only frees memory: the tasks of a new sign-in are read once no change is on its way, and the next change writes them anew
  .on(accountGone, (all, gone) =>
    // Stryker disable next-line MethodExpression: the same
    Object.fromEntries(Object.entries(all).filter(([, task]) => !isGone(task, gone))));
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

const changeRequested = createEvent<Change>();

sample({
  clock: taskToggled,
  source: $tasks,
  fn: (tasks, key) => ({ key, changes: { completed: !tasks.find((x) => x.key === key)?.completed } }),
  target: changeRequested,
});
sample({ clock: taskChanged, target: changeRequested });
sample({ clock: taskToggled, fn: () => "switch" as const, target: soundPlayed });

const acceptedOf = (asked: Event<Change>) =>
  sample({
    clock: asked,
    source: { tasks: $tasks, versions: $versions, moving: $moving, saving: $saving },
    fn: ({ tasks, versions, moving, saving }, { key, changes, typed }) => {
      const task = tasks.find((x) => x.key === key);
      if (!task || isTemp(task) || moving[key]) return null;
      const real = realChanges(task, changes);
      return Object.keys(real).length ? { task, changes: real, version: (versions[key] ?? 0) + 1, alone: !saving[key], typed } : null;
    },
  }).filterMap((p) => p ?? undefined);
const askedChangeAccepted = acceptedOf(changeRequested);
const changeAccepted = merge([askedChangeAccepted, acceptedOf(taskScheduled)]);

sample({ clock: changeAccepted, fn: ({ task }) => task.key, target: versionBumped });
sample({ clock: changeAccepted, fn: ({ task, changes }) => applyChanges(task, changes), target: taskSet });
sample({ clock: changeAccepted, target: patchTaskFx });

const isCurrent = (versions: Record<string, number>, { task, version }: Patch) => versions[task.key] === version;

// Google's answer carries what only it knows (the new position of a completed task)
const lastChangeAnswered = sample({
  clock: patchTaskFx.finally,
  source: { versions: $versions, inGoogle: $inGoogle },
  filter: ({ versions }, { params }) => isCurrent(versions, params),
  fn: ({ inGoogle }, { params: { task } }) => inGoogle[task.key] ?? task,
});
sample({ clock: lastChangeAnswered, target: taskSet });
// Refused, also while a later change is on its way: it goes off the screen at once. Left there, it would pass for saved, and the
// same text saved again would not be sent
const refusedOffScreen = sample({
  clock: changeRefused,
  source: { tasks: $tasks, inGoogle: $inGoogle },
  // signed out meanwhile, the account has neither the task nor what Google held
  fn: ({ tasks, inGoogle }, { task: { key }, changes }) => tasks.filter((x) => x.key === key).map((shown) => {
    const { title, notes = "", due = null, completed } = inGoogle[key];
    const before = { title, notes, due, completed };
    return applyChanges(shown, Object.fromEntries(Object.keys(changes).map((field) => [field, before[field as keyof TaskChanges]])));
  }),
}).filterMap(([task]) => task as Task | undefined);
sample({ clock: refusedOffScreen, target: taskSet });
const askedByPerson = [askedChangeAccepted, taskCreated, taskMoved, taskDeleted, completedCleared];
sample({ clock: askedByPerson, fn: () => undefined, target: actionStarted });
/** a reason before another sentence: Google's own may end with a full stop */
export const reasonOf = ({ message }: AppError) => message.replace(/\.$/, "");
// one whose every field a later change has is not spoken of: the later one speaks for it
const refusedForGood = changeRefused.filter({ fn: ({ changes }) => Object.keys(changes).length > 0 }).map(({ error, ...params }) => ({ params, error }));
refusedWhileSignedIn(refusedForGood, ({ task }) => task.account, (e, { task, typed }, tasks) =>
  typed && !alreadyGone(e) && tasks.some((x) => x.key === task.key) ? t.tasks.textKept(titleOf(task), reasonOf(e)) : t.tasks.saveFailed(e.message));

// --- creating ---

let tempSeq = 0;

const creation = sample({
  clock: taskCreated,
  source: $taskLists,
  fn: (lists, { listId, title, due, parent, doubted }): Creation | null => {
    const list = lists.find((l) => l.id === listId);
    const clean = title.trim();
    // Stryker disable next-line UpdateOperator: counting down gives keys as different from each other as counting up
    return list && clean ? { list, title: clean, due, parent, doubted, tempKey: taskKey(listId, `tmp-${++tempSeq}`) } : null;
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
/** Google may have added the task though its answer did not come. Too many requests is a refusal */
const mayBeAdded = (e: AppError): boolean => answerLost(e) && !overLimit(e);
/** why it is not known whether the task is there; a refusal says nothing of an earlier try */
export const doubtOf = (e: AppError, { doubted }: Creation): string | undefined => (doubted || mayBeAdded(e) ? reasonOf(e) : undefined);
refusedWhileSignedIn(createTaskFx.fail, ({ list }) => list.account, (e, creation) => {
  const doubt = doubtOf(e, creation);
  return doubt === undefined ? t.tasks.saveFailed(e.message) : t.tasks.mayBeAdded(doubt);
});
export const creationUnanswered = createTaskFx.failData.filter({ fn: mayBeAdded });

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
refusedWhileSignedIn(moveTaskFx.fail, ({ task }) => task.account);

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
// a task deleted meanwhile comes back as Google has it, if the deletion is refused
$removals.on(lastChangeAnswered, (all, task) =>
  Object.fromEntries(Object.entries(all).map(([key, removed]) => [key, removed.map((x) => (x.task.key === task.key ? { ...x, task } : x))])));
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
refusedWhileSignedIn(deleteTaskFx.fail, (task) => task.account);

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
refusedWhileSignedIn(clearCompletedFx.fail, ([first]) => first.account);

const refusals = merge([patchTaskFx.failData, createTaskFx.failData, moveTaskFx.failData, deleteTaskFx.failData, clearCompletedFx.failData]);
sample({ clock: refusals, filter: (e) => e.kind === "not_signed_in", target: sessionLost });

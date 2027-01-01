// What is typed in the tasks and not saved yet. A save that failed gives its text back, and the task opens with it again.
// An expired sign-in takes the lists off the panel, and the editor with them: the text waits here until the account is
// read after the next sign-in.
import { createEvent, createStore, sample, type Event, type EventCallable, type Store } from "effector";
import { taskKey, type Task, type TaskChanges } from "@/shared/api/tasks";
import type { AppError } from "@/shared/api/types";
import { $accounts } from "./auth";
import { createTaskFx, patchTaskFx, taskChanged, taskScheduled } from "./tasks-changes";
import { $collapsedTaskLists, $newSubtaskOf, $openTask, $taskAccounts, $tasks, expanded, subtaskResumed, taskResumed, tasksLoaded, tasksMerged, tasksRemoved } from "./tasks";

/** only what was changed: the rest of the task may change in Google meanwhile */
export type TaskDraft = { title?: string; notes?: string; due?: string };
/** the number of the latest change of each field of a task */
const $newest = createStore<Record<string, Partial<Record<keyof TaskChanges, number>>>>({}).on(patchTaskFx, (all, { task, changes, version }) => ({
  ...all,
  [task.key]: { ...all[task.key], ...Object.fromEntries(Object.keys(changes).map((field) => [field, version])) },
}));
type Kept<T> = Record<string, T & { account: string }>;

export const taskTyped = createEvent<{ task: Task; typed: TaskDraft }>();
/** saved or given up: the task's key */
export const taskDraftDone = createEvent<string>();
/** the line for a new task (id: the list's) or a new subtask (id: its task's key) */
export const lineTyped = createEvent<{ id: string; account: string; text: string }>();

const without = <T>(all: Record<string, T>, keys: string[]) => Object.fromEntries(Object.entries(all).filter(([key]) => !keys.includes(key)));
const ofAccounts = <T>(all: Kept<T>, accounts: { email: string }[]): Kept<T> =>
  Object.fromEntries(Object.entries(all).filter(([, x]) => accounts.some((a) => a.email === x.account)));

/** A save that failed gives its text back, unless the account signed out meanwhile. A field that a
 *  later change of the task has already changed is not given back: the later one is newer */
const refusedText = sample({
  clock: patchTaskFx.fail,
  source: { accounts: $accounts, newest: $newest },
  filter: ({ accounts }, { params }) => Boolean(params.typed) && accounts.some((a) => a.email === params.task.account),
  fn: ({ newest }, { params: { task, changes: { title, notes, due }, version }, error }): { task: Task; back: TaskDraft; error: AppError } => {
    const back = {
      ...(title === undefined ? {} : { title }),
      ...(notes === undefined ? {} : { notes }),
      ...(due === undefined ? {} : { due: due ?? "" }),
    };
    const later = Object.entries(newest[task.key]).filter(([, changed]) => changed > version);
    return { task, back: without(back as Record<string, string>, later.map(([field]) => field)), error };
  },
});
const refusedLine = sample({
  clock: createTaskFx.fail,
  source: $accounts,
  filter: (accounts, { params }) => accounts.some((a) => a.email === params.list.account),
  fn: (_, { params: { list, title, parent }, error }) => ({ id: parent ? taskKey(list.id, parent) : list.id, account: list.account, text: title, error }),
});

type Draft = { typed: TaskDraft; back?: TaskDraft };
type Asked = { key: string; changes: TaskChanges };
/** the parts of a draft without the fields of a newer change; no draft, if nothing else of it waits */
const overtaken = (parts: (keyof Draft)[]) => (all: Kept<Draft>, { key, changes }: Asked): Kept<Draft> => {
  // without a draft it is empty
  const left = { ...all[key] };
  for (const part of parts) left[part] = without({ ...left[part] } as Record<string, string>, Object.keys(changes));
  return Object.keys({ ...left.back, ...left.typed }).length > 0 ? { ...all, [key]: left } : without(all, [key]);
};

/** back: what a refused save gave back; what is typed is newer, and so is a change of the same field that Google took or
 *  that was made past the editor, like a day the task is dragged to */
export const $taskDrafts = createStore<Kept<Draft>>({})
  .on(taskTyped, (all, { task, typed }) => ({
    ...all,
    [task.key]: { ...all[task.key], account: task.account, typed: { ...all[task.key]?.typed, ...typed } },
  }))
  .on(refusedText, (all, { task, back }) => {
    // an empty draft would open the task after the sign-in with nothing in it
    if (Object.keys(back).length === 0) return all;
    const { typed = {}, back: before } = all[task.key] ?? {};
    return { ...all, [task.key]: { account: task.account, typed, back: { ...before, ...back } } };
  })
  // as it is asked for: a task made into an event on its own day changes nothing in Google. The editor's own saves are
  // told by taskDraftDone: with a wrong date it stays open, and so does its text
  .on([taskChanged.filter({ fn: ({ typed }) => !typed }), taskScheduled], overtaken(["typed", "back"]))
  // typed since the change was sent: it is newer
  .on(patchTaskFx.done.map(({ params: { task, changes } }) => ({ key: task.key, changes })), overtaken(["back"]))
  .on(taskDraftDone, (all, key) => without(all, [key]))
  .on(tasksRemoved, without)
  .on($accounts, ofAccounts);

/** next: the titles of refused saves. They come into the line one by one, each once the one before has left it */
export const $typedLines = createStore<Kept<{ text: string; next?: string[] }>>({})
  .on(lineTyped, (all, { id, account, text }) => {
    const { next = [] } = all[id] ?? {};
    if (text) return { ...all, [id]: { account, text, next } };
    return next.length ? { ...all, [id]: { account, text: next[0], next: next.slice(1) } } : without(all, [id]);
  })
  .on(refusedLine, (all, { id, account, text }) => {
    const line = all[id];
    return { ...all, [id]: line ? { ...line, next: [...(line.next ?? []), text] } : { account, text } };
  })
  .on(tasksRemoved, without)
  .on($accounts, ofAccounts);

// the line of a new task comes back where it is seen. A subtask's line has its task's key and expands as it comes back
$collapsedTaskLists.on(refusedLine, (v, { id }) => expanded(v, id));

/** accounts whose sign-in expired and whose tasks were not read since */
// Stryker disable next-line ArrayDeclaration: no account has the name Stryker puts in
const $away = createStore<string[]>([]).on($accounts, (away, accounts) =>
  accounts.filter((a) => !a.signedIn || away.includes(a.email)).map((a) => a.email),
);

/** The first read of an account after its new sign-in brings the open task and the line of a new subtask back, unless
 *  another one is open. After that the text waits until its place is opened: a later read must not open anything by itself */
const back = sample({
  clock: [tasksLoaded, tasksMerged],
  source: { away: $away, accounts: $taskAccounts, drafts: $taskDrafts, lines: $typedLines, open: $openTask, lineOf: $newSubtaskOf, tasks: $tasks },
  fn: ({ away, accounts, drafts, lines, open, lineOf, tasks }, { failed }) => {
    const read = accounts.filter((a) => away.includes(a) && !failed.includes(a));
    const waiting = (typed: Record<string, unknown>) => tasks.find((x) => !x.completed && x.key in typed && read.includes(x.account))?.key;
    return { read, task: open === null ? waiting(drafts) : undefined, line: lineOf === null ? waiting(lines) : undefined };
  },
});
$away.on(back, (away, { read }) => away.filter((a) => !read.includes(a)));
sample({ clock: back.filterMap(({ task }) => task), target: taskResumed });
sample({ clock: back.filterMap(({ line }) => line), target: subtaskResumed });

/** A refused text is seen again at once, unless another task or line is open: then it waits in its own. After an expired
 *  sign-in there is no place for it until the next read */
const openAgain = (refused: Event<{ id: string; error: AppError }>, $typed: Store<Record<string, unknown>>, $open: Store<string | null>, target: EventCallable<string>) =>
  sample({
    clock: refused,
    source: { typed: $typed, open: $open, tasks: $tasks },
    filter: ({ typed, open, tasks }, { id, error }) =>
      error.kind !== "not_signed_in" && open === null && id in typed && tasks.some((x) => x.key === id && !x.completed),
    fn: (_, { id }) => id,
    target,
  });
openAgain(refusedText.map(({ task, error }) => ({ id: task.key, error })), $taskDrafts, $openTask, taskResumed);
openAgain(refusedLine, $typedLines, $newSubtaskOf, subtaskResumed);

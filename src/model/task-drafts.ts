// What is typed in the tasks and not saved yet. A save that failed gives its text back, and the task opens with it again.
// An expired sign-in takes the lists off the panel, and the editor with them: the text waits here until the account is
// read after the next sign-in.
import { combine, createEvent, createStore, sample, type Event, type EventCallable, type Store } from "effector";
import { taskKey, type Task, type TaskChanges } from "@/shared/api/tasks";
import type { AppError } from "@/shared/api/types";
import { t } from "@/shared/i18n";
import { $accounts } from "./auth";
import { actionFailed } from "./events";
import { changeRefused, createTaskFx, doubtOf, patchTaskFx, taskChanged, taskScheduled } from "./tasks-changes";
import { $collapsedTaskLists, $newSubtaskOf, $openTask, $taskAccounts, $tasks, accountGone, expanded, isGone, subtaskResumed, subtaskStarted, taskResumed, tasksLoaded, tasksMerged, tasksRemoved } from "./tasks";

/** only what was changed: the rest of the task may change in Google meanwhile */
export type TaskDraft = { title?: string; notes?: string; due?: string };
type Kept<T> = Record<string, T & { account: string }>;

export const taskTyped = createEvent<{ task: Task; typed: TaskDraft }>();
/** saved or given up: the task's key */
export const taskDraftDone = createEvent<string>();
/** the line for a new task (id: the list's) or a new subtask (id: its task's key) */
export const lineTyped = createEvent<{ id: string; account: string; text: string }>();
/** all that leaving the line sends is sent */
export const lineLeft = createEvent<string>();

const without = <T>(all: Record<string, T>, keys: string[]) => Object.fromEntries(Object.entries(all).filter(([key]) => !keys.includes(key)));
const ofAccounts = <T>(all: Kept<T>, accounts: { email: string }[]): Kept<T> =>
  Object.fromEntries(Object.entries(all).filter(([, x]) => accounts.some((a) => a.email === x.account)));

/** signed out, and still among the accounts until they are read again */
// Stryker disable next-line ArrayDeclaration: no account has the name Stryker puts in
const $gone = createStore<(string | null)[]>([]).on(accountGone, (gone, account) => [...gone, account]).reset($accounts);
const $present = combine($accounts, $gone, (accounts, gone) => accounts.map(({ email }) => email).filter((account) => !gone.some((left) => isGone({ account }, left))));

/** A save that failed gives its text back, unless the account signed out meanwhile. A field that a
 *  later change of the task has already changed is not given back: the later one is newer */
const refusedText = sample({
  clock: changeRefused,
  source: $present,
  filter: (present, { typed, task }) => Boolean(typed) && present.includes(task.account),
  fn: (_, { task, changes: { completed: _ticked, due, ...texts }, error }): { task: Task; back: TaskDraft; error: AppError } => ({
    task, back: { ...texts, ...(due === undefined ? {} : { due: due ?? "" }) }, error,
  }),
});
const refusedLine = sample({
  clock: createTaskFx.fail,
  source: $present,
  filter: (present, { params }) => present.includes(params.list.account),
  fn: (_, { params, params: { list, title, parent }, error }) => ({ id: parent ? taskKey(list.id, parent) : list.id, account: list.account, text: title, error, doubt: doubtOf(error, params) }),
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

/** doubt: why there was no answer. Google may have the task already, so only Enter sends it again, and leaving the line does not */
export type TypedLine = { text: string; doubt?: string };
/** the line and the titles of refused saves after it. They come into the line one by one, each once the one before has left it */
type Lines = Kept<{ lines: TypedLine[] }>;
const linesOf = (all: Lines, id: string): TypedLine[] => all[id]?.lines ?? [];
export const $typedLines = createStore<Lines>({})
  .on(lineTyped, (all, { id, account, text }) => {
    const [first, ...next] = linesOf(all, id);
    const lines = text ? [{ ...first, text }, ...next] : next;
    return lines.length ? { ...all, [id]: { account, lines } } : without(all, [id]);
  })
  .on(refusedLine, (all, { id, account, text, doubt }) => ({ ...all, [id]: { account, lines: [...linesOf(all, id), { text, doubt }] } }))
  .on(lineLeft, (all, id) => {
    const lines = linesOf(all, id).filter(({ doubt }) => doubt !== undefined);
    return lines.length ? { ...all, [id]: { ...all[id], lines } } : without(all, [id]);
  })
  .on(tasksRemoved, without)
  .on($accounts, ofAccounts);

// What was said of such a title may be gone by the time it comes into the line, or its line is opened
const doubtSeen = sample({
  clock: [lineTyped.filter({ fn: ({ text }) => !text }).map(({ id }) => id), subtaskStarted.filterMap((id) => id ?? undefined), subtaskResumed],
  source: $typedLines,
  fn: (all, id) => linesOf(all, id)[0]?.doubt,
});
sample({ clock: doubtSeen.filterMap((doubt) => (doubt === undefined ? undefined : t.tasks.mayBeAdded(doubt))), target: actionFailed });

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

/** A refused text is seen again at once, unless another task or line is open, or its list was collapsed: then it waits in
 *  its own. After an expired sign-in there is no place for it until the next read */
const openAgain = (refused: Event<{ id: string; error: AppError }>, $typed: Store<Record<string, unknown>>, target: EventCallable<string>) =>
  sample({
    clock: refused,
    source: { typed: $typed, open: $openTask, line: $newSubtaskOf, tasks: $tasks, collapsed: $collapsedTaskLists },
    filter: ({ typed, open, line, tasks, collapsed }, { id, error }) =>
      error.kind !== "not_signed_in" && open === null && line === null && id in typed && tasks.some((x) => x.key === id && !x.completed && !collapsed[x.listId]),
    fn: (_, { id }) => id,
    target,
  });
openAgain(refusedText.map(({ task, error }) => ({ id: task.key, error })), $taskDrafts, taskResumed);
openAgain(refusedLine, $typedLines, subtaskResumed);

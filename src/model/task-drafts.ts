// What is typed in the tasks and not saved yet. An expired sign-in takes the lists off the panel, and the editor with
// them: the text waits here, and the task opens with it again once its account is read after the next sign-in.
import { createEvent, createStore, sample } from "effector";
import { taskKey, type Task, type TaskChanges } from "@/shared/api/tasks";
import { $accounts } from "./auth";
import { createTaskFx, patchTaskFx } from "./tasks-changes";
import { $newSubtaskOf, $openTask, $taskAccounts, $tasks, subtaskResumed, taskResumed, tasksLoaded, tasksMerged, tasksRemoved } from "./tasks";

/** only what was changed: the rest of the task may change in Google meanwhile */
export type TaskDraft = { title?: string; notes?: string; due?: string };
type Kept<T> = Record<string, T & { account: string }>;

export const taskTyped = createEvent<{ task: Task; typed: TaskDraft }>();
/** saved or given up: the task's key */
export const taskDraftDone = createEvent<string>();
/** the line for a new task (id: the list's) or a new subtask (id: its task's key) */
export const lineTyped = createEvent<{ id: string; account: string; text: string }>();

const without = <T>(all: Record<string, T>, keys: string[]) => Object.fromEntries(Object.entries(all).filter(([key]) => !keys.includes(key)));
const ofAccounts = <T>(all: Kept<T>, accounts: { email: string }[]): Kept<T> =>
  Object.fromEntries(Object.entries(all).filter(([, x]) => accounts.some((a) => a.email === x.account)));

/** A save that found the sign-in expired gives its text back, unless the account signed out meanwhile */
const refusedText = sample({
  clock: patchTaskFx.fail,
  source: $accounts,
  filter: (accounts, { params, error }) =>
    Boolean(params.typed) && error.kind === "not_signed_in" && accounts.some((a) => a.email === params.task.account),
  fn: (_, { params: { task, changes: { title, notes, due } } }): { task: Task; back: TaskDraft } => ({
    task,
    back: {
      ...(title === undefined ? {} : { title }),
      ...(notes === undefined ? {} : { notes }),
      ...(due === undefined ? {} : { due: due ?? "" }),
    },
  }),
});
const refusedLine = sample({
  clock: createTaskFx.fail,
  source: $accounts,
  filter: (accounts, { params, error }) => error.kind === "not_signed_in" && accounts.some((a) => a.email === params.list.account),
  fn: (_, { params: { list, title, parent } }) => ({ id: parent ? taskKey(list.id, parent) : list.id, account: list.account, text: title }),
});

type Draft = { typed: TaskDraft; back?: TaskDraft };
type Asked = { task: Task; changes: TaskChanges };
/** the parts of a draft without the fields of a newer change; no draft, if nothing else of it waits */
const overtaken = (parts: (keyof Draft)[]) => (all: Kept<Draft>, { task: { key }, changes }: Asked): Kept<Draft> => {
  const draft = all[key];
  if (!draft) return all;
  const left = { ...draft };
  for (const part of parts) left[part] = without((draft[part] ?? {}) as Record<string, string>, Object.keys(changes));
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
    const { typed = {}, back: before } = all[task.key] ?? {};
    return { ...all, [task.key]: { account: task.account, typed, back: { ...before, ...back } } };
  })
  .on(patchTaskFx, overtaken(["typed", "back"]))
  // typed since the change was sent: it is newer
  .on(patchTaskFx.done.map(({ params }) => params), overtaken(["back"]))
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

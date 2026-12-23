// What is typed in the tasks and not saved yet. An expired sign-in takes the lists off the panel, and the editor with
// them: the text waits here, and the task opens with it again once its account is read after the next sign-in.
import { createEvent, createStore, sample } from "effector";
import type { Task } from "@/shared/api/tasks";
import { $accounts } from "./auth";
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

export const $taskDrafts = createStore<Kept<{ typed: TaskDraft }>>({})
  .on(taskTyped, (all, { task, typed }) => ({ ...all, [task.key]: { account: task.account, typed: { ...all[task.key]?.typed, ...typed } } }))
  .on(taskDraftDone, (all, key) => without(all, [key]))
  .on(tasksRemoved, without)
  .on($accounts, ofAccounts);

export const $typedLines = createStore<Kept<{ text: string }>>({})
  .on(lineTyped, (all, { id, account, text }) => (text ? { ...all, [id]: { account, text } } : without(all, [id])))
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

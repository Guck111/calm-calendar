// Google Tasks: the task lists of an account and their tasks. Needs the optional "tasks" permission
// (the "tasks" feature of the account); without it Rust answers "no_access" and nothing reaches Google.
import { googleRequest } from "./bridge";
import { calendarRef } from "./ref";
import { afterEarlierWrites, asWrite } from "./write-queue";
import { fetchAllPages, readFresh, type PageReader } from "./pages";
import { addCalendarDays, startOfDay } from "@/shared/lib/date";

export type TaskList = {
  /** id inside the app: account and Google list id together, like a calendar's */
  id: string;
  googleId: string;
  account: string;
  title: string;
  /** when Google last changed the list */
  updated?: string;
};

export type Task = {
  /** unique across all lists and accounts */
  key: string;
  id: string;
  /** TaskList.id */
  listId: string;
  account: string;
  title: string;
  notes?: string;
  /** the day of the task, "YYYY-MM-DD". Google keeps no time for a task, so there is no time zone either */
  due?: string;
  completed: boolean;
  /** id of the task this one is a subtask of */
  parent?: string;
  /** Google's order among the tasks of the same parent: compared as text */
  position: string;
  /** when Google last changed the task */
  updated?: string;
};

/** what the main window sends the widget and the tray agenda: its open tasks with a day, from the lists shown in the calendar */
export type SharedTasks = { tasks: Task[] };

/** the most characters Google keeps: developers.google.com/workspace/tasks/reference/rest/v1/tasks */
export const TITLE_MAX = 1024;
export const NOTES_MAX = 8192;

/** due: null takes the day away */
export type TaskChanges = Partial<Pick<Task, "title" | "notes" | "completed">> & { due?: string | null };

type RawTaskList = { id: string; title?: string; updated?: string };

type RawTask = {
  id: string;
  title?: string;
  notes?: string;
  status?: "needsAction" | "completed";
  completed?: string;
  due?: string;
  deleted?: boolean;
  parent?: string;
  position?: string;
  updated?: string;
};

/** lists switched off in the calendar, written by the main window; a list not mentioned is on */
export const TASK_VISIBILITY_KEY = "calm.taskListVisibility";
/** lists collapsed in the side panel; a list not mentioned is expanded */
export const TASK_COLLAPSED_KEY = "calm.taskListCollapsed";

const enc = encodeURIComponent;
const SEP = "\u0000";

/** completed tasks older than this are not read: a list used for years has thousands of them */
const COMPLETED_DAYS = 30;

/** Google sends the day as midnight UTC. Only the date part means anything: read as a moment in time,
 *  it would be the evening before in the Americas */
export const dueFromApi = (raw: string): string => raw.slice(0, 10);
export const dueToApi = (day: string): string => `${day}T00:00:00.000Z`;

export const taskKey = (listId: string, id: string): string => `${listId}${SEP}${id}`;
export const listOfKey = (key: string): string => key.slice(0, key.lastIndexOf(SEP));

const tasksPath = (list: Pick<TaskList, "googleId">) => `/tasks/v1/lists/${enc(list.googleId)}/tasks`;

const toTask = (list: Pick<TaskList, "id" | "account">, raw: RawTask): Task => ({
  key: taskKey(list.id, raw.id),
  id: raw.id,
  listId: list.id,
  account: list.account,
  title: raw.title ?? "",
  ...(raw.notes ? { notes: raw.notes } : {}),
  ...(raw.due ? { due: dueFromApi(raw.due) } : {}),
  completed: raw.status === "completed",
  ...(raw.parent ? { parent: raw.parent } : {}),
  position: raw.position ?? "",
  ...(raw.updated ? { updated: raw.updated } : {}),
});

export const listTaskLists = async (account: string, read?: PageReader): Promise<TaskList[]> => {
  const raw = await fetchAllPages<RawTaskList>(account, "/tasks/v1/users/@me/lists", { maxResults: "100" }, read);
  return raw.map((l) => ({
    id: calendarRef(account, l.id),
    googleId: l.id,
    account,
    title: l.title ?? "",
    ...(l.updated ? { updated: l.updated } : {}),
  }));
};

const completedSince = (now: Date): Date => addCalendarDays(startOfDay(now), -COMPLETED_DAYS);

/** Open tasks and the ones completed in the last 30 days. Two requests: a task completed in Google's own apps
 *  is "hidden" and comes only when asked for, and the date limit must not cut open tasks */
export const listTasks = async (list: TaskList, now = new Date(), read?: PageReader): Promise<Task[]> => {
  const path = tasksPath(list);
  const [open, done] = await Promise.all([
    fetchAllPages<RawTask>(list.account, path, { showCompleted: "false", maxResults: "100" }, read),
    fetchAllPages<RawTask>(list.account, path, {
      showCompleted: "true",
      showHidden: "true",
      maxResults: "100",
      // the start of a day, so the saved answer is found again without a network
      completedMin: completedSince(now).toISOString(),
    }, read),
  ]);
  return [
    ...open.filter((t) => !t.deleted && t.status !== "completed"),
    ...done.filter((t) => !t.deleted && t.status === "completed"),
  ].map((t) => toTask(list, t));
};

/** the latest of Google's times, undefined when there is none */
export const latestOf = (times: (string | undefined)[]): string | undefined => {
  const known = times.filter((x): x is string => x !== undefined);
  const latest = Math.max(...known.map((x) => Date.parse(x)));
  return known.find((x) => Date.parse(x) === latest);
};

/** Google's servers may not agree to the second on what has already been changed */
const MARK_MARGIN_MS = 2 * 60_000;

/** no time for a completed task without its day: it stays */
// Stryker disable next-line StringLiteral: any text that is no time parses to no time
const completedAt = (t: RawTask) => Date.parse(t.completed ?? "");

export type ChangedTasks = {
  changed: Task[];
  /** keys of tasks deleted, or completed before the last 30 days */
  gone: string[];
  /** Google's latest time among the changes */
  mark?: string;
};

/** What changed in a list since mark, one of Google's own times: deleted, completed and hidden tasks included */
export const listChangedTasks = async (list: TaskList, mark: string, now = new Date()): Promise<ChangedTasks> => {
  const query = {
    showCompleted: "true",
    showHidden: "true",
    showDeleted: "true",
    maxResults: "100",
    updatedMin: new Date(Date.parse(mark) - MARK_MARGIN_MS).toISOString(),
  };
  const raw = await fetchAllPages<RawTask>(list.account, tasksPath(list), query, readFresh);
  const since = completedSince(now).getTime();
  const isGone = (t: RawTask) => t.deleted || (t.status === "completed" && completedAt(t) < since);
  const latest = latestOf(raw.map((t) => t.updated));
  return {
    changed: raw.filter((t) => !isGone(t)).map((t) => toTask(list, t)),
    gone: raw.filter(isGone).map((t) => taskKey(list.id, t.id)),
    ...(latest ? { mark: latest } : {}),
  };
};

/** with a parent the task is a subtask: Google puts it first under that task, as it puts a new task first in its list */
export const createTask = async (
  list: TaskList,
  task: { title: string; notes?: string; due?: string; parent?: string },
): Promise<Task> => {
  const body = {
    title: task.title,
    ...(task.notes ? { notes: task.notes } : {}),
    ...(task.due ? { due: dueToApi(task.due) } : {}),
  };
  const query = task.parent ? { parent: task.parent } : undefined;
  return toTask(list, await asWrite(() => googleRequest<RawTask>(list.account, "POST", tasksPath(list), query, body)));
};

const taskPath = (task: Pick<Task, "listId" | "id">): string => {
  const googleId = task.listId.slice(task.listId.indexOf(SEP) + 1);
  return `${tasksPath({ googleId })}/${enc(task.id)}`;
};

const changesToBody = (c: TaskChanges): Record<string, unknown> => ({
  ...(c.title !== undefined ? { title: c.title } : {}),
  ...(c.notes !== undefined ? { notes: c.notes } : {}),
  ...(c.due !== undefined ? { due: c.due === null ? null : dueToApi(c.due) } : {}),
  // Google keeps the time of completion next to the status: it has to go when the task is open again
  ...(c.completed === true ? { status: "completed" } : {}),
  ...(c.completed === false ? { status: "needsAction", completed: null } : {}),
});

export const patchTask = async (task: Task, changes: TaskChanges): Promise<Task> =>
  toTask({ id: task.listId, account: task.account }, await afterEarlierWrites(task.id, () =>
    googleRequest<RawTask>(task.account, "PATCH", taskPath(task), undefined, changesToBody(changes))));

/** parent: under that task, first or right after its subtask previous; previous without a parent: in the list right after that task */
export type TaskPlace = { parent?: string; previous?: string };

export const moveTask = async (task: Task, place: TaskPlace): Promise<Task> =>
  toTask({ id: task.listId, account: task.account }, await afterEarlierWrites(task.id, () =>
    googleRequest<RawTask>(task.account, "POST", `${taskPath(task)}/move`, { ...place })));

export const deleteTask = async (task: Task): Promise<void> => {
  await afterEarlierWrites(task.id, () => googleRequest<unknown>(task.account, "DELETE", taskPath(task)));
};

/** a clearing Google refused for some of the tasks carries how many it deleted */
export type ClearRefused = { deleted: number };

/** Deletes the given completed tasks, as "Delete all completed tasks" in Google Tasks does. Google's own
 *  "clear" only hides them, and hidden is also what a task completed in Google's apps is. Tries every task;
 *  the first failure is thrown after that */
export const clearCompleted = async (tasks: Task[]): Promise<void> => {
  let failure: unknown;
  let deleted = 0;
  const subtasksFirst = [...tasks.filter((x) => x.parent), ...tasks.filter((x) => !x.parent)];
  for (const task of subtasksFirst) {
    try {
      await deleteTask(task);
      deleted++;
    } catch (e) {
      failure ??= e;
    }
  }
  if (failure) throw Object.assign(failure as object, { deleted } satisfies ClearRefused);
};

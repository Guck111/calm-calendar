// Google Tasks: the task lists of an account and their tasks. Needs the optional "tasks" permission
// (the "tasks" feature of the account); without it Rust answers "no_access" and nothing reaches Google.
import { googleRequest } from "./bridge";
import { calendarRef, fetchAllPages } from "./calendar";
import { addCalendarDays, fromDateKey, startOfDay, toDateKey } from "../lib/date";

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

const enc = encodeURIComponent;
const SEP = "\u0000";

/** completed tasks older than this are not read: a list used for years has thousands of them */
export const COMPLETED_DAYS = 30;

/** Google sends the day as midnight UTC. Only the date part means anything: read as a moment in time,
 *  it would be the evening before in the Americas */
export const dueFromApi = (raw: string): string => raw.slice(0, 10);
export const dueToApi = (day: string): string => `${day}T00:00:00.000Z`;

export const taskKey = (listId: string, id: string): string => `${listId}${SEP}${id}`;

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

export const listTaskLists = async (account: string): Promise<TaskList[]> => {
  const raw = await fetchAllPages<RawTaskList>(account, "/tasks/v1/users/@me/lists", { maxResults: "100" });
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
export const listTasks = async (list: TaskList, now = new Date()): Promise<Task[]> => {
  const path = tasksPath(list);
  const [open, done] = await Promise.all([
    fetchAllPages<RawTask>(list.account, path, { showCompleted: "false", maxResults: "100" }),
    fetchAllPages<RawTask>(list.account, path, {
      showCompleted: "true",
      showHidden: "true",
      maxResults: "100",
      // the start of a day, so the saved answer is found again without a network
      completedMin: completedSince(now).toISOString(),
    }),
  ]);
  return [
    ...open.filter((t) => !t.deleted && t.status !== "completed"),
    ...done.filter((t) => !t.deleted && t.status === "completed"),
  ].map((t) => toTask(list, t));
};

/** the latest of Google's times, undefined when there is none */
export const latestOf = (times: (string | undefined)[]): string | undefined =>
  times.reduce<string | undefined>((latest, x) => (x && (!latest || Date.parse(x) > Date.parse(latest)) ? x : latest), undefined);

/** Google's servers may not agree to the second on what has already been changed */
const MARK_MARGIN_MS = 2 * 60_000;

/** Every page, never saved for a read without a network: the next read asks from another moment anyway */
const readAllPages = async <T>(account: string, path: string, query: Record<string, string>): Promise<T[]> => {
  const items: T[] = [];
  let pageToken: string | undefined;
  do {
    const page = await googleRequest<{ items?: T[]; nextPageToken?: string }>(account, "GET", path, pageToken ? { ...query, pageToken } : query);
    items.push(...(page.items ?? []));
    pageToken = page.nextPageToken;
  } while (pageToken);
  return items;
};

export type ChangedTasks = {
  changed: Task[];
  /** keys of tasks deleted, or completed before the last 30 days */
  gone: string[];
  /** Google's latest time among the changes */
  mark?: string;
};

/** What changed in a list since mark, one of Google's own times: deleted, completed and hidden tasks included */
export const listChangedTasks = async (list: TaskList, mark: string, now = new Date()): Promise<ChangedTasks> => {
  const raw = await readAllPages<RawTask>(list.account, tasksPath(list), {
    showCompleted: "true",
    showHidden: "true",
    showDeleted: "true",
    maxResults: "100",
    updatedMin: new Date(Date.parse(mark) - MARK_MARGIN_MS).toISOString(),
  });
  const since = completedSince(now).getTime();
  const isGone = (t: RawTask) => t.deleted || (t.status === "completed" && t.completed !== undefined && Date.parse(t.completed) < since);
  const latest = latestOf(raw.map((t) => t.updated));
  return {
    changed: raw.filter((t) => !isGone(t)).map((t) => toTask(list, t)),
    gone: raw.filter(isGone).map((t) => taskKey(list.id, t.id)),
    ...(latest ? { mark: latest } : {}),
  };
};

/** Open tasks with a day up to lastDay ("YYYY-MM-DD"), for the widget and the tray agenda: one request per page.
 *  Google does not say whether dueMax counts, so the bound is the next midnight and the caller drops that day */
export const listDueTasks = async (list: TaskList, lastDay: string): Promise<Task[]> => {
  const dueMax = dueToApi(toDateKey(addCalendarDays(fromDateKey(lastDay), 1)));
  const open = await fetchAllPages<RawTask>(list.account, tasksPath(list), { showCompleted: "false", maxResults: "100", dueMax });
  return open.filter((t) => !t.deleted && t.status !== "completed").map((t) => toTask(list, t));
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
  return toTask(list, await googleRequest<RawTask>(list.account, "POST", tasksPath(list), query, body));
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
  toTask(
    { id: task.listId, account: task.account },
    await googleRequest<RawTask>(task.account, "PATCH", taskPath(task), undefined, changesToBody(changes)),
  );

/** parent: under that task, first or right after its subtask previous; previous without a parent: in the list right after that task */
export type TaskPlace = { parent?: string; previous?: string };

export const moveTask = async (task: Task, place: TaskPlace): Promise<Task> =>
  toTask(
    { id: task.listId, account: task.account },
    await googleRequest<RawTask>(task.account, "POST", `${taskPath(task)}/move`, { ...place }),
  );

export const deleteTask = async (task: Task): Promise<void> => {
  await googleRequest<unknown>(task.account, "DELETE", taskPath(task));
};

/** a clearing Google refused for some of the tasks carries how many it deleted */
export type ClearRefused = { deleted: number };

/** Deletes the given completed tasks, as "Delete all completed tasks" in Google Tasks does. Google's own
 *  "clear" only hides them, and hidden is also what a task completed in Google's apps is. Tries every task;
 *  the first failure is thrown after that */
export const clearCompleted = async (tasks: Task[]): Promise<void> => {
  let failure: unknown;
  let deleted = 0;
  for (const task of tasks) {
    try {
      await deleteTask(task);
      deleted++;
    } catch (e) {
      failure ??= e;
    }
  }
  if (failure) throw Object.assign(failure as object, { deleted } satisfies ClearRefused);
};

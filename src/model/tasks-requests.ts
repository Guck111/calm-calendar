// The requests that read Google Tasks: every list and task of an account, or only what changed since the last reading.
import { createEffect } from "effector";
import { toAppError } from "@/shared/api/bridge";
import { pageBatch } from "@/shared/api/pages";
import { latestOf, listChangedTasks, listTaskLists, listTasks, type Task, type TaskList } from "@/shared/api/tasks";
import type { AppError } from "@/shared/api/types";

/** unread: only the accounts Google has not answered for yet; changes: what changed in the lists known; lists: the
 *  lists too; whole: every task again */
export type ReadKind = "unread" | "changes" | "lists" | "whole";

export type Request = { accounts: string[]; id: number };
/** marks: per account, Google's latest time among what was read; the next reading asks what changed after it */
/** saved: some account showed its saved answers */
export type Loaded = { lists: TaskList[]; tasks: Task[]; failed: string[]; id: number; marks?: Record<string, string>; refusal?: AppError; saved?: boolean };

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
export type Known = { lists: TaskList[]; mark: string };
export type SyncRequest = { accounts: string[]; known: Record<string, Known>; kind: ReadKind; id: number };
/** gone, the keys of the tasks taken away, comes with the changed tasks only; without it the tasks are all the tasks of the account */
export type AccountSync = AccountRead & { account: string; gone?: string[] };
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

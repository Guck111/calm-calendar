// When the tasks are read: at the start, by the timer, at the Refresh button, when the window is shown, after a refusal,
// and never while a change waits for Google's answer.
import { combine, createEffect, createEvent, createStore, merge, sample } from "effector";
import { isTransient } from "@/shared/api/bridge";
import type { Task, TaskList } from "@/shared/api/tasks";
import type { AppError } from "@/shared/api/types";
import { toDateKey } from "@/shared/lib/date";
import { $demo, fetchStatusFx, signedInAgain, signOutFx } from "./auth";
import { $offlineSince } from "./connection";
import { languageChanged } from "./locale";
import { retryClicked, retryFx } from "./sync";
import {
  $listsReadAt, $marks, $readBehind, $reading, $requestId, $taskAccounts, $taskAccountsKey, $taskLists,
  readFailed, readPartlyFailed, taskSet, tasksEmptied, tasksLoaded, tasksSynced,
} from "./tasks";
import { clearCompletedFx, $inGoogle, createTaskFx, creationUnanswered, deleteTaskFx, moveTaskFx, patchTaskFx, versionBumped } from "./tasks-changes";
import { fetchTasksFx, syncTasksFx, type Known, type ReadKind, type Request, type SyncRequest } from "./tasks-requests";

/** read the lists and tasks again */
export const tasksRequested = createEvent();
sample({ clock: languageChanged, filter: $demo, target: tasksRequested });
/** the timer checks every 5 minutes whether the hourly reading of what changed is due */
export const tasksSyncDue = createEvent();
/** the main window is shown or gets the focus */
export const tasksWindowShown = createEvent();
/** the Refresh button */
export const tasksRefreshClicked = createEvent();

/** a task the widget changed, as Google answered */
export const taskSavedElsewhere = createEvent<Task>();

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
// a new task that Google may have added: the person is asked to look for it before adding it again
sample({ clock: creationUnanswered, fn: () => CHANGES, target: readKindAsked });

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
// only a change made here needs it, and that one has noted the task already: nothing is kept of an account signed out meanwhile
$inGoogle.on(taskSavedElsewhere, (all, task) => (task.key in all ? { ...all, [task.key]: task } : all));
sample({ clock: taskSavedElsewhere, source: { reading: $reading, asked: $readKind }, filter: ({ reading }) => reading, fn: ({ asked }) => asked, target: readKindAsked });

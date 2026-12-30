// When the deletions of the list (src/model/deletions.ts) go to Google, and what the person hears of it. One that is under
// the bar with "Undo" waits for its end; the others go each time Google answers for the calendars of the accounts, one
// after another.
import { attach, createEffect, createEvent, createStore, merge, sample, scopeBind } from "effector";
import { isTransient, overLimit } from "@/shared/api/bridge";
import { isFrom } from "@/shared/api/changes";
import { DEMO } from "@/shared/api/demo";
import { sendDeletion } from "@/shared/api/deletion-send";
import { saveEditedEvent, sendsNothing } from "@/shared/api/event-save";
import { sameCalendar, splitRef } from "@/shared/api/ref";
import type { AppError, EventTime } from "@/shared/api/types";
import { changesOf } from "@/shared/api/write-queue";
import { placed } from "@/shared/api/written";
import { t } from "@/shared/i18n";
import { logError } from "@/shared/lib/log";
import { titleOf } from "@/shared/lib/title";
import { track } from "@/shared/telemetry";
import { $activeAccounts, sessionLost, signOutClicked, signOutFx } from "./auth";
import { $calendarById, accountsAnswered } from "./calendars";
import { afterSending, type Deletion, deletionOf, isSameAccount, type Placed, takes } from "./deletion";
import { type Ended, overText } from "./deletion-text";
import { $deletions, $ended, $waiting, deletionAnswered, deletionChosen, deletionTakenBack, erasedAgain, notWritten, ofDraft, unlessDeleted, type Waiting } from "./deletions";
import { deleteRequested, eventMoved, saveFx } from "./editor";
import { actionFailed, rereadRequested } from "./events";
import { $pending, $token, barTaken, committed, started, undone, type Deleted, type Pending } from "./undo-bar";

// --- chosen and taken back ---

const toDelete = sample({
  clock: deleteRequested,
  source: { prev: $pending, token: $token, deletions: $deletions },
  fn: ({ prev, token, deletions }, { draft, scope, event }) => {
    if (deletions.some((deletion) => takes(deletion, event))) return {};
    // the day is of the new series by now, and the screen does not know it yet: the old one has no such day to delete
    // Stryker disable next-line StringLiteral: a single event is in no series
    const isSplitOff = changesOf(event.calendarId, event.recurringEventId ?? "").some((change) => "into" in change && isFrom(change.from, placed(event)));
    if (isSplitOff) return { refused: changedInGoogle(scope)(event.title) };
    const deletion = deletionOf({ draft: { ...draft, title: event.title }, scope }, crypto.randomUUID());
    if (scope === "following" && event.recurringEventId && !deletion.copies[0].day) return { refused: t.scope.unreadableDate };
    const next: Pending = { kind: "deleted", token: token + 1, title: event.title, id: deletion.id, account: event.account };
    return { deletion, bar: { prev, next } };
  },
});
sample({ clock: toDelete.filterMap(({ deletion }) => deletion), target: deletionChosen });
sample({ clock: toDelete.filterMap(({ bar }) => bar), target: started });
sample({ clock: merge([toDelete.filterMap(({ refused }) => refused), notWritten]), target: actionFailed });
// a move has no id of a deletion
sample({ clock: undone.filterMap((p) => (p as Partial<Deleted>).id), target: deletionTakenBack });

// a new move: the deletion before it goes right away
const movedOverDelete = sample({ clock: eventMoved, source: $pending, filter: (p) => p?.kind === "deleted" });
sample({ clock: movedOverDelete, target: committed });
$pending.reset(movedOverDelete);

// --- one attempt ---

const isWaiting = ({ copies, over }: Deletion): boolean => !over && copies.some(({ state }) => state === "waiting");
/** the deletion as it is now, if it still may go */
const nowFx = attach({
  source: $waiting,
  effect: (list, id: string) => list.find(({ deletion, leaves }) => deletion.id === id && !leaves && isWaiting(deletion)),
});
/** account: named when the meeting is in several */
type Failure = { error: AppError; account?: string };
/** why: it waits, if it does */
type Outcome = { deletion: Deletion; left?: Deletion; isDeleted: boolean; /** there is something new to read */ isToRead: boolean; refused?: Failure; errors: AppError[]; why: Failure };
type Reach = { active: string[]; calendars: ReadonlyMap<string, unknown> };
const attempted = async ({ deletion, isKept }: Waiting, { active, calendars }: Reach, isWanted: () => Promise<boolean>): Promise<Outcome> => {
  const errors: AppError[] = [];
  let stood: EventTime | undefined;
  const sent = await sendDeletion({
    copies: deletion.copies.filter(({ state }) => state === "waiting"), scope: deletion.scope, until: deletion.before.until,
    isListed: (calendarId) => calendars.has(calendarId),
    isReached: (account) => account === DEMO || active.includes(account),
    isWanted,
    onFailure: (error) => errors.push(error),
    onDeleted: (start) => void (stood ??= start),
  });
  const { left } = afterSending(deletion, sent, stood);
  const end = left?.over;
  const isDeleted = !sent.ends?.other && (sent.ends !== undefined || sent.done.length > 0);
  const [refusal] = sent.refused;
  // nothing failed: Google was not asked, for want of a sign-in
  const silent = sent.waits.find(({ calendarId }) => !active.includes(splitRef(calendarId).account)) ?? deletion.copies[0];
  const nameOf = ({ calendarId }: { calendarId: string }) => (deletion.copies.length > 1 ? splitRef(calendarId).account : undefined);
  const why: Failure = errors.length ? { error: errors[0] } : { error: { kind: "not_signed_in", message: t.errors.notSignedIn }, account: nameOf(silent) };
  return {
    deletion, left, errors, why, isDeleted, isToRead: isDeleted || end !== undefined,
    // without the file it does not wait: what did not go is seen again. One that is kept has its row (src/model/unsent.ts)
    ...(!isKept && left && !end ? { refused: refusal ? { error: refusal.error, account: nameOf(refusal.address) } : why } : {}),
  };
};
const attemptFx = attach({
  source: { active: $activeAccounts, calendars: $calendarById },
  effect: async (reach, id: string): Promise<Outcome | undefined> => {
    const isStillWaiting = scopeBind(nowFx, { safe: true });
    const now = await nowFx(id);
    return now && attempted(now, reach, async () => (await isStillWaiting(id)) !== undefined);
  },
});
/** those Google is asked about now: to take one back would come too late */
export const $sending = createStore<string[]>([])
  .on(attemptFx, (sending, id) => [...sending, id])
  .on(attemptFx.finally, (sending, { params: id }) => sending.filter((_, i) => i !== sending.indexOf(id)));

export const answered = attemptFx.doneData.filterMap((outcome) => outcome);
sample({ clock: answered, fn: ({ deletion: { id }, left }) => ({ id, left }), target: deletionAnswered });

const changedInGoogle = (scope: Deletion["scope"]) => (scope === "following" ? t.errors.deleteDroppedBySplit : t.errors.occurrenceDeleteDroppedBySplit);
const refusedText = ({ error: { message }, account }: Failure): string =>
  account ? t.errors.deleteCopyFailed(account, message) : t.errors.deleteFailed(message);
const endedNow = answered.filterMap(({ left }) => left).filter({ fn: (left): left is Ended => left.over !== undefined });
sample({ clock: answered.filterMap(({ refused }) => refused), fn: refusedText, target: actionFailed });
sample({ clock: answered.filter({ fn: ({ errors }) => errors.some(({ kind }) => kind === "not_signed_in") }), fn: () => undefined, target: sessionLost });
answered.watch(({ errors }) => {
  for (const e of errors) if (e.kind === "other") logError("delete event failed", e);
});
/** counted once, when the first of its copies is gone */
answered.filter({ fn: ({ deletion, isDeleted }) => isDeleted && !deletion.copies.some(({ state }) => state === "done") }).watch(() => track("event_deleted", {}));
endedNow.filter({ fn: ({ over }) => over.why === "moved" || over.why === "changed" }).watch(() => track("pending_delete", { outcome: "dropped_series_cut" }));

// --- one after another ---

export const barEnded = committed.filterMap((p) => (p?.kind === "deleted" ? p.id : undefined));
const calendarsCame = sample({
  clock: accountsAnswered,
  source: { deletions: $deletions, pending: $pending },
  fn: ({ deletions, pending }) => deletions.filter((d) => isWaiting(d) && !(pending?.kind === "deleted" && pending.id === d.id)),
});
sample({ clock: accountsAnswered, fn: () => undefined, target: erasedAgain });
// Stryker disable next-line ArrayDeclaration: the text Stryker puts in is the id of no deletion
const $queue = createStore<string[]>([])
  // the person has just let it go: it does not wait for the ones from before
  .on(barEnded, (queue, id) => [id, ...queue])
  .on(calendarsCame, (queue, due) => [...new Set([...queue, ...due.map(({ id }) => id)])])
  // Google asks for a pause: the others wait for the next time as well
  .reset(answered.filter({ fn: ({ errors }) => errors.some(overLimit) }));
const queuedFx = attach({ effect: attemptFx });
const $isBusy = createStore(false).reset(queuedFx.finally);
const next = sample({
  clock: [$queue, $isBusy],
  source: { queue: $queue, isBusy: $isBusy },
  fn: ({ queue, isBusy }) => (isBusy ? undefined : queue[0]),
}).filterMap((id) => id);
$isBusy.on(next, () => true);
$queue.on(next, ([, ...queue]) => queue);
sample({ clock: next, target: queuedFx });

/** the events are read again once, after the last one */
const $isToRead = createStore(false).on(answered.filter({ fn: ({ isToRead }) => isToRead }), () => true);
const allSent = sample({
  clock: queuedFx.finally,
  // the next one has been taken from the queue by now
  source: { isBusy: $isBusy, isToRead: $isToRead },
  filter: ({ isBusy, isToRead }) => isToRead && !isBusy,
  fn: () => undefined,
});
$isToRead.reset(allSent);
sample({ clock: allSent, target: rereadRequested });

// --- a save of a series ---

/** The deletions of its days go before a save of a series: Google gives the days of a series moved to another time new
 *  ids, and one that comes later finds nothing to delete. The earliest "this and following" settles the later days */
const dueInFx = attach({
  source: $waiting,
  effect: (waiting, { recurringEventId, calendarId }: Placed): Deletion[] => {
    const isInSeries = ({ state, day, ...copy }: Deletion["copies"][number]) =>
      state === "waiting" && day?.series === recurringEventId && sameCalendar(copy.calendarId, calendarId);
    const from = ({ copies }: Deletion): number => Number(new Date(Object.values(copies.find(isInSeries)?.day?.from ?? {})[0] as string | number));
    const later = ({ scope }: Deletion): number => Number(scope !== "following");
    return waiting.flatMap(({ deletion, leaves }) => (!leaves && !deletion.over && deletion.copies.some(isInSeries) ? [deletion] : [])).sort((a, b) => later(a) - later(b) || from(a) - from(b));
  },
});
const sendDeletionsOf = async (series: Placed): Promise<void> => {
  for (const { id } of await dueInFx(series)) {
    barTaken(id);
    const outcome = await attemptFx(id);
    const stillWaits = await dueInFx(series);
    if (outcome && stillWaits.some((deletion) => deletion.id === id)) throw { ...outcome.why.error, message: outcome.why.account ? refusedText(outcome.why) : outcome.why.error.message } satisfies AppError;
  }
};
saveFx.use(async ({ draft, scope }) => {
  const event = ofDraft(draft);
  if (event) await unlessDeleted(event);
  if (event?.recurringEventId && scope === "following" && !sendsNothing(draft, scope)) await sendDeletionsOf(event);
  return saveEditedEvent(draft, scope);
});

// --- a sign-out ---

/** account: none when it is of all. titles: of what would be lost. ended: how those sent for this sign-out ended, as their
 *  lines go with the account before anyone reads them */
export type SignOutQuestion = { account: string | void; titles: string[]; ended: string[] };

const isOf = (account: string | void) => ({ calendarId }: Deletion["copies"][number]): boolean => !account || isSameAccount(splitRef(calendarId).account, account);
/** What would be lost with the account: it is deleted here and not in Google yet, and no organizer's address of another
 *  account is about to delete it for all */
const isLostWith = (account: string | void) => ({ copies, over }: Deletion): boolean =>
  !over && copies.some((copy) => copy.state !== "done" && isOf(account)(copy)) && !copies.some((copy) => copy.organizes && copy.state === "waiting" && !isOf(account)(copy));

/** what the person has taken back is theirs again, also while the disk does not take it */
const $notTakenBack = $waiting.map((list) => list.flatMap(({ deletion, leaves }) => (leaves ? [] : [deletion])));

// all that waits in the account is sent first, the one under the bar before the others: it may go at once
const askedToSignOut = sample({
  clock: signOutClicked,
  source: { pending: $pending, deletions: $notTakenBack },
  fn: ({ pending, deletions }, account) => {
    const barId = pending?.kind === "deleted" ? pending.id : undefined;
    const waiting = deletions.filter((deletion) => deletion.id === barId || (isWaiting(deletion) && isLostWith(account)(deletion))).map(({ id }) => id);
    return { account, barId, ids: waiting.sort((a, b) => Number(b === barId) - Number(a === barId)) };
  },
});
sample({ clock: askedToSignOut.filterMap(({ barId }) => barId), target: barTaken });
/** @returns ids of those that ended in another way than was asked */
const beforeSignOutFx = createEffect(async ({ ids }: { account: string | void; ids: string[] }): Promise<string[]> => {
  const ended: string[] = [];
  for (const id of ids) {
    // an error of the app itself does not keep the person signed in: the question names what still waits
    const outcome = await attemptFx(id).catch((e: unknown) => logError("a deletion is not sent before a sign-out", e));
    if (outcome?.left?.over) ended.push(id);
    if (outcome?.errors.some(isTransient)) break;
  }
  return ended;
});
sample({ clock: askedToSignOut, fn: ({ account, ids }) => ({ account, ids }), target: beforeSignOutFx });
const readyToSignOut = sample({
  clock: beforeSignOutFx.done,
  source: { deletions: $notTakenBack, ended: $ended },
  fn: ({ deletions, ended }, { params: { account }, result }): SignOutQuestion => ({
    account,
    titles: deletions.filter(isLostWith(account)).map(({ before }) => titleOf(before)),
    // days of one series may have ended with the same words
    ended: [...new Set(ended.filter(({ id, copies }) => result.includes(id) && copies.some(isOf(account))).map(overText))],
  }),
});
const isAsked = ({ titles, ended }: SignOutQuestion): boolean => titles.length + ended.length > 0;
sample({ clock: readyToSignOut.filter({ fn: (question) => !isAsked(question) }), fn: ({ account }) => account, target: signOutFx });

export const signOutConfirmed = createEvent();
export const signOutCancelled = createEvent();
/** The question before a sign-out that would lose something */
export const $signOutQuestion = createStore<SignOutQuestion | null>(null)
  // ready to sign out of one account, the question about another stays open
  .on(readyToSignOut, (open, next) => {
    if (isAsked(next)) return next;
    return open?.account === next.account ? null : open;
  });
const confirmed = sample({ clock: signOutConfirmed, source: $signOutQuestion }).filterMap((question) => question ?? undefined);
$signOutQuestion.reset([confirmed, signOutCancelled]);
sample({ clock: confirmed, fn: ({ account }) => account, target: signOutFx });

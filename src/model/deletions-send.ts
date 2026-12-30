// When the deletions of the list (src/model/deletions.ts) go to Google, and what the person hears of it. One that is under
// the bar with "Undo" waits for its end; the others go each time Google answers for the calendars of the accounts, one
// after another.
import { attach, createStore, merge, sample, scopeBind } from "effector";
import { overLimit } from "@/shared/api/bridge";
import { isFrom } from "@/shared/api/changes";
import { DEMO } from "@/shared/api/demo";
import { type Other, sendDeletion } from "@/shared/api/deletion-send";
import { saveEditedEvent, sendsNothing } from "@/shared/api/event-save";
import { sameCalendar, splitRef } from "@/shared/api/ref";
import type { AppError } from "@/shared/api/types";
import { changesOf } from "@/shared/api/write-queue";
import { placed } from "@/shared/api/written";
import { t } from "@/shared/i18n";
import { logError } from "@/shared/lib/log";
import { track } from "@/shared/telemetry";
import { $activeAccounts, $signOutHeld, sessionLost, signOutClicked, signOutResumed } from "./auth";
import { $calendarById, accountsAnswered } from "./calendars";
import { afterSending, type Deletion, deletionOf, type Placed, takes } from "./deletion";
import { $deletions, $waiting, deletionAnswered, deletionChosen, deletionTakenBack, erasedAgain, notWritten, ofDraft, unlessDeleted } from "./deletions";
import { deleteRequested, eventMoved, saveFx } from "./editor";
import { actionFailed, rereadRequested } from "./events";
import { $pending, $token, barTaken, committed, started, undone, type Pending } from "./undo-bar";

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
    const next: Pending = { kind: "deleted", token: token + 1, title: event.title, id: deletion.id, account: event.account };
    return { deletion, bar: { prev, next } };
  },
});
sample({ clock: toDelete.filterMap(({ deletion }) => deletion), target: deletionChosen });
sample({ clock: toDelete.filterMap(({ bar }) => bar), target: started });
sample({ clock: merge([toDelete.filterMap(({ refused }) => refused), notWritten]), target: actionFailed });
// Stryker disable next-line ConditionalExpression: a move has no id of a deletion
sample({ clock: undone.filterMap((p) => (p.kind === "deleted" ? p.id : undefined)), target: deletionTakenBack });

// a new move: the deletion before it goes right away
const movedOverDelete = sample({ clock: eventMoved, source: $pending, filter: (p) => p?.kind === "deleted" });
sample({ clock: movedOverDelete, target: committed });
$pending.reset(movedOverDelete);

// --- one attempt ---

// Stryker disable next-line ConditionalExpression: one that waits nowhere has nothing to send, this only spares a walk
const isWaiting = ({ copies }: Deletion): boolean => copies.some(({ state }) => state === "waiting");
/** the deletion as it is now, if it still may go */
const nowFx = attach({
  source: $waiting,
  effect: (list, id: string) => list.find(({ deletion, leaves }) => deletion.id === id && !leaves && isWaiting(deletion)),
});
/** account: named when the meeting is in several */
type Failure = { error: AppError; account?: string };
/** why: it waits, if it does */
type Outcome = { deletion: Deletion; left?: Deletion; isDeleted: boolean; other?: Other; refused?: Failure; errors: AppError[]; why: Failure };
const attemptFx = attach({
  source: { active: $activeAccounts, calendars: $calendarById },
  effect: async ({ active, calendars }, id: string): Promise<Outcome | undefined> => {
    const isStillWaiting = scopeBind(nowFx, { safe: true });
    const now = await nowFx(id);
    // Stryker disable next-line ConditionalExpression: an error here ends the attempt just the same
    if (!now) return undefined;
    const { deletion, isKept } = now;
    const errors: AppError[] = [];
    const sent = await sendDeletion({
      copies: deletion.copies.filter(({ state }) => state === "waiting"), scope: deletion.scope, until: deletion.before.until,
      isListed: (calendarId) => calendars.has(calendarId),
      isReached: (account) => account === DEMO || active.includes(account),
      isWanted: async () => (await isStillWaiting(id)) !== undefined,
      onFailure: (error) => errors.push(error),
    });
    const { left, other } = afterSending(deletion, sent);
    const [refusal] = sent.refused;
    // nothing failed: Google was not asked, for want of a sign-in
    const silent = splitRef((sent.waits.find(({ calendarId }) => !active.includes(splitRef(calendarId).account)) ?? deletion.copies[0]).calendarId).account;
    // Stryker disable next-line StringLiteral: the words are what the person sees
    const why: Failure = errors.length ? { error: errors[0] } : { error: { kind: "not_signed_in", message: t.errors.notSignedIn }, account: silent };
    return {
      deletion, left, other, errors, why,
      isDeleted: !other && (sent.ends !== undefined || sent.done.length > 0),
      ...(refusal ? { refused: { error: refusal.error, account: deletion.copies.length > 1 ? splitRef(refusal.address.calendarId).account : undefined } } : {}),
      // without the file it does not wait: what did not go is seen again
      ...(!isKept && left && !refusal ? { refused: why } : {}),
    };
  },
});
const answered = attemptFx.doneData.filterMap((outcome) => outcome);
sample({ clock: answered, fn: ({ deletion: { id }, left }) => ({ id, left }), target: deletionAnswered });

const changedInGoogle = (scope: Deletion["scope"]) => (scope === "following" ? t.errors.deleteDroppedBySplit : t.errors.occurrenceDeleteDroppedBySplit);
const whyNot = ({ before: { title }, scope }: Deletion, { why }: Other): string => {
  if (why === "series") return t.errors.deleteDroppedAsSeries(title);
  return (why === "single" ? t.errors.deleteDroppedAsSingle : changedInGoogle(scope))(title);
};
const refusedText = ({ error: { message }, account }: Failure): string =>
  account ? t.errors.deleteCopyFailed(account, message) : t.errors.deleteFailed(message);
sample({
  clock: answered.filterMap(({ deletion, other, refused }) => (other ? whyNot(deletion, other) : refused && refusedText(refused))),
  target: actionFailed,
});
sample({ clock: answered.filter({ fn: ({ errors }) => errors.some(({ kind }) => kind === "not_signed_in") }), fn: () => undefined, target: sessionLost });
answered.watch(({ errors }) => {
  for (const e of errors) if (e.kind === "other") logError("delete event failed", e);
});
/** counted once, when the first of its copies is gone */
answered.filter({ fn: ({ deletion, isDeleted }) => isDeleted && !deletion.copies.some(({ state }) => state === "done") }).watch(() => track("event_deleted", {}));
// Stryker disable next-line OptionalChaining: an error in a step counts nothing either
answered.filterMap(({ other }) => other?.why).filter({ fn: (why) => why !== "series" && why !== "single" }).watch(() => track("pending_delete", { outcome: "dropped_series_cut" }));

// --- one after another ---

const barEnded = committed.filterMap((p) => (p?.kind === "deleted" ? p.id : undefined));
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
const $isToRead = createStore(false).on(answered.filter({ fn: ({ isDeleted, other }) => isDeleted || other !== undefined }), () => true);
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
    const from = ({ copies: [{ day }] }: Deletion): number => Number(new Date(Object.values((day as NonNullable<typeof day>).from)[0] as string | number));
    const later = ({ scope }: Deletion): number => Number(scope !== "following");
    return waiting.flatMap(({ deletion, leaves }) => (!leaves && deletion.copies.some(isInSeries) ? [deletion] : [])).sort((a, b) => later(a) - later(b) || from(a) - from(b));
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

// One under the bar goes first: without the sign-in it would wait for the next one
$signOutHeld.on($pending, (_, p) => p?.kind === "deleted");
const signOutWithDelete = sample({
  clock: signOutClicked,
  source: $pending,
  // Stryker disable next-line OptionalChaining: an error in a step takes nobody out
  fn: (p, account) => (p?.kind === "deleted" ? { account, id: p.id } : undefined),
}).filterMap((held) => held);
$pending.reset(signOutWithDelete);
const beforeSignOutFx = attach({ effect: attemptFx, mapParams: ({ id }: { account: string | void; id: string }) => id });
sample({ clock: signOutWithDelete, target: beforeSignOutFx });
sample({ clock: beforeSignOutFx.finally, fn: ({ params: { account } }) => account, target: signOutResumed });

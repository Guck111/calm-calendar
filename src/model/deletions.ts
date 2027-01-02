// What was deleted here and may still go to Google: the list of the page and the same one on the disk (mine.db). The list
// alone tells what is hidden, what may go and what takes no change. When they go: src/model/deletions-send.ts
import { attach, createEffect, createEvent, createStore, sample } from "effector";
import { DEMO } from "@/shared/api/demo";
import { draftInstant } from "@/shared/api/google-events";
import type { KeptChange } from "@/shared/api/kept-changes";
import { isMineShut, readMine, writeMine } from "@/shared/api/mine";
import { splitRef } from "@/shared/api/ref";
import type { AppError, CalendarEvent, EventDraft } from "@/shared/api/types";
import { onQuit } from "@/shared/api/quit";
import { t } from "@/shared/i18n";
import { addDays } from "@/shared/lib/date";
import { logError } from "@/shared/lib/log";
import { readJson, removeJson } from "@/shared/lib/storage";
import { fetchStatusFx, signOutFx } from "./auth";
import { type Deletion, isDeletion, isSameAccount, type Placed, takes, withoutAccounts } from "./deletion";
import type { Ended } from "./deletion-text";
import { deletionsBefore } from "./saved-deletions";
import { minuteTicked } from "./view";

/** isKept: on the disk, or on its way there. leaves: it goes no more and only has to be erased; what the person has taken
 *  back is hidden until then, as the next start would delete it */
export type Waiting = { deletion: Deletion; isKept: boolean; leaves?: "taken back" | "over"; /** the disk has it as it was before */ isBehind?: boolean };

export const deletionChosen = createEvent<Deletion>();
export const deletionTakenBack = createEvent<string>();
/** Google was asked; left: what still waits or was refused, nothing when it is over */
export const deletionAnswered = createEvent<{ id: string; left?: Deletion }>();
/** why: for the person */
export const notWritten = createEvent<string>();
/** the person has read how it ended */
export const lineClosed = createEvent<string>();
/** what could not be erased is tried again */
export const erasedAgain = createEvent();

const LIST_BEFORE = "calm.pendingDeletes";
/** The list of an earlier version is erased once it is in mine.db; until then the next start takes it over */
const takenOver = async (): Promise<Deletion[]> => {
  const before = await deletionsBefore(readJson<unknown>(LIST_BEFORE, null));
  try {
    // Stryker disable next-line ArrayDeclaration: the text Stryker puts in is the id of no record
    if (before.length) await writeMine(before, []);
    removeJson(LIST_BEFORE);
    return before;
  } catch (e) {
    logError("the deletions of an earlier version stay where they are", e);
    return [];
  }
};
/** Before anything is on the screen: an event of the list is never seen, so it is never changed */
export const readMineFx = createEffect(async (): Promise<{ deletions: Deletion[]; changes: unknown[] }> => {
  const [changes, read] = parted(await readMine());
  const whole = read.filter(isDeletion);
  if (whole.length < read.length) logError("a waiting deletion is damaged and is not sent");
  const before = await takenOver();
  return { deletions: [...whole.filter(({ id }) => !before.some((one) => one.id === id)), ...before], changes };
});
/** the changes cut off by the end of the app (src/model/cut-off.ts), and the others */
const parted = (records: unknown[]): [unknown[], unknown[]] => {
  const isChange = (record: unknown) => (record as Partial<KeptChange> | null)?.kind === "change";
  return [records.filter(isChange), records.filter((record) => !isChange(record))];
};
readMineFx.failData.watch((e) => logError("mine.db is not read", e));

const keepFx = createEffect((deletion: Deletion) => writeMine([deletion], []));
const noteFx = createEffect((deletion: Deletion) => writeMine([deletion], []));
const eraseFx = createEffect((ids: string[]) => writeMine([], ids));
/** tried again by the app itself: the person has been told */
const noteAgainFx = createEffect((deletions: Deletion[]) => writeMine(deletions, []));
const eraseAgainFx = createEffect((ids: string[]) => writeMine([], ids));

const isOf = (id: string) => ({ deletion }: Waiting): boolean => deletion.id === id;
/** @param now what becomes of it; undefined: it leaves the list */
const changed = (list: Waiting[], id: string, now: (one: Waiting) => Waiting | undefined): Waiting[] =>
  list.flatMap((one) => (isOf(id)(one) ? (now(one) ?? []) : [one]));
/** a line nobody has closed goes by itself */
const LINE_DAYS = 7;
// Stryker disable next-line EqualityOperator: one millisecond of all
export const isOldLine = (at: number): boolean => at < addDays(new Date(), -LINE_DAYS).getTime();
const isOld = ({ deletion: { over }, leaves }: Waiting): boolean => !leaves && isOldLine(over?.at ?? Infinity);
const leaving = (leaves: "taken back" | "over") => (one: Waiting) => (one.isKept ? { ...one, leaves } : undefined);

/** which accounts are not here any more */
export const accountsLeft = createEvent<(account: string) => boolean>();
sample({ clock: signOutFx.done, fn: ({ params: out }) => (account: string) => !out || isSameAccount(account, out), target: accountsLeft });
/** One signed out of while the file could not be written is found at the next start. Later the list of accounts is not
 *  asked: an old answer may come after a new sign-in */
const $isAsked = createStore(false);
const firstAccounts = sample({ clock: fetchStatusFx.doneData, source: $isAsked, filter: (isAsked) => !isAsked, fn: (_, { accounts }) => accounts });
$isAsked.on(firstAccounts, () => true);
sample({
  clock: firstAccounts,
  fn: (accounts) => (account: string) => !accounts.some(({ email }) => isSameAccount(email, account)),
  target: accountsLeft,
});

const chosen = sample({
  clock: deletionChosen,
  // Without the file a deletion goes at once and is tried once. Examples never leave the memory
  fn: (deletion): Waiting => ({ deletion, isKept: !isMineShut() && splitRef(deletion.copies[0].calendarId).account !== DEMO }),
});
export const $waiting = createStore<Waiting[]>([])
  .on(readMineFx.doneData, (list, { deletions }) => [...deletions.map((deletion) => ({ deletion, isKept: true })), ...list])
  .on(chosen, (list, one) => [...list, one])
  .on(keepFx.fail, (list, { params: { id } }) => changed(list, id, (one) => (one.leaves ? undefined : { ...one, isKept: false })))
  .on(deletionTakenBack, (list, id) => changed(list, id, leaving("taken back")))
  .on(deletionAnswered, (list, { id, left }) =>
    changed(list, id, (one) => {
      const kept = left && withoutAccounts(left, (account) => !one.deletion.copies.some(({ calendarId }) => splitRef(calendarId).account === account));
      if (!kept) return leaving("over")(one);
      return one.isKept || kept.over ? { ...one, deletion: kept } : undefined;
    }))
  .on(noteFx.fail, (list, { params }) => list.map((one) => (one.deletion === params ? { ...one, isBehind: true } : one)))
  .on(noteAgainFx.done, (list, { params }) => list.map((one) => (params.includes(one.deletion) ? { ...one, isBehind: false } : one)))
  // what is told of an account goes with it
  .on(accountsLeft, (list, hasLeft) => list.map((one) => {
    const deletion = withoutAccounts(one.deletion, hasLeft);
    if (deletion === one.deletion) return one;
    return deletion ? { ...one, deletion, isBehind: true } : { ...one, leaves: "over" as const };
  }))
  .on(lineClosed, (list, id) => changed(list, id, leaving("over")))
  // each minute: a new list would have the whole calendar counted anew
  .on(erasedAgain, (list) => (list.some(isOld) ? list.map((one) => (isOld(one) ? { ...one, leaves: "over" as const } : one)) : list))
  .on([eraseFx.done, eraseAgainFx.done], (list, { params: ids }) => list.filter(({ deletion }) => !ids.includes(deletion.id)));

/** what is hidden */
export const $deletions = $waiting.map((list) => list.flatMap(({ deletion, leaves }) => (leaves === "over" ? [] : [deletion])));
/** how others ended, for the person to read */
export const $ended = $waiting.map((list) => list.flatMap(({ deletion, leaves }) => (!leaves && deletion.over ? [deletion as Ended] : [])));
export const withoutDeleted = (events: CalendarEvent[], deletions: Deletion[]): CalendarEvent[] =>
  events.filter((e) => !deletions.some((deletion) => takes(deletion, e)));

sample({ clock: chosen, filter: ({ isKept }) => isKept, fn: ({ deletion }) => deletion, target: keepFx });

const changedOnDisk = sample({
  clock: deletionAnswered,
  source: $waiting,
  fn: (list, { id }) => list.find((one) => isOf(id)(one) && one.isKept && !one.leaves)?.deletion,
}).filterMap((left) => left);
sample({ clock: changedOnDisk, target: noteFx });
const $behind = $waiting.map((list) => list.filter(({ isBehind, isKept, leaves }) => isBehind && isKept && !leaves).map(({ deletion }) => deletion));
sample({ clock: [erasedAgain, accountsLeft], source: $behind, filter: (list) => list.length > 0, target: noteAgainFx });
const $toErase = $waiting.map((list) => list.filter(({ leaves }) => leaves).map(({ deletion }) => deletion.id));
sample({ clock: [deletionTakenBack, deletionAnswered, lineClosed, accountsLeft], source: $toErase, filter: (ids) => ids.length > 0, target: eraseFx });
sample({ clock: erasedAgain, source: $toErase, filter: (ids) => ids.length > 0, target: eraseAgainFx });
// not only when Google answers: at the start, each minute and at Quit. What was taken back and is not written would go at
// the next start
sample({ clock: [readMineFx.done, minuteTicked], fn: () => undefined, target: erasedAgain });
onQuit(() => erasedAgain());
// how it ended may be lost with the app; what is only half done is asked of Google again, and that is no loss
const endNotWritten = noteFx.fail.filter({ fn: ({ params }) => params.over !== undefined });
sample({ clock: [keepFx.fail, eraseFx.fail, endNotWritten], fn: () => t.errors.notWritten, target: notWritten });
// not of what is tried again: a full disk would get a line each minute
for (const fx of [keepFx, noteFx, eraseFx]) fx.failData.watch((e) => logError("a deletion is not written", e));

/** The main window takes no change of what is deleted, wherever it was asked for: in a form opened before, in the widget,
 *  by "Undo" of an old move */
export const unlessDeleted = attach({
  source: $deletions,
  effect: (deletions, event: Placed): void => {
    // Stryker disable next-line StringLiteral: the person sees the words alone
    if (deletions.some((deletion) => takes(deletion, event))) throw { kind: "deleted", message: t.errors.deletedHere } satisfies AppError;
  },
});
/** the event of the form, where it was when the form opened */
export const ofDraft = (draft: EventDraft): Placed | undefined => draft.id ? {
  id: draft.id, calendarId: draft.originalCalendarId ?? draft.calendarId, recurringEventId: draft.recurringEventId, originalStart: draft.originalStart,
  start: draftInstant(draft, "start"), timeZone: draft.timeZone, allDay: draft.allDay,
} : undefined;

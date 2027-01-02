// What the person reads of the deletions: which of them have not reached Google and why, and which ended in another way
// than was asked. The words of the bar over the calendar and the rows of its list (src/ui/StateBar.tsx)
import { combine, createEffect, createEvent, createStore, sample, scopeBind } from "effector";
import type { AppError } from "@/shared/api/types";
import { splitRef } from "@/shared/api/ref";
import { locale, t } from "@/shared/i18n";
import { namesOf, titleOf } from "@/shared/lib/title";
import { $activeAccounts } from "./auth";
import { $offlineSince } from "./connection";
import { $cutOff, cutOffFound, linesSeen } from "./cut-off";
import type { Deletion } from "./deletion";
import { inWords, overText } from "./deletion-text";
import { $deletions, $ended, lineClosed, readMineFx } from "./deletions";
import { $sending, answered, barEnded } from "./deletions-send";
import { $lang, $uses12h } from "./locale";

/** with a network a deletion goes in a moment: nothing is told of it until then */
const TOLD_AFTER_MS = 10_000;

/** what is told later: it is no part of the step that started it */
const longWaited = createEvent<string[]>();
const toTellFx = createEffect((ids: string[]) => {
  // safe: the app itself runs outside of a scope
  const tell = scopeBind(longWaited, { safe: true });
  setTimeout(() => tell(ids), TOLD_AFTER_MS);
});
sample({ clock: barEnded, fn: (id) => [id], target: toTellFx });
sample({ clock: readMineFx.doneData, fn: ({ deletions }) => deletions.map(({ id }) => id), target: toTellFx });
// until then the calendar may still show what was saved, and an event that did arrive would be made again
sample({ clock: cutOffFound, fn: (changes) => changes.map(({ id }) => id), target: toTellFx });

/** ids of those that waited long or were tried once, with the last failure, if there was one */
const $told = createStore<Record<string, AppError | undefined>>({})
  .on(longWaited, (told, ids) => ({ ...Object.fromEntries(ids.map((id) => [id, undefined])), ...told }))
  .on(answered, (told, { deletion: { id }, errors }) => ({ ...told, [id]: errors[0] }));

type Copy = Deletion["copies"][number];
const accountOf = ({ calendarId }: Copy): string => splitRef(calendarId).account;
const isRefused = ({ copies }: Deletion): boolean => copies.some(({ state }) => state === "needs_you");
const accountsIn = (copies: Copy[], state: Copy["state"]): string => copies.filter((copy) => copy.state === state).map(accountOf).join(", ");

/** what the reason depends on beside the deletion */
type Now = { active: string[]; isOffline: boolean; failure?: AppError };
const reasonOf = ({ copies }: Deletion, { active, isOffline, failure }: Now): string => {
  if (copies.some(({ state }) => state === "needs_you")) return copies.length > 1 ? t.unsent.refusedIn(accountsIn(copies, "needs_you")) : t.unsent.refused;
  const silent = copies.filter(({ state }) => state === "waiting").map(accountOf).find((account) => !active.includes(account));
  if (silent) return t.unsent.waitsForSignIn(silent);
  if (isOffline || failure?.kind === "network") return t.unsent.waitsForNetwork;
  return failure?.message ?? t.unsent.waits;
};

const $toldCutOff = combine($cutOff, $told, (cutOff, told) => cutOff.filter(({ id }) => id in told));
/** a line nobody can have seen yet: the window may be in the tray for days */
export const $hasUnseen = $toldCutOff.map((cutOff) => cutOff.some(({ toldAt }) => toldAt === undefined));
/** a press of the pointer or a key in the window: one in the tray gets none */
export const windowUsed = createEvent();
sample({ clock: windowUsed, filter: $hasUnseen, target: linesSeen });

type UnsentRow = { id: string; title: string; when: string; text: string; isRefused: boolean; /** gone from one account, it cannot be put back whole */ canReturn: boolean; isSending: boolean };
type EndedRow = { id: string; text: string };

const $unsent = combine(
  { deletions: $deletions, told: $told, sending: $sending, active: $activeAccounts, offlineSince: $offlineSince, lang: $lang, uses12h: $uses12h },
  ({ deletions, told, sending, active, offlineSince }): UnsentRow[] =>
    deletions.filter(({ id, over, copies }) => !over && (id in told || copies.some(({ state }) => state !== "waiting"))).map((deletion) => {
      const { id, before, copies, scope } = deletion;
      const reason = reasonOf(deletion, { active, isOffline: offlineSince !== null, failure: told[id] });
      const done = accountsIn(copies, "done");
      return {
        id, title: titleOf(before), when: scope === "following" ? `${inWords(before.from)}. ${t.scope.following}` : inWords(before.from),
        text: done ? `${t.unsent.deletedIn(done)}. ${reason}` : reason,
        isRefused: isRefused(deletion), canReturn: !done, isSending: sending.includes(id),
      };
    }),
);
const $endedRows = combine({ ended: $ended, cutOff: $toldCutOff, lang: $lang, uses12h: $uses12h }, ({ ended, cutOff }): EndedRow[] => [
  ...cutOff.map(({ id, title, from }) => ({ id, text: t.unsent.mayBeLost(titleOf({ title }), inWords(from)) })),
  ...ended.map((one) => ({ id: one.id, text: overText(one) })),
]);

/** the row the bar tells in full */
const $alone = combine($unsent, $endedRows, (unsent, rows) => (!unsent.length && rows.length === 1 ? rows[0] : null));
const countOf = (n: number): string => new Intl.NumberFormat(locale).format(n);
/** One that ended says why at once; more of them, or beside what waits, are counted */
const $words = combine($unsent, $ended, $toldCutOff, $alone, (unsent, ended, cutOff, alone) => {
  const refused = unsent.filter((row) => row.isRefused).map(({ title }) => title);
  const moved = ended.filter(({ over }) => over.why === "rescheduled").length;
  const counted = [
    cutOff.length > 0 && t.unsent.changesMayBeLost(countOf(cutOff.length)),
    ended.length > moved && t.unsent.notDeleted(countOf(ended.length - moved)),
    moved > 0 && t.unsent.deletedThoughMoved(countOf(moved)),
  ].filter(Boolean);
  const words: { unsent?: string; refused?: string; ended?: string } = {
    unsent: unsent.length ? t.unsent.notSent(countOf(unsent.length)) : undefined,
    refused: refused.length ? t.unsent.refusedNamed(namesOf(refused)) : undefined,
    ended: alone?.text ?? (counted.join(". ") || undefined),
  };
  return words;
});

/** The cross of the bar. It closes a cut-off change the bar tells in full, as the cross of its row does, and hides the bar
 *  with anything else: those rows stay in the list */
export const barHidden = createEvent();
sample({
  clock: barHidden,
  source: combine($toldCutOff, $alone, (cutOff, alone) => cutOff.filter(({ id }) => id === alone?.id).map(({ id }) => id)),
  filter: (ids) => ids.length > 0,
  fn: ([id]) => id,
  target: lineClosed,
});
/** the rows that went wrong or are stuck; one that went through is no failure */
const $troubles = combine($unsent, $ended, $toldCutOff, (unsent, ended, cutOff) =>
  [...unsent.map(({ id, isRefused }) => ({ id, isFailed: isRefused })), ...[...cutOff, ...ended.filter(({ over }) => over.why !== "rescheduled")].map(({ id }) => ({ id, isFailed: true }))]);
const $hasRows = combine($unsent, $endedRows, (unsent, ended) => unsent.length + ended.length > 0);
/** What the bar was hidden with, by id, and whether it had failed, until the app quits; null: it is not hidden. It is back when
 *  one more deletion fails or gets stuck */
const $hiddenWith = createStore<Record<string, boolean> | null>(null);
sample({ clock: barHidden, source: $troubles, fn: (troubles) => Object.fromEntries(troubles.map(({ id, isFailed }) => [id, isFailed])), target: $hiddenWith });
const $isTold = combine($hasRows, $troubles, $hiddenWith, (hasRows, troubles, hiddenWith) =>
  (hiddenWith ? troubles.some(({ id, isFailed }) => hiddenWith[id] !== isFailed) : hasRows));
// the bar is back with all of them: the list does not close over one it was hidden with
sample({ clock: $isTold.updates.filter({ fn: (isTold) => isTold }), fn: () => null, target: $hiddenWith });

// with no row left there is nothing hidden any more
sample({ clock: $hasRows.updates, fn: () => null, target: $hiddenWith });

/** words: none while there is nothing new to tell */
export const $unsentList = combine({ unsent: $unsent, ended: $endedRows, words: $words, isTold: $isTold, hasCutOff: $toldCutOff.map((list) => list.length > 0) }, ({ isTold, words, ...rows }) => ({ ...rows, words: isTold ? words : {} }));

// What the person reads of the deletions: which of them have not reached Google and why, and which ended in another way
// than was asked. The words of the bar over the calendar and the rows of its list (src/ui/StateBar.tsx)
import { combine, createEffect, createEvent, createStore, sample, scopeBind } from "effector";
import type { AppError } from "@/shared/api/types";
import { DEMO } from "@/shared/api/demo";
import { splitRef } from "@/shared/api/ref";
import { locale, t } from "@/shared/i18n";
import { namesOf, titleOf } from "@/shared/lib/title";
import { $activeAccounts } from "./auth";
import { $offlineSince } from "./connection";
import type { Deletion } from "./deletion";
import { inWords, overText } from "./deletion-text";
import { $deletions, $ended, lineClosed, readDeletionsFx } from "./deletions";
import { $sending, answered, barEnded } from "./deletions-send";
import { $lang, $uses12h } from "./locale";

/** with a network a deletion goes in a moment: nothing is told of it until then */
const TOLD_AFTER_MS = 10_000;

/** what is told later: it is no part of the step that started it */
const longWaited = createEvent<string[]>();
const toTellFx = createEffect((ids: string[]) => {
  const tell = scopeBind(longWaited, { safe: true });
  setTimeout(() => tell(ids), TOLD_AFTER_MS);
});
sample({ clock: barEnded, fn: (id) => [id], target: toTellFx });
sample({ clock: readDeletionsFx.doneData, fn: (read) => read.map(({ id }) => id), target: toTellFx });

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
  const silent = copies.filter(({ state }) => state === "waiting").map(accountOf).find((account) => account !== DEMO && !active.includes(account));
  if (silent) return t.unsent.waitsForSignIn(silent);
  if (isOffline || failure?.kind === "network") return t.unsent.waitsForNetwork;
  return failure?.message ?? t.unsent.waits;
};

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
const $endedRows = combine($ended, $lang, $uses12h, (ended): EndedRow[] => ended.map((one) => ({ id: one.id, text: overText(one) })));

const countOf = (n: number): string => new Intl.NumberFormat(locale).format(n);
/** One that ended says why at once; more of them, or beside what waits, are counted */
const $words = combine($unsent, $ended, $endedRows, (unsent, ended, rows) => {
  const refused = unsent.filter((row) => row.isRefused).map(({ title }) => title);
  const moved = ended.filter(({ over }) => over.why === "rescheduled").length;
  const counted = [
    ended.length > moved && t.unsent.notDeleted(countOf(ended.length - moved)),
    moved > 0 && t.unsent.deletedThoughMoved(countOf(moved)),
  ].filter(Boolean);
  const words: { unsent?: string; refused?: string; ended?: string } = {
    unsent: unsent.length ? t.unsent.notSent(countOf(unsent.length)) : undefined,
    refused: refused.length ? t.unsent.refusedNamed(namesOf(refused)) : undefined,
    ended: !unsent.length && rows.length === 1 ? rows[0].text : counted.join(". ") || undefined,
  };
  return words;
});

/** The cross of the bar: what it says now is read. Nothing is deleted or taken back by it, and what waits goes on waiting */
export const barPutAway = createEvent();
/** What waits, as it was then, by id; until the app quits. It is told of again once Google refuses it */
const $putAway = createStore<Record<string, { isRefused: boolean }>>({});
sample({ clock: barPutAway, source: $unsent, fn: (rows) => Object.fromEntries(rows.map(({ id, isRefused }) => [id, { isRefused }])), target: $putAway });
sample({ clock: barPutAway, source: $ended, fn: (ended) => ended.map(({ id }) => id), target: lineClosed });
const $isTold = combine($unsent, $ended, $putAway, (unsent, ended, putAway) =>
  ended.length > 0 || unsent.some(({ id, isRefused }) => putAway[id]?.isRefused !== isRefused));

// the bar is back and counts all of them: the list does not close over one that was put away before
sample({ clock: $isTold.updates.filter({ fn: (isTold) => isTold }), fn: () => ({}), target: $putAway });

/** words: none while there is nothing new to tell */
export const $unsentList = combine({ unsent: $unsent, ended: $endedRows, words: $words, isTold: $isTold }, ({ isTold, words, ...rows }) => ({ ...rows, words: isTold ? words : {} }));

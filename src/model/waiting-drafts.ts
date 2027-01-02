// Drafts sent by Ctrl+Enter in the widget or quick add. One that comes while a form is open waits, and the form says so:
// any open form, as not all that is typed in it is in its draft, like half an address in the guests field. Once no form is
// open they open one by one, in the order they came. They wait for the "Undo" bar too: a form that opens by itself would
// lie over it.
import { combine, createEvent, createStore, sample } from "effector";
import { splitRef } from "@/shared/api/ref";
import type { EventDraft } from "@/shared/api/types";
import { $accounts } from "./auth";
// before this module: a deletion shows its bar first, and only then is it seen here that its form is closed
import "./deletions-send";
import { $draft, $mode, draftOpened } from "./editor";
import { accountGone, isGone } from "./tasks";
import { $pending } from "./undo-bar";

export const draftSent = createEvent<EventDraft>();

export const $waitingDrafts = createStore<EventDraft[]>([])
  .on(draftSent, (waiting, draft) => [...waiting, draft])
  .on(draftOpened, (waiting, opened) => waiting.filter((draft) => draft !== opened))
  .on(accountGone, (waiting, gone) => waiting.filter(({ calendarId }) => !isGone(splitRef(calendarId), gone)))
  // signed out in another window; an expired sign-in is still among the accounts
  .on($accounts, (waiting, accounts) => waiting.filter(({ calendarId }) => accounts.some(({ email }) => email === splitRef(calendarId).account)));

/** a draft sent now is asked for now, whatever can be undone */
// Stryker disable next-line BooleanLiteral: whatever waits was sent, which sets it anew
const $undoFirst = createStore(false)
  .on($pending, (_, pending) => pending !== null)
  .on(draftSent, () => false);

const $formOpen = combine($draft, $mode, (draft, mode) => draft !== null && mode === "edit");
const $next = combine($waitingDrafts, $formOpen, $undoFirst, ([first = null], formOpen, undoFirst) => (formOpen || undoFirst ? null : first));
sample({ clock: $next, filter: Boolean, target: draftOpened });

const $keptBack = combine($waitingDrafts, $formOpen, $undoFirst, ([first = null], formOpen, undoFirst) => (undoFirst && !formOpen ? first : null));
/** The draft "Undo" kept back: its form opens by itself, maybe while something is typed elsewhere, so it does not take the
 *  focus */
export const $unasked = createStore<EventDraft | null>(null).on($keptBack, (last, draft) => draft ?? last).on(draftSent, () => null);

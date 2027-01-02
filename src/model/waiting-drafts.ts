// Drafts sent by Ctrl+Enter in the widget or quick add. One that comes while a form is open waits, and the form says so:
// any open form, as not all that is typed in it is in its draft, like half an address in the guests field. Once no form is
// open they open one by one, in the order they came.
import { combine, createEvent, createStore, sample } from "effector";
import { splitRef } from "@/shared/api/ref";
import type { EventDraft } from "@/shared/api/types";
import { $accounts } from "./auth";
import { $draft, $mode, draftOpened } from "./editor";
import { accountGone, isGone } from "./tasks";

export const draftSent = createEvent<EventDraft>();

export const $waitingDrafts = createStore<EventDraft[]>([])
  .on(draftSent, (waiting, draft) => [...waiting, draft])
  .on(draftOpened, (waiting, opened) => waiting.filter((draft) => draft !== opened))
  .on(accountGone, (waiting, gone) => waiting.filter(({ calendarId }) => !isGone(splitRef(calendarId), gone)))
  // signed out in another window; an expired sign-in is still among the accounts
  .on($accounts, (waiting, accounts) => waiting.filter(({ calendarId }) => accounts.some(({ email }) => email === splitRef(calendarId).account)));

const $formOpen = combine($draft, $mode, (draft, mode) => draft !== null && mode === "edit");
const $next = combine($waitingDrafts, $formOpen, ([first = null], formOpen) => (formOpen ? null : first));
sample({ clock: $next, filter: Boolean, target: draftOpened });

// Drafts sent by Ctrl+Enter in the widget or quick add. One that comes while a form is open waits, and the form says so:
// any open form, as not all that is typed in it is in its draft, like half an address in the guests field. Once no form is
// open they open one by one, in the order they came.
import { combine, createEvent, createStore, sample } from "effector";
import { splitRef } from "@/shared/api/ref";
import type { EventDraft } from "@/shared/api/types";
import { $accounts } from "./auth";
import { $draft, $mode, draftOpened } from "./editor";

export const draftSent = createEvent<EventDraft>();

export const $waitingDrafts = createStore<EventDraft[]>([])
  .on(draftSent, (waiting, draft) => [...waiting, draft])
  .on(draftOpened, (waiting, opened) => waiting.filter((draft) => draft !== opened))
  // signed out, in any window; an expired sign-in is still among the accounts
  .on($accounts, (waiting, accounts) => waiting.filter(({ calendarId }) => accounts.some(({ email }) => email === splitRef(calendarId).account)));

const $formOpen = combine($draft, $mode, (draft, mode) => draft !== null && mode === "edit");
const $next = combine($waitingDrafts, $formOpen, ([first], formOpen) => (formOpen ? undefined : first) ?? null);
sample({ clock: $next, filter: Boolean, target: draftOpened });

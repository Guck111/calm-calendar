// Drafts sent by Ctrl+Enter in the widget or quick add. One that comes while a form is open waits, and the form says so:
// any open form, as not all that is typed in it is in its draft, like half an address in the guests field. Once no form is
// open they open one by one, in the order they came, and not under another window that is open over the calendar.
import { combine, createEvent, createStore, sample } from "effector";
import { splitRef } from "@/shared/api/ref";
import type { EventDraft } from "@/shared/api/types";
import { $accounts } from "./auth";
import { $draft, $mode, draftOpened } from "./editor";
import { accountGone, isGone } from "./tasks";

export const draftSent = createEvent<EventDraft>();
/** whether a window other than the card and the form is open over the calendar: the menu of commands, "Free time" */
export const coveredByWindow = createEvent<boolean>();

const $formOpen = combine($draft, $mode, (draft, mode) => draft !== null && mode === "edit");

const arrived = createEvent<{ draft: EventDraft; isFormOpen: boolean; waits: boolean }>();
const comesToWait = arrived.filter({ fn: ({ waits }) => waits });
export const $waitingDrafts = createStore<EventDraft[]>([])
  .on(comesToWait, (waiting, { draft }) => [...waiting, draft])
  .on(draftOpened, (waiting, opened) => waiting.filter((draft) => draft !== opened))
  .on(accountGone, (waiting, gone) => waiting.filter(({ calendarId }) => !isGone(splitRef(calendarId), gone)))
  // signed out in another window; an expired sign-in is still among the accounts
  .on($accounts, (waiting, accounts) => waiting.filter(({ calendarId }) => accounts.some(({ email }) => email === splitRef(calendarId).account)));

sample({
  clock: draftSent,
  source: { isFormOpen: $formOpen, waiting: $waitingDrafts },
  fn: ({ isFormOpen, waiting }, draft) => ({ draft, isFormOpen, waits: isFormOpen || waiting.length > 0 }),
  target: arrived,
});
sample({ clock: arrived.filterMap(({ draft, waits }) => (waits ? undefined : draft)), target: draftOpened });

const $isHeldBack = createStore(false)
  .on(coveredByWindow, (_, isCovered) => isCovered)
  // the person asks for the form now, whatever is open
  .on(comesToWait, (isHeldBack, { isFormOpen }) => isHeldBack && isFormOpen);
const $next = combine($waitingDrafts, $formOpen, $isHeldBack, ([first = null], isFormOpen, isHeldBack) => (isFormOpen || isHeldBack ? null : first));
const opensByItself = $next.updates.filterMap((draft) => draft ?? undefined);
sample({ clock: opensByItself, target: draftOpened });

/** The draft of a form that opened by itself, while nothing is changed in it: a changed one is another object */
const $unchanged = createStore<EventDraft | null>(null)
  .on(opensByItself, (_, draft) => draft)
  .on($draft, (unchanged, draft) => (draft === unchanged ? unchanged : null));
/** a key or a click may be for what was there before the form: only its × closes it */
export const $isUntouched = $unchanged.map((draft) => draft !== null);

// The title of the event the form has just saved: the form closes, and a screen reader has nothing else to tell that it worked.
import { createStore, sample } from "effector";
import { splitRef } from "@/shared/api/ref";
import { $accounts, signOutClicked, signOutFx } from "./auth";
import { saveFx } from "./editor";

// the accounts are read again after a sign-out: what was saved until then goes with them
export const $savedTitle = createStore<string | null>(null).reset([saveFx, signOutClicked, signOutFx.done, $accounts]);

sample({
  clock: saveFx.done,
  source: $accounts,
  // the answer may come after the sign-out
  filter: (accounts, { params }) => accounts.some(({ email }) => email === splitRef(params.draft.calendarId).account),
  fn: (_, { params }) => params.draft.title,
  target: $savedTitle,
});

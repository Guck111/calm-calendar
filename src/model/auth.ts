import { combine, createEffect, createEvent, createStore, sample } from "effector";
import { isDemo } from "@/shared/api/demo";
import * as bridge from "@/shared/api/bridge";
import { broadcast } from "@/shared/api/bus";
import type { Account, AppError, AuthStatus, Feature } from "@/shared/api/types";
import { languageChanged } from "./locale";

export const appStarted = createEvent();
/** some Google request reported that the sign-in is no longer valid */
export const sessionLost = createEvent();
/** Google sign-in: first account, another one, or again into an account whose sign-in expired */
export const signInClicked = createEvent();
/** "Give access": the same sign-in for an account that lacks an optional permission, from the place of that feature */
export const accessRequested = createEvent<{ account: string; feature: Feature }>();
/** sign out of one account; without email — of all */
export const signOutClicked = createEvent<string | void>();
export const clientSubmitted = createEvent<{ clientId: string; clientSecret: string }>();
export const clientEditRequested = createEvent();
export const clientEditCancelled = createEvent();

export const fetchStatusFx = createEffect(bridge.getAuthStatus);
export const signInFx = createEffect<string | void, string, AppError>((hint) => bridge.signIn(hint || undefined));
/** sign-in tab got lost or closed: open the same Google page again */
export const signInReopenClicked = createEvent();
/** changed mind about signing in: Rust stops waiting for the browser, signInFx rejects with kind "cancelled" */
export const signInCancelClicked = createEvent();
export const reopenSignInFx = createEffect<void, void, AppError>(() => bridge.reopenSignIn());
/** null: the sign-in already ended, there is nothing to copy */
export const copySignInLinkFx = createEffect<void, boolean | null, AppError>(() => bridge.copySignInLink());
export const cancelSignInFx = createEffect<void, void, AppError>(() => bridge.cancelSignIn());
export const signOutFx = createEffect<string | void, void, AppError>((account) => bridge.signOut(account || undefined));
export const saveClientFx = createEffect<{ clientId: string; clientSecret: string }, void, AppError>(
  ({ clientId, clientSecret }) => bridge.saveClientConfig(clientId, clientSecret),
);

export const $status = createStore<AuthStatus | null>(null).on(fetchStatusFx.doneData, (_, s) => s);

/** Sign-in status couldn't be read: before the first answer the window would stay on the blank splash.
 *  Message of the last failure; null — read fine or reading again */
export const $statusError = createStore<string | null>(null)
  .on(fetchStatusFx.failData, (_, e) => bridge.toAppError(e).message)
  .reset([fetchStatusFx, fetchStatusFx.done]);
/** the last read of the accounts failed: what the window knows may be out of date */
export const $statusUnread = createStore(false)
  .on(fetchStatusFx.fail, () => true)
  .reset(fetchStatusFx.done);
sample({ clock: languageChanged, source: $statusError, filter: Boolean, fn: () => undefined, target: fetchStatusFx });
/** "Retry" on the splash */
export const statusRetryClicked = createEvent();

/** all added accounts, including those whose sign-in expired */
export const $accounts = $status.map((s): Account[] => (s?.clientSource === "none" && !isDemo(s) ? [] : (s?.accounts ?? [])));

export const hasFeature = (accounts: Account[], email: string, feature: Feature): boolean =>
  accounts.some((a) => a.email.toLowerCase() === email.toLowerCase() && a.signedIn && a.features.includes(feature));

/** accounts with valid sign-in as one text: a re-read with the same sign-ins changes nothing */
const $activeAccountsKey = $accounts.map((list) =>
  list
    .filter((a) => a.signedIn)
    .map((a) => a.email)
    .join("\n"),
);
/** accounts with valid sign-in — calendars are read from them */
export const $activeAccounts = $activeAccountsKey.map((key) => (key ? key.split("\n") : []));

// without an OAuth client the token can't be refreshed, so sign-in without a client is not considered valid
export const $demo = $status.map(isDemo);
export const $signedIn = combine($activeAccounts, $demo, (list, demo) => !demo && list.length > 0);

export const $editingClient = createStore(false)
  .on(clientEditRequested, () => true)
  .on([clientEditCancelled, saveClientFx.done], () => false);

export const $needsClient = sample({
  source: { status: $status, editing: $editingClient },
  fn: ({ status, editing }) => editing || status?.clientSource === "none",
});

/** "Close" on the "no calendar access" screen: the button it replaced comes back */
export const calendarAccessClosed = createEvent();

export const $authError = createStore<string | null>(null)
  // cancelling sign-in is the person's decision, not an error
  .on(signInFx.failData, (prev, e) => (e.kind === "cancelled" ? prev : e.message))
  .on(saveClientFx.failData, (_, e) => e.message)
  .reset([signInFx, saveClientFx, clientEditRequested, clientEditCancelled, calendarAccessClosed, languageChanged]);
/** the account of the sign-in whose error is shown; null when it named none or the error is the client's */
const $authErrorAccount = createStore<string | null>(null)
  .on(signInFx.fail, (_, { params }) => params || null)
  .reset(saveClientFx);

/** a sign-out of this account, of all accounts, or of any when there is no account */
const signedOutOf = (account: string | null | undefined, signedOut: string | void) =>
  !signedOut || !account || account.toLowerCase() === signedOut.toLowerCase();
/** after a sign-out of its account the screen starts over: an error of the account gone is no longer the matter */
sample({
  clock: signOutFx.done,
  source: $authErrorAccount,
  filter: (account, { params }) => signedOutOf(account, params),
  fn: () => null,
  target: $authError,
});

const notSigningIn = signInFx.pending.map((pending) => !pending);
const signInStarted = sample({ clock: signInClicked, filter: notSigningIn });
const accessSignInStarted = sample({ clock: accessRequested, filter: notSigningIn });
/** the feature whose "Give access" started the sign-in; null for an ordinary sign-in */
const $accessAskedFor = createStore<Feature | null>(null)
  .on(accessSignInStarted, (_, { feature }) => feature)
  .reset(signInStarted);
/** Google sign-in came back without the calendar permissions ticked: the account and the feature it was for
 *  ("Give access"), nulls for a sign-in where Google asked which account */
export const $calendarAccessMissing = createStore<{ account: string | null; feature: Feature | null } | null>(null).reset([
  signInFx,
  calendarAccessClosed,
]);
/** the screen took the focus once: shown again (another tab of the side panel, the editor opened again) it leaves the focus be */
export const calendarAccessFocused = createEvent();
export const $calendarAccessFocused = createStore(false).on(calendarAccessFocused, () => true).reset(signInFx);

export type AccessBlock = { account: string; feature: Feature };
/** "Give access" blocks on screen: the screen goes into the block whose request it answers while that block is on screen */
export const giveAccessShown = createEvent<AccessBlock>();
export const giveAccessHidden = createEvent<AccessBlock>();
export const blockKey = ({ account, feature }: { account: string | null; feature: Feature | null }) => JSON.stringify([account, feature]);
// Stryker disable next-line ArrayDeclaration: a key is a JSON pair, so no block ever matches the text Stryker puts in
const $giveAccessOnScreen = createStore<string[]>([])
  .on(giveAccessShown, (keys, block) => [...keys, blockKey(block)])
  .on(giveAccessHidden, (keys, block) => {
    const at = keys.indexOf(blockKey(block));
    return keys.filter((_, i) => i !== at);
  });
/** the screen after an ordinary sign-in, or after "Give access" whose block is gone (the editor closed) */
export const $calendarAccessUnderAddAccount = combine(
  $calendarAccessMissing,
  $giveAccessOnScreen,
  (missing, onScreen) => missing !== null && !onScreen.includes(blockKey(missing)),
);
/** signed out of the account the screen is about, of all accounts, or of any when the screen named none */
sample({
  clock: signOutFx.done,
  source: $calendarAccessMissing,
  filter: (missing, { params }) => signedOutOf(missing?.account, params),
  fn: () => null,
  target: $calendarAccessMissing,
});
sample({
  clock: signInFx.fail,
  source: $accessAskedFor,
  fn: (feature, { params, error }) => (error.kind === "missing_scope" ? { account: params || null, feature } : null),
  target: $calendarAccessMissing,
});
/** the same sign-in again: to the same account, if it was for one */
export const calendarAccessRetryClicked = createEvent();
sample({
  clock: calendarAccessRetryClicked,
  source: $calendarAccessMissing,
  filter: Boolean,
  fn: (missing) => missing.account ?? undefined,
  target: signInFx,
});
/** the "Give access" block that asked for the waiting sign-in, also when it is tried again; null for "Add account" and the sign-in screen */
const $signInAskedIn = createStore<string | null>(null)
  .on(accessSignInStarted, (_, block) => blockKey(block))
  .reset(signInStarted);
/** where the way out of the waiting sign-in takes the focus: the block that asked, or under "Add account" when it is gone */
export const $signInActionsFocused = combine(
  $signInAskedIn,
  $giveAccessOnScreen,
  (asked, onScreen) => onScreen.find((key) => key === asked) ?? null,
);

export const $signingIn = signInFx.pending;

/** sign-in into an account that already counted as signed in: the set of accounts stays the same, the sign-in is new */
export const signedInAgain = sample({
  clock: signInFx.doneData,
  source: $activeAccounts,
  filter: (active, email) => active.some((a) => a.toLowerCase() === email.toLowerCase()),
});

sample({ clock: [appStarted, sessionLost, statusRetryClicked], target: fetchStatusFx });
sample({ clock: signInStarted, target: signInFx });
sample({ clock: accessSignInStarted, fn: ({ account }) => account, target: signInFx });
sample({ clock: signInReopenClicked, target: reopenSignInFx });
sample({ clock: signInCancelClicked, target: cancelSignInFx });
/** sign-out is held: something deleted here has not reached Google yet, and would be lost with the account
 *  (model/deletions-send.ts) */
export const $signOutHeld = createStore(false);
/** nothing is lost, or the person has agreed to it: the held sign-out continues */
export const signOutResumed = createEvent<string | void>();
sample({ clock: signOutClicked, filter: $signOutHeld.map((held) => !held), target: signOutFx });
sample({ clock: signOutResumed, target: signOutFx });
sample({ clock: clientSubmitted, target: saveClientFx });
sample({
  clock: [signInFx.finally, signOutFx.finally, saveClientFx.done],
  target: fetchStatusFx,
});

// the widget, the tray agenda and quick add live in separate windows and learn about sign-in and sign-out from here
signInFx.done.watch(() => broadcast("auth-changed"));
saveClientFx.done.watch(() => broadcast("auth-changed"));
signOutFx.finally.watch(() => broadcast("auth-changed"));

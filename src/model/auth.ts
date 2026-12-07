import { createEffect, createEvent, createStore, sample } from "effector";
import * as bridge from "../shared/api/bridge";
import { broadcast } from "../shared/api/bus";
import { copyText } from "../shared/lib/clipboard";
import type { Account, AppError, AuthStatus, Feature } from "../shared/api/types";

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
export const copySignInLinkFx = createEffect<void, boolean, AppError>(async () => {
  const url = await bridge.signInUrl();
  return url !== null && copyText(url);
});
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
/** "Retry" on the splash */
export const statusRetryClicked = createEvent();

/** all added accounts, including those whose sign-in expired */
export const $accounts = $status.map((s): Account[] => (s?.clientSource === "none" ? [] : (s?.accounts ?? [])));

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
export const $signedIn = $activeAccounts.map((list) => list.length > 0);

export const $editingClient = createStore(false)
  .on(clientEditRequested, () => true)
  .on([clientEditCancelled, saveClientFx.done], () => false);

export const $needsClient = sample({
  source: { status: $status, editing: $editingClient },
  fn: ({ status, editing }) => editing || status?.clientSource === "none",
});

export const $authError = createStore<string | null>(null)
  // cancelling sign-in is the person's decision, not an error
  .on(signInFx.failData, (prev, e) => (e.kind === "cancelled" ? prev : e.message))
  .on(saveClientFx.failData, (_, e) => e.message)
  .reset([signInFx, saveClientFx, clientEditRequested, clientEditCancelled]);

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
  signOutFx.done,
]);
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
/** sign-out is held: a pending deletion must reach Google first (model/undo.ts), otherwise it
 *  would be lost together with the account's sign-in */
export const $signOutHeld = createStore(false);
/** deletion went through — the held sign-out continues */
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
signOutFx.finally.watch(() => broadcast("auth-changed"));

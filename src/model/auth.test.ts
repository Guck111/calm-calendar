import { allSettled, fork } from "effector";
import { describe, expect, it, vi } from "vitest";
import type { Account, AuthStatus } from "../shared/api/types";
import {
  $accounts,
  $activeAccounts,
  $authError,
  $calendarAccessFocused,
  $calendarAccessMissing,
  $calendarAccessUnderAddAccount,
  $needsClient,
  $signedIn,
  $status,
  $statusError,
  accessRequested,
  calendarAccessClosed,
  calendarAccessFocused,
  calendarAccessRetryClicked,
  cancelSignInFx,
  fetchStatusFx,
  giveAccessHidden,
  giveAccessShown,
  hasFeature,
  reopenSignInFx,
  signInCancelClicked,
  signInClicked,
  sessionLost,
  signInFx,
  signInReopenClicked,
  saveClientFx,
  signOutClicked,
  signOutFx,
  statusRetryClicked,
} from "./auth";

const run = async (clientSource: AuthStatus["clientSource"], accounts: Account[]) => {
  const scope = fork({ handlers: [[fetchStatusFx, () => ({ clientSource, accounts })]] });
  await allSettled(fetchStatusFx, { scope });
  return {
    signedIn: scope.getState($signedIn),
    needsClient: scope.getState($needsClient),
    active: scope.getState($activeAccounts),
  };
};

const me: Account = { email: "me@gmail.com", signedIn: true, features: [] };
const work: Account = { email: "work@company.com", signedIn: true, features: ["tasks"] };

describe("optional Google permissions", () => {
  it("a feature is on only for the account that gave its permission", () => {
    expect(hasFeature([me, work], "work@company.com", "tasks")).toBe(true);
    expect(hasFeature([me, work], "WORK@company.com", "tasks")).toBe(true);
    expect(hasFeature([me, work], "work@company.com", "drive")).toBe(false);
    expect(hasFeature([me, work], "me@gmail.com", "tasks")).toBe(false);
    expect(hasFeature([me, work], "other@gmail.com", "tasks")).toBe(false);
  });

  it("'Give access' signs in to the same account again, and the new permissions are read after it", async () => {
    const hints: unknown[] = [];
    let accounts = [me];
    const scope = fork({
      handlers: [
        [signInFx, (hint: unknown) => (hints.push(hint), accounts = [{ ...me, features: ["tasks"] }], "me@gmail.com")],
        [fetchStatusFx, () => ({ clientSource: "build", accounts })],
      ],
    });
    await allSettled(fetchStatusFx, { scope });
    await allSettled(accessRequested, { scope, params: { account: "me@gmail.com", feature: "tasks" } });
    expect(hints).toEqual(["me@gmail.com"]);
    expect(scope.getState($status)?.accounts[0].features).toEqual(["tasks"]);
  });

  it("an ordinary sign-in lets Google ask which account", async () => {
    const hints: unknown[] = [];
    const scope = fork({ handlers: [[signInFx, (hint: unknown) => (hints.push(hint), "me@gmail.com")], [fetchStatusFx, () => null]] });
    await allSettled(signInClicked, { scope });
    expect(hints).toEqual([undefined]);
  });
});

describe("sign-in state", () => {
  it("token exists but client file is missing — ask for the client instead of showing the calendar with an error", async () => {
    expect(await run("none", [me])).toMatchObject({ signedIn: false, needsClient: true });
  });

  it("client and token in place — sign-in is valid", async () => {
    expect(await run("file", [me])).toMatchObject({ signedIn: true, needsClient: false });
  });

  it("account with expired sign-in is not read, the others work", async () => {
    expect(await run("build", [{ ...me, signedIn: false }, work])).toMatchObject({
      signedIn: true,
      active: ["work@company.com"],
    });
  });

  it("cancelled sign-in is not an error, but a real sign-in error is shown", async () => {
    const cancelled = fork({ handlers: [[signInFx, () => Promise.reject({ kind: "cancelled", message: "" })]] });
    await allSettled(signInFx, { scope: cancelled, params: undefined });
    expect(cancelled.getState($authError)).toBeNull();

    const failed = fork({ handlers: [[signInFx, () => Promise.reject({ kind: "timeout", message: "Время вышло" })]] });
    await allSettled(signInFx, { scope: failed, params: undefined });
    expect(failed.getState($authError)).toBe("Время вышло");
  });

  it("'Cancel' and 'Open again' during sign-in go to Rust", async () => {
    const calls: string[] = [];
    const scope = fork({
      handlers: [
        [cancelSignInFx, () => void calls.push("cancel")],
        [reopenSignInFx, () => void calls.push("reopen")],
      ],
    });
    await allSettled(signInReopenClicked, { scope });
    await allSettled(signInCancelClicked, { scope });
    expect(calls).toEqual(["reopen", "cancel"]);
  });

  it("if sign-in expired everywhere, show the sign-in screen", async () => {
    expect(await run("build", [{ ...me, signedIn: false }])).toMatchObject({ signedIn: false, active: [] });
  });
});

describe("calendar access not ticked on the Google page", () => {
  const missingScope = { kind: "missing_scope", message: "Calendar access was not granted" };

  const signInFailingOnce = (error: object) => {
    const hints: unknown[] = [];
    const scope = fork({
      handlers: [
        [signInFx, async (hint: unknown) => {
          hints.push(hint);
          if (hints.length === 1) throw error;
          return "me@gmail.com";
        }],
        [fetchStatusFx, () => null],
      ],
    });
    return { scope, hints };
  };

  it("is told apart from other sign-in errors by its kind", async () => {
    const missing = signInFailingOnce(missingScope);
    await allSettled(signInClicked, { scope: missing.scope });
    expect(missing.scope.getState($calendarAccessMissing)).toEqual({ account: null, feature: null });

    const timeout = signInFailingOnce({ kind: "timeout", message: "Calendar access was not granted" });
    await allSettled(signInClicked, { scope: timeout.scope });
    expect(timeout.scope.getState($calendarAccessMissing)).toBeNull();
    await allSettled(calendarAccessRetryClicked, { scope: timeout.scope });
    expect(timeout.hints).toHaveLength(1);
  });

  it("'Try again' starts the same sign-in, with the account it was for, and the screen goes away", async () => {
    const { scope, hints } = signInFailingOnce(missingScope);
    await allSettled(accessRequested, { scope, params: { account: "me@gmail.com", feature: "tasks" } });
    expect(scope.getState($calendarAccessMissing)).toEqual({ account: "me@gmail.com", feature: "tasks" });
    await allSettled(calendarAccessRetryClicked, { scope });
    expect(hints).toEqual(["me@gmail.com", "me@gmail.com"]);
    expect(scope.getState($calendarAccessMissing)).toBeNull();
  });

  it("'Try again' after an ordinary sign-in lets Google ask which account again", async () => {
    const { scope, hints } = signInFailingOnce(missingScope);
    await allSettled(signInClicked, { scope });
    await allSettled(calendarAccessRetryClicked, { scope });
    expect(hints).toEqual([undefined, undefined]);
  });

  it("an ordinary sign-in after 'Give access' is not taken for that permission's request", async () => {
    const scope = fork({ handlers: [[signInFx, async () => Promise.reject(missingScope)], [fetchStatusFx, () => null]] });
    await allSettled(accessRequested, { scope, params: { account: "me@gmail.com", feature: "drive" } });
    await allSettled(signInClicked, { scope });
    expect(scope.getState($calendarAccessMissing)).toEqual({ account: null, feature: null });
  });

  it("'Give access' pressed while another sign-in waits does not claim that sign-in", async () => {
    let fail = (_: unknown) => {};
    const scope = fork({
      handlers: [[signInFx, () => new Promise<string>((_, reject) => (fail = reject))], [fetchStatusFx, () => null]],
    });
    const waiting = allSettled(signInClicked, { scope });
    const asked = allSettled(accessRequested, { scope, params: { account: "me@gmail.com", feature: "drive" } });
    fail(missingScope);
    await Promise.all([waiting, asked]);
    expect(scope.getState($calendarAccessMissing)).toEqual({ account: null, feature: null });
  });

  it("signing out of the account leaves the ordinary sign-in screen, not the one about calendar access", async () => {
    const scope = fork({
      handlers: [
        [signInFx, async () => Promise.reject(missingScope)],
        [signOutFx, async () => {}],
        [fetchStatusFx, () => null],
      ],
    });
    await allSettled(accessRequested, { scope, params: { account: "me@gmail.com", feature: "drive" } });
    expect(scope.getState($authError)).toBe(missingScope.message);
    await allSettled(signOutClicked, { scope, params: "Me@gmail.com" });
    expect(scope.getState($calendarAccessMissing)).toBeNull();
    expect(scope.getState($authError)).toBeNull();
  });

  it("signing out of another account keeps the screen shown for this one", async () => {
    const scope = fork({
      handlers: [
        [signInFx, async () => Promise.reject(missingScope)],
        [signOutFx, async () => {}],
        [fetchStatusFx, () => null],
      ],
    });
    await allSettled(accessRequested, { scope, params: { account: "me@gmail.com", feature: "drive" } });
    await allSettled(signOutClicked, { scope, params: "work@gmail.com" });
    expect(scope.getState($calendarAccessMissing)).toEqual({ account: "me@gmail.com", feature: "drive" });
    expect(scope.getState($authError)).toBe(missingScope.message);
    await allSettled(signOutClicked, { scope, params: undefined });
    expect(scope.getState($calendarAccessMissing)).toBeNull();
  });

  it("signing out of another account keeps the error line of a sign-in to this one; signing out of this one takes it", async () => {
    const scope = fork({
      handlers: [
        [signInFx, async () => Promise.reject({ kind: "timeout", message: "Sign-in timed out" })],
        [signOutFx, async () => {}],
        [fetchStatusFx, () => null],
      ],
    });
    await allSettled(accessRequested, { scope, params: { account: "me@gmail.com", feature: "drive" } });
    await allSettled(signOutClicked, { scope, params: "work@gmail.com" });
    expect(scope.getState($authError)).toBe("Sign-in timed out");
    await allSettled(signOutClicked, { scope, params: "Me@gmail.com" });
    expect(scope.getState($authError)).toBeNull();
  });

  it("signing out of all accounts takes the error line of a sign-in to one of them", async () => {
    const scope = fork({
      handlers: [
        [signInFx, async () => Promise.reject({ kind: "denied", message: "Access denied" })],
        [signOutFx, async () => {}],
        [fetchStatusFx, () => null],
      ],
    });
    await allSettled(accessRequested, { scope, params: { account: "me@gmail.com", feature: "drive" } });
    await allSettled(signOutClicked, { scope, params: undefined });
    expect(scope.getState($authError)).toBeNull();
  });

  it("signing out of any account takes the error line of a sign-in that named none, and of a client that did not save", async () => {
    const scope = fork({
      handlers: [
        [signInFx, async () => Promise.reject({ kind: "timeout", message: "Sign-in timed out" })],
        [saveClientFx, async () => Promise.reject({ kind: "other", message: "Bad client" })],
        [signOutFx, async () => {}],
        [fetchStatusFx, () => null],
      ],
    });
    await allSettled(signInClicked, { scope });
    await allSettled(signOutClicked, { scope, params: "work@gmail.com" });
    expect(scope.getState($authError)).toBeNull();

    await allSettled(accessRequested, { scope, params: { account: "me@gmail.com", feature: "drive" } });
    await allSettled(saveClientFx, { scope, params: { clientId: "id", clientSecret: "secret" } });
    expect(scope.getState($authError)).toBe("Bad client");
    await allSettled(signOutClicked, { scope, params: "work@gmail.com" });
    expect(scope.getState($authError)).toBeNull();
  });

  it("signing out of any account takes away the screen of a sign-in that named none", async () => {
    const scope = fork({
      handlers: [
        [signInFx, async () => Promise.reject(missingScope)],
        [signOutFx, async () => {}],
        [fetchStatusFx, () => null],
      ],
    });
    await allSettled(signInClicked, { scope });
    await allSettled(signOutClicked, { scope, params: "work@gmail.com" });
    expect(scope.getState($calendarAccessMissing)).toBeNull();
  });

  it("signing out of one account with no calendar access screen open goes through without an error", async () => {
    const failed = vi.spyOn(console, "error").mockImplementation(() => {});
    const scope = fork({ handlers: [[signOutFx, async () => {}], [fetchStatusFx, () => null]] });
    await allSettled(signOutClicked, { scope, params: "work@gmail.com" });
    const errors = failed.mock.calls.length;
    failed.mockRestore();
    expect(scope.getState($calendarAccessMissing)).toBeNull();
    expect(errors).toBe(0);
  });

  it("a sign-out that failed keeps the screen", async () => {
    const scope = fork({
      handlers: [
        [signInFx, async () => Promise.reject(missingScope)],
        [signOutFx, async () => Promise.reject({ kind: "other", message: "storage locked" })],
        [fetchStatusFx, () => null],
      ],
    });
    await allSettled(signInClicked, { scope });
    await allSettled(signOutClicked, { scope, params: "me@gmail.com" });
    expect(scope.getState($calendarAccessMissing)).toEqual({ account: null, feature: null });
  });

  it("a sign-out that failed says why", async () => {
    const scope = fork({
      handlers: [[signOutFx, async () => Promise.reject({ kind: "other", message: "file locked" })], [fetchStatusFx, () => null]],
    });
    await allSettled(signOutClicked, { scope, params: "me@gmail.com" });
    expect(scope.getState($authError)).toBe("file locked");
  });

  it("the reason a sign-out failed goes once that account is signed out, also after a failed sign-in of another", async () => {
    const signOut = vi.fn().mockRejectedValueOnce({ kind: "other", message: "file locked" }).mockResolvedValue(undefined);
    const scope = fork({
      handlers: [[signInFx, async () => Promise.reject({ kind: "timeout", message: "late" })], [signOutFx, signOut], [fetchStatusFx, () => null]],
    });
    await allSettled(accessRequested, { scope, params: { account: "me@gmail.com", feature: "tasks" } });
    await allSettled(signOutClicked, { scope, params: "work@gmail.com" });
    expect(scope.getState($authError)).toBe("file locked");
    await allSettled(signOutClicked, { scope, params: "work@gmail.com" });
    expect(scope.getState($authError)).toBeNull();
  });

  it("closing the screen brings back the button it replaced, with no error line in its place", async () => {
    const { scope, hints } = signInFailingOnce(missingScope);
    await allSettled(signInClicked, { scope });
    expect(scope.getState($authError)).toBe(missingScope.message);
    await allSettled(calendarAccessClosed, { scope });
    expect(scope.getState($calendarAccessMissing)).toBeNull();
    expect(scope.getState($authError)).toBeNull();
    await allSettled(calendarAccessRetryClicked, { scope });
    expect(hints).toHaveLength(1);
  });

  it("takes the focus only the first time it is shown after each failed sign-in", async () => {
    const hints: unknown[] = [];
    const scope = fork({
      handlers: [[signInFx, async (hint: unknown) => Promise.reject((hints.push(hint), missingScope))], [fetchStatusFx, () => null]],
    });
    await allSettled(signInClicked, { scope });
    expect(scope.getState($calendarAccessFocused)).toBe(false);
    await allSettled(calendarAccessFocused, { scope });
    expect(scope.getState($calendarAccessFocused)).toBe(true);
    await allSettled(calendarAccessRetryClicked, { scope });
    expect(hints).toHaveLength(2);
    expect(scope.getState($calendarAccessFocused)).toBe(false);
  });

  it("is shown under Add account unless the Give access block it came from is on screen", async () => {
    const { scope } = signInFailingOnce(missingScope);
    const tasks = { account: "me@gmail.com", feature: "tasks" } as const;
    const under = () => scope.getState($calendarAccessUnderAddAccount);
    expect(under()).toBe(false);
    await allSettled(giveAccessShown, { scope, params: tasks });
    await allSettled(giveAccessShown, { scope, params: tasks });
    await allSettled(giveAccessShown, { scope, params: { account: "me@gmail.com", feature: "drive" } });
    await allSettled(accessRequested, { scope, params: tasks });
    expect(under()).toBe(false);
    await allSettled(giveAccessHidden, { scope, params: tasks });
    expect(under()).toBe(false);
    await allSettled(giveAccessHidden, { scope, params: tasks });
    expect(under()).toBe(true);
    await allSettled(giveAccessHidden, { scope, params: tasks });
    await allSettled(giveAccessShown, { scope, params: tasks });
    expect(under()).toBe(false);
  });

  it("after an ordinary sign-in it is under Add account whatever Give access blocks are on screen", async () => {
    const { scope } = signInFailingOnce(missingScope);
    await allSettled(giveAccessShown, { scope, params: { account: "me@gmail.com", feature: "tasks" } });
    await allSettled(signInClicked, { scope });
    expect(scope.getState($calendarAccessUnderAddAccount)).toBe(true);
  });

  it("a later sign-in that fails for another reason replaces the screen with that error", async () => {
    const hints: unknown[] = [];
    const scope = fork({
      handlers: [
        [signInFx, async (hint: unknown) => {
          hints.push(hint);
          throw hints.length === 1 ? missingScope : { kind: "timeout", message: "Sign-in timed out" };
        }],
        [fetchStatusFx, () => null],
      ],
    });
    await allSettled(signInClicked, { scope });
    await allSettled(calendarAccessRetryClicked, { scope });
    expect(scope.getState($calendarAccessMissing)).toBeNull();
    expect(scope.getState($authError)).toBe("Sign-in timed out");
  });
});

describe("sign-in status can't be read", () => {
  it("the failure is shown, and Retry reads the status again", async () => {
    let fail = true;
    const scope = fork({
      handlers: [
        [fetchStatusFx, async () => {
          if (fail) throw { kind: "other", message: "storage locked" };
          return { clientSource: "file", accounts: [me] };
        }],
      ],
    });
    await allSettled(fetchStatusFx, { scope });
    expect(scope.getState($status)).toBeNull();
    expect(scope.getState($statusError)).toBe("storage locked");

    fail = false;
    await allSettled(statusRetryClicked, { scope });
    expect(scope.getState($statusError)).toBeNull();
    expect(scope.getState($signedIn)).toBe(true);
  });

  it("a status that could not be read leaves the window signed in", async () => {
    const read = vi.fn().mockResolvedValueOnce({ clientSource: "file", accounts: [me] }).mockRejectedValue({ kind: "other", message: "file locked" });
    const scope = fork({ handlers: [[fetchStatusFx, read]] });
    await allSettled(fetchStatusFx, { scope });
    await allSettled(sessionLost, { scope });
    expect(read).toHaveBeenCalledTimes(2);
    expect(scope.getState($signedIn)).toBe(true);
  });
});

describe("accounts", () => {
  it("are none before the status is known and while the app has no Google client", () => {
    const of = (status: unknown) => fork({ values: [[$status, status]] as never }).getState($accounts);
    expect(of(null)).toEqual([]);
    expect(of({ clientSource: "none", accounts: [{ email: "me@example.com", signedIn: true, features: [] }] })).toEqual([]);
  });
});

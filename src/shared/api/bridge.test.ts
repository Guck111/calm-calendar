import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { t } from "@/shared/i18n";
import { markOnline, onConnectionChange, recall, remember, savedAnswerShown } from "./cache";
import { callSite } from "./invoke";
import type { AppError } from "./types";

const invoke = vi.hoisted(() => vi.fn());
const logWarn = vi.hoisted(() => vi.fn());
const host = vi.hoisted(() => ({ tauri: true }));

vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("./bus", () => ({
  get inTauri() {
    return host.tauri;
  },
}));
vi.mock("@/shared/lib/log", () => ({ logWarn }));

const bridge = await import("./bridge");
const { cancelSignIn, fetchFeed, getAuthStatus, googleRequest, isAppError, pickAndUpload, reopenSignIn, saveClientConfig, signIn, copySignInLink, signOut, toAppError } =
  bridge;

beforeEach(() => {
  host.tauri = true;
  invoke.mockReset();
  logWarn.mockReset();
});
afterEach(() => vi.unstubAllEnvs());

const failWith = (error: unknown) => invoke.mockRejectedValueOnce(error);
const caught = (promise: Promise<unknown>): Promise<AppError> => promise.then(() => expect.fail("expected a failure"), (e) => e);

describe("app errors", () => {
  it("only an object with a kind and a message is an app error", () => {
    expect(isAppError({ kind: "network", message: "x" })).toBe(true);
    expect(isAppError({ kind: "network" })).toBe(false);
    expect(isAppError({ message: "x" })).toBe(false);
    expect(isAppError(null)).toBe(false);
    expect(isAppError("network")).toBe(false);
  });

  it("anything thrown becomes an app error with a readable message", () => {
    const own: AppError = { kind: "timeout", message: "late" };
    expect(toAppError(own)).toBe(own);
    expect(toAppError(new Error("boom"))).toEqual({ kind: "other", internal: true, message: "boom" });
    expect(toAppError("plain text")).toEqual({ kind: "other", internal: true, message: "plain text" });
  });
});

describe("errors from Rust", () => {
  it("known kinds get the text in the UI language", async () => {
    const texts: [AppError["kind"], string][] = [
      ["not_configured", t.errors.notConfigured],
      ["not_signed_in", t.errors.notSignedIn],
      ["denied", t.errors.denied],
      ["timeout", t.errors.timeout],
      ["missing_scope", t.errors.missingScope],
      ["no_access", t.errors.noAccess],
      ["file_too_large", t.editor.uploadTooLarge],
      ["network", t.errors.network],
      ["unavailable", t.errors.unavailable],
      ["paused", t.errors.paused],
      ["not_saved", t.errors.notSaved],
    ];
    for (const [kind, text] of texts) {
      failWith({ kind, message: "technical details" });
      expect(await caught(getAuthStatus())).toEqual({ kind, message: text });
    }
  });

  it("a computer that does not give the sign-in out fails for a while, like the network", async () => {
    failWith({ kind: "unavailable", message: "Credential store: locked" });
    const error = await caught(googleRequest("me@x", "GET", "/p"));
    expect([bridge.isTransient(error), bridge.worthRetrying(error), bridge.triedAgainLater(error)]).toEqual([true, true, true]);
  });

  it("a Google error keeps its details and its status code", async () => {
    failWith({ kind: "google", message: "403: Rate limit exceeded\nretry later" });
    expect(await caught(googleRequest("me@x", "GET", "/p"))).toEqual({
      kind: "google",
      message: `${t.errors.google(403)}. Rate limit exceeded\nretry later`,
      status: 403,
    });
  });

  it("Google's reason crosses the bridge, so a rate limit with 403 is retried", async () => {
    failWith({ kind: "google", message: "403: Rate Limit Exceeded", reason: "rateLimitExceeded" });
    const error = await caught(googleRequest("me@x", "GET", "/p"));
    expect(error.reason).toBe("rateLimitExceeded");
    expect(bridge.isTransient(error)).toBe(true);
  });

  it.each([
    ["429: Too Many Requests", undefined],
    ["403: Rate Limit Exceeded", "rateLimitExceeded"],
    ["403: User Rate Limit Exceeded", "userRateLimitExceeded"],
  ])("a refusal for too many requests says so in plain words (%s)", async (message, reason) => {
    failWith({ kind: "google", message, reason });
    const error = await caught(googleRequest("me@x", "GET", "/p"));
    expect(error.message).toBe(t.errors.paused);
    expect([bridge.overLimit(error), bridge.isTransient(error)]).toEqual([true, true]);
  });

  it("only a refusal for too many requests is one: not a closed calendar, a busy Google or no network", () => {
    const errors: AppError[] = [
      { kind: "google", message: "", status: 403 },
      { kind: "google", message: "", status: 503 },
      { kind: "other", message: "", status: 429 },
      { kind: "network", message: "" },
    ];
    expect(errors.map(bridge.overLimit)).toEqual([false, false, false, false]);
  });

  it("a read held back for a pause passes by itself and says when", async () => {
    failWith({ kind: "paused", message: "x", retryIn: 60_000 });
    const held = await caught(googleRequest("me@x", "GET", "/p"));
    expect(held).toMatchObject({ kind: "paused", retryIn: 60_000 });
    expect(bridge.isTransient(held)).toBe(true);
  });

  it("a load that only waits for pauses waits for the first to end; refusals for good do not count", () => {
    const paused = (retryIn: number): AppError => ({ kind: "paused", message: "", retryIn });
    const denied: AppError = { kind: "google", message: "", status: 403 };
    const network: AppError = { kind: "network", message: "" };
    expect(bridge.pauseOf([paused(90), denied, paused(60)])).toBe(60);
    expect(bridge.pauseOf([paused(90), network])).toBeUndefined();
    expect(bridge.pauseOf([denied])).toBeUndefined();
    expect(bridge.pauseOf([])).toBeUndefined();
    const one = paused(90);
    expect(bridge.firstFailure([one, denied])).toBe(one);
    expect(bridge.firstFailure([one, paused(60)])).toEqual(paused(60));
    expect(bridge.firstFailure([one, network]).retryIn).toBeUndefined();
    expect(bridge.firstFailure([denied, one])).toEqual({ ...denied, retry: true, retryIn: 90 });
    expect(bridge.firstFailure([denied, network])).toEqual({ ...denied, retry: true });
  });

  it("an error in the language of the interface keeps the place in the window code that asked for it", async () => {
    failWith({ kind: "network", message: "dns error" });
    const error = await caught(googleRequest("me@x", "GET", "/p"));
    expect(error.message).toBe(t.errors.network);
    expect(callSite(error)).toContain("bridge.test");
  });

  it("the place starts at the code that called the bridge, past the bridge's own frames", async () => {
    failWith({ kind: "network", message: "dns error" });
    const error = await caught(googleRequest("me@x", "GET", "/p"));
    expect(callSite(error)?.split("\n")[0]).toContain("bridge.test");
  });

  it("a Google error without a status code and other errors keep their text", async () => {
    failWith({ kind: "google", message: "connection reset" });
    expect(await caught(googleRequest("me@x", "GET", "/p"))).toEqual({ kind: "google", message: "connection reset" });
    failWith({ kind: "google", message: "HTTP 403: Forbidden" });
    expect(await caught(googleRequest("me@x", "GET", "/p"))).toEqual({ kind: "google", message: "HTTP 403: Forbidden" });
    failWith({ kind: "other", message: "403: not from Google" });
    expect(await caught(getAuthStatus())).toEqual({ kind: "other", message: "403: not from Google" });
    failWith(new Error("disk full"));
    expect(await caught(getAuthStatus())).toEqual({ kind: "other", internal: true, message: "disk full" });
  });

  it("a failed command goes to the log with its original error", async () => {
    const error = { kind: "network", message: "dns" };
    failWith(error);
    await caught(fetchFeed("https://example.com/a.ics"));
    expect(logWarn).toHaveBeenCalledWith("command fetch_feed failed", error);
  });

  it("Rust logs its own commands, and an expired or cancelled sign-in is not a failure", async () => {
    failWith({ kind: "google", message: "500: x" });
    await caught(googleRequest("me@x", "GET", "/p"));
    failWith({ kind: "denied", message: "x" });
    await caught(signIn());
    failWith({ kind: "not_signed_in", message: "x" });
    await caught(getAuthStatus());
    failWith({ kind: "cancelled", message: "x" });
    await caught(reopenSignIn());
    expect(logWarn).not.toHaveBeenCalled();
  });
});

describe("commands", () => {
  it("does not even open the upload dialog in a preview", async () => {
    expect(await pickAndUpload("demo")).toBeNull();
    expect(invoke).not.toHaveBeenCalled();
  });

  it("never passes the example identity to Google as a login hint", async () => {
    await signIn("demo");
    expect(invoke).toHaveBeenLastCalledWith("sign_in", {});
  });
  it("sign-in status arrives in the app's field names", async () => {
    invoke.mockResolvedValueOnce({
      client_source: "file",
      accounts: [
        { email: "me@x", signed_in: false },
        { email: "work@x", signed_in: true, features: ["tasks"] },
      ],
    });
    expect(await getAuthStatus()).toEqual({
      clientSource: "file",
      accounts: [
        { email: "me@x", signedIn: false, features: [] },
        { email: "work@x", signedIn: true, features: ["tasks"] },
      ],
    });
    expect(invoke).toHaveBeenCalledWith("auth_status", undefined);
  });

  it("a Google request sends the query as pairs, and nothing when there is no query", async () => {
    invoke.mockResolvedValue({ ok: true });
    expect(await googleRequest("me@x", "PATCH", "/p", { a: "1", b: "2" }, { summary: "x" })).toEqual({ ok: true });
    expect(invoke).toHaveBeenLastCalledWith("google_request", {
      account: "me@x",
      method: "PATCH",
      path: "/p",
      query: [["a", "1"], ["b", "2"]],
      body: { summary: "x" },
    });
    await googleRequest("me@x", "GET", "/p");
    expect(invoke).toHaveBeenLastCalledWith("google_request", { account: "me@x", method: "GET", path: "/p", query: undefined, body: undefined });
  });

  it("other commands pass their arguments to Rust", async () => {
    invoke.mockResolvedValue("me@x");
    expect(await signIn()).toBe("me@x");
    await reopenSignIn();
    await copySignInLink();
    await cancelSignIn();
    await saveClientConfig("id", "secret");
    await fetchFeed("webcal://example.com/a.ics");
    expect(invoke.mock.calls).toEqual([
      ["sign_in", {}],
      ["sign_in_reopen", undefined],
      ["copy_sign_in_link", undefined],
      ["sign_in_cancel", undefined],
      ["save_client_config", { clientId: "id", clientSecret: "secret" }],
      ["fetch_feed", { url: "webcal://example.com/a.ics" }],
    ]);
  });

  it("asking one account for a missing permission names it", async () => {
    invoke.mockResolvedValue("me@x");
    await signIn("me@x");
    expect(invoke).toHaveBeenLastCalledWith("sign_in", { hint: "me@x" });
  });

  it("an upload names the account whose Drive gets the file", async () => {
    const saved = { id: "f1", name: "a.pdf", mime_type: "application/pdf", web_view_link: "https://drive.google.com/file/d/f1/view" };
    invoke.mockResolvedValueOnce(saved);
    expect(await pickAndUpload("me@x")).toEqual(saved);
    expect(invoke).toHaveBeenLastCalledWith("upload_attachment", { account: "me@x" });
  });

  it("a missing permission and a file that is too large are not logged as failures", async () => {
    for (const kind of ["no_access", "file_too_large"]) {
      failWith({ kind, message: "x" });
      await caught(pickAndUpload("me@x"));
    }
    expect(logWarn).not.toHaveBeenCalled();
    failWith({ kind: "other", message: "disk" });
    await caught(pickAndUpload("me@x"));
    expect(logWarn).toHaveBeenCalledTimes(1);
  });

  it("signing out of one account erases its saved responses, of all of them every one, and a sign-out that failed keeps them", async () => {
    invoke.mockResolvedValueOnce(null);
    remember("me@x|k", "saved");
    remember("work@x|k", "saved");
    await signOut("me@x");
    expect(invoke).toHaveBeenLastCalledWith("sign_out", { account: "me@x" });
    expect(recall("me@x|k")).toBeUndefined();
    expect(recall("work@x|k")?.body).toBe("saved");

    for (const account of [undefined, "work@x"]) {
      failWith({ kind: "unavailable", message: "x" });
      await caught(signOut(account));
      expect(recall("work@x|k")?.body).toBe("saved");
    }
    invoke.mockResolvedValueOnce(null);
    await signOut();
    expect(invoke).toHaveBeenLastCalledWith("sign_out", {});
    expect(recall("work@x|k")).toBeUndefined();
  });

  it("a sign-out without network takes only that account's saved data off the offline notice, a sign-out of all every one", async () => {
    const seen: (number | null)[] = [];
    const off = onConnectionChange((at) => seen.push(at));
    savedAnswerShown("work@x", 800, true);
    savedAnswerShown("home@x", 1000, true);
    invoke.mockResolvedValue(null);
    await signOut("Work@x");
    failWith({ kind: "other", message: "x" });
    await caught(signOut("home@x"));
    expect(seen).toEqual([800, 1000]);
    await signOut();
    off();
    markOnline();
    expect(seen).toEqual([800, 1000, null]);
  });
});

describe("where commands run", () => {
  const callEverything = () => {
    const calls = [
      getAuthStatus(),
      signIn(),
      reopenSignIn(),
      copySignInLink(),
      cancelSignIn(),
      signOut("nobody@x"),
      saveClientConfig("id", "secret"),
      googleRequest("me@x", "GET", "/calendar/v3/users/me/calendarList"),
      fetchFeed("https://example.com/a.ics"),
      pickAndUpload("me@example.com"),
    ];
    calls.forEach((p) => void p.catch(() => {}));
  };

  it("in a browser without Tauri the commands work on mock data", async () => {
    host.tauri = false;
    callEverything();
    expect(await getAuthStatus()).toEqual({
      clientSource: "file",
      accounts: [
        { email: "me@example.com", signedIn: true, features: ["tasks", "drive", "freebusy"] },
        { email: "work@example.com", signedIn: true, features: ["tasks", "drive", "freebusy"] },
      ],
    });
    expect(invoke).not.toHaveBeenCalled();
  });

  it("the build for app autotests sends sign-in and Google requests to mock data even inside Tauri", async () => {
    vi.stubEnv("VITE_CALM_MOCK", "1");
    vi.resetModules();
    const mocked = await import("./bridge");
    invoke.mockResolvedValue(null);
    await Promise.allSettled([
      mocked.getAuthStatus(),
      mocked.reopenSignIn(),
      mocked.copySignInLink(),
      mocked.cancelSignIn(),
      mocked.signOut("nobody@x"),
      mocked.saveClientConfig("id", "secret"),
    ]);
    for (const p of [
      mocked.signIn(),
      mocked.googleRequest("me@x", "GET", "/x"),
      mocked.fetchFeed("https://example.com/a.ics"),
      mocked.pickAndUpload("me@example.com"),
    ])
      p.catch(() => {});
    expect(invoke).not.toHaveBeenCalled();
  });
});

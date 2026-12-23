import { describe, expect, it } from "vitest";
import { failureUnlessLimited, limitOf } from "./limits";

describe("a refusal for Google's limits", () => {
  it.each([
    ["as Google sent it", { kind: "google", message: "403: Calendar usage limits exceeded.", reason: "quotaExceeded" }],
    ["as the app passes it on, with a text of its own", { kind: "google", message: "Google could not take the new series back", reason: "quotaExceeded", status: 403, draft: {} }],
  ])("is the account's own when Google names the usage limits: %s", (_, error) => {
    expect(limitOf(error)).toBe("account");
  });

  it.each([
    ["rateLimitExceeded", { kind: "google", message: "403: Rate Limit Exceeded", reason: "rateLimitExceeded" }],
    ["userRateLimitExceeded", { kind: "google", message: "403: User Rate Limit Exceeded", reason: "userRateLimitExceeded" }],
    ["a 429 with no reason", { kind: "google", message: "429: Too many requests" }],
    ["a 429 the app has put into words", { kind: "google", message: "Google asked to wait", status: 429 }],
    ["the pause of the app after one", { kind: "paused", message: "Google asked the app to wait" }],
  ])("is one of too many requests a minute: %s", (_, error) => {
    expect(limitOf(error)).toBe("minute");
  });

  it.each([
    ["a 403 for another reason", { kind: "google", message: "403: Forbidden", reason: "forbiddenForNonOrganizer" }],
    ["a failed assertion that quotes the limit", new Error("expected quotaExceeded to be undefined")],
    ["no connection", { kind: "network", message: "Network: 429: fetch failed" }],
    ["nothing", undefined],
  ])("is not: %s", (_, error) => {
    expect(limitOf(error)).toBeUndefined();
  });
});

describe("a refusal a check expects", () => {
  it("is given to the check", async () => {
    await expect(failureUnlessLimited(Promise.reject({ kind: "series_changed" }))).resolves.toEqual({ kind: "series_changed" });
  });

  it("fails the check with the limit itself when Google refused for a limit instead", async () => {
    const limit = { kind: "google", message: "403: Calendar usage limits exceeded.", reason: "quotaExceeded" };
    await expect(failureUnlessLimited(Promise.reject(limit))).rejects.toBe(limit);
  });

  it("fails the check when nothing was refused", async () => {
    await expect(failureUnlessLimited(Promise.resolve("saved"))).rejects.toThrow("nothing was refused");
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.fn();
vi.mock(import("@tauri-apps/api/core"), async (importOriginal) => ({
  ...(await importOriginal()),
  invoke: (...args: unknown[]) => invoke(...args),
}));
vi.mock(import("@/shared/api/invoke"), async (importOriginal) => ({ ...(await importOriginal()), inTauri: true }));

const { describeError, log, logError } = await import("./log");

beforeEach(() => {
  invoke.mockReset();
  invoke.mockResolvedValue(undefined);
});

describe("window log", () => {
  it("error text: Error stack, error kind and text from Rust, anything else", () => {
    const e = new Error("boom");
    expect(describeError(e)).toContain("boom");
    expect(describeError(e)).toContain("log.test");
    expect(describeError({ kind: "network", message: "offline" })).toBe("network: offline");
    expect(describeError("plain")).toBe("plain");
  });

  it("an error of a failed command keeps the place in our code that called it", async () => {
    const { invoke: callRust } = await import("@/shared/api/invoke");
    invoke.mockRejectedValueOnce({ kind: "network", message: "offline" });
    const reason = await callRust("events_list").catch((e: unknown) => e);
    const [text, ...frames] = describeError(reason).split("\n");
    expect(text).toBe("network: offline");
    expect(frames.join("\n")).toContain("log.test");
  });

  it("a failed command that threw an Error shows its own stack once", async () => {
    const { invoke: callRust } = await import("@/shared/api/invoke");
    const thrown = new TypeError("no Tauri here");
    invoke.mockRejectedValueOnce(thrown);
    const reason = await callRust("events_list").catch((e: unknown) => e);
    expect(describeError(reason)).toBe(thrown.stack);
  });

  it("goes to Rust with a level; the same message in a row is written once", () => {
    logError("save failed", { kind: "other", message: "x" });
    logError("save failed", { kind: "other", message: "x" });
    log("info", "started");
    expect(invoke.mock.calls).toEqual([
      ["log_message", { level: "error", message: "save failed: other: x", errorType: "CommandError" }],
      ["log_message", { level: "info", message: "started" }],
    ]);
  });

  it("tells Rust the type of the error, which the release log keeps without the text", () => {
    logError("render failed", new TypeError("private text"));
    logError("plain failure", "private string");
    expect(invoke.mock.calls.map(([, args]) => (args as { errorType?: string }).errorType)).toEqual(["TypeError", "other"]);
  });

  it("a log write failure doesn't crash the window", async () => {
    invoke.mockRejectedValue(new Error("no backend"));
    expect(() => logError("another failure")).not.toThrow();
    await Promise.resolve();
  });
});

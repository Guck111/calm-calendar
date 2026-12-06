import { beforeEach, describe, expect, it, vi } from "vitest";

const tauriInvoke = vi.hoisted(() => vi.fn());
vi.mock(import("@tauri-apps/api/core"), async (importOriginal) => ({ ...(await importOriginal()), invoke: tauriInvoke }));

const { callSite, invoke, withCallSite } = await import("./invoke");

const rejection = async (promise: Promise<unknown>): Promise<unknown> => {
  try {
    await promise;
  } catch (reason) {
    return reason;
  }
  return expect.unreachable();
};

beforeEach(() => {
  tauriInvoke.mockReset();
});

describe("invoke", () => {
  it("passes the command through and gives back what Rust returned", async () => {
    tauriInvoke.mockResolvedValue(42);
    await expect(invoke<number>("events_list", { from: 1 })).resolves.toBe(42);
    expect(tauriInvoke.mock.calls).toEqual([["events_list", { from: 1 }]]);
  });

  it("rejects with the very object Rust gave and marks it with the place of the call", async () => {
    const error = { kind: "network", message: "offline" };
    tauriInvoke.mockRejectedValue(error);
    const reason = await rejection(invoke("events_list"));
    expect(reason).toBe(error);
    expect(callSite(reason)?.split("\n")[0]).toContain("invoke.test.ts");
  });

  it("keeps every frame of the caller on its own line", async () => {
    tauriInvoke.mockRejectedValue({ kind: "network", message: "offline" });
    const frames = callSite(await rejection(invoke("events_list")))?.split("\n") ?? [];
    expect(frames.length).toBeGreaterThan(1);
    expect(frames.every((frame) => frame.trimStart().startsWith("at "))).toBe(true);
  });

  it.each([undefined, "Error"])("knows no place when the engine gives no frames (stack %s)", async (stack) => {
    const v8 = Error as ErrorConstructor & { prepareStackTrace?: () => string | undefined };
    const original = v8.prepareStackTrace;
    v8.prepareStackTrace = () => stack;
    try {
      const error = { kind: "network", message: "offline" };
      tauriInvoke.mockRejectedValue(error);
      const reason = await rejection(invoke("events_list"));
      expect(reason).toBe(error);
      expect(callSite(reason)).toBeUndefined();
    } finally {
      v8.prepareStackTrace = original;
    }
  });

  it("leaves the marked object the same for everything that reads it", async () => {
    tauriInvoke.mockRejectedValue({ kind: "network", message: "offline" });
    const reason = await rejection(invoke("events_list"));
    expect(Object.keys(reason as object)).toEqual(["kind", "message"]);
    expect(JSON.stringify(reason)).toBe('{"kind":"network","message":"offline"}');
    expect(reason).toEqual({ kind: "network", message: "offline" });
  });

  it("passes a rejection that is not an object as it is", async () => {
    tauriInvoke.mockRejectedValue("no such command");
    const text = await rejection(invoke("nothing"));
    expect(text).toBe("no such command");
    expect(callSite(text)).toBeUndefined();

    tauriInvoke.mockRejectedValue(null);
    expect(await rejection(invoke("nothing"))).toBeNull();
  });

  it("knows the place of a frozen failure too", async () => {
    const frozen = Object.freeze({ kind: "other", message: "x" });
    tauriInvoke.mockRejectedValue(frozen);
    const reason = await rejection(invoke("nothing"));
    expect(reason).toBe(frozen);
    expect(callSite(reason)?.split("\n")[0]).toContain("invoke.test.ts");
  });

  it("turns the frames into text only for a call that failed", async () => {
    const prepare = vi.fn((error: Error) => error.message);
    const v8 = Error as ErrorConstructor & { prepareStackTrace?: (error: Error) => string };
    const original = v8.prepareStackTrace;
    v8.prepareStackTrace = prepare;
    try {
      tauriInvoke.mockResolvedValue(1);
      await invoke("events_list");
      expect(prepare).not.toHaveBeenCalled();
    } finally {
      v8.prepareStackTrace = original;
    }
  });

  it("puts the place on a copy of the failure", async () => {
    tauriInvoke.mockRejectedValue({ kind: "network", message: "offline" });
    const reason = await rejection(invoke("events_list"));
    const copy = withCallSite({ kind: "network", message: "No network" }, reason);
    expect(callSite(copy)).toBe(callSite(reason));
    expect(callSite(withCallSite({}, "no such command"))).toBeUndefined();
  });

  it("leaves the frames of the wrappers it is asked to out of the copy", async () => {
    tauriInvoke.mockRejectedValue({ kind: "network", message: "offline" });
    const reason = await rejection(invoke("events_list"));
    const frames = callSite(reason)?.split("\n") ?? [];
    expect(frames.length).toBeGreaterThan(1);
    expect(callSite(withCallSite({}, reason, 1))).toBe(frames.slice(1).join("\n"));
  });

  it("knows no place for what did not come through it", () => {
    expect(callSite(new Error("x"))).toBeUndefined();
    expect(callSite(null)).toBeUndefined();
    expect(callSite(undefined)).toBeUndefined();
  });
});

describe("the window code", () => {
  const TAURI_CORE = "@tauri-apps/api/core";
  const sources = import.meta.glob<string>("/src/**/*.{ts,tsx}", { query: "?raw", import: "default", eager: true });

  it("calls Rust through this invoke only", () => {
    expect(Object.keys(sources)).toContain("/src/shared/api/invoke.ts");
    const offenders = Object.entries(sources)
      .filter(([file]) => file !== "/src/shared/api/invoke.ts" && !/\.test\.tsx?$/.test(file))
      .filter(([, text]) => text.includes(TAURI_CORE))
      .map(([file]) => file);
    expect(offenders).toEqual([]);
  });
});

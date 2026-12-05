import { beforeEach, describe, expect, it, vi } from "vitest";

const tauriInvoke = vi.hoisted(() => vi.fn());
vi.mock(import("@tauri-apps/api/core"), async (importOriginal) => ({ ...(await importOriginal()), invoke: tauriInvoke }));

const { callSite, invoke } = await import("./invoke");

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
    expect(callSite(reason)).toContain("invoke.test.ts");
    expect(callSite(reason)).not.toMatch(/^Error/);
  });

  it("leaves the marked object the same for everything that reads it", async () => {
    tauriInvoke.mockRejectedValue({ kind: "network", message: "offline" });
    const reason = await rejection(invoke("events_list"));
    expect(Object.keys(reason as object)).toEqual(["kind", "message"]);
    expect(JSON.stringify(reason)).toBe('{"kind":"network","message":"offline"}');
    expect(reason).toEqual({ kind: "network", message: "offline" });
  });

  it("passes a rejection that cannot be marked as it is", async () => {
    tauriInvoke.mockRejectedValue("no such command");
    const text = await rejection(invoke("nothing"));
    expect(text).toBe("no such command");
    expect(callSite(text)).toBeUndefined();

    const frozen = Object.freeze({ kind: "other", message: "x" });
    tauriInvoke.mockRejectedValue(frozen);
    const reason = await rejection(invoke("nothing"));
    expect(reason).toBe(frozen);
    expect(callSite(reason)).toBeUndefined();
  });

  it("knows no place for what did not come through it", () => {
    expect(callSite(new Error("x"))).toBeUndefined();
    expect(callSite(null)).toBeUndefined();
    expect(callSite(undefined)).toBeUndefined();
  });
});

describe("the window code", () => {
  const TAURI_INVOKE = /import\s*\{[^}]*\binvoke\b[^}]*\}\s*from\s*["']@tauri-apps\/api\/core["']/;
  const sources = import.meta.glob<string>("/src/**/*.{ts,tsx}", { query: "?raw", import: "default", eager: true });

  it("calls Rust through this invoke only", () => {
    const offenders = Object.entries(sources)
      .filter(([file]) => file !== "/src/shared/api/invoke.ts" && !/\.test\.tsx?$/.test(file))
      .filter(([, text]) => TAURI_INVOKE.test(text))
      .map(([file]) => file);
    expect(offenders).toEqual([]);
  });

  it("is seen by the check", () => {
    expect(TAURI_INVOKE.test('import { invoke } from "@tauri-apps/api/core";')).toBe(true);
    expect(TAURI_INVOKE.test('import { Channel, invoke } from "@tauri-apps/api/core";')).toBe(true);
    expect(TAURI_INVOKE.test('import { Channel } from "@tauri-apps/api/core";')).toBe(false);
  });
});

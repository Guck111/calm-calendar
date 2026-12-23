import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.fn();
vi.mock(import("@tauri-apps/api/core"), async (importOriginal) => ({
  ...(await importOriginal()),
  invoke: (...args: unknown[]) => invoke(...args),
}));
vi.mock(import("@/shared/api/invoke"), async (importOriginal) => ({ ...(await importOriginal()), inTauri: true }));

const { bundleFrames, errorType, reportCrash } = await import("./crash");
const { invoke: invokeRust } = await import("@/shared/api/invoke");

const withStack = (error: Error, stack: string): Error => Object.assign(error, { stack });

const RELEASE_STACK = [
  "TypeError: Cannot read properties of undefined (reading 'me@gmail.com') at /assets/fake-B1.js:9:9",
  "    at Ab (http://tauri.localhost/assets/index-B1a2_c3D.js:1:2345)",
  "    at http://tauri.localhost/assets/Settings-Xy9.js:12:7",
  "    at chrome-extension://abc/inject.js:1:1",
  "    at Cd (http://tauri.localhost/assets/index-B1a2_c3D.js:1:99)",
  "    at Ef (http://tauri.localhost/assets/index-B1a2_c3D.js:1:50)",
].join("\n");

beforeEach(() => {
  invoke.mockReset();
  invoke.mockResolvedValue(undefined);
});

describe("window crash", () => {
  it("is named by a built-in error type, anything else is other", () => {
    expect(errorType(new TypeError("x"))).toBe("TypeError");
    expect(errorType(new RangeError("x"))).toBe("RangeError");
    expect(errorType(new Error("x"))).toBe("Error");
    expect(errorType(new DOMException("x", "AbortError"))).toBe("other");
    expect(errorType(Object.assign(new Error("x"), { name: "me@gmail.com" }))).toBe("other");
    expect(errorType({ name: "TypeError", message: "x" })).toBe("other");
    expect(errorType("TypeError")).toBe("other");
  });

  it("is a CommandError when a command that failed in Rust was not handled", () => {
    expect(errorType({ kind: "network", message: "offline" })).toBe("CommandError");
    expect(errorType(Object.assign(new Error("x"), { kind: "network" }))).toBe("Error");
    expect(errorType("no such command")).toBe("other");
    expect(errorType(null)).toBe("other");
  });

  it("takes the frames of a failed command from the place it was called", async () => {
    const v8 = Error as ErrorConstructor & { prepareStackTrace?: (error: Error) => string };
    const original = v8.prepareStackTrace;
    v8.prepareStackTrace = () => ["Error", "    at invoke (http://tauri.localhost/assets/index-B1a2_c3D.js:1:10)", ...RELEASE_STACK.split("\n").slice(1)].join("\n");
    invoke.mockRejectedValueOnce({ kind: "network", message: "me@gmail.com" });
    const failure = await invokeRust("events_list").catch((reason: unknown) => reason);
    v8.prepareStackTrace = original;
    reportCrash(failure);
    expect(invoke.mock.calls.at(-1)).toEqual([
      "window_failed",
      { kind: "CommandError", frames: "index-B1a2_c3D.js:1:2345,Settings-Xy9.js:12:7,index-B1a2_c3D.js:1:99" },
    ]);
    expect(JSON.stringify(invoke.mock.calls)).not.toContain("me@gmail.com");
  });

  it("has no frames for a failed command that carries no place", () => {
    expect(bundleFrames({ kind: "network", message: "offline" })).toBe("none");
  });

  it("takes the top three frames in the app's script files as file, line and column", () => {
    expect(bundleFrames(withStack(new TypeError("x"), RELEASE_STACK))).toBe(
      "index-B1a2_c3D.js:1:2345,Settings-Xy9.js:12:7,index-B1a2_c3D.js:1:99",
    );
  });

  it("has no frames without a stack in the built files", () => {
    expect(bundleFrames(withStack(new Error("x"), "Error: x\n    at http://localhost:1420/src/ui/App.tsx:10:5"))).toBe("none");
    expect(bundleFrames(withStack(new Error("x"), "Error: x\n    at http://tauri.localhost/assets/index-B1.js:1:2?token=abc"))).toBe("none");
    expect(bundleFrames(withStack(new Error("x"), ""))).toBe("none");
    expect(bundleFrames("boom")).toBe("none");
  });

  it("goes to Rust as the type and the frames, never the text of the error", () => {
    reportCrash(withStack(new TypeError("me@gmail.com"), RELEASE_STACK));
    expect(invoke.mock.calls).toEqual([
      ["window_failed", { kind: "TypeError", frames: "index-B1a2_c3D.js:1:2345,Settings-Xy9.js:12:7,index-B1a2_c3D.js:1:99" }],
    ]);
    expect(JSON.stringify(invoke.mock.calls)).not.toContain("me@gmail.com");
  });

  it("does not break the window when Rust cannot take it", async () => {
    const { process } = globalThis as unknown as { process: Record<"on" | "off", (event: string, listener: () => void) => void> };
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    invoke.mockRejectedValue(new Error("no backend"));
    expect(() => reportCrash(new Error("x"))).not.toThrow();
    await new Promise((resolve) => setTimeout(resolve));
    process.off("unhandledRejection", unhandled);
    expect(unhandled).not.toHaveBeenCalled();
  });
});

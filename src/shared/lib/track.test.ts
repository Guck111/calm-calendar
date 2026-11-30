import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ tauri: true, invoke: vi.fn() }));
vi.mock(import("@tauri-apps/api/core"), async (importOriginal) => ({
  ...(await importOriginal()),
  invoke: (...args: unknown[]) => mocks.invoke(...args),
}));
vi.mock(import("../api/bus"), async (importOriginal) => ({
  ...(await importOriginal()),
  get inTauri() {
    return mocks.tauri;
  },
}));

const { track } = await import("./track");

beforeEach(() => {
  mocks.tauri = true;
  mocks.invoke.mockReset();
  mocks.invoke.mockResolvedValue(undefined);
});

describe("anonymous usage statistics from the interface", () => {
  it("hands the event name and its prop to Rust", () => {
    track("event_created", { via: "quick_add" });
    track("settings_changed", { key: "style" });
    expect(mocks.invoke.mock.calls).toEqual([
      ["track", { name: "event_created", props: { via: "quick_add" } }],
      ["track", { name: "settings_changed", props: { key: "style" } }],
    ]);
  });

  it("does nothing in a browser without the app", () => {
    mocks.tauri = false;
    track("event_created", { via: "form" });
    expect(mocks.invoke).not.toHaveBeenCalled();
  });

  it("a failure to count never reaches the window", async () => {
    mocks.invoke.mockRejectedValue(new Error("no backend"));
    expect(() => track("event_created", { via: "form" })).not.toThrow();
    await Promise.resolve();
  });
});

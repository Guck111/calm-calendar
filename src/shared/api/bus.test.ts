// Events between windows: unsubscribing works even while Tauri is still registering the listener
import { afterEach, describe, expect, it, vi } from "vitest";

type Listener = (e: { payload: unknown }) => void;
const listeners: Listener[] = [];
let registered: (off: () => void) => void = () => {};
let refused: (error: unknown) => void = () => {};

vi.mock("@tauri-apps/api/event", () => ({
  emit: vi.fn(),
  // registration ends only when the test says so
  listen: (_name: string, cb: Listener) => {
    listeners.push(cb);
    return new Promise<() => void>((ok, no) => {
      registered = ok;
      refused = no;
    });
  },
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const logUnhandled = vi.hoisted(() => vi.fn());
vi.mock("@/shared/lib/log", () => ({ logUnhandled }));

afterEach(() => {
  vi.unstubAllGlobals();
  listeners.length = 0;
  logUnhandled.mockReset();
});

describe("subscribe", () => {
  it("after unsubscribing, the handler gets no events even if registration hasn't ended", async () => {
    vi.stubGlobal("window", { __TAURI_INTERNALS__: {} });
    vi.resetModules();
    const { subscribe } = await import("./bus");
    const handler = vi.fn();
    const off = vi.fn();
    const unsubscribe = subscribe("events-changed", handler);
    unsubscribe();
    // an event arrives before Tauri finished the registration and removed the listener
    listeners.forEach((l) => l({ payload: { from: "widget" } }));
    registered(off);
    await Promise.resolve();
    await Promise.resolve();
    expect(handler).not.toHaveBeenCalled();
    expect(off).toHaveBeenCalled();
  });

  it("tells once Tauri has registered the listener, so nothing sent from then on is missed", async () => {
    vi.stubGlobal("window", { __TAURI_INTERNALS__: {} });
    vi.resetModules();
    const { subscribe } = await import("./bus");
    const listening = vi.fn();
    subscribe("update-found", vi.fn(), listening);
    await Promise.resolve();
    expect(listening).not.toHaveBeenCalled();
    registered(vi.fn());
    await Promise.resolve();
    await Promise.resolve();
    expect(listening.mock.calls).toEqual([[true]]);

    const late = vi.fn();
    subscribe("update-found", vi.fn(), late)();
    registered(vi.fn());
    await Promise.resolve();
    await Promise.resolve();
    expect(late).not.toHaveBeenCalled();
  });

  it("a listener Tauri refused to register still lets what was sent before be asked for", async () => {
    vi.stubGlobal("window", { __TAURI_INTERNALS__: {} });
    vi.resetModules();
    const { subscribe } = await import("./bus");
    const listening = vi.fn();
    subscribe("update-found", vi.fn(), listening);
    refused(new Error("event.listen not allowed"));
    await Promise.resolve();
    await Promise.resolve();
    expect(listening.mock.calls).toEqual([[false]]);

    const late = vi.fn();
    subscribe("update-found", vi.fn(), late)();
    refused(new Error("event.listen not allowed"));
    await Promise.resolve();
    await Promise.resolve();
    expect(late).not.toHaveBeenCalled();
  });

  it("a listener Tauri refused goes to the log and counts as a window crash, as an unhandled rejection did", async () => {
    vi.stubGlobal("window", { __TAURI_INTERNALS__: {} });
    vi.resetModules();
    const { subscribe } = await import("./bus");
    const error = new Error("event.listen not allowed");
    subscribe("update-found", vi.fn());
    refused(error);
    await Promise.resolve();
    await Promise.resolve();
    expect(logUnhandled).toHaveBeenCalledTimes(1);
    expect(logUnhandled).toHaveBeenCalledWith("listening to update-found was refused", error);

    subscribe("events-changed", vi.fn())();
    refused(error);
    await Promise.resolve();
    await Promise.resolve();
    expect(logUnhandled).toHaveBeenLastCalledWith("listening to events-changed was refused", error);
  });

  it("outside Tauri there is nothing to wait for", async () => {
    vi.resetModules();
    const { subscribe } = await import("./bus");
    const listening = vi.fn();
    subscribe("update-found", vi.fn(), listening);
    expect(listening.mock.calls).toEqual([[false]]);
  });
});

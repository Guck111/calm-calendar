// @vitest-environment jsdom
import { allSettled, fork } from "effector";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  window.matchMedia = () => ({ matches: false, addEventListener: () => {} }) as unknown as MediaQueryList;
  return { track: vi.fn(), listeners: new Map<string, (payload: unknown) => void>() };
});
vi.mock("../shared/lib/sfx", () => ({ createSfx: () => vi.fn() }));
vi.mock("../shared/telemetry", async (real) => ({ ...(await real<object>()), track: mocks.track }));
vi.mock("../shared/api/bus", async (real) => ({
  ...(await real<object>()),
  broadcast: vi.fn(),
  subscribe: (name: string, handler: (payload: unknown) => void) => {
    mocks.listeners.set(name, handler);
    return () => mocks.listeners.delete(name);
  },
}));

const { settleFx } = await import("./calm-hint");
await import("./look");

const store = (key: string, value: unknown) => localStorage.setItem(key, JSON.stringify(value));

beforeEach(() => {
  localStorage.clear();
  mocks.track.mockClear();
});

describe("usage statistics: the look", () => {
  it("is told once the first start is settled, as stored in this app", async () => {
    store("calm.appearance", { style: "calm", accent: "violet", display: "auto", text: "auto" });
    store("calm.theme", "dark");
    store("calm.uiSound", true);
    await allSettled(settleFx, { scope: fork({ handlers: [[settleFx, async () => false]] }) });
    expect(mocks.track.mock.calls).toEqual([["look", { style: "calm", palette: "violet", theme: "dark", sounds: "on" }]]);
  });

  it("a fresh install tells the defaults: Calm in yellow, the theme of the system, no sounds", async () => {
    await allSettled(settleFx, { scope: fork({ handlers: [[settleFx, async () => false]] }) });
    expect(mocks.track.mock.calls).toEqual([["look", { style: "calm", palette: "yellow", theme: "system", sounds: "off" }]]);
  });

  it("is not told when the first start could not be settled: the style on screen is not stored", async () => {
    await allSettled(settleFx, { scope: fork({ handlers: [[settleFx, () => Promise.reject(new Error("no app"))]] }) });
    expect(mocks.track).not.toHaveBeenCalled();
  });

  it("is told again when a window changes the style, the theme or the sounds", async () => {
    store("calm.appearance", { style: "paper", accent: "scarlet", display: "auto", text: "auto" });
    for (const changed of ["appearance-changed", "theme-changed", "ui-sound-changed"]) mocks.listeners.get(changed)?.(null);
    await vi.waitFor(() => expect(mocks.track).toHaveBeenCalledTimes(3));
    expect(new Set(mocks.track.mock.calls.map((call) => JSON.stringify(call)))).toEqual(
      new Set([JSON.stringify(["look", { style: "paper", palette: "scarlet", theme: "system", sounds: "off" }])]),
    );
  });
});

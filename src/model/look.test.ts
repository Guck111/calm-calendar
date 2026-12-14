// @vitest-environment jsdom
import { allSettled, fork, type Effect } from "effector";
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

const store = (key: string, value: unknown) => localStorage.setItem(key, JSON.stringify(value));
const changes = ["appearance-changed", "theme-changed", "ui-sound-changed", "widget-view-changed"];
let settleFx: Effect<void, boolean>;

beforeEach(async () => {
  localStorage.clear();
  mocks.track.mockClear();
  vi.resetModules();
  ({ settleFx } = await import("./calm-hint"));
  await import("./look");
});

describe("usage statistics: the look", () => {
  it("is told once the first start is settled, as stored in this app", async () => {
    store("calm.appearance", { style: "calm", accent: "violet", display: "auto", text: "auto" });
    store("calm.theme", "dark");
    store("calm.uiSound", true);
    store("calm.widgetCompact", true);
    await allSettled(settleFx, { scope: fork({ handlers: [[settleFx, async () => false]] }) });
    expect(mocks.track.mock.calls).toEqual([["look", { style: "calm", palette: "violet", theme: "dark", sounds: "on", widget: "compact" }]]);
  });

  it("a fresh install tells the defaults: Calm in yellow, the theme of the system, no sounds", async () => {
    await allSettled(settleFx, { scope: fork({ handlers: [[settleFx, async () => false]] }) });
    expect(mocks.track.mock.calls).toEqual([["look", { style: "calm", palette: "yellow", theme: "system", sounds: "off", widget: "full" }]]);
  });

  it("an update that never chose a style tells Classic, the style its first start keeps", async () => {
    store("calm.mockEarlierRun", true);
    await settleFx();
    expect(mocks.track.mock.calls).toEqual([["look", { style: "classic", palette: "yellow", theme: "system", sounds: "off", widget: "full" }]]);
  });

  it("a new install tells Calm, the style its first start sets", async () => {
    await settleFx();
    expect(mocks.track.mock.calls).toEqual([["look", { style: "calm", palette: "yellow", theme: "system", sounds: "off", widget: "full" }]]);
  });

  it("is not told when the first start could not be settled: the style on screen is not stored", async () => {
    await allSettled(settleFx, { scope: fork({ handlers: [[settleFx, () => Promise.reject(new Error("no app"))]] }) });
    expect(mocks.track).not.toHaveBeenCalled();
  });

  it("is not told for a change before the first start is settled: the style on screen may not be stored yet", async () => {
    for (const changed of changes) mocks.listeners.get(changed)?.(null);
    await new Promise((resolve) => setTimeout(resolve));
    expect(mocks.track).not.toHaveBeenCalled();
  });

  it("is told again when a window changes the style, the theme, the sounds or the view of the widget", async () => {
    await settleFx();
    mocks.track.mockClear();
    store("calm.appearance", { style: "paper", accent: "scarlet", display: "auto", text: "auto" });
    for (const changed of changes) mocks.listeners.get(changed)?.(null);
    await vi.waitFor(() => expect(mocks.track).toHaveBeenCalledTimes(4));
    expect(new Set(mocks.track.mock.calls.map((call) => JSON.stringify(call)))).toEqual(
      new Set([JSON.stringify(["look", { style: "paper", palette: "scarlet", theme: "system", sounds: "off", widget: "full" }])]),
    );
  });

  it.each([
    ["calm.appearance", { style: "paper", accent: "scarlet" }, { style: "paper", palette: "scarlet" }],
    ["calm.theme", "dark", { theme: "dark" }],
    ["calm.uiSound", true, { sounds: "on" }],
    ["calm.widgetCompact", true, { widget: "compact" }],
  ])("a message that comes before the new %s is not the last word: the stored value is told once it is here", async (key, value, told) => {
    await settleFx();
    for (const changed of changes) mocks.listeners.get(changed)?.(null);
    store(key, value);
    window.dispatchEvent(new StorageEvent("storage", { key }));
    await vi.waitFor(() => expect(mocks.track).toHaveBeenLastCalledWith("look", expect.objectContaining(told)));
  });
});

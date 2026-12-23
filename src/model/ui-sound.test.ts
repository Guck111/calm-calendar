// @vitest-environment jsdom
// Quiet UI sounds: the setting (off by default, stored, followed by every window) and which action plays which sound
import { allSettled, fork } from "effector";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  window.matchMedia = () => ({ matches: false, addEventListener: () => {} }) as unknown as MediaQueryList;
  return {
  played: vi.fn(),
  sent: vi.fn(),
    listeners: new Map<string, (payload: unknown) => void>(),
  };
});
vi.mock("@/shared/lib/sfx", () => ({ createSfx: () => mocks.played }));
vi.mock("@/shared/api/bus", async (real) => ({
  ...(await real<object>()),
  broadcast: mocks.sent,
  subscribe: (name: string, handler: (payload: unknown) => void) => {
    mocks.listeners.set(name, handler);
    return () => mocks.listeners.delete(name);
  },
}));

const KEY = "calm.uiSound";

const load = async (stored?: unknown) => {
  localStorage.clear();
  if (stored !== undefined) localStorage.setItem(KEY, JSON.stringify(stored));
  vi.resetModules();
  const model = await import("./ui-sound");
  model.followUiSound();
  const tasks = await import("./tasks-changes");
  await import("./tasks-reading");
  await import("./tasks-shared");
  return { ...model, ...tasks };
};

beforeEach(() => {
  mocks.played.mockClear();
  mocks.sent.mockClear();
  mocks.listeners.clear();
});
afterEach(() => localStorage.clear());

describe("the sound setting", () => {
  it("is off by default and when the stored value is not a yes", async () => {
    expect(fork().getState((await load()).$uiSound)).toBe(false);
    expect(fork().getState((await load("on")).$uiSound)).toBe(false);
    expect(fork().getState((await load(true)).$uiSound)).toBe(true);
  });

  it("a change is stored and sent to the other windows", async () => {
    const { $uiSound, uiSoundToggled } = await load();
    const scope = fork();
    await allSettled(uiSoundToggled, { scope, params: true });
    expect(scope.getState($uiSound)).toBe(true);
    expect(JSON.parse(localStorage.getItem(KEY) ?? "null")).toBe(true);
    expect(mocks.sent).toHaveBeenCalledTimes(1);
    await allSettled(uiSoundToggled, { scope, params: false });
    expect(JSON.parse(localStorage.getItem(KEY) ?? "null")).toBe(false);
    expect(mocks.sent.mock.calls).toEqual([["ui-sound-changed"], ["ui-sound-changed"]]);
  });

  it("follows what another window stored, silently and without sending it back", async () => {
    const { $uiSound } = await load();
    const changed = mocks.listeners.get("ui-sound-changed");
    localStorage.setItem(KEY, "true");
    changed?.(true);
    expect($uiSound.getState()).toBe(true);
    localStorage.setItem(KEY, JSON.stringify("yes"));
    changed?.("yes");
    expect($uiSound.getState()).toBe(false);
    expect(mocks.sent).not.toHaveBeenCalled();
    expect(mocks.played).not.toHaveBeenCalled();
  });

  it("a late echo of an earlier change does not undo a later one", async () => {
    const { $uiSound } = await load();
    const changed = mocks.listeners.get("ui-sound-changed");
    // turned on and off quickly: the echo of "on" comes after "off" was stored
    localStorage.setItem(KEY, "false");
    changed?.(true);
    expect($uiSound.getState()).toBe(false);
  });

  it("turning sounds on plays a switch, so the choice is heard; turning them off is silent", async () => {
    const { uiSoundToggled } = await load();
    const scope = fork();
    await allSettled(uiSoundToggled, { scope, params: true });
    expect(mocks.played.mock.calls).toEqual([["switch"]]);
    await allSettled(uiSoundToggled, { scope, params: false });
    expect(mocks.played).toHaveBeenCalledTimes(1);
  });
});

describe("which action plays which sound", () => {
  it("a sound asked for plays only while sounds are on", async () => {
    const { $uiSound, soundPlayed } = await load();
    await allSettled(soundPlayed, { scope: fork(), params: "pick" });
    expect(mocks.played).not.toHaveBeenCalled();
    const on = fork({ values: [[$uiSound, true]] });
    await allSettled(soundPlayed, { scope: on, params: "pick" });
    await allSettled(soundPlayed, { scope: on, params: "tick" });
    await allSettled(soundPlayed, { scope: on, params: "drop" });
    expect(mocks.played.mock.calls).toEqual([["pick"], ["tick"], ["drop"]]);
  });

  it("ticking a task plays a switch", async () => {
    const { $uiSound, taskToggled } = await load();
    await allSettled(taskToggled, { scope: fork(), params: "a" });
    expect(mocks.played).not.toHaveBeenCalled();
    await allSettled(taskToggled, { scope: fork({ values: [[$uiSound, true]] }), params: "a" });
    expect(mocks.played.mock.calls).toEqual([["switch"]]);
  });
});

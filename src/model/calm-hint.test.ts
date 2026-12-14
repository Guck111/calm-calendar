// @vitest-environment jsdom
import { allSettled, createWatch, fork } from "effector";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_APPEARANCE } from "../shared/lib/appearance";
import { broadcast } from "../shared/api/bus";
import { logError } from "../shared/lib/log";
import { fetchStatusFx, appStarted } from "./auth";
import { $calmHintDue, $calmHintOpen, calmHintClosed, calmHintOpened, calmHintSeen, settleFirstStart, settleFx, showLookFx, styleChanged } from "./calm-hint";
import { $ratingOpen, $ratingState } from "./rating";
import { checkStoreFx } from "./store-build";
import { updateFound, updateLater } from "./update";
import { $settingsDialogOpen, openSettingsFx } from "./settings-window";
import { $statsNoticeKnown, checkNoticeFx } from "./stats-notice";
import { minuteTicked } from "./view";
import { welcomeClosed } from "./welcome";

const track = vi.hoisted(() => vi.fn());
vi.mock("../shared/telemetry", async (real) => ({ ...(await real<object>()), track }));
vi.mock("../shared/lib/log", async (real) => ({ ...(await real<object>()), logError: vi.fn() }));
const listeners = vi.hoisted(() => new Map<string, () => void>());
vi.mock("../shared/api/bus", async (real) => ({
  ...(await real<object>()),
  broadcast: vi.fn(),
  subscribe: (name: string, handler: () => void) => {
    listeners.set(name, handler);
    return () => listeners.delete(name);
  },
}));

const stored = (key: string): unknown => JSON.parse(localStorage.getItem(key) ?? "null");
const store = (key: string, value: unknown) => localStorage.setItem(key, JSON.stringify(value));

beforeEach(() => {
  localStorage.clear();
  track.mockClear();
});

describe("the first start of a version with Calm", () => {
  it("a new install starts on Calm and never gets the card", async () => {
    expect(await settleFirstStart(async () => true)).toBe(false);
    expect(stored("calm.appearance")).toEqual(DEFAULT_APPEARANCE);
    expect(stored("calm.calmHint")).toBe(false);
  });

  it("an update that never chose a style stays on Classic and gets the card", async () => {
    expect(await settleFirstStart(async () => false)).toBe(true);
    expect(stored("calm.appearance")).toEqual({ ...DEFAULT_APPEARANCE, style: "classic" });
    expect(stored("calm.calmHint")).toBe(true);
  });

  it("an update keeps the style it chose and gets the card too", async () => {
    store("calm.appearance", { style: "paper", display: "auto", text: "inter" });
    expect(await settleFirstStart(async () => false)).toBe(true);
    expect(stored("calm.appearance")).toEqual({ style: "paper", display: "auto", text: "inter" });
  });

  it("later starts keep what the first one decided without asking the app", async () => {
    const firstRun = vi.fn(async () => false);
    store("calm.appearance", { style: "paper", display: "auto", text: "auto" });
    store("calm.calmHint", true);
    expect(await settleFirstStart(firstRun)).toBe(true);
    store("calm.calmHint", false);
    expect(await settleFirstStart(firstRun)).toBe(false);
    expect(firstRun).not.toHaveBeenCalled();
  });

  it("a new install later counts as an earlier run, still without the card and on its own style", async () => {
    await settleFirstStart(async () => true);
    expect(await settleFirstStart(async () => false)).toBe(false);
    expect(stored("calm.appearance")).toEqual(DEFAULT_APPEARANCE);
  });

  it("a card already answered stays answered when only the style is missing", async () => {
    store("calm.calmHint", false);
    expect(await settleFirstStart(async () => false)).toBe(false);
    expect(stored("calm.appearance")).toEqual({ ...DEFAULT_APPEARANCE, style: "classic" });
    expect(stored("calm.calmHint")).toBe(false);
  });

  it("the first run is asked about whenever the style or the answer is missing", async () => {
    store("calm.appearance", { ...DEFAULT_APPEARANCE, style: "paper" });
    expect(await settleFirstStart(async () => true)).toBe(false);
    localStorage.removeItem("calm.appearance");
    await settleFirstStart(async () => true);
    expect(stored("calm.appearance")).toEqual(DEFAULT_APPEARANCE);
  });

  it.each([true, null])("Calm chosen before the card could show takes it away for good (%s was stored)", async (kept) => {
    store("calm.appearance", DEFAULT_APPEARANCE);
    store("calm.calmHint", kept);
    expect(await settleFirstStart(async () => false)).toBe(false);
    store("calm.appearance", { ...DEFAULT_APPEARANCE, style: "paper" });
    expect(await settleFirstStart(async () => false)).toBe(false);
  });

  it("asks the app itself, played in the browser by the update switch", async () => {
    store("calm.mockEarlierRun", true);
    expect(await settleFx()).toBe(true);
    expect(stored("calm.appearance")).toEqual({ ...DEFAULT_APPEARANCE, style: "classic" });
  });

  it("decides nothing when the app cannot say, so the next start asks again", async () => {
    await expect(settleFirstStart(() => Promise.reject(new Error("no app")))).rejects.toThrow("no app");
    expect(localStorage.length).toBe(0);
  });
});

type Start = { due?: boolean | Promise<boolean>; welcome?: boolean; notice?: boolean | Promise<boolean> };

const prepare = async ({ due = true, welcome = false, notice = false }: Start) => {
  const opened: number[] = [];
  const looked: number[] = [];
  const scope = fork({
    handlers: [
      [fetchStatusFx, async () => ({ clientSource: "build", accounts: [] })],
      [showLookFx, () => void looked.push(1)],
      [settleFx, () => due],
      [checkNoticeFx, () => notice],
      [checkStoreFx, () => true],
      [openSettingsFx, () => void opened.push(1)],
    ] as never,
    values: [[$ratingState, { since: "2026-11-01", answered: false }]] as never,
  });
  if (!welcome) await allSettled(welcomeClosed, { scope });
  await allSettled(minuteTicked, { scope, params: new Date(2026, 11, 9, 12) });
  return { scope, opened, looked, open: () => scope.getState($calmHintOpen) };
};

const setup = async (start: Start = {}) => {
  const prepared = await prepare(start);
  await allSettled(appStarted, { scope: prepared.scope });
  return prepared;
};

describe("the card about Calm", () => {
  it("shows at start when it is due and not otherwise", async () => {
    expect((await setup()).open()).toBe(true);
    expect((await setup({ due: false })).open()).toBe(false);
  });

  it("waits for the first-start card and the statistics notice, one corner card at a time", async () => {
    expect((await setup({ welcome: true })).open()).toBe(false);
    expect((await setup({ notice: true })).open()).toBe(false);
  });

  it.each([
    ["has no notice", (answer: (due: boolean) => void) => answer(false)],
    ["cannot say", (_: unknown, refuse: (e: Error) => void) => refuse(new Error("no app"))],
  ])("no corner card comes until the app says about the statistics notice; this one comes when it %s", async (_, settle) => {
    let settleNotice = () => {};
    const notice = new Promise<boolean>((resolve, reject) => (settleNotice = () => settle(resolve, reject)));
    const { scope, open } = await prepare({ notice });
    void allSettled(appStarted, { scope });
    await vi.waitFor(() => expect(scope.getState($calmHintDue)).toBe(true));
    expect(open()).toBe(false);
    expect(scope.getState($ratingOpen)).toBe(false);
    settleNotice();
    await allSettled(scope);
    expect(open()).toBe(true);
  });

  it("waits while the corner offers an update, and shows after Later", async () => {
    const { scope, open } = await setup();
    await allSettled(updateFound, { scope, params: "0.20.1" });
    expect(open()).toBe(false);
    await allSettled(updateLater, { scope });
    expect(open()).toBe(true);
  });

  it("the rating card waits for it", async () => {
    const { scope } = await setup();
    expect(scope.getState($ratingOpen)).toBe(false);
    await allSettled(calmHintClosed, { scope });
    expect(scope.getState($ratingOpen)).toBe(true);
  });

  it.each([
    ["is due", (answer: (due: boolean) => void) => answer(true), false],
    ["is not due", (answer: (due: boolean) => void) => answer(false), true],
    ["cannot be decided", (_: unknown, refuse: (e: Error) => void) => refuse(new Error("no app")), true],
  ])("the rating card waits until it is known whether this one %s", async (_, settle, rated) => {
    let settleStart = () => {};
    const due = new Promise<boolean>((resolve, reject) => (settleStart = () => settle(resolve, reject)));
    const { scope } = await prepare({ due });
    const shown = vi.fn();
    createWatch({ unit: $ratingOpen, scope, fn: shown });
    void allSettled(appStarted, { scope });
    await vi.waitFor(() => expect(scope.getState($statsNoticeKnown)).toBe(true));
    expect(scope.getState($ratingOpen)).toBe(false);
    settleStart();
    await allSettled(scope);
    expect(shown.mock.calls.flat()).toEqual(rated ? [true] : []);
  });

  it("closing it hides it for good", async () => {
    store("calm.calmHint", true);
    const { scope, open, opened, looked } = await setup();
    await allSettled(calmHintClosed, { scope });
    expect(open()).toBe(false);
    expect(stored("calm.calmHint")).toBe(false);
    expect(opened).toEqual([]);
    expect(looked).toEqual([]);
    expect(scope.getState($settingsDialogOpen)).toBe(false);
  });

  it("Calm chosen in Settings hides it for good and counts as no answer; another style leaves it", async () => {
    store("calm.calmHint", true);
    const { scope, open } = await setup();
    store("calm.appearance", { ...DEFAULT_APPEARANCE, style: "paper" });
    await allSettled(styleChanged, { scope });
    expect(open()).toBe(true);
    store("calm.appearance", DEFAULT_APPEARANCE);
    await allSettled(styleChanged, { scope });
    expect(open()).toBe(false);
    expect(stored("calm.calmHint")).toBe(false);
    expect(track).not.toHaveBeenCalled();
  });

  it.each([
    ["a message", () => listeners.get("appearance-changed")?.()],
    ["the storage", () => void window.dispatchEvent(new StorageEvent("storage", { key: "calm.appearance" }))],
  ])("Calm chosen on the sign-in screen, where the card is not drawn, hides it too: told by %s", async (_, tell) => {
    store("calm.mockEarlierRun", true);
    await settleFx();
    expect($calmHintDue.getState()).toBe(true);
    store("calm.appearance", DEFAULT_APPEARANCE);
    tell();
    expect($calmHintDue.getState()).toBe(false);
    expect(stored("calm.calmHint")).toBe(false);
  });

  it("a start the app could not settle is logged and shows no card", async () => {
    const scope = fork({
      handlers: [
        [fetchStatusFx, async () => ({ clientSource: "build", accounts: [] })],
        [settleFx, () => Promise.reject(new Error("no app"))],
      ] as never,
    });
    await allSettled(appStarted, { scope });
    expect(scope.getState($calmHintOpen)).toBe(false);
    expect(logError).toHaveBeenCalledWith("the first start of the Calm style was not settled", new Error("no app"));
  });

  it("“Open Settings” opens them on Appearance and hides the card for good", async () => {
    store("calm.calmHint", true);
    const { scope, open, opened, looked } = await setup();
    await allSettled(calmHintOpened, { scope });
    expect(open()).toBe(false);
    expect(stored("calm.calmHint")).toBe(false);
    expect(scope.getState($settingsDialogOpen)).toBe(true);
    expect(opened).toEqual([]);
    expect(looked).toEqual([1]);
  });

  it("usage statistics count that it was seen, once a run, and how it was answered", async () => {
    const { scope } = await setup();
    expect(track).not.toHaveBeenCalled();
    await allSettled(calmHintSeen, { scope });
    await allSettled(calmHintSeen, { scope });
    await allSettled(calmHintOpened, { scope });
    await allSettled(calmHintClosed, { scope });
    expect(track.mock.calls).toEqual([
      ["calm_hint", { action: "shown" }],
      ["calm_hint", { action: "open" }],
      ["calm_hint", { action: "close" }],
    ]);
  });

  it("an open settings window is told to turn to Appearance", async () => {
    await showLookFx();
    expect(broadcast).toHaveBeenCalledWith("settings-section", "look");
  });
});

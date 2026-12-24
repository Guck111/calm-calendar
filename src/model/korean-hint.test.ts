// @vitest-environment jsdom
import { allSettled, createWatch, fork } from "effector";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { logError } from "@/shared/lib/log";
import { track } from "@/shared/telemetry";
import { appStarted, fetchStatusFx } from "./auth";
import { calmHintClosed, settleFx } from "./calm-hint";
import {
  $koreanHintDue,
  $koreanHintOpen,
  koreanHintClosed,
  koreanHintOpened,
  settleKoreanFx,
  settleKoreanHint,
} from "./korean-hint";
import { $ratingOpen, $ratingState } from "./rating";
import { $settingsDialogOpen, $settingsDialogSection } from "./settings-window";
import { checkNoticeFx } from "./stats-notice";
import { checkStoreFx } from "./store-build";
import { updateFound, updateLater } from "./update";
import { minuteTicked } from "./view";
import { welcomeClosed } from "./welcome";

vi.mock("@/shared/telemetry", async (real) => ({ ...(await real<object>()), track: vi.fn() }));
vi.mock("@/shared/lib/log", async (real) => ({ ...(await real<object>()), logError: vi.fn() }));
const listeners = vi.hoisted(() => new Map<string, () => void>());
vi.mock("@/shared/api/bus", async (real) => ({
  ...(await real<object>()),
  subscribe: (name: string, handler: () => void) => {
    listeners.set(name, handler);
    return () => listeners.delete(name);
  },
}));

const KEY = "calm.koreanHint";
const stored = (key: string): unknown => JSON.parse(localStorage.getItem(key) ?? "null");
const store = (key: string, value: unknown) => localStorage.setItem(key, JSON.stringify(value));

const updated = async () => false;
const newInstall = async () => true;
const refuse = () => Promise.reject(new Error("no app"));
const settle = (firstRun: () => Promise<boolean>, languages = ["ko-KR", "en-US"]) => settleKoreanHint({ firstRun, languages: async () => languages });

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  vi.spyOn(navigator, "languages", "get").mockReturnValue(["en-US", "ko-KR"]);
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("who gets the card about Korean", () => {
  it.each([
    ["Windows is in Korean and so is the app", "system", ["ko-KR", "en-US"], true],
    ["Korean is one more language of Windows", "system", ["en-US", "ko"], true],
    ["another language was chosen in the app", "en", ["ko-KR", "en-US"], true],
    ["the saved language is damaged", { ko: 1 }, ["ko-KR"], true],
    ["Korean was chosen in the app already", "ko", ["ko-KR"], false],
    ["Windows has no Korean", "system", ["ja-JP", "en-US"], false],
    ["another language of Windows only begins like Korean", "system", ["kok-IN", "en-US"], false],
  ])("after an update, %s", async (_, setting, languages, due) => {
    store("calm.lang", setting);
    expect(await settle(updated, languages)).toBe(due);
    expect(stored(KEY)).toBe(due);
  });

  it("a new install never gets it, at later starts neither", async () => {
    expect(await settle(newInstall)).toBe(false);
    expect(await settle(updated)).toBe(false);
  });

  it("Korean added to Windows after the first start brings no card, and Windows is not asked again", async () => {
    await settle(updated, ["en-US"]);
    const languages = vi.fn(async () => ["ko-KR"]);
    expect(await settleKoreanHint({ firstRun: updated, languages })).toBe(false);
    expect(languages).not.toHaveBeenCalled();
  });

  it("not answered, it comes again at the next start without asking for the first run, while Windows has Korean", async () => {
    await settle(updated);
    const firstRun = vi.fn(updated);
    expect(await settle(firstRun)).toBe(true);
    expect(firstRun).not.toHaveBeenCalled();
    expect(await settle(firstRun, ["en-US"])).toBe(false);
    expect(stored(KEY)).toBe(false);
  });

  it.each([["yes"], [{}], [1]])("a damaged answer (%o) is decided anew", async (value) => {
    store(KEY, value);
    expect(await settle(newInstall)).toBe(false);
    store(KEY, value);
    expect(await settle(updated)).toBe(true);
  });

  it.each([
    ["the first run", { firstRun: refuse, languages: async () => ["ko-KR"] }],
    ["the languages", { firstRun: updated, languages: refuse }],
  ])("decides nothing when the app cannot say %s, so the next start asks again", async (_, asks) => {
    await expect(settleKoreanHint(asks)).rejects.toThrow("no app");
    expect(stored(KEY)).toBeNull();
  });
});

type Start = { due?: boolean | Promise<boolean>; calm?: boolean; welcome?: boolean; notice?: boolean };

const setup = async ({ due = true, calm = false, welcome = false, notice = false }: Start = {}) => {
  store(KEY, true);
  const scope = fork({
    handlers: [
      [fetchStatusFx, async () => ({ clientSource: "build", accounts: [] })],
      [settleFx, () => calm],
      [settleKoreanFx, () => due],
      [checkNoticeFx, () => notice],
      [checkStoreFx, () => true],
    ] as never,
    values: [[$ratingState, { since: "2026-11-01", answered: false }]] as never,
  });
  if (!welcome) await allSettled(welcomeClosed, { scope });
  await allSettled(minuteTicked, { scope, params: new Date(2026, 11, 24, 12) });
  const rated = vi.fn();
  createWatch({ unit: $ratingOpen, scope, fn: rated });
  void allSettled(appStarted, { scope });
  await new Promise((resolve) => setTimeout(resolve));
  return { scope, rated, open: () => scope.getState($koreanHintOpen) };
};

describe("the card about Korean", () => {
  it("shows at start when it is due and not otherwise", async () => {
    expect((await setup()).open()).toBe(true);
    expect((await setup({ due: false })).open()).toBe(false);
  });

  it("asks the app itself, played in the browser by the update switch", async () => {
    store("calm.mockEarlierRun", true);
    expect(await settleKoreanFx()).toBe(true);
  });

  it("waits for the first-start card and the statistics notice", async () => {
    expect((await setup({ welcome: true })).open()).toBe(false);
    expect((await setup({ notice: true })).open()).toBe(false);
  });

  it("waits for the card about Calm and comes after it", async () => {
    const { scope, open } = await setup({ calm: true });
    expect(open()).toBe(false);
    await allSettled(calmHintClosed, { scope });
    expect(open()).toBe(true);
  });

  it("waits while the corner offers an update, and shows after Later", async () => {
    const { scope, open } = await setup();
    await allSettled(updateFound, { scope, params: "0.22.0" });
    expect(open()).toBe(false);
    await allSettled(updateLater, { scope });
    expect(open()).toBe(true);
  });

  it("the rating card waits for its answer", async () => {
    const { scope, rated } = await setup();
    expect(rated).not.toHaveBeenCalled();
    await allSettled(koreanHintClosed, { scope });
    expect(rated).toHaveBeenLastCalledWith(true);
  });

  it("the rating card waits until it is known whether this one is due", async () => {
    let decide = (_: boolean) => {};
    const { scope, rated } = await setup({ due: new Promise<boolean>((resolve) => (decide = resolve)) });
    expect(rated).not.toHaveBeenCalled();
    decide(false);
    await allSettled(scope);
    expect(rated).toHaveBeenLastCalledWith(true);
  });

  it("closing it hides it for good and changes nothing else", async () => {
    const { scope, open } = await setup();
    await allSettled(koreanHintClosed, { scope });
    expect(open()).toBe(false);
    expect(stored(KEY)).toBe(false);
    expect(stored("calm.lang")).toBeNull();
    expect(scope.getState($settingsDialogOpen)).toBe(false);
  });

  it("“Open the language setting” opens Settings on Calendar, leaves the language and hides it for good", async () => {
    const { scope, open } = await setup();
    await allSettled(koreanHintOpened, { scope });
    expect(open()).toBe(false);
    expect(stored(KEY)).toBe(false);
    expect(scope.getState($settingsDialogOpen)).toBe(true);
    expect(scope.getState($settingsDialogSection)).toBe("calendar");
    expect(stored("calm.lang")).toBeNull();
  });

  it.each([
    ["a message", () => listeners.get("lang-changed")?.()],
    ["the storage", () => void window.dispatchEvent(new StorageEvent("storage", { key: "calm.lang" }))],
  ])("a language chosen in Settings hides it for good: told by %s", async (_, tell) => {
    store("calm.mockEarlierRun", true);
    await settleKoreanFx();
    expect($koreanHintDue.getState()).toBe(true);
    tell();
    expect($koreanHintDue.getState()).toBe(false);
    expect(stored(KEY)).toBe(false);
  });

  it("a language chosen before the first start is settled leaves it undecided", () => {
    listeners.get("lang-changed")?.();
    expect(stored(KEY)).toBeNull();
  });

  it("a start the app could not settle is logged, shows no card and holds up no other", async () => {
    const error = new Error("no app");
    const { open, rated } = await setup({ due: Promise.reject(error) });
    expect(open()).toBe(false);
    expect(rated).toHaveBeenLastCalledWith(true);
    expect(logError).toHaveBeenCalledWith("whether to tell about Korean was not settled", error);
  });

  it("sends nothing to usage statistics", async () => {
    const { scope } = await setup();
    vi.mocked(track).mockClear();
    await allSettled(koreanHintOpened, { scope });
    await allSettled(koreanHintClosed, { scope });
    expect(track).not.toHaveBeenCalled();
  });
});

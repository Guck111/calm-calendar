// @vitest-environment jsdom
import { allSettled, createWatch, fork } from "effector";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { broadcast } from "@/shared/api/bus";
import { lang, setLang } from "@/shared/i18n";
import { logError } from "@/shared/lib/log";
import { track } from "@/shared/telemetry";
import { appStarted, fetchStatusFx } from "./auth";
import { calmHintClosed, settleFx } from "./calm-hint";
import {
  $koreanHint,
  $koreanHintOpen,
  koreanChosen,
  koreanHintClosed,
  languageSettingOpened,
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
  broadcast: vi.fn(),
  subscribe: (name: string, handler: () => void) => {
    listeners.set(name, handler);
    return () => listeners.delete(name);
  },
}));

const KEY = "calm.koreanHint";
const stored = (key: string): unknown => JSON.parse(localStorage.getItem(key) ?? "null");
const store = (key: string, value: unknown) => localStorage.setItem(key, JSON.stringify(value));
const windowsLanguages = (...tags: string[]) => vi.spyOn(navigator, "languages", "get").mockReturnValue(tags);

const updated = async () => false;
const newInstall = async () => true;

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  windowsLanguages("ko-KR", "en-US");
  setLang("en");
});
afterEach(() => {
  vi.restoreAllMocks();
  setLang("ru");
});

describe("who gets the card about Korean", () => {
  it.each([
    ["the app follows Windows, Korean is first there", "system", ["ko-KR", "en-US"], "switched"],
    ["the app follows Windows, the languages before Korean have no translation", "system", ["it-IT", "ko"], "switched"],
    ["the app follows Windows, another translated language is first", "system", ["en-US", "ko-KR"], "offered"],
    ["English was chosen by hand", "en", ["ko-KR", "en-US"], "offered"],
    ["Korean was chosen by hand already", "ko", ["ko-KR"], null],
    ["Windows has no Korean", "system", ["ja-JP", "en-US"], null],
    ["another language of Windows only begins like Korean", "system", ["kok-IN", "en-US"], null],
    ["the saved language is damaged, so the app follows Windows", { ko: 1 }, ["ko-KR"], "switched"],
  ])("after an update, %s", async (_, setting, languages, hint) => {
    store("calm.lang", setting);
    windowsLanguages(...languages);
    expect(await settleKoreanHint(updated)).toBe(hint);
    expect(stored(KEY)).toBe(hint !== null);
  });

  it("a new install never gets it, at later starts neither", async () => {
    expect(await settleKoreanHint(newInstall)).toBeNull();
    expect(await settleKoreanHint(updated)).toBeNull();
  });

  it("Korean added to Windows after the first start brings no card", async () => {
    windowsLanguages("en-US");
    await settleKoreanHint(updated);
    windowsLanguages("ko-KR");
    expect(await settleKoreanHint(updated)).toBeNull();
  });

  it("not answered, it comes again at the next start without asking the app, by the languages of that day", async () => {
    await settleKoreanHint(updated);
    const firstRun = vi.fn(updated);
    windowsLanguages("en-US", "ko-KR");
    expect(await settleKoreanHint(firstRun)).toBe("offered");
    expect(firstRun).not.toHaveBeenCalled();
    windowsLanguages("en-US");
    expect(await settleKoreanHint(firstRun)).toBeNull();
    expect(stored(KEY)).toBe(false);
  });

  it.each([["yes"], [{}], [1]])("a damaged answer (%o) is decided anew", async (value) => {
    store(KEY, value);
    expect(await settleKoreanHint(newInstall)).toBeNull();
    store(KEY, value);
    expect(await settleKoreanHint(updated)).toBe("switched");
  });

  it("decides nothing when the app cannot say, so the next start asks again", async () => {
    await expect(settleKoreanHint(() => Promise.reject(new Error("no app")))).rejects.toThrow("no app");
    expect(stored(KEY)).toBeNull();
  });
});

type Start = { hint?: "switched" | "offered" | null | Promise<null>; calm?: boolean; welcome?: boolean; notice?: boolean };

const setup = async ({ hint = "switched", calm = false, welcome = false, notice = false }: Start = {}) => {
  store(KEY, true);
  const scope = fork({
    handlers: [
      [fetchStatusFx, async () => ({ clientSource: "build", accounts: [] })],
      [settleFx, () => calm],
      [settleKoreanFx, () => hint],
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
    expect((await setup()).open()).toBe("switched");
    expect((await setup({ hint: "offered" })).open()).toBe("offered");
    expect((await setup({ hint: null })).open()).toBeNull();
  });

  it("asks the app itself, played in the browser by the update switch", async () => {
    store("calm.mockEarlierRun", true);
    expect(await settleKoreanFx()).toBe("switched");
  });

  it("waits for the first-start card and the statistics notice", async () => {
    expect((await setup({ welcome: true })).open()).toBeNull();
    expect((await setup({ notice: true })).open()).toBeNull();
  });

  it("waits for the card about Calm and comes after it", async () => {
    const { scope, open } = await setup({ calm: true });
    expect(open()).toBeNull();
    await allSettled(calmHintClosed, { scope });
    expect(open()).toBe("switched");
  });

  it("waits while the corner offers an update, and shows after Later", async () => {
    const { scope, open } = await setup();
    await allSettled(updateFound, { scope, params: "0.22.0" });
    expect(open()).toBeNull();
    await allSettled(updateLater, { scope });
    expect(open()).toBe("switched");
  });

  it("the rating card waits for its answer", async () => {
    const { scope, rated } = await setup();
    expect(rated).not.toHaveBeenCalled();
    await allSettled(koreanHintClosed, { scope });
    expect(rated).toHaveBeenLastCalledWith(true);
  });

  it("the rating card waits until it is known whether this one is due", async () => {
    let settle = (_: null) => {};
    const { scope, rated } = await setup({ hint: new Promise<null>((resolve) => (settle = resolve)) });
    expect(rated).not.toHaveBeenCalled();
    settle(null);
    await allSettled(scope);
    expect(rated).toHaveBeenLastCalledWith(true);
  });

  it("closing it hides it for good and changes nothing else", async () => {
    const { scope, open } = await setup();
    await allSettled(koreanHintClosed, { scope });
    expect(open()).toBeNull();
    expect(stored(KEY)).toBe(false);
    expect(stored("calm.lang")).toBeNull();
    expect(scope.getState($settingsDialogOpen)).toBe(false);
  });

  it("“Open the language setting” opens Settings on Calendar and hides it for good", async () => {
    const { scope, open } = await setup();
    await allSettled(languageSettingOpened, { scope });
    expect(open()).toBeNull();
    expect(stored(KEY)).toBe(false);
    expect(scope.getState($settingsDialogOpen)).toBe(true);
    expect(scope.getState($settingsDialogSection)).toBe("calendar");
  });

  it("“Switch to Korean” turns the app and its other windows Korean at once and hides it for good", async () => {
    const { scope, open } = await setup({ hint: "offered" });
    await allSettled(koreanChosen, { scope });
    expect(lang).toBe("ko");
    expect(stored("calm.lang")).toBe("ko");
    expect(broadcast).toHaveBeenCalledWith("lang-changed", "ko");
    expect(open()).toBeNull();
    expect(stored(KEY)).toBe(false);
    expect(scope.getState($settingsDialogOpen)).toBe(false);
  });

  it.each([
    ["a message", () => listeners.get("lang-changed")?.()],
    ["the storage", () => void window.dispatchEvent(new StorageEvent("storage", { key: "calm.lang" }))],
  ])("a language chosen in Settings hides it for good: told by %s", async (_, tell) => {
    store("calm.mockEarlierRun", true);
    await settleKoreanFx();
    expect($koreanHint.getState()).toBe("switched");
    tell();
    expect($koreanHint.getState()).toBeNull();
    expect(stored(KEY)).toBe(false);
  });

  it("a language chosen before the first start is settled leaves it undecided", () => {
    listeners.get("lang-changed")?.();
    expect(stored(KEY)).toBeNull();
  });

  it("a start the app could not settle is logged, shows no card and holds up no other", async () => {
    const error = new Error("no app");
    const { open, rated } = await setup({ hint: Promise.reject(error) });
    expect(open()).toBeNull();
    expect(rated).toHaveBeenLastCalledWith(true);
    expect(logError).toHaveBeenCalledWith("whether to tell about Korean was not settled", error);
  });

  it("sends nothing to usage statistics", async () => {
    const { scope } = await setup({ hint: "offered" });
    vi.mocked(track).mockClear();
    await allSettled(koreanChosen, { scope });
    await allSettled(languageSettingOpened, { scope });
    await allSettled(koreanHintClosed, { scope });
    expect(track).not.toHaveBeenCalled();
  });
});

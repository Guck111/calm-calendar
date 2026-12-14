// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { allSettled, fork, type Scope } from "effector";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { $calmHintDue } from "../model/calm-hint";
import { openSettingsFx } from "../model/settings-window";
import { $statsNoticeKnown } from "../model/stats-notice";
import { $welcomeOpen, welcomeClosed } from "../model/welcome";
import { setLang } from "../shared/i18n";
import { renderIn } from "./app-scope.test-utils";
import { CalmHint } from "./CalmHint";

const track = vi.hoisted(() => vi.fn());
const listeners = vi.hoisted(() => new Map<string, () => void>());
vi.mock("../shared/api/bus", async (real) => ({
  ...(await real<object>()),
  inTauri: true,
  subscribe: (name: string, handler: () => void) => {
    listeners.set(name, handler);
    return () => listeners.delete(name);
  },
}));
vi.mock("../shared/telemetry", async (real) => ({ ...(await real<object>()), track }));

const visibility = (state: DocumentVisibilityState) => {
  Object.defineProperty(document, "visibilityState", { value: state, configurable: true });
  document.dispatchEvent(new Event("visibilitychange"));
};

beforeEach(() => {
  setLang("en");
  localStorage.clear();
  track.mockClear();
  visibility("visible");
});
afterEach(() => {
  cleanup();
  setLang("ru");
});

const show = (due = true, welcome = false) => {
  const openSettings = vi.fn(async () => {});
  const scope: Scope = fork({
    values: [[$calmHintDue, due], [$welcomeOpen, welcome], [$statsNoticeKnown, true]] as never,
    handlers: [[openSettingsFx, openSettings]] as never,
  });
  renderIn(scope, <CalmHint />);
  return { openSettings, scope };
};

const card = () => screen.queryByRole("complementary", { name: "A new style: Calm" });

describe("card about the Calm style", () => {
  it("a corner card, not a dialog, says the style stayed and where Calm is", () => {
    show();
    expect(card()?.tagName).toBe("ASIDE");
    expect(
      screen.getByText("Soft light and three palettes: yellow, scarlet and violet. Your style stays as it was. To try Calm, open Settings (Appearance)."),
    ).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("usage statistics count it as shown once it is on a visible window, once a run", () => {
    visibility("hidden");
    show();
    expect(track).not.toHaveBeenCalled();
    visibility("visible");
    visibility("hidden");
    visibility("visible");
    expect(track.mock.calls).toEqual([["calm_hint", { action: "shown" }]]);
  });

  it("usage statistics count it as shown at once when the window is visible", () => {
    show();
    expect(track.mock.calls).toEqual([["calm_hint", { action: "shown" }]]);
  });

  it("usage statistics count it as shown when it comes up after another card", async () => {
    const { scope } = show(true, true);
    expect(track).not.toHaveBeenCalled();
    await act(() => allSettled(welcomeClosed, { scope }));
    expect(track.mock.calls).toEqual([["calm_hint", { action: "shown" }]]);
  });

  it("usage statistics count no showing while it is not on the screen, nor once it was closed on a hidden window", () => {
    show(false);
    visibility("hidden");
    show();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    visibility("visible");
    expect(track.mock.calls.filter(([, props]) => props.action === "shown")).toEqual([]);
  });

  it("is not there when it is not due", () => {
    show(false);
    expect(card()).toBeNull();
  });

  it("“Open Settings” opens them and the card goes away", async () => {
    const { openSettings } = show();
    fireEvent.click(screen.getByRole("button", { name: "Open Settings" }));
    await vi.waitFor(() => expect(openSettings).toHaveBeenCalledTimes(1));
    expect(card()).toBeNull();
  });

  it.each([
    ["a message", () => listeners.get("appearance-changed")?.()],
    ["the storage", () => void window.dispatchEvent(new StorageEvent("storage", { key: "calm.appearance" }))],
  ])("goes away when %s tells that another window chose Calm", (_, tell) => {
    show();
    localStorage.setItem("calm.appearance", JSON.stringify({ style: "calm", accent: "yellow", display: "auto", text: "auto" }));
    act(tell);
    expect(card()).toBeNull();
    cleanup();
    expect(listeners.size).toBe(0);
  });

  it("the cross closes it without opening anything", () => {
    const { openSettings } = show();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(card()).toBeNull();
    expect(openSettings).not.toHaveBeenCalled();
  });
});

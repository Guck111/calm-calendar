// @vitest-environment jsdom
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { fork, type Scope } from "effector";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { $calmHintDue } from "../model/calm-hint";
import { openSettingsFx } from "../model/settings-window";
import { $statsNoticeOpen } from "../model/stats-notice";
import { $welcomeOpen } from "../model/welcome";
import { setLang } from "../shared/i18n";
import { renderIn } from "./app-scope.test-utils";
import { CalmHint } from "./CalmHint";

vi.mock("../shared/api/bus", async (real) => ({ ...(await real<object>()), inTauri: true }));

beforeEach(() => {
  setLang("en");
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  setLang("ru");
});

const show = (due = true) => {
  const openSettings = vi.fn(async () => {});
  const scope: Scope = fork({
    values: [[$calmHintDue, due], [$welcomeOpen, false], [$statsNoticeOpen, false]] as never,
    handlers: [[openSettingsFx, openSettings]] as never,
  });
  renderIn(scope, <CalmHint />);
  return { openSettings };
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

  it("the cross closes it without opening anything", () => {
    const { openSettings } = show();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(card()).toBeNull();
    expect(openSettings).not.toHaveBeenCalled();
  });
});

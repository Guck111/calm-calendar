// @vitest-environment jsdom
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { fork, type Scope } from "effector";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { $statsNoticeOpen, answerFx, turnOffFx } from "../model/stats-notice";
import { setLang } from "../shared/i18n";
import { renderIn } from "./app-scope.test-utils";
import { StatsNotice } from "./StatsNotice";

beforeEach(() => setLang("en"));
afterEach(() => {
  cleanup();
  setLang("ru");
});

const show = (open = true) => {
  const turnOff = vi.fn(async () => {});
  const answer = vi.fn(async () => {});
  const scope: Scope = fork({
    values: [[$statsNoticeOpen, open]] as never,
    handlers: [[turnOffFx, turnOff], [answerFx, answer]] as never,
  });
  renderIn(scope, <StatsNotice />);
  return { scope, turnOff, answer };
};

const card = () => screen.queryByRole("complementary", { name: "Anonymous usage statistics" });

describe("notice about usage statistics", () => {
  it("says what is sent from this version and where the switch is, with two answers and no way to skip", () => {
    show();
    expect(card()?.tagName).toBe("ASIDE");
    expect(
      screen.getByText(
        "From this version the app sends anonymous usage statistics: which version is in use, whether sign-in worked and a few actions such as creating an event. Nothing from your calendar or account. You can turn it off now or later in Settings (Help).",
      ),
    ).toBeTruthy();
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["Turn off", "OK"]);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("is not there when there is nothing to tell", () => {
    show(false);
    expect(card()).toBeNull();
  });

  it("OK closes it and keeps statistics on", async () => {
    const { turnOff, answer } = show();
    fireEvent.click(screen.getByRole("button", { name: "OK" }));
    await vi.waitFor(() => expect(answer).toHaveBeenCalledTimes(1));
    expect(turnOff).not.toHaveBeenCalled();
    expect(card()).toBeNull();
  });

  it("Turn off closes it and turns statistics off", async () => {
    const { turnOff, answer } = show();
    fireEvent.click(screen.getByRole("button", { name: "Turn off" }));
    await vi.waitFor(() => expect(answer).toHaveBeenCalledTimes(1));
    expect(turnOff).toHaveBeenCalledTimes(1);
    expect(card()).toBeNull();
  });
});

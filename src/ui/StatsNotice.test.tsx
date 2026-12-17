// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { fork, type Scope } from "effector";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { $statsNoticeOpen, answerFx, turnOffFx } from "../model/stats-notice";
import { $updateVersion, installUpdateFx } from "../model/update";
import { setLang } from "../shared/i18n";
import { renderIn } from "./app-scope.test-utils";
import { StatsNotice } from "./StatsNotice";
import { UpdateButton } from "./UpdateButton";
import { UpdateCard } from "./UpdateCard";

const bus = vi.hoisted(() => ({ listeners: new Map<string, () => void>() }));
vi.mock("../shared/api/bus", async (real) => ({
  ...(await real<object>()),
  subscribe: (name: string, handler: () => void) => {
    bus.listeners.set(name, handler);
    return () => bus.listeners.delete(name);
  },
}));

beforeEach(() => setLang("en"));
afterEach(() => {
  cleanup();
  setLang("ru");
});

const show = (open = true, turnOff = vi.fn(async () => {})) => {
  const answer = vi.fn(async () => {});
  const scope: Scope = fork({
    values: [[$statsNoticeOpen, open]] as never,
    handlers: [[turnOffFx, turnOff], [answerFx, answer]] as never,
  });
  const view = renderIn(scope, <StatsNotice />);
  return { scope, turnOff, answer, view };
};

const card = () => screen.queryByRole("complementary", { name: "Anonymous usage statistics" });

describe("notice about usage statistics", () => {
  it("says what is sent, where the switch is and that turning it off sends one last message, with two answers and no way to skip", () => {
    show();
    expect(card()?.tagName).toBe("ASIDE");
    expect(
      screen.getByText(
        "The app sends anonymous usage statistics: which version is in use, whether sign-in worked, a few actions such as creating an event, and the codes of failed operations with the place in the code where something failed or crashed. Never the error text and nothing from your calendar or account. You can turn it off now or later in Settings (Help). Turning it off sends one last message that says so.",
      ),
    ).toBeTruthy();
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["Turn off", "OK"]);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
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

  it("goes away when the switch in the Settings window is used: the app already has the answer", async () => {
    const { turnOff, answer } = show();
    await act(async () => bus.listeners.get("stats-notice-answered")?.());
    expect(card()).toBeNull();
    expect(turnOff).not.toHaveBeenCalled();
    expect(answer).not.toHaveBeenCalled();
  });

  it("stops listening to the Settings window when it leaves the screen", () => {
    const { view } = show();
    expect(bus.listeners.has("stats-notice-answered")).toBe(true);
    view.unmount();
    expect(bus.listeners.has("stats-notice-answered")).toBe(false);
  });

  it("Turn off closes it and turns statistics off", async () => {
    const { turnOff, answer } = show();
    fireEvent.click(screen.getByRole("button", { name: "Turn off" }));
    await vi.waitFor(() => expect(answer).toHaveBeenCalledTimes(1));
    expect(turnOff).toHaveBeenCalledTimes(1);
    expect(card()).toBeNull();
  });

  it("stays and says so when statistics could not be turned off", async () => {
    const { answer } = show(true, vi.fn(() => Promise.reject(new Error("disk"))));
    fireEvent.click(screen.getByRole("button", { name: "Turn off" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Couldn't save the setting");
    expect(card()).not.toBeNull();
    expect(answer).not.toHaveBeenCalled();
  });

  it("gives the corner to the update installed from the side panel, so a failed install is seen, and takes it back on Later", async () => {
    const scope: Scope = fork({
      values: [[$statsNoticeOpen, true], [$updateVersion, "0.20.0"]] as never,
      handlers: [[installUpdateFx, () => Promise.reject(new Error("download failed"))]] as never,
    });
    renderIn(
      scope,
      <>
        <UpdateButton />
        <UpdateCard />
        <StatsNotice />
      </>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Update" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Update" }));
    await vi.waitFor(() => expect(screen.getAllByRole("complementary")).toHaveLength(1));
    expect(card()).toBeNull();

    const update = screen.getByRole("complementary");
    fireEvent.click(within(update).getAllByRole("button", { name: "Later" })[0]);
    expect(card()).not.toBeNull();
  });
});

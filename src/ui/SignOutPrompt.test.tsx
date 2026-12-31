// @vitest-environment jsdom
import { createWatch, fork } from "effector";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { $signOutQuestion, signOutConfirmed } from "@/model/deletions-send";
import { setLang } from "@/shared/i18n";
import { renderIn } from "./app-scope.test-utils";
import { SignOutPrompt } from "./SignOutPrompt";

beforeEach(() => setLang("en"));
afterEach(() => {
  cleanup();
  setLang("ru");
});

const ask = (titles: string[], account: string | undefined = "me@x", ended: string[] = []) => {
  const scope = fork({ values: [[$signOutQuestion, { account, titles, ended }]] });
  renderIn(scope, <SignOutPrompt />);
  return scope;
};
const text = () => screen.getByRole("alertdialog").querySelector("p")?.textContent;

it("names three events at most", () => {
  ask(["Dentist", "Yoga", "Lunch"]);
  expect(text()).toBe("Not deleted in Google yet: Dentist, Yoga, Lunch. If you sign out, it stays that way.");
  cleanup();
  ask(["Dentist", "Yoga", "Lunch", "Walk", "Tea"]);
  expect(text()).toContain("Dentist, Yoga, Lunch +2.");
});

it("is about one account, or about all of them", () => {
  ask(["Dentist"]);
  expect(screen.getByRole("heading").textContent).toBe("Sign out of me@x");
  cleanup();
  ask(["Dentist"], "");
  expect(screen.getByRole("heading").textContent).toBe("Sign out");
});

it("a press beside the window, as Escape, stays; one inside of it does not close it", () => {
  const scope = ask(["Dentist"]);
  const dialog = screen.getByRole("alertdialog");
  act(() => void fireEvent.mouseDown(dialog));
  expect(scope.getState($signOutQuestion)).not.toBeNull();
  act(() => void fireEvent.mouseDown(dialog.parentElement as HTMLElement));
  expect(screen.queryByRole("alertdialog")).toBeNull();
});

it.each<[string, number, () => void]>([
  ["Stay", 0, () => fireEvent.click(screen.getByRole("button", { name: "Stay" }))],
  ["Escape", 0, () => fireEvent.keyDown(window, { key: "Escape" })],
  ["Sign out anyway", 1, () => fireEvent.click(screen.getByRole("button", { name: "Sign out anyway" }))],
])("%s closes it", (_, times, press) => {
  const scope = ask(["Dentist"], "nobody@x");
  const confirmed = vi.fn();
  createWatch({ unit: signOutConfirmed, scope, fn: confirmed });
  act(press);
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(confirmed).toHaveBeenCalledTimes(times);
});

it("tells how the deletions sent for it ended, with what is lost or alone", () => {
  ask(["Dentist"], "me@x", ["Yoga stayed"]);
  expect([...screen.getByRole("alertdialog").querySelectorAll("p")].map((p) => p.textContent)).toEqual([expect.stringContaining("Dentist"), "Yoga stayed"]);
  cleanup();
  ask([], "me@x", ["Yoga stayed"]);
  expect(screen.getByRole("alertdialog").querySelector("#sign-out-text")?.textContent).toBe("Yoga stayed");
  // nothing is lost by it
  expect(screen.queryByRole("button", { name: "Sign out anyway" })).toBeNull();
  expect(screen.getByRole("button", { name: "Sign out" })).toBeTruthy();
});

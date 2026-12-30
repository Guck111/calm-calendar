// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it } from "vitest";
import { $signOutQuestion } from "@/model/deletions-send";
import { setLang } from "@/shared/i18n";
import { fork } from "effector";
import { renderIn } from "./app-scope.test-utils";
import { SignOutPrompt } from "./SignOutPrompt";

beforeEach(() => setLang("en"));
afterEach(() => {
  cleanup();
  setLang("ru");
});

const ask = (titles: string[], account: string | undefined = "me@x") => {
  const scope = fork({ values: [[$signOutQuestion, { account, titles }]] });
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

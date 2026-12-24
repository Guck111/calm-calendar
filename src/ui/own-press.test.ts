// @vitest-environment jsdom
import { fireEvent } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { keepPresses } from "./own-press";

let stop: () => void;
const heard = vi.fn();
const [first, second] = [document.createElement("button"), document.createElement("button")];

beforeEach(() => {
  heard.mockClear();
  stop = keepPresses();
  document.body.append(first, second);
  for (const type of ["keydown", "keypress"]) document.body.addEventListener(type, heard);
});
afterEach(() => {
  stop();
  for (const type of ["keydown", "keypress"]) document.body.removeEventListener(type, heard);
});

/** whether the control got it: the browser may act on it and the page hears it */
const gets = (type: "keyDown" | "keyPress", el: Element, init: KeyboardEventInit) => {
  heard.mockClear();
  const goesOn = fireEvent[type](el, { charCode: 13, ...init });
  expect(heard).toHaveBeenCalledTimes(goesOn ? 1 : 0);
  return goesOn;
};

it.each(["Enter", " "])("the press of %j stays with the control where it began until the key goes up", (key) => {
  expect(gets("keyDown", first, { key })).toBe(true);
  expect(gets("keyPress", first, { key })).toBe(true);
  expect(gets("keyDown", first, { key, repeat: true })).toBe(true);
  // it has opened a window, which has the focus now
  expect(gets("keyPress", second, { key })).toBe(false);
  expect(gets("keyDown", second, { key, repeat: true })).toBe(false);
  fireEvent.keyUp(second, { key });
  expect(gets("keyDown", second, { key })).toBe(true);
  expect(gets("keyPress", second, { key })).toBe(true);
});

it("a key that went down in another window of the app presses nothing here", () => {
  gets("keyDown", first, { key: "Enter" });
  fireEvent.keyUp(first, { key: "Enter" });
  expect(gets("keyDown", first, { key: "Enter", repeat: true })).toBe(false);
});

it("a key let go in another window is forgotten once this one loses the focus; a control that loses it changes nothing", () => {
  gets("keyDown", first, { key: "Enter" });
  first.dispatchEvent(new FocusEvent("blur"));
  expect(gets("keyPress", second, { key: "Enter" })).toBe(false);
  fireEvent.blur(window);
  expect(gets("keyPress", second, { key: " " })).toBe(true);
  // held down all the while
  expect(gets("keyDown", first, { key: "Enter", repeat: true })).toBe(false);
});

it("a character without its key goes through: the key was an input method's, or a program typed it", () => {
  for (const key of ["Enter", " "]) expect(gets("keyPress", first, { key })).toBe(true);
});

it("a key an input method took begins a press too, and is left to it", () => {
  for (const ime of [{ keyCode: 229 }, { isComposing: true }]) {
    expect(gets("keyDown", first, { key: "Process", code: "Space", ...ime })).toBe(true);
    expect(gets("keyDown", first, { key: " ", repeat: true })).toBe(true);
    expect(gets("keyDown", second, { key: " ", repeat: true, ...ime })).toBe(true);
    expect(gets("keyDown", second, { key: " ", repeat: true })).toBe(true);
    expect(gets("keyPress", first, { key: " " })).toBe(false);
    fireEvent.keyUp(second, { key: "Process", code: "Space" });
    expect(gets("keyPress", second, { key: " " })).toBe(true);
  }
});

it("a letter an input method took begins nothing", () => {
  gets("keyDown", first, { key: "Process", code: "KeyG", isComposing: true });
  expect(gets("keyPress", second, { key: " " })).toBe(true);
});

it("another key held down goes with the focus and does not end the press", () => {
  expect(gets("keyDown", second, { key: "Tab", repeat: true })).toBe(true);
  expect(gets("keyPress", second, { key: "a" })).toBe(true);
  gets("keyDown", first, { key: "Enter" });
  gets("keyDown", first, { key: "Shift" });
  fireEvent.keyUp(first, { key: "Shift" });
  expect(gets("keyDown", first, { key: "Enter", repeat: true })).toBe(true);
});

it("stopped, it keeps nothing", () => {
  stop();
  expect(gets("keyDown", first, { key: "Enter", repeat: true })).toBe(true);
  expect(gets("keyPress", first, { key: "Enter" })).toBe(true);
  gets("keyDown", first, { key: "Enter" });
  expect(gets("keyPress", second, { key: "Enter" })).toBe(true);
});

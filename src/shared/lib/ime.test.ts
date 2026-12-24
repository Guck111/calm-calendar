// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { isImeKey, keepImeKeys } from "./ime";

/** code: what the browser gives as keyCode, 229 for a key the input method took */
const key = (name: string, code: number, isComposing = false) =>
  Object.defineProperty(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: name, isComposing }), "keyCode", { value: code });

afterEach(() => {
  document.body.innerHTML = "";
});

describe("keys of an input method", () => {
  it("are those inside a composition and those it took, also right after the composition", () => {
    expect(isImeKey(key("Enter", 229, true))).toBe(true);
    expect(isImeKey(key("Enter", 13, true))).toBe(true);
    expect(isImeKey(key("Enter", 229))).toBe(true);
    expect(isImeKey(key("Process", 229))).toBe(true);
    expect(isImeKey(key("Enter", 13))).toBe(false);
  });

  it("reach no handler, on the field or on the window; the others do, and the browser keeps its own part of each", () => {
    keepImeKeys();
    const field = document.body.appendChild(document.createElement("input"));
    const heard = vi.fn();
    field.addEventListener("keydown", (e) => heard("field", e.key));
    const onWindow = (e: KeyboardEvent) => heard("window", e.key);
    window.addEventListener("keydown", onWindow, true);
    for (const name of ["Enter", "Escape", "ArrowDown", "Tab"]) expect(field.dispatchEvent(key(name, 229, true))).toBe(true);
    expect(heard).not.toHaveBeenCalled();
    field.dispatchEvent(key("Enter", 13));
    expect(heard.mock.calls).toEqual([["window", "Enter"], ["field", "Enter"]]);
    window.removeEventListener("keydown", onWindow, true);
  });
});

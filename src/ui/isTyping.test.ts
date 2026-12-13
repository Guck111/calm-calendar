// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { isTyping } from "./isTyping";
import { FIELD_POPUP } from "./useFieldPopup";

const inside = (html: string, selector: string) => {
  const page = document.createElement("div");
  page.innerHTML = html;
  return page.querySelector(selector);
};

describe("whether a key belongs to what is typed or chosen", () => {
  it.each(["input", "textarea", "select"])("in a field: %s", (tag) => {
    expect(isTyping(document.createElement(tag))).toBe(true);
  });

  it.each(["button", "div", "x-input", "input-group"])("not in another element: %s", (tag) => {
    expect(isTyping(document.createElement(tag))).toBe(false);
  });

  it("in the list or the calendar of a field, not beside it", () => {
    const html = `<div ${FIELD_POPUP}=""><button class="in"></button></div><button class="out"></button>`;
    expect(isTyping(inside(html, ".in"))).toBe(true);
    expect(isTyping(inside(html, ".out"))).toBe(false);
  });

  it("not when the key has no element", () => {
    expect(isTyping(null)).toBe(false);
    expect(isTyping(document)).toBe(false);
  });
});

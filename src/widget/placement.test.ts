import { describe, expect, it } from "vitest";
import capabilities from "../../src-tauri/capabilities/default.json?raw";
import { resizedTop } from "./placement";

it("the app lets the widget move its window as well as resize it", () => {
  const { windows, permissions } = JSON.parse(capabilities) as { windows: string[]; permissions: string[] };
  expect(windows).toContain("widget");
  expect(permissions).toEqual(expect.arrayContaining(["core:window:allow-set-position", "core:window:allow-set-size"]));
});

// a work area 1000 px tall that starts at 0
const AREA = { top: 0, height: 1000 };

describe("resizedTop: the widget grows away from the screen edge it sits at", () => {
  it("keeps the top edge of a widget in the upper part of the screen", () => {
    expect(resizedTop({ top: 40, height: 200 }, 600, AREA)).toBe(40);
  });

  it("keeps the bottom edge of a widget in the lower part of the screen", () => {
    expect(resizedTop({ top: 700, height: 200 }, 600, AREA)).toBe(300);
  });

  it("keeps the bottom edge when it shrinks near the bottom", () => {
    expect(resizedTop({ top: 300, height: 600 }, 200, AREA)).toBe(700);
  });

  it("keeps the top edge when both gaps are equal", () => {
    expect(resizedTop({ top: 400, height: 200 }, 300, AREA)).toBe(400);
  });

  it("counts the gaps from the work area, not from zero", () => {
    expect(resizedTop({ top: 1250, height: 200 }, 300, { top: 1000, height: 500 })).toBe(1150);
  });

  it("near the top of a screen that starts lower down it keeps the top edge", () => {
    expect(resizedTop({ top: 1010, height: 200 }, 300, { top: 1000, height: 500 })).toBe(1010);
  });

  it("moves up a widget that would go past the bottom edge", () => {
    expect(resizedTop({ top: 350, height: 200 }, 700, AREA)).toBe(300);
  });

  it("does not go above the top edge", () => {
    expect(resizedTop({ top: 700, height: 200 }, 950, AREA)).toBe(0);
  });

  it("puts a widget taller than the screen at its top edge", () => {
    expect(resizedTop({ top: 40, height: 200 }, 1200, AREA)).toBe(0);
  });

  it("does not move a widget that keeps its height", () => {
    expect(resizedTop({ top: 950, height: 200 }, 200, AREA)).toBe(950);
  });
});

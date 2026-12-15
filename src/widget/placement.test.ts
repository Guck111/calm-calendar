import { describe, expect, it } from "vitest";
import placement from "../../src-tauri/capabilities/default.json?raw";
import resize from "../../src-tauri/capabilities/resize.json?raw";
import { resizedPlace, type Held } from "./placement";

it("the app lets the widget move its window as well as resize it", () => {
  const permissions = [placement, resize]
    .map((text) => JSON.parse(text) as { windows: string[]; permissions: string[] })
    .filter((grant) => grant.windows.includes("widget"))
    .flatMap((grant) => grant.permissions);
  expect(permissions).toEqual(expect.arrayContaining(["core:window:allow-set-position", "core:window:allow-set-size"]));
});

// a work area 1000 px tall that starts at 0
const AREA = { top: 0, height: 1000 };

const X = 40;
type Span = { top: number; height: number };
const resizedTop = (widget: Span, height: number, area: Span) => resizedPlace({ x: X, ...widget }, height, area, null).top;

describe("resizedPlace: the widget grows away from the screen edge it sits at", () => {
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

  it("keeps the top edge of a widget only slightly nearer to the bottom", () => {
    expect(resizedTop({ top: 450, height: 200 }, 100, AREA)).toBe(450);
    expect(resizedTop({ top: 451, height: 200 }, 100, AREA)).toBe(551);
  });
});

describe("resizedPlace: one height after another", () => {
  const tops = (start: Span, heights: number[], area: number, moved: Record<number, Partial<{ x: number; top: number }>> = {}) => {
    let frame = { x: X, ...start };
    let held: Held | null = null;
    return heights.map((height, i) => {
      frame = { ...frame, ...moved[i] };
      held = resizedPlace(frame, height, { top: 0, height: area }, held);
      frame = { x: held.x, top: held.top, height };
      return held.top;
    });
  };

  it.each([
    { area: 1032, top: 200, full: 200 },
    { area: 1032, top: 700, full: 180 },
    { area: 1032, top: 450, full: 382 },
    { area: 816, top: 100, full: 100 },
    { area: 816, top: 300, full: 166 },
    { area: 672, top: 40, full: 22 },
    { area: 672, top: 500, full: 0 },
  ])("on a screen $area px tall a compact widget at $top opens at $full and is back at $top", ({ area, top, full }) => {
    expect(tops({ top, height: 130 }, [650, 130, 650, 130], area)).toEqual([full, top, full, top]);
  });

  it.each([
    { area: 1032, top: 40, height: 620 },
    { area: 816, top: 40, height: 620 },
    { area: 672, top: 40, height: 620 },
    { area: 672, top: 22, height: 650 },
  ])("a full widget saved at $top on a screen $area px tall folds and opens at its place", ({ area, top, height }) => {
    expect(tops({ top, height }, [130, height], area)).toEqual([top, top]);
  });

  it("says which edge it holds and where", () => {
    const area = { top: 0, height: 1032 };
    expect(resizedPlace({ x: X, top: 450, height: 130 }, 650, area, null)).toEqual({ x: X, top: 382, edge: "top", at: 450 });
    expect(resizedPlace({ x: X, top: 700, height: 130 }, 650, area, null)).toEqual({ x: X, top: 180, edge: "bottom", at: 830 });
  });

  it("a full widget saved at the bottom folds down to the bottom and opens at its place", () => {
    expect(tops({ top: 372, height: 620 }, [130, 620], 1032)).toEqual([862, 372]);
  });

  it("the list of a widget in the lower part gets shorter and longer at the same bottom edge", () => {
    expect(tops({ top: 400, height: 600 }, [560, 520, 600], 1032)).toEqual([440, 480, 400]);
  });

  it("a widget the person moved down or aside holds the edge at its new place", () => {
    expect(tops({ top: 450, height: 130 }, [650, 130], 1032, { 1: { top: 300 } })).toEqual([382, 820]);
    expect(tops({ top: 450, height: 130 }, [650, 130], 1032, { 1: { x: 500 } })).toEqual([382, 902]);
  });
});

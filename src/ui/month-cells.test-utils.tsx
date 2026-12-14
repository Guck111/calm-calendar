import { act } from "@testing-library/react";
import { vi } from "vitest";

/** a cell of 4 + 24 px around its lines of 20 px: 88 px more hold four of them */
export const FOUR_LINES = 117;

const SIZES = `
  [class*="cell"] { border-bottom: 1px solid; row-gap: 2px; --month-line: 20px; --month-more: 16px; }
  [data-style="tall"] [class*="cell"] { --month-line: 42px; }
  [class*="dayNumber"] { margin-bottom: 1px; }
`;

/** Gives the month cells a height in jsdom, which lays nothing out; `unstub` puts everything back */
export const stubMonthCells = () => {
  let height = FOUR_LINES;
  const grids = new Map<object, () => void>();
  const sheet = document.createElement("style");
  sheet.textContent = SIZES;
  document.head.append(sheet);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private measure: () => void) {}
      observe(el: Element) {
        if (el.className.includes("grid")) grids.set(this, this.measure);
      }
      disconnect() {
        grids.delete(this);
      }
    },
  );
  const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    return { bottom: this.className.includes("cell") ? height : 27 } as DOMRect;
  });
  return {
    watched: () => grids.size,
    resize: (to: number) => {
      height = to;
      act(() => grids.forEach((measure) => measure()));
    },
    unstub: () => {
      sheet.remove();
      rect.mockRestore();
      vi.unstubAllGlobals();
    },
  };
};

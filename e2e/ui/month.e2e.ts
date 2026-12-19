// Month: as many lines in a day as its cell has room for.
import type { Page } from "@playwright/test";
import { STYLES } from "../../src/shared/lib/appearance";
import { test, expect, look, openApp } from "./fixtures";

const WINDOWS = [
  { width: 1180, height: 780 },
  { width: 1366, height: 688 },
  { width: 1280, height: 640 },
  { width: 760, height: 540 },
  { width: 1600, height: 1000 },
];

type Day = { lines: number; more: boolean; cut: number; spare: number };

/** each day with lines: how far its last line goes past the cell, and the room left under it */
const days = (page: Page): Promise<Day[]> =>
  page.locator("main [data-drop-day]").evaluateAll((cells) =>
    cells
      .filter((cell) => cell.querySelector("[data-event-key], [data-task-key]") || cell.querySelectorAll("button").length > 1)
      .map((cell) => {
        const last = cell.lastElementChild!;
        const floor = cell.getBoundingClientRect().bottom - parseFloat(getComputedStyle(cell).borderBottomWidth);
        const cut = last.getBoundingClientRect().bottom - floor;
        return {
          lines: cell.querySelectorAll("[data-event-key], [data-task-key]").length,
          more: !last.matches("[data-event-key], [data-task-key]"),
          cut,
          spare: -cut,
        };
      }),
  );

const expectWholeLines = async (page: Page) => {
  let overflowing = 0;
  for (const size of WINDOWS) {
    await page.setViewportSize(size);
    const name = `${size.width}×${size.height}`;
    await expect(async () => {
      const shown = await days(page);
      const full = shown.filter((day) => day.more);
      expect(Math.max(...shown.map((day) => day.cut)), `${name}: a line is cut`).toBeLessThanOrEqual(0);
      expect(Math.max(0, ...full.map((day) => day.spare)), `${name}: no room for one more line`).toBeLessThan(28);
      overflowing += full.length;
    }).toPass({ timeout: 5_000 });
  }
  expect(overflowing).toBeGreaterThan(0);
};

for (const style of STYLES) {
  test.describe(style, () => {
    test.use({ storage: look(style) });

    test("the last line of every day is whole, also after the window changes its size", async ({ page }) => {
      await openApp(page);
      await page.keyboard.press("m");
      await expectWholeLines(page);
    });
  });
}

for (const lang of ["ar", "bn", "hi", "ja"] as const) {
  test.describe(lang, () => {
    test.use({ lang });

    test("the last line of every day is whole", async ({ page }) => {
      await openApp(page);
      await page.keyboard.press("m");
      await expectWholeLines(page);
    });
  });
}

test("another style chosen while Month is open counts the lines anew", async ({ page }) => {
  await page.setViewportSize({ width: 1180, height: 780 });
  await openApp(page);
  await page.keyboard.press("m");
  const shown = async () => Math.max(...(await days(page)).filter((day) => day.more).map((day) => day.lines));
  await expect.poll(shown).toBe(2);
  await page.evaluate(() => delete document.documentElement.dataset.style);
  await expect.poll(shown).toBe(3);
});

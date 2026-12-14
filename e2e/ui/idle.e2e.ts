// At rest the app draws nothing: an endless animation costs the processor all day, also closed to the tray.
import { test, expect, openApp, eventBlock, dialog } from "./fixtures";
import type { Page } from "@playwright/test";

const endless = (page: Page) =>
  page.evaluate(() =>
    document
      .getAnimations()
      .filter((animation) => animation.effect?.getComputedTiming().endTime === Infinity)
      .map((animation) => (animation as CSSAnimation).animationName),
  );

test("nothing moves in the calendar at rest, with an event card open too", async ({ page }) => {
  await openApp(page);
  for (const key of ["w", "d", "m", "a"]) {
    await page.keyboard.press(key);
    // the turning arrows of a sync stop with it
    await expect.poll(() => endless(page)).toEqual([]);
  }
  await page.keyboard.press("w");
  await eventBlock(page, "Design sync").click();
  await expect(dialog(page)).toBeVisible();
  await expect.poll(() => endless(page)).toEqual([]);
});

for (const name of ["widget", "agenda", "settings", "quick", "alert"]) {
  test(`nothing moves at rest in the window "${name}"`, async ({ page }) => {
    await page.goto(`/?window=${name}`);
    await expect(page.locator("#root > *").first()).toBeAttached();
    await expect.poll(() => endless(page)).toEqual([]);
  });
}

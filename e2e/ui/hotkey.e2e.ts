// The global quick add shortcut: the choice in Settings and the small quick add window it opens
// (?window=quick; the shortcut itself is registered by Rust and checked in the app tests).
import type { Page } from "@playwright/test";
import { test, expect, openApp, openSettings } from "./fixtures";
import type { en } from "../../src/shared/i18n/en";

test("Settings: the shortcut for quick add from anywhere, Ctrl+Alt+Space by default", async ({ page, t }) => {
  await openApp(page);
  const settings = await openSettings(page, t, "groupQuick");
  const select = settings.getByRole("combobox", { name: t.settings.quickHotkey });
  await expect(select).toHaveValue("ctrl+alt+space");
  await expect(select.locator("option")).toContainText([t.settings.hotkeyOff, "Ctrl+Alt+Space", "Ctrl+Shift+Space"]);
});

test("the quick add window: type, Enter, the field is empty again", async ({ page, t }) => {
  await page.goto("/?window=quick");
  const input = page.getByRole("textbox", { name: t.quick.label });
  await expect(input).toBeFocused();
  await input.fill("tomorrow 7pm Gym");
  await expect(page.getByRole("button", { name: /Gym/ })).toBeVisible();
  await input.press("Enter");
  await expect(input).toHaveValue("");
});

test.describe("the quick add window at its own size", () => {
  test.use({ viewport: { width: 520, height: 200 } });

  const field = (page: Page, t: typeof en) =>
    page.locator("label", { has: page.getByRole("textbox", { name: t.quick.label }) });

  test("in Calm its line is taller than the side panel's", async ({ page, t }) => {
    await page.goto("/?window=quick");
    await expect(page.locator("html")).toHaveAttribute("data-style", "calm");
    expect((await field(page, t).boundingBox())?.height).toBe(50);
  });

  test.describe("in Classic", () => {
    test.use({ storage: { appearance: { style: "classic", accent: "yellow", display: "auto", text: "auto" } } });

    test("its line is taller than the side panel's too", async ({ page, t }) => {
      await page.goto("/?window=quick");
      await expect(page.locator("html")).not.toHaveAttribute("data-style", /./);
      expect((await field(page, t).boundingBox())?.height).toBe(42);
    });
  });

  test("a long title with a calendar and a place keeps the hint inside the window", async ({ page, t }) => {
    await page.goto("/?window=quick");
    const input = page.getByRole("textbox", { name: t.quick.label });
    await input.fill("tomorrow 7pm Quarterly report review with the marketing, the sales and the customer support teams of the northern region @Cafe_by_the_old_railway_station_on_the_far_side_of_the_river");
    const keys = page.getByText(t.quick.keys);
    await expect(keys).toBeVisible();
    const box = await keys.boundingBox();
    expect((box?.y ?? Infinity) + (box?.height ?? 0)).toBeLessThanOrEqual(200);
  });

  test("an error is shown whole, not cut to one line", async ({ page, t }) => {
    await page.goto("/?window=quick");
    const input = page.getByRole("textbox", { name: t.quick.label });
    await expect(input).toBeFocused();
    await page.evaluate(() => {
      (window as unknown as { calmMock: { outage: string | null } }).calmMock.outage = "network";
    });
    await input.fill("tomorrow 7pm Gym");
    await input.press("Enter");
    const error = page.getByText(t.errors.network);
    await expect(error).toBeVisible();
    expect(await error.evaluate((el) => getComputedStyle(el).whiteSpace)).not.toBe("nowrap");
  });
});

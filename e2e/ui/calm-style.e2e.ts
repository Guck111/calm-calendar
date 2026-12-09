import type { Page } from "@playwright/test";
import { test, expect, openApp } from "./fixtures";
import type { en } from "../../src/shared/i18n/en";

const card = (page: Page, t: typeof en) => page.getByRole("complementary", { name: t.calmHint.title });

test.describe("a new install", () => {
  test("starts on Calm in yellow, a palette is picked and kept, and no card is shown", async ({ page, t }) => {
    await openApp(page);
    const html = page.locator("html");
    await expect(html).toHaveAttribute("data-style", "calm");
    await expect(html).toHaveAttribute("data-accent", "yellow");
    expect(await page.locator("body").evaluate((el) => getComputedStyle(el).fontFamily)).toContain("Jost");
    await expect(card(page, t)).toBeHidden();

    await page.getByRole("button", { name: t.common.settings }).click();
    const palettes = page.getByRole("radiogroup", { name: t.settings.palette });
    await palettes.getByRole("radio", { name: t.settings.palettes.scarlet }).click();
    await expect(html).toHaveAttribute("data-accent", "scarlet");
    await page.keyboard.press("Escape");
    await page.reload();
    await expect(html).toHaveAttribute("data-accent", "scarlet");
    await expect(html).toHaveAttribute("data-style", "calm");
    await expect(card(page, t)).toBeHidden();
  });
});

test.describe("an update from a version without Calm", () => {
  test.use({ storage: { mockEarlierRun: true } });

  test("keeps Classic and once shows the card that opens Settings on Appearance", async ({ page, t }) => {
    await openApp(page);
    const html = page.locator("html");
    await expect(card(page, t)).toBeVisible();
    await expect(html).not.toHaveAttribute("data-style", /./);
    await expect(card(page, t)).toContainText(t.calmHint.text(t.settings.groupLook));

    await card(page, t).getByRole("button", { name: t.calmHint.open }).click();
    await expect(card(page, t)).toBeHidden();
    const settings = page.getByRole("dialog", { name: t.common.settings });
    await expect(settings.getByRole("tab", { name: t.settings.groupLook })).toHaveAttribute("aria-selected", "true");
    await settings.getByRole("radio", { name: t.settings.styles.calm }).click();
    await expect(html).toHaveAttribute("data-style", "calm");
    await page.keyboard.press("Escape");

    await page.reload();
    await expect(page.locator("main [data-event-key]").first()).toBeVisible();
    await expect(card(page, t)).toBeHidden();
    await expect(html).toHaveAttribute("data-style", "calm");
  });

  test("the cross closes the card for good and the style stays Classic", async ({ page, t }) => {
    await openApp(page);
    await card(page, t).getByRole("button", { name: t.common.close }).click();
    await expect(card(page, t)).toBeHidden();
    await page.reload();
    await expect(page.locator("main [data-event-key]").first()).toBeVisible();
    await expect(card(page, t)).toBeHidden();
    await expect(page.locator("html")).not.toHaveAttribute("data-style", /./);
  });
});

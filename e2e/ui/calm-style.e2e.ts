import type { Page } from "@playwright/test";
import { test, expect, openApp, eventBlock, dialog, undoLine } from "./fixtures";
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

for (const lang of ["uk", "be"] as const) {
  test.describe(`Calm in ${lang}`, () => {
    test.use({ lang });
    const fontOf = (page: Page, selector: string) => page.locator(selector).first().evaluate((el) => getComputedStyle(el).fontFamily);

    test("is drawn in the font that has all the letters of the language, unless another was chosen", async ({ page, t }) => {
      await openApp(page);
      expect(await fontOf(page, "body")).toContain("Manrope");
      expect(await fontOf(page, "main header h2")).toContain("Manrope");
      await page.getByRole("button", { name: t.common.settings }).click();
      expect(await fontOf(page, '[data-style-preview="calm"] > span')).toContain("Manrope");
      expect(await fontOf(page, '[data-style-preview="paper"] > span')).toContain("Cormorant Garamond");
      await page.getByLabel(t.settings.displayFont).selectOption("jost");
      expect(await fontOf(page, "main header h2")).toContain("Jost");
      expect(await fontOf(page, "body")).toContain("Manrope");
    });
  });
}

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

  for (const lang of ["en", "ar"] as const) {
    test.describe(`in ${lang}`, () => {
      test.use({ lang });

      test("the line about a deleted event stands beside the card in a narrow window", async ({ page, t }) => {
        await openApp(page);
        const title = "Quarterly planning with the design, research and support teams of every office";
        const quick = page.getByRole("textbox", { name: t.quick.label });
        await quick.fill(`14:00 ${title}`);
        await quick.press("Enter");
        await eventBlock(page, title).click();
        await dialog(page).getByRole("button", { name: t.editor.delete }).click();
        const undo = undoLine(page).getByRole("button", { name: t.editor.undo });
        await undo.focus();
        for (const size of [{ width: 760, height: 540 }, { width: 984, height: 700 }, { width: 1280, height: 720 }, { width: 1440, height: 800 }]) {
          await page.setViewportSize(size);
          const line = (await undoLine(page).locator("> *").boundingBox())!;
          const corner = (await card(page, t).boundingBox())!;
          const gap = Math.max(corner.x - (line.x + line.width), line.x - (corner.x + corner.width));
          expect(gap, `${size.width} px`).toBeGreaterThanOrEqual(8);
          expect(line.x).toBeGreaterThanOrEqual(0);
          expect(line.x + line.width).toBeLessThanOrEqual(size.width);
        }
        await undo.click();
        await expect(eventBlock(page, title)).toBeVisible();
      });
    });
  }

  test("never draws Calm, not even before the app tells an update from a new install", async ({ page, t }) => {
    await page.addInitScript(() => {
      const seen: string[] = [];
      Object.assign(window, { seenStyles: seen });
      new MutationObserver((changes) =>
        changes
          .filter((change) => change.target === document.documentElement)
          .forEach((change) => seen.push(change.oldValue ?? "", document.documentElement.dataset.style ?? "")),
      ).observe(document, { subtree: true, attributeFilter: ["data-style"], attributeOldValue: true });
    });
    await openApp(page);
    await expect(card(page, t)).toBeVisible();
    expect(await page.evaluate(() => (window as unknown as { seenStyles: string[] }).seenStyles)).not.toContain("calm");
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

test.describe("a color picked on the wheel later", () => {
  const hueOf = (page: Page, variable: string, scheme: "light" | "dark") =>
    page.evaluate(
      ([name, colorScheme]) => {
        const root = document.documentElement;
        root.dataset.style = "calm";
        root.dataset.accent = "custom";
        root.style.setProperty("--calm-pick", "oklch(0.709 0.159 294)");
        root.style.colorScheme = colorScheme;
        const probe = document.createElement("i");
        probe.style.color = `var(${name})`;
        document.body.append(probe);
        const color = getComputedStyle(probe).color;
        probe.remove();
        return color;
      },
      [variable, scheme] as const,
    );

  for (const scheme of ["dark", "light"] as const) {
    test(`tints the accent and the neutrals of Calm with its hue in the ${scheme} theme`, async ({ page }) => {
      await openApp(page);
      for (const variable of ["--accent", "--now", "--bg", "--text"]) {
        expect(await hueOf(page, variable, scheme), variable).toMatch(/^oklch\([\d.]+ [\d.]+ 29[0-9](\.\d+)?\)$/);
      }
    });
  }
});

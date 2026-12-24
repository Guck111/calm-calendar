// The card that says the app speaks Korean now: once, after an update, where Windows has Korean.
import type { Page } from "@playwright/test";
import { koreanHint } from "@/shared/i18n/korean-hint";
import { test, expect, openApp, windowsLanguages } from "./fixtures";

const card = (page: Page) => page.getByRole("complementary", { name: koreanHint.title });
const comesNoMore = async (page: Page) => {
  await expect(card(page)).toBeHidden();
  await page.reload();
  await expect(page.locator("main [data-event-key]").first()).toBeVisible();
  await expect(card(page)).toBeHidden();
};

test.use({ storage: { mockEarlierRun: true, appearance: { style: "calm", accent: "yellow", display: "auto", text: "auto" } } });

test("the card does not take the focus and opens Settings at the language, where Korean can be chosen", async ({ page, t }) => {
  await windowsLanguages(page, ["en-GB", "ko-KR"]);
  await openApp(page);
  await expect(card(page)).toContainText(koreanHint.text);
  await page.keyboard.press("n");
  await expect(page.getByRole("textbox", { name: t.quick.label })).toBeFocused();
  await card(page).getByRole("button", { name: koreanHint.open }).click();
  await expect(card(page)).toBeHidden();
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  const language = page.getByRole("dialog", { name: t.common.settings }).getByRole("combobox", { name: t.settings.language, exact: true });
  await expect(language).toBeInViewport();
  await language.selectOption("ko");
  await expect(page.locator("html")).toHaveAttribute("lang", "ko");
  await comesNoMore(page);
});

test("the cross closes it for good and leaves the language", async ({ page }) => {
  await windowsLanguages(page, ["en-GB", "ko-KR"]);
  await openApp(page);
  await card(page).getByRole("button", { name: koreanHint.close }).click();
  await comesNoMore(page);
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
});

test("without Korean in Windows there is no card", async ({ page }) => {
  await windowsLanguages(page, ["en-GB", "ja-JP"]);
  await openApp(page);
  await comesNoMore(page);
});

test.describe("the app in Arabic", () => {
  test.use({ lang: "ar" });

  test("the card stands in the corner of the other cards, its Korean text goes from left to right in whole words", async ({ page }) => {
    await windowsLanguages(page, ["ar-EG", "ko-KR"]);
    await openApp(page);
    const box = (await card(page).boundingBox())!;
    expect(box.x).toBe(20);
    const close = (await card(page).getByRole("button", { name: koreanHint.close }).boundingBox())!;
    const title = (await card(page).getByRole("heading").boundingBox())!;
    expect(close.x).toBeGreaterThan(title.x);
    expect(await card(page).locator("p").evaluate((el) => getComputedStyle(el).wordBreak)).toBe("keep-all");
  });
});

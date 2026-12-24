// The card that says the app speaks Korean now: once, after an update, where Windows has Korean.
import type { Page } from "@playwright/test";
import { koreanHint } from "@/shared/i18n/korean-hint";
import { ko } from "@/shared/i18n/ko";
import { test, expect, openApp, windowsLanguages } from "./fixtures";

const card = (page: Page) => page.getByRole("complementary", { name: koreanHint.title });
const comesNoMore = async (page: Page) => {
  await expect(card(page)).toBeHidden();
  await page.reload();
  await expect(page.locator("main [data-event-key]").first()).toBeVisible();
  await expect(card(page)).toBeHidden();
};

const UPDATED = { mockEarlierRun: true, appearance: { style: "calm", accent: "yellow", display: "auto", text: "auto" } };
test.use({ storage: UPDATED });

test.describe("the app followed Windows and turned Korean", () => {
  test.use({ storage: { ...UPDATED, lang: "system" } });

  test("the card opens Settings at the language, where another one can be chosen", async ({ page }) => {
    await windowsLanguages(page, ["ko-KR", "en-GB"]);
    await openApp(page);
    await expect(card(page)).toContainText(koreanHint.switched.text);
    await card(page).getByRole("button", { name: koreanHint.switched.action }).click();
    const settings = page.getByRole("dialog", { name: ko.common.settings });
    await expect(settings.getByRole("combobox", { name: ko.settings.language, exact: true })).toBeInViewport();
    await settings.getByRole("combobox", { name: ko.settings.language, exact: true }).selectOption("en");
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await comesNoMore(page);
  });
});

test("the app in English: the card does not take the focus and switches to Korean at once", async ({ page, t }) => {
  await windowsLanguages(page, ["en-GB", "ko-KR"]);
  await openApp(page);
  await expect(card(page)).toContainText(koreanHint.offered.text);
  await page.keyboard.press("n");
  await expect(page.getByRole("textbox", { name: t.quick.label })).toBeFocused();
  await card(page).getByRole("button", { name: koreanHint.offered.action }).click();
  await expect(page.locator("html")).toHaveAttribute("lang", "ko");
  await expect(page.getByRole("button", { name: ko.sidebar.create })).toBeVisible();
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

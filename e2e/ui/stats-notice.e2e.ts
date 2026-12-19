// The notice about anonymous usage statistics for people who updated from a version that had none.
// In the app Rust decides whether it is due; here the mockStatsNotice switch plays that.
import type { Lang } from "../../src/shared/i18n";
import { test, expect, openApp, DICTS } from "./fixtures";

for (const lang of Object.keys(DICTS) as Lang[]) {
  test.describe(`notice about usage statistics, ${lang}`, () => {
    test.use({ lang, storage: { mockStatsNotice: true } });

    test("says what is sent and where the switch is; OK closes it for good", async ({ page, t }) => {
      await openApp(page);
      const card = page.getByRole("complementary", { name: t.stats.title });
      await expect(card).toBeVisible();
      await expect(card.getByText(t.stats.updateText(t.settings.groupHelp))).toBeVisible();
      // the long text wraps inside the card, and the card stays on screen
      expect(await card.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      const box = (await card.boundingBox())!;
      const viewport = page.viewportSize()!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
      expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);

      await card.getByRole("button", { name: t.stats.keep, exact: true }).click();
      await expect(card).toBeHidden();
      await page.reload();
      await expect(page.getByRole("button", { name: t.common.settings })).toBeVisible();
      await expect(card).toBeHidden();
    });
  });
}

test.describe("notice about usage statistics", () => {
  test.use({ storage: { mockStatsNotice: true, welcome: false } });

  test("the first-start card waits until the notice is answered; Turn off answers it too", async ({ page, t }) => {
    await openApp(page);
    const notice = page.getByRole("complementary", { name: t.stats.title });
    const welcome = page.getByRole("complementary", { name: t.welcome.title });
    await expect(notice).toBeVisible();
    await expect(welcome).toBeHidden();
    await notice.getByRole("button", { name: t.stats.off, exact: true }).click();
    await expect(notice).toBeHidden();
    await expect(welcome).toBeVisible();
  });
});

test("without the switch there is no notice", async ({ page, t }) => {
  await openApp(page);
  await expect(page.getByRole("button", { name: t.common.settings })).toBeVisible();
  await expect(page.getByRole("complementary", { name: t.stats.title })).toBeHidden();
});

test.describe("notice about usage statistics on the sign-in screen", () => {
  test.use({ storage: { mockStatsNotice: true } });

  test("in the smallest window the notice stands under the sign-in button, not over it", async ({ page, t }) => {
    await openApp(page);
    for (const name of ["work@example.com", "me@example.com"]) {
      const group = page.locator("aside").getByRole("group", { name });
      await group.getByRole("button", { name: t.sidebar.signOut, exact: true }).click({ force: true });
      await group.getByRole("button", { name: t.accounts.confirmSignOut }).click();
    }
    await page.setViewportSize({ width: 760, height: 540 });
    const signIn = page.getByRole("button", { name: t.auth.signIn, exact: true });
    const card = page.getByRole("complementary", { name: t.stats.title });
    await expect(card).toBeVisible();
    await expect(signIn).toBeInViewport();
    const button = (await signIn.boundingBox())!;
    const below = (await card.boundingBox())!;
    const screen = (await card.locator("..").boundingBox())!;
    expect(below.y).toBeGreaterThan(button.y + button.height);
    expect(below.x + below.width > button.x && button.x + button.width > below.x).toBe(true);
    expect(below.x).toBeGreaterThanOrEqual(screen.x);
    expect(below.x + below.width).toBeLessThanOrEqual(screen.x + screen.width);
    expect(await card.locator("..").getByRole("button", { name: t.auth.signIn }).count()).toBe(1);
    expect(await card.evaluate((el) => getComputedStyle(el).position)).toBe("static");
    // to the end of the sign-in screen: scrollIntoViewIfNeeded stops a fraction of a pixel short of the card's edge
    await card.evaluate((el) => el.parentElement!.scrollTo({ top: el.parentElement!.scrollHeight }));
    await expect(card).toBeInViewport({ ratio: 1 });
  });
});

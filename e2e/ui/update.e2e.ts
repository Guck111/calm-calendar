// "Version 0.x is out": the corner card of the installers from GitHub, and "A new version is out" of the
// Store build (the mockStore switch). In the app Rust finds the version; here the
// mockUpdate switch plays it. One corner card at a time: the statistics notice first, then the update, then the
// first-start card left open.
import type { Locator, Page } from "@playwright/test";
import { test, expect, openApp } from "./fixtures";

const inWindow = async (page: Page, card: Locator) => {
  const box = (await card.boundingBox())!;
  const viewport = page.viewportSize()!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
  expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
  expect(await card.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
};

test.describe("a newer version was found", () => {
  test.use({ storage: { mockUpdate: "0.20.0" } });

  test("the card sits in the corner without taking the focus; Later keeps it away after a reload", async ({ page, t }) => {
    await openApp(page);
    const card = page.getByRole("complementary", { name: t.update.title("0.20.0") });
    await expect(card).toBeVisible();
    await expect(card).toContainText(t.update.text);
    await inWindow(page, card);
    // the calendar keeps working: N still goes to quick add
    await page.keyboard.press("n");
    await expect(page.getByRole("textbox", { name: t.quick.label })).toBeFocused();

    await card.getByRole("button", { name: t.update.later, exact: true }).last().click();
    await expect(card).toBeHidden();
    await page.reload();
    await expect(page.locator("main header")).toBeVisible();
    await expect(page.locator("main [data-event-key]").first()).toBeVisible();
    await expect(card).toBeHidden();
  });

  test("in a narrow window the card stays on screen", async ({ page, t }) => {
    await page.setViewportSize({ width: 760, height: 600 });
    await openApp(page);
    const card = page.getByRole("complementary", { name: t.update.title("0.20.0") });
    await expect(card).toBeVisible();
    await inWindow(page, card);
  });

  test("on the sign-in screen of the smallest window the card stands under the sign-in button, not over it", async ({ page, t }) => {
    await openApp(page);
    for (const name of ["work@example.com", "me@example.com"]) {
      const group = page.locator("aside").getByRole("group", { name });
      await group.getByRole("button", { name: t.sidebar.signOut, exact: true }).click({ force: true });
      await group.getByRole("button", { name: t.accounts.confirmSignOut }).click();
    }
    await page.setViewportSize({ width: 760, height: 540 });
    const signIn = page.getByRole("button", { name: t.auth.signIn });
    const card = page.getByRole("complementary", { name: t.update.title("0.20.0") });
    await expect(card).toBeVisible();
    await expect(signIn).toBeInViewport();
    const button = (await signIn.boundingBox())!;
    const below = (await card.boundingBox())!;
    expect(below.y).toBeGreaterThan(button.y + button.height);
    await card.scrollIntoViewIfNeeded();
    await expect(card).toBeInViewport({ ratio: 1 });
  });
});

test.describe("a newer version and the first-start card left open", () => {
  test.use({ storage: { mockUpdate: "0.20.0", welcome: false } });

  test("the update goes first, the first-start card comes back after Later", async ({ page, t }) => {
    await openApp(page);
    const update = page.getByRole("complementary", { name: t.update.title("0.20.0") });
    const welcome = page.getByRole("complementary", { name: t.welcome.title });
    await expect(update).toBeVisible();
    await expect(welcome).toBeHidden();
    await update.getByRole("button", { name: t.update.later, exact: true }).last().click();
    await expect(welcome).toBeVisible();
    await expect(update).toBeHidden();
  });
});

test.describe("a newer version and the statistics notice", () => {
  test.use({ storage: { mockUpdate: "0.20.0", mockStatsNotice: true } });

  test("the notice is answered first, then the update shows", async ({ page, t }) => {
    await openApp(page);
    const notice = page.getByRole("complementary", { name: t.stats.title });
    const update = page.getByRole("complementary", { name: t.update.title("0.20.0") });
    await expect(notice).toBeVisible();
    await expect(update).toBeHidden();
    await notice.getByRole("button", { name: t.stats.keep, exact: true }).click();
    await expect(update).toBeVisible();
  });
});

test.describe("the Store build has an update and the rating is due", () => {
  test.use({ storage: { mockUpdate: "0.19.3.0", mockStore: true, rating: { since: "2026-10-28", answered: false } } });

  test("the card sends to Microsoft Store without a version number; the rating waits for Later", async ({ page, t }) => {
    await openApp(page);
    const update = page.getByRole("complementary", { name: t.update.storeTitle });
    const rating = page.getByRole("complementary", { name: t.rating.title });
    await expect(update).toContainText(t.update.storeText);
    await expect(update.getByRole("button", { name: t.update.storeOpen })).toBeVisible();
    await expect(update).not.toContainText("0.19.3");
    await inWindow(page, update);
    await expect(rating).toBeHidden();
    await update.getByRole("button", { name: t.update.later, exact: true }).last().click();
    await expect(update).toBeHidden();
    await expect(rating).toBeVisible();
  });
});

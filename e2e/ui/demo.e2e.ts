import type { Page } from "@playwright/test";
import { test, expect, openApp } from "./fixtures";

test.use({ storage: { mockDemo: true } });

test("dismiss the sign-in card, edit the preview, restart and sign in", async ({ page, t }) => {
  await page.goto("/");
  const intro = page.getByRole("dialog", { name: t.auth.signIn });
  await expect(intro).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(intro).toBeHidden();
  await page.locator("main").getByRole("button", { name: t.demo.label }).click();
  await intro.getByRole("button", { name: t.common.close }).click();
  await expect(page.locator("main")).toContainText(t.demo.label);
  await expect(page.locator("aside")).toContainText(t.demo.privacy);
  await expect(page.locator("aside")).toContainText(t.demo.access);
  await page.keyboard.press("Control+k");
  await expect(page.getByRole("listbox")).toBeVisible();
  await expect(page.getByRole("listbox")).not.toContainText(t.welcome.command);
  await page.keyboard.press("Escape");
  await expect(page.locator("main")).toContainText(t.demo.team);
  const input = page.locator("aside input[aria-label='Quick add an event']");
  await input.fill("tomorrow 6am Trial appointment 30 min");
  await input.press("Enter");
  await expect(page.locator("main")).toContainText("Trial appointment");
  await page.reload();
  await expect(intro).toHaveCount(0);
  await expect(page.locator("main")).toContainText(t.demo.team);
  await expect(page.locator("main")).not.toContainText("Trial appointment");
  await page.getByRole("button", { name: t.auth.signIn, exact: true }).click();
  await expect(page.locator("main")).toContainText("Team standup");
  await expect(page.locator("main")).not.toContainText(t.demo.label);
});

test("a missing client does not prevent trying an example and can be configured later", async ({ page, t }) => {
  await page.addInitScript(() => {
    if (!sessionStorage.setup) {
      localStorage.setItem("calm.mockNoClient", "true");
      sessionStorage.setup = "done";
    }
  });
  await page.goto("/");
  const intro = page.getByRole("dialog", { name: t.auth.signIn });
  await expect(intro).toContainText(t.auth.clientTitle);
  await intro.getByRole("button", { name: t.common.close }).click();
  await expect(page.locator("main")).toContainText(t.demo.team);
  await page.locator("aside").getByRole("button", { name: t.auth.clientTitle }).click();
  await expect(intro.locator("textarea")).toBeFocused();
  await intro.locator("textarea").fill("client");
  await intro.getByRole("button", { name: t.common.save }).click();
  await page.locator("aside").getByRole("button", { name: t.auth.signIn, exact: true }).click();
  await expect(page.locator("main")).toContainText("Team standup");
});

test.describe("the examples in the small windows", () => {
  for (const lang of ["en", "de", "hi", "ar"] as const) {
    test.describe(lang, () => {
      test.use({ lang });

      test("quick add keeps its hint inside the window under the label", async ({ page, t }) => {
        await page.setViewportSize({ width: 520, height: 200 });
        await page.goto("/?window=quick");
        await expect(page.locator("p", { hasText: t.demo.label })).toBeVisible();
        await page.getByRole("textbox", { name: t.quick.label }).fill("Quarterly report 19:00 @Cafe_by_the_old_railway_station");
        const keys = page.getByText(t.quick.keys);
        await expect(keys).toBeVisible();
        const box = (await keys.boundingBox())!;
        expect(box.y + box.height).toBeLessThanOrEqual(200);
      });

      test("the label of the tray agenda stands on the line of the days", async ({ page, t }) => {
        await page.setViewportSize({ width: 340, height: 440 });
        await page.goto("/?window=agenda");
        const label = page.locator("p", { hasText: t.demo.label });
        await expect(page.getByRole("heading", { level: 2 }).first()).toBeVisible();
        const startOf = (el: Element) => {
          const range = document.createRange();
          range.selectNodeContents(el);
          const { left, right, top } = range.getBoundingClientRect();
          return { start: Math.round(getComputedStyle(el).direction === "rtl" ? right : left), top };
        };
        const [text, day] = [await label.evaluate(startOf), await page.getByRole("heading", { level: 2 }).first().evaluate(startOf)];
        expect(text.start).toBe(day.start);
        expect(text.top).toBeGreaterThanOrEqual(8);
      });
    });
  }
});

test.describe("an expired sign-in", () => {
  test.use({ storage: {} });
  const expire = (page: Page) => page.evaluate(() => localStorage.setItem("calm.mockExpired", "true"));

  test("the main window asks to sign in and keeps the typed line", async ({ page, t }) => {
    await openApp(page);
    const input = page.getByRole("textbox", { name: t.quick.label });
    await input.fill("tomorrow 6am Dentist 30 min");
    await expire(page);
    await input.press("Enter");
    const signIn = page.getByRole("button", { name: t.auth.signIn, exact: true });
    await expect(signIn).toBeVisible();
    await expect(page.getByText(t.demo.label)).toHaveCount(0);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await signIn.click();
    await expect(page.locator("main")).toContainText("Team standup");
    await expect(input).toHaveValue("tomorrow 6am Dentist 30 min");
    await input.press("Enter");
    await expect(page.locator("main")).toContainText("Dentist");
  });

  for (const kind of ["quick", "widget", "agenda"]) {
    test(`the ${kind} window asks to sign in and shows no examples`, async ({ page, t }) => {
      await page.goto(`/?window=${kind}`);
      await expect(page.locator("body")).not.toContainText(t.widget.signInHint);
      await expire(page);
      await page.reload();
      await expect(page.getByText(t.widget.signInHint)).toBeVisible();
      await expect(page.getByText(t.demo.label)).toHaveCount(0);
      await expect(page.getByRole("textbox")).toHaveCount(0);
    });
  }
});

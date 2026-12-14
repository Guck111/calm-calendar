import { test, expect, openApp, dialog } from "./fixtures";

test.use({ lang: "be" });

test("the browser has no Belarusian dates, like WebView2", async ({ page }) => {
  await openApp(page);
  expect(await page.evaluate(() => Intl.DateTimeFormat.supportedLocalesOf("be-BY"))).toEqual([]);
});

test("the calendar window writes the months and the days of the week in Belarusian", async ({ page, t }) => {
  await openApp(page);
  const title = page.locator("main header h2");
  await expect(title).toHaveText(/^9–15 лістапада\s*2026$/);
  await expect(page.locator("aside")).toContainText("Лістапад 2026");
  await expect(page.locator("main")).toContainText(/Аў/i);
  await page.getByRole("tab", { name: t.toolbar.views.day, exact: true }).click();
  await expect(title).toHaveText(/^Серада, 11 лістапада/);
  await page.getByRole("tab", { name: t.toolbar.views.month, exact: true }).click();
  await expect(title).toHaveText(/^Лістапад/);
  await page.getByRole("tab", { name: t.toolbar.views.agenda, exact: true }).click();
  await expect(title).toHaveText(/лістапада – \d+ снежня\s*2026$/);
});

test("the form writes the date and the time as the region does", async ({ page, t }) => {
  await openApp(page);
  await page.locator("aside").getByRole("button", { name: t.sidebar.create }).click();
  await expect(dialog(page).locator("[data-date-field]").first()).toHaveValue("11.11.2026");
});

for (const [name, expected] of [
  ["widget", /Серада,\s*11 лістапада/],
  ["agenda", /Ср, 11 лістапада/],
] as const)
  test(`the ${name} window writes them in Belarusian`, async ({ page }) => {
    await page.goto(`/?window=${name}`);
    await expect(page.locator("body")).toContainText(expected);
    await expect(page.locator("body")).not.toContainText(/Nov|Wed|Mon|Thu/);
  });

for (const lang of ["be", "ru"] as const) test.describe(`in May, ${lang}`, () => {
  test.use({ lang, now: { year: 2026, month: 4, day: 13, hour: 9, minute: 50 } });

  test("the first day of the month has the name of the month in the case of a date", async ({ page, t }) => {
    await openApp(page);
    await page.getByRole("tab", { name: t.toolbar.views.month, exact: true }).click();
    await expect(page.locator("main").getByRole("button", { name: "1 мая", exact: true })).toBeVisible();
  });
});

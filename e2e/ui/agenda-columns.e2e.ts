// The tray agenda: titles of both days start on one line, however long the times before them are.
import { test, expect } from "./fixtures";

test.describe("in 24-hour time", () => {
  test.use({ storage: { timeFormat: "24h" }, viewport: { width: 340, height: 440 } });

  test("the titles stand apart from the short times", async ({ page }) => {
    await page.goto("/?window=agenda");
    const times = page.locator("ul button > span:first-child");
    await expect(times.first()).toBeVisible();
    expect(await times.first().evaluate((el) => el.getBoundingClientRect().width)).toBeGreaterThanOrEqual(96);
  });
});

for (const style of ["calm", "classic"]) {
  for (const lang of ["en", "ar"] as const) {
    test.describe(`${style}, ${lang}`, () => {
      test.use({ lang, storage: { appearance: { style, accent: "yellow", display: "auto", text: "auto" }, timeFormat: "12h" }, viewport: { width: 340, height: 440 } });

      test("a long time does not push its title aside", async ({ page, t }) => {
        await page.goto("/?window=agenda");
        const titles = page.locator("ul button > span:last-child");
        await expect(titles.filter({ hasText: "1:1 with Sam" }).or(titles.filter({ hasText: "Focus time" })).first()).toBeVisible();
        const starts = await titles.evaluateAll((all) =>
          all.map((el) => {
            const { left, right } = el.getBoundingClientRect();
            return Math.round(getComputedStyle(el).direction === "rtl" ? right : left);
          }),
        );
        expect(starts.length).toBeGreaterThan(3);
        expect(new Set(starts).size).toBe(1);
        await expect(page.getByText(t.common.tomorrow)).toBeVisible();
      });
    });
  }
}

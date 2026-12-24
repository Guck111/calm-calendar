// Korean: times are long («오전 10:00–오후 12:30»), lines break between words, dates go from the month to the weekday.
import { test, expect, openApp, openSettings, eventBlock, dialog } from "./fixtures";

const STYLES = ["calm", "classic", "paper", "obsidian", "showcase", "mono"];

test.use({ lang: "ko", locale: "ko-KR" });

test("the schedule has room for the longest time before the title in every style", async ({ page }) => {
  await openApp(page);
  await page.keyboard.press("a");
  const titles = page.locator("main li button").filter({ hasText: "1:1 with Sam" });
  await expect(titles.first()).toBeVisible();
  const over = await page.locator('main li button [class*="time"]').evaluateAll(async (times, styles) => {
    const found: string[] = [];
    for (const style of styles) {
      document.documentElement.dataset.style = style;
      await new Promise((resolve) => setTimeout(resolve, 150));
      await document.fonts.ready;
      for (const time of times) if (time.scrollWidth > time.clientWidth) found.push(`${style}: ${time.textContent}`);
    }
    return found;
  }, STYLES);
  expect(over).toEqual([]);
  // the titles of tasks and of events stand on one line
  const lefts = await page.locator("main li").getByText(/^(Book flights to Lisbon|Focus time|1:1 with Sam)$/).evaluateAll((all) => all.map((el) => Math.round(el.getBoundingClientRect().left)));
  expect(lefts).toHaveLength(3);
  expect(new Set(lefts).size).toBe(1);
});

test("an hour in the week shows its whole time, the part of the day once", async ({ page }) => {
  await openApp(page);
  const time = eventBlock(page, "Product review").getByText("오후 2:00–3:00", { exact: true });
  await expect(time).toBeVisible();
  expect(await time.evaluate((el) => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= el.parentElement!.getBoundingClientRect().right)).toBe(true);
});

test("the widget: the part of the day before the clock, the weekday after the date", async ({ page }) => {
  await page.goto("/?window=widget");
  await expect(page.getByRole("button").filter({ hasText: /^오전\s*9:50$/ })).toBeVisible();
  await expect(page.getByText("11월 11일 수요일", { exact: true })).toBeVisible();
});

test("the month names its first day as a date", async ({ page }) => {
  await openApp(page);
  await page.keyboard.press("m");
  await expect(page.getByText("12월 1일", { exact: true })).toBeVisible();
});

test("the texts of Settings break between words", async ({ page, t }) => {
  await openApp(page);
  const settings = await openSettings(page, t, "groupHelp");
  const broken = await settings.getByText(t.settings.usageStatsText).evaluate((el) => {
    const text = el.firstChild as Text;
    const line = (at: number) => {
      const range = document.createRange();
      range.setStart(text, at);
      range.setEnd(text, at + 1);
      return range.getBoundingClientRect().top;
    };
    return [...text.data].flatMap((char, i, all) => (i > 0 && /[가-힣]/.test(char) && /[가-힣]/.test(all[i - 1]) && line(i) > line(i - 1) + 4 ? [all.slice(i - 3, i + 3).join("")] : []));
  });
  expect(broken).toEqual([]);
});

test("a long word in the card of an event breaks anywhere, as in other languages", async ({ page }) => {
  await openApp(page);
  await eventBlock(page, "Design sync").click();
  await expect(dialog(page).getByRole("heading", { name: "Design sync" })).toHaveCSS("overflow-wrap", "anywhere");
});

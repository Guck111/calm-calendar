// The language, the first day of the week and the time format change without a reload: what the window shows then is
// what a window opened anew shows, and what was typed or on its way to Google is not lost.
import type { BrowserContext, Page } from "@playwright/test";
import { test, expect, openApp, openSettings, eventBlock, setup, DICTS, NOW } from "./fixtures";

/** every text a person can see, hear or hover over, in the order of the page */
const texts = (page: Page) =>
  page.evaluate(() => {
    const found: string[] = [document.documentElement.lang, document.documentElement.dir];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node instanceof Text) {
        if (!node.parentElement?.closest("script, style") && node.data.trim()) found.push(node.data);
        continue;
      }
      const el = node as HTMLElement;
      for (const name of ["title", "aria-label", "placeholder"]) if (el.getAttribute(name)) found.push(`${name}: ${el.getAttribute(name)}`);
      if (el instanceof HTMLInputElement || el instanceof HTMLSelectElement) found.push(`value: ${el.value}`);
    }
    return found;
  });

/** the settings window of the app, next to the window under test: what is chosen in it comes from another window */
const chooseInSettings = async (context: BrowserContext, choose: (settings: Page) => Promise<void>) => {
  const settings = await context.newPage();
  await settings.goto("/?window=settings");
  await choose(settings);
  await settings.close();
};

const WINDOWS: Record<string, { path: string; view?: string }> = {
  "the main window, Week": { path: "/" },
  "the main window, Month": { path: "/", view: "month" },
  "the main window, Schedule": { path: "/", view: "agenda" },
  "the widget": { path: "/?window=widget" },
  "the tray agenda": { path: "/?window=agenda" },
  "quick add": { path: "/?window=quick" },
  "the reminder window": { path: "/?window=alert" },
  "the settings": { path: "/?window=settings" },
};

/** the same window opened anew with the settings chosen meanwhile, at the same time of day */
const openedAnew = async (context: BrowserContext, path: string) => {
  const fresh = await context.newPage();
  await fresh.addInitScript(setup, { now: NOW, storage: {} });
  await fresh.goto(path);
  return fresh;
};

for (const [name, { path, view = "week" }] of Object.entries(WINDOWS)) {
  test.describe(name, () => {
    // a set first day: the demo events are laid out around the week at the start, and Arabic starts it on Saturday
    test.use({ storage: { view, weekStart: "monday", holidays: "PL", weekNumbers: true, secondZone: { enabled: true, zone: "Asia/Tokyo" } } });

    test("another language and time format leave nothing of the old ones", async ({ page, context, t }) => {
      const choose = async (settings: Page) => {
        await settings.getByRole("tab", { name: t.settings.groupCalendar }).click();
        await settings.getByLabel(t.settings.timeFormat).selectOption("12h");
        await settings.getByLabel(t.settings.language, { exact: true }).selectOption("ar");
      };
      await page.goto(path);
      await expect.poll(async () => (await texts(page)).length).toBeGreaterThan(3);
      const loads: string[] = [];
      page.on("load", () => loads.push(page.url()));
      if (path.includes("settings")) await choose(page);
      else await chooseInSettings(context, choose);
      await expect(page.locator("html")).toHaveAttribute("lang", "ar");

      const fresh = await openedAnew(context, path);
      await expect
        .poll(async () => {
          const [changed, anew] = [await texts(page), await texts(fresh)];
          return changed.some((text, i) => text !== anew[i]) || changed.length !== anew.length ? { changed, anew } : "the same";
        }, { timeout: 15_000 })
        .toBe("the same");
      expect(loads).toEqual([]);
    });
  });
}

for (const view of ["week", "month"]) {
  test.describe(`another first day of the week in ${view}`, () => {
    test.use({ storage: { view, weekNumbers: true } });

    test("moves the days as a window opened anew has them", async ({ page, context, t }) => {
      await openApp(page);
      const days = (window: Page) =>
        window.locator('main header > h2, main [class*="dayHead"], main [class*="weekdays"], main [class*="num"], aside [class*="miniGrid"]').allInnerTexts();
      const before = await days(page);
      await chooseInSettings(context, async (settings) => {
        await settings.getByRole("tab", { name: t.settings.groupCalendar }).click();
        await settings.getByLabel(t.settings.firstDay).selectOption("saturday");
      });
      await expect.poll(() => days(page)).not.toEqual(before);
      const fresh = await openedAnew(context, "/");
      await expect.poll(async () => JSON.stringify(await days(page)) === JSON.stringify(await days(fresh))).toBe(true);
    });
  });
}

type MockWindow = { calmMock: { slow: number } };
const slowGoogle = (page: Page, ms: number) =>
  page.evaluate((slow) => ((window as unknown as MockWindow).calmMock.slow = slow), ms);

test("an event being saved while the time format and the language change is saved once and shown", async ({ page, t }) => {
  await openApp(page);
  await page.locator("aside").getByRole("button", { name: t.sidebar.create }).click();
  const form = page.getByRole("dialog");
  await form.getByPlaceholder(t.editor.titlePlaceholder).fill("Saved once");
  await slowGoogle(page, 4000);
  await form.getByRole("button", { name: t.common.save }).click();
  await page.evaluate(() => {
    for (const [key, value] of [["calm.timeFormat", "12h"], ["calm.lang", "de"]]) {
      localStorage.setItem(key, JSON.stringify(value));
      window.dispatchEvent(new StorageEvent("storage", { key }));
    }
  });
  await expect(form.getByPlaceholder(DICTS.de.editor.titlePlaceholder)).toHaveValue("Saved once");
  await slowGoogle(page, 0);
  await expect(form).toHaveCount(0, { timeout: 10_000 });
  await expect(eventBlock(page, "Saved once")).toBeVisible();
  await expect(page.locator("main button[title]").filter({ hasText: "Saved once" })).toHaveCount(1);
});

test("the widget keeps the typed text and reads it in the new format", async ({ page, context, t }) => {
  await page.goto("/?window=widget");
  const line = page.getByPlaceholder(t.quick.widgetPlaceholder);
  await line.fill("Dentist tomorrow 15:00");
  await expect(page.getByText(/15:00–16:00/)).toBeVisible();
  await chooseInSettings(context, async (settings) => {
    await settings.getByRole("tab", { name: t.settings.groupCalendar }).click();
    await settings.getByLabel(t.settings.timeFormat).selectOption("12h");
  });
  await expect(page.getByText(/3:00\spm–4:00\spm/)).toBeVisible();
  await expect(line).toHaveValue("Dentist tomorrow 15:00");
});

test("the open calendar of a date and the list of a time keep the keys: Esc closes them, not the form", async ({ page, context, t }) => {
  await openApp(page);
  await page.locator("aside").getByRole("button", { name: t.sidebar.create }).click();
  const form = page.getByRole("dialog");
  await form.getByPlaceholder(t.editor.titlePlaceholder).fill("Still typed");
  const change = (label: string, value: string) =>
    chooseInSettings(context, async (settings) => {
      await settings.getByRole("tab", { name: t.settings.groupCalendar }).click();
      await settings.getByLabel(label).selectOption(value);
    });

  for (const [field, popup, mark, label, value] of [
    ["[data-date-field]", t.common.chooseDate, "data-day", t.settings.firstDay, "saturday"],
    ["[data-time-field]", t.common.chooseTime, "data-value", t.settings.timeFormat, "12h"],
  ]) {
    await form.locator(field).first().press("Alt+ArrowDown");
    const opened = page.getByRole("application", { name: popup });
    const focused = opened.locator(":focus");
    await expect(focused).toHaveCount(1);
    // the next day; in the list of a time, the minutes
    await page.keyboard.press("ArrowRight");
    const at = (await focused.getAttribute(mark)) as string;
    await change(label, value);
    await expect(focused).toHaveAttribute(mark, at);
    await page.keyboard.press("Escape");
    await expect(opened).toHaveCount(0);
    await expect(form.getByPlaceholder(t.editor.titlePlaceholder)).toHaveValue("Still typed");
  }
});

test.describe("holidays", () => {
  test.use({ storage: { view: "month", holidays: "PL" } });

  test("the card of a holiday closes with a new language: its calendar is another one", async ({ page, context, t }) => {
    await openApp(page);
    const holidays = page.locator('main [data-event-key*="#holiday@"]');
    await holidays.first().click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await chooseInSettings(context, async (settings) => {
      await settings.getByRole("tab", { name: t.settings.groupCalendar }).click();
      await settings.getByLabel(t.settings.language, { exact: true }).selectOption("de");
    });
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.locator('main [data-event-key*="de.polish#holiday@"]').first()).toBeVisible();
    await expect(page.locator('main [data-event-key*="en.polish#holiday@"]')).toHaveCount(0);
  });
});

test("the settings stay open in their section, the choice is in them", async ({ page, t }) => {
  await openApp(page);
  const settings = await openSettings(page, t, "groupCalendar");
  await settings.getByLabel(t.settings.language, { exact: true }).selectOption("de");
  const german = page.getByRole("dialog", { name: DICTS.de.common.settings });
  await expect(german.getByRole("tab", { name: DICTS.de.settings.groupCalendar })).toHaveAttribute("aria-selected", "true");
  await expect(german.getByLabel(DICTS.de.settings.language, { exact: true })).toHaveValue("de");
});

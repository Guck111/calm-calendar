// Common setup of the interface tests: a fixed clock, the app language and settings in localStorage.
import { test as base, expect, type Locator, type Page } from "@playwright/test";
import type { Lang } from "@/shared/i18n";
import { en } from "@/shared/i18n/en";
import { ru } from "@/shared/i18n/ru";
import { uk } from "@/shared/i18n/uk";
import { be } from "@/shared/i18n/be";
import { es } from "@/shared/i18n/es";
import { fr } from "@/shared/i18n/fr";
import { pt } from "@/shared/i18n/pt";
import { de } from "@/shared/i18n/de";
import { ja } from "@/shared/i18n/ja";
import { ko } from "@/shared/i18n/ko";
import { zh } from "@/shared/i18n/zh";
import { hi } from "@/shared/i18n/hi";
import { ar } from "@/shared/i18n/ar";
import { bn } from "@/shared/i18n/bn";

export const DICTS = { en, ru, uk, be, es, fr, pt, de, ja, ko, zh, hi, ar, bn };

/** "Now" in every test: Wednesday 11 November 2026, 9:50 in Warsaw. The mock data is built around it:
 *  the week is 9–15 November (Monday first in en-GB), a stand-up every weekday at 9:30 */
export const NOW = { year: 2026, month: 10, day: 11, hour: 9, minute: 50 };

type Options = {
  /** app language, written to localStorage before the first load */
  lang: Lang;
  /** "now" of the test, NOW unless a test needs another moment */
  now: typeof NOW;
  /** other localStorage keys (without the "calm." prefix), as JSON values */
  storage: Record<string, unknown>;
};

// Runs before the page's own scripts on every load. Time moves on from NOW, as in scripts/screenshots.mjs.
// localStorage is seeded only on the first load of a test: a reload keeps what the test changed.
// startedAt: the real moment that is NOW; without it every load starts at NOW again.
export const setup = ({ now, storage, startedAt }: { now: typeof NOW; storage: Record<string, unknown>; startedAt?: number }) => {
  const Real = Date;
  const target = new Real(now.year, now.month, now.day, now.hour, now.minute).getTime();
  const offset = target - (startedAt ?? Real.now());
  class FakeDate extends Real {
    constructor(...args: unknown[]) {
      if (args.length) super(...(args as []));
      else super(Real.now() + offset);
    }
    static override now() {
      return Real.now() + offset;
    }
  }
  globalThis.Date = FakeDate as DateConstructor;
  try {
    if (!sessionStorage.getItem("calm.e2e")) {
      sessionStorage.setItem("calm.e2e", "1");
      for (const [key, value] of Object.entries(storage)) localStorage.setItem(`calm.${key}`, JSON.stringify(value));
    }
  } catch {
    // about:blank has no storage
  }
};

export const test = base.extend<Options & { t: typeof en }>({
  lang: ["en", { option: true }],
  now: [NOW, { option: true }],
  storage: [{}, { option: true }],
  t: async ({ lang }, use) => use(DICTS[lang]),
  page: async ({ page, lang, now, storage }, use) => {
    await page.addInitScript(setup, { now, storage: { lang, view: "week", welcome: true, ...storage } });
    await use(page);
  },
});

export { expect };

/** The languages of Windows, as the page sees them; before the page is opened */
export const windowsLanguages = (page: Page, languages: string[]) =>
  page.addInitScript((list) => Object.defineProperty(navigator, "languages", { get: () => list }), languages);

/** Open the calendar and wait until the mock events are on screen */
export const openApp = async (page: Page, path = "/") => {
  await page.goto(path);
  await appReady(page);
};

export const appReady = async (page: Page) => {
  await expect(page.locator("main header")).toBeVisible();
  // calendars are loaded: their switches are in the sidebar (folded away in a narrow window)
  await expect(page.locator("aside input[type=checkbox]").first()).toBeAttached();
  // events are loaded (Week and Day): a block in a day column
  if (await page.locator('main [class*="column"]').count()) {
    await expect(page.locator('main [class*="column"] button').first()).toBeVisible();
  }
};

/** Opens Month in a window where a day holds four lines */
export const openMonth = async (page: Page) => {
  await page.setViewportSize({ width: 1440, height: 860 });
  await page.keyboard.press("m");
};

/** A timed event block in Week or Day by its title */
export const eventBlock = (page: Page, title: string) =>
  page.locator("main button[title]").filter({ hasText: title }).first();

/** The event card or form */
export const dialog = (page: Page) => page.getByRole("dialog");

/** opens the menu of commands and runs one */
export const command = async (page: Page, t: typeof en, text: string) => {
  await page.keyboard.press("Control+k");
  const menu = page.getByRole("dialog", { name: t.commands.title });
  await expect(menu.getByRole("combobox")).toBeFocused();
  await page.keyboard.type(text);
  const chosen = menu.getByRole("option", { selected: true });
  while ((await chosen.innerText()) !== text) await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(menu).toBeHidden();
};

/** "More" in the event form: time zone, travel time, color, attachments */
export const moreButton = (form: Locator, t: typeof en) =>
  form.getByRole("button", { name: new RegExp(`^${t.editor.more}`) });

/** opens "More" in the event form if it is closed */
export const showMore = async (form: Locator, t: typeof en) => {
  const more = moreButton(form, t);
  if ((await more.getAttribute("aria-expanded")) === "false") await more.click();
};

/** the "Moved: … / Deleted: … · Undo" line at the bottom of the main window */
export const undoLine = (page: Page) => page.locator('[aria-live="polite"][aria-atomic="true"]');

type Stamp = [day: number, hour?: number, minute?: number];

/** Time ("19:00", "7:00 pm", "١٩:٠٠") of a November 2026 moment, formatted by the app itself in the page:
 *  the same module instance, so the same language and region */
export const timeText = (page: Page, ...stamps: Stamp[]): Promise<string[]> =>
  page.evaluate(async (list) => {
    const path = "/src/shared/lib/date.ts";
    const { formatTime } = await import(/* @vite-ignore */ path);
    return list.map(([d, h = 0, m = 0]) => formatTime(new Date(2026, 10, d, h, m)) as string);
  }, stamps);

/** "16:00–16:45" as in the title of an event block */
export const rangeText = (page: Page, day: number, from: [number, number], to: [number, number]): Promise<string> =>
  page.evaluate(async (ends) => {
    const path = "/src/shared/lib/date.ts";
    const { formatTimeRange } = await import(/* @vite-ignore */ path);
    return formatTimeRange(...ends.map(([d, h, m]) => new Date(2026, 10, d, h, m))) as string;
  }, [[day, ...from], [day, ...to]] as const);

/** The day of the column an event block stands in: the head button above it holds the day number */
export const dayOfBlock = async (page: Page, block: ReturnType<Page["locator"]>): Promise<string> => {
  const box = await block.boundingBox();
  if (!box) throw new Error("the event block is not on screen");
  const x = box.x + box.width / 2;
  for (const head of await page.locator('main [class*="dayHead"]').all()) {
    const h = await head.boundingBox();
    if (h && x >= h.x && x <= h.x + h.width) return (await head.locator('[class*="date"]').innerText()).trim();
  }
  throw new Error("no day column under the event block");
};

/** Titles of the event blocks per day number of the week on screen: { "11": ["Team standup", …] } */
export const blocksByDay = (page: Page): Promise<Record<string, string[]>> =>
  page.evaluate(() => {
    const heads = [...document.querySelectorAll('main [class*="dayHead"]')];
    const columns = [...document.querySelectorAll('main [class*="column"]')];
    const result: Record<string, string[]> = {};
    columns.forEach((column, i) => {
      const day = (heads[i]?.querySelector('[class*="date"]') as HTMLElement | null)?.innerText.trim() ?? String(i);
      for (const block of column.querySelectorAll(":scope > button")) {
        const title = (block.querySelector('[class*="eventTitle"]') as HTMLElement | null)?.innerText.trim() ?? "";
        (result[day] ??= []).push(title);
      }
    });
    return result;
  });

/** The block of an event on one day (a series has one per day) */
export const blockOn = async (page: Page, title: string, day: number) => {
  const want = await dayNumber(page, day);
  await expect(eventBlock(page, title)).toBeVisible();
  // the event may still be on its way from the (mock) Google after saving
  const deadline = Date.now() + 5000;
  for (;;) {
    for (const block of await page.locator("main button[title]").filter({ hasText: title }).all()) {
      if ((await dayOfBlock(page, block).catch(() => "")) === want) return block;
    }
    if (Date.now() > deadline) throw new Error(`no "${title}" on day ${day}`);
    await page.waitForTimeout(200);
  }
};

/** Day numbers as the app writes them ("12", "١٢", "১২") */
export const dayNumber = (page: Page, day: number): Promise<string> =>
  page.evaluate(async (d) => {
    const path = "/src/shared/lib/date.ts";
    const { formatDayNumber } = await import(/* @vite-ignore */ path);
    return formatDayNumber(new Date(2026, 10, d)) as string;
  }, day);

/** A date as the date fields show it ("11/12/2026", "12.11.2026", "2026/11/12"), from "YYYY-MM-DD" */
export const shownDate = (page: Page, key: string): Promise<string> =>
  page.evaluate(async (k) => {
    const path = "/src/shared/lib/date-input.ts";
    const { displayDate } = await import(/* @vite-ignore */ path);
    return displayDate(k) as string;
  }, key);

type SettingsSection = "groupLook" | "groupCalendar" | "groupReminders" | "groupQuick" | "groupHelp";

/** Opens Settings (the gear) on one of its sections; without a section it is the first one, Appearance */
export const openSettings = async (page: Page, t: typeof en, section?: SettingsSection) => {
  await page.getByRole("button", { name: t.common.settings }).click();
  const settings = page.getByRole("dialog", { name: t.common.settings });
  if (section) await settings.getByRole("tab", { name: t.settings[section] }).click();
  return settings;
};

export const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The empty space inside a list (select) before its text and after its arrow, in pixels, measured on a picture of it */
export const listInsets = async (list: Locator): Promise<{ left: number; right: number }> => {
  const page = list.page();
  await page.evaluate(() => document.fonts.ready);
  const shot = `data:image/png;base64,${(await list.screenshot({ animations: "disabled" })).toString("base64")}`;
  return page.evaluate(async (src) => {
    const image = Object.assign(new Image(), { src });
    await image.decode();
    const canvas = Object.assign(document.createElement("canvas"), { width: image.width, height: image.height });
    const context = canvas.getContext("2d")!;
    context.drawImage(image, 0, 0);
    const edge = 4;
    const height = image.height - 2 * edge;
    const { data } = context.getImageData(0, edge, image.width, height);
    const brightness = (column: number, row: number) => data[(row * image.width + column) * 4];
    const background = brightness(edge, Math.floor(height / 2));
    const inked = Array.from({ length: image.width }, (_, column) => column)
      .slice(edge, -edge)
      .filter((column) => Array.from({ length: height }, (_, row) => brightness(column, row)).some((value) => Math.abs(value - background) > 60));
    return { left: inked[0], right: image.width - 1 - inked[inked.length - 1] };
  }, shot);
};

/** The look of the app as `storage`: a style of Settings, "Appearance" and a theme */
export const look = (style: string, theme: "light" | "dark" = "light") => ({
  appearance: { style, accent: "yellow", display: "auto", text: "auto" },
  theme,
});

/** The WCAG contrast of an element's text, or of the frame around it, against the plain backgrounds under it */
export const contrast = (of: Locator, part: "color" | "outlineColor" = "color"): Promise<number> =>
  of.evaluate((el, part) => {
    const canvas = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
    const luminance = (colors: string[]) => {
      for (const color of colors) {
        canvas.fillStyle = color;
        canvas.fillRect(0, 0, 1, 1);
      }
      const [r, g, b] = [...canvas.getImageData(0, 0, 1, 1).data].map((value) => {
        const share = value / 255;
        return share <= 0.04045 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const behind: string[] = [];
    for (let at = part === "color" ? el : el.parentElement; at; at = at.parentElement) behind.unshift(getComputedStyle(at).backgroundColor);
    const [low, high] = [luminance(behind), luminance([...behind, getComputedStyle(el)[part]])].sort((a, b) => a - b);
    return (high + 0.05) / (low + 0.05);
  }, part);

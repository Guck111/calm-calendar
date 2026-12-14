// Settings: the list of sections at the start edge, the options of one section at a time next to it.
import type { Locator } from "@playwright/test";
import { test, expect, openApp, openSettings } from "./fixtures";

test("sections are listed on the left; the first one, Appearance, is open", async ({ page, t }) => {
  await openApp(page);
  const settings = await openSettings(page, t);
  const tabs = settings.getByRole("tablist", { name: t.common.settings }).getByRole("tab");
  await expect(tabs).toHaveText([
    t.settings.groupLook,
    t.settings.groupCalendar,
    t.settings.groupReminders,
    t.settings.groupQuick,
    t.settings.groupHelp,
  ]);
  await expect(tabs.first()).toHaveAttribute("aria-selected", "true");
  const look = settings.getByRole("tabpanel", { name: t.settings.groupLook });
  await expect(look.getByRole("radio", { name: t.settings.themes.dark })).toBeVisible();
  await expect(settings.getByRole("tabpanel")).toHaveCount(1);
  await expect(settings.getByLabel(t.settings.language, { exact: true })).toBeHidden();

  const list = (await settings.getByRole("tablist").boundingBox())!;
  const panel = (await look.boundingBox())!;
  expect(list.x + list.width).toBeLessThanOrEqual(panel.x);
});

test("a click on a section shows its options instead of the previous ones", async ({ page, t }) => {
  await openApp(page);
  const settings = await openSettings(page, t);
  await settings.getByRole("tab", { name: t.settings.groupCalendar }).click();
  await expect(settings.getByRole("tab", { name: t.settings.groupCalendar })).toHaveAttribute("aria-selected", "true");
  const calendar = settings.getByRole("tabpanel", { name: t.settings.groupCalendar });
  await expect(calendar.getByLabel(t.settings.language, { exact: true })).toBeVisible();
  await expect(calendar.getByRole("switch", { name: t.settings.weekNumbers })).toBeVisible();
  await expect(settings.getByRole("radio", { name: t.settings.themes.dark })).toBeHidden();

  await settings.getByRole("tab", { name: t.settings.groupReminders }).click();
  await expect(settings.getByRole("tabpanel", { name: t.settings.groupReminders }).getByLabel(t.alert.label)).toBeVisible();
  await expect(calendar).toBeHidden();
});

test("Quick access: the shortcut, the widget and launch with Windows, with the note about the tray", async ({ page, t }) => {
  await openApp(page);
  const settings = await openSettings(page, t, "groupQuick");
  const quick = settings.getByRole("tabpanel", { name: t.settings.groupQuick });
  await expect(quick.getByLabel(t.settings.quickHotkey)).toBeVisible();
  // they need the app: in the browser they are there but off
  for (const name of [t.welcome.widget, t.settings.onTop, t.welcome.autostart]) {
    await expect(quick.getByRole("switch", { name })).toBeDisabled();
  }
  await expect(quick).toContainText(t.settings.trayHint);
});

test("the app version stands under the list of sections, whatever section is open", async ({ page, t }) => {
  await openApp(page);
  const settings = await openSettings(page, t);
  const version = await page.evaluate(async () => {
    const path = "/src/shared/lib/version.ts";
    return (await import(/* @vite-ignore */ path)).APP_VERSION as string;
  });
  expect(version).toMatch(/^\d+\.\d+\.\d+$/);
  const line = settings.getByText(t.settings.version(version), { exact: true });
  await expect(line).toBeVisible();
  const list = (await settings.getByRole("tablist").boundingBox())!;
  expect((await line.boundingBox())!.y).toBeGreaterThanOrEqual(list.y + list.height);
  await settings.getByRole("tab", { name: t.settings.groupCalendar }).click();
  await expect(line).toBeVisible();
});

test("What's new under the version opens this version's notes on the website", async ({ page, t }) => {
  await openApp(page);
  await page.evaluate(() => {
    const w = window as unknown as { opened: string[] };
    w.opened = [];
    window.open = (url?: string | URL) => {
      w.opened.push(String(url));
      return null;
    };
  });
  const settings = await openSettings(page, t);
  const version = await page.evaluate(async () => {
    const path = "/src/shared/lib/version.ts";
    return (await import(/* @vite-ignore */ path)).APP_VERSION as string;
  });
  await settings.getByRole("button", { name: t.settings.whatsNew }).click();
  const opened = () => page.evaluate(() => (window as unknown as { opened: string[] }).opened);
  await expect.poll(opened).toEqual([`https://calmcalendar.co.uk/whats-new.html#v${version}`]);
  // Settings stay open
  await expect(settings).toBeVisible();
});

test("arrow keys move between sections", async ({ page, t }) => {
  await openApp(page);
  const settings = await openSettings(page, t);
  const tab = (name: string) => settings.getByRole("tab", { name });
  await tab(t.settings.groupLook).focus();
  await page.keyboard.press("ArrowDown");
  await expect(tab(t.settings.groupCalendar)).toBeFocused();
  await expect(tab(t.settings.groupCalendar)).toHaveAttribute("aria-selected", "true");
  await expect(settings.getByLabel(t.settings.language, { exact: true })).toBeVisible();
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowUp");
  // from the first section up is the last one
  await expect(tab(t.settings.groupHelp)).toHaveAttribute("aria-selected", "true");
  // the calendar behind the dialog does not page on these keys
  await page.keyboard.press("Escape");
  await expect(settings).toBeHidden();
});

test("a choice made in one section is kept while another is open", async ({ page, t }) => {
  await openApp(page);
  const settings = await openSettings(page, t, "groupCalendar");
  await settings.getByRole("textbox", { name: t.settings.feedUrl }).fill("https://example.com/half-typed");
  await settings.getByRole("tab", { name: t.settings.groupLook }).click();
  await settings.getByRole("tab", { name: t.settings.groupCalendar }).click();
  await expect(settings.getByRole("textbox", { name: t.settings.feedUrl })).toHaveValue("https://example.com/half-typed");
});

test("a low window: the open section scrolls, the list of sections stays in place", async ({ page, t }) => {
  await page.setViewportSize({ width: 900, height: 540 });
  await openApp(page);
  const settings = await openSettings(page, t, "groupCalendar");
  expect(await settings.evaluate((el) => el.getBoundingClientRect().bottom <= window.innerHeight)).toBe(true);
  const panel = settings.getByRole("tabpanel", { name: t.settings.groupCalendar });
  const last = panel.getByRole("textbox", { name: t.settings.feedUrl });
  await expect(last).not.toBeInViewport();
  await panel.hover();
  await page.mouse.wheel(0, 2000);
  await expect(last).toBeInViewport();
  await expect(settings.getByRole("tab", { name: t.settings.groupLook })).toBeInViewport();
  await expect(settings.getByRole("button", { name: t.common.close })).toBeInViewport();
});

test.describe("right to left", () => {
  test.use({ lang: "ar" });

  test("the list of sections stands on the right", async ({ page, t }) => {
    await openApp(page);
    const settings = await openSettings(page, t);
    const list = (await settings.getByRole("tablist").boundingBox())!;
    const panel = (await settings.getByRole("tabpanel").boundingBox())!;
    expect(panel.x + panel.width).toBeLessThanOrEqual(list.x);
  });
});

test("the Settings window of the app has the same sections", async ({ page, t }) => {
  await page.goto("/?window=settings");
  const settings = page.getByRole("dialog", { name: t.common.settings });
  await expect(settings.getByRole("tab")).toHaveCount(5);
  await settings.getByRole("tab", { name: t.settings.groupReminders }).click();
  await expect(settings.getByRole("switch", { name: t.settings.notifications })).toBeVisible();
  // the window is filled edge to edge
  const box = (await settings.boundingBox())!;
  expect(box.width).toBe(page.viewportSize()!.width);
  expect(box.height).toBe(page.viewportSize()!.height);
});

for (const lang of ["en", "ar"] as const) {
  test.describe(`lists in ${lang}`, () => {
    test.use({ lang });

    test("the arrow of a list stands as far from its edge as the text from the other one", async ({ page, t }) => {
      await openApp(page);
      await page.getByRole("button", { name: t.common.settings }).click();
      const list = page.getByLabel(t.settings.displayFont);
      await list.scrollIntoViewIfNeeded();
      await page.mouse.move(0, 0);
      await page.evaluate(() => document.fonts.ready);
      const shot = `data:image/png;base64,${(await list.screenshot()).toString("base64")}`;
      const [left, right] = await page.evaluate(async (src) => {
        const image = Object.assign(new Image(), { src });
        await image.decode();
        const canvas = Object.assign(document.createElement("canvas"), { width: image.width, height: image.height });
        const context = canvas.getContext("2d")!;
        context.drawImage(image, 0, 0);
        const edge = 4;
        const { data } = context.getImageData(0, edge, image.width, image.height - 2 * edge);
        const brightness = (column: number, row: number) => data[(row * image.width + column) * 4];
        const background = brightness(edge, Math.floor(image.height / 2) - edge);
        const inked = Array.from({ length: image.width }, (_, column) => column)
          .slice(edge, -edge)
          .filter((column) => Array.from({ length: image.height - 2 * edge }, (_, row) => brightness(column, row)).some((value) => Math.abs(value - background) > 60));
        return [inked[0], image.width - 1 - inked[inked.length - 1]];
      }, shot);
      const padding = Number.parseFloat(await list.evaluate((el) => getComputedStyle(el).getPropertyValue("--form-field-pad")));
      expect(left).toBeGreaterThanOrEqual(padding - 1);
      expect(right).toBeGreaterThanOrEqual(padding - 1);
      expect(Math.abs(left - right)).toBeLessThanOrEqual(3);
    });
  });
}

test("in forced colors the switches, the palettes and every choice made can be seen", async ({ page, t }) => {
  await page.emulateMedia({ forcedColors: "active" });
  await openApp(page);
  const settings = await openSettings(page, t);
  const css = (target: Locator, property: string, pseudo?: string) =>
    target.evaluate((el, [name, part]) => getComputedStyle(el, part).getPropertyValue(name as string), [property, pseudo] as const);

  for (const toggle of await settings.getByRole("switch", { includeHidden: true }).all()) {
    expect(await css(toggle, "appearance")).toBe("auto");
    expect(await css(toggle, "content", "::after")).toBe("none");
  }

  const palettes = settings.getByRole("radiogroup", { name: t.settings.palette });
  const samples = await palettes.locator("[data-accent-preview]").all();
  expect(new Set(await Promise.all(samples.map((sample) => css(sample, "background-image")))).size).toBe(3);

  const marks: [string, string][] = [
    [t.settings.palette, "border-top-color"],
    [t.settings.style, "border-top-color"],
    [t.settings.theme, "background-color"],
  ];
  for (const [group, property] of marks) {
    const choices = settings.getByRole("radiogroup", { name: group });
    const picked = choices.getByRole("radio", { checked: true });
    const chosen = await css(picked, property);
    await picked.focus();
    await page.keyboard.press("Shift");
    expect(await css(picked, "outline-style"), group).toBe("solid");
    await picked.blur();
    expect(await css(picked, "outline-style"), group).toBe("none");
    for (const other of await choices.getByRole("radio", { checked: false }).all()) expect(await css(other, property), group).not.toBe(chosen);
  }
  const sections = settings.getByRole("tablist", { name: t.common.settings });
  expect(await css(sections.getByRole("tab", { selected: true }), "background-color")).not.toBe(
    await css(sections.getByRole("tab", { selected: false }).first(), "background-color"),
  );
});

for (const lang of ["ar", "hi", "bn"] as const) {
  test.describe(`lettering in ${lang}`, () => {
    test.use({ lang });

    test("no text in the script of the language is spaced out: it would break its joined letters", async ({ page, t }) => {
      const spaced = () =>
        page.evaluate(() =>
          [...document.querySelectorAll("body *")]
            .filter((el) => [...el.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && /[\p{Script=Arabic}\p{Script=Devanagari}\p{Script=Bengali}]/u.test(node.textContent ?? "")))
            .filter((el) => getComputedStyle(el).letterSpacing !== "normal")
            .map((el) => `${el.className}: ${el.textContent} ${getComputedStyle(el).letterSpacing}`),
        );
      await openApp(page);
      expect(await spaced()).toEqual([]);
      await page.getByRole("tab", { name: t.toolbar.views.month }).click();
      await expect(page.locator("main [data-event-key]").first()).toBeVisible();
      expect(await spaced()).toEqual([]);
      await openSettings(page, t);
      for (const style of ["calm", "classic", "paper", "obsidian", "showcase", "mono"] as const) {
        await page.getByRole("radio", { name: t.settings.styles[style], exact: true }).click();
        expect(await spaced(), style).toEqual([]);
      }
    });
  });
}

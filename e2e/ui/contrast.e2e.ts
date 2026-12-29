// Windows contrast themes (forced-colors: active): the browser drops gradients, shadows and glows and keeps the transparency
// of fills, so every surface, edge, choice and calendar color must stay without them.
import type { Locator, Page } from "@playwright/test";
import { test, expect, openApp, openMonth, openSettings, eventBlock, dialog, look, NOW, showMore, undoLine } from "./fixtures";

const STYLES = ["calm", "classic", "paper", "obsidian", "showcase", "mono"];

const css = (target: Locator, property: string, pseudo?: string) =>
  target.first().evaluate((el, [name, part]) => getComputedStyle(el, part).getPropertyValue(name as string), [property, pseudo] as const);

const system = (page: Page, name: string) =>
  page.evaluate((color) => {
    const probe = document.createElement("i");
    probe.style.backgroundColor = color;
    document.body.append(probe);
    const shown = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return shown;
  }, name);

const expectLine = async (target: Locator, what: string) => {
  await expect(target.first(), what).toBeVisible();
  for (const side of ["top", "bottom", "left", "right"]) {
    expect(await css(target, `border-${side}-style`), `${what}, ${side}`).toBe("solid");
    expect(parseFloat(await css(target, `border-${side}-width`)), `${what}, ${side}`).toBeGreaterThanOrEqual(1);
  }
};

const expectSurface = async (target: Locator, what: string, window = false) => {
  await expect(target.first(), what).toBeVisible();
  if (window) expect(await css(target, "outline-style"), what).toBe("solid");
  else await expectLine(target, what);
  expect(await css(target, "background-color"), what).toBe(await system(target.page(), "Canvas"));
};

const expectChosen = async (chosen: Locator, other: Locator, what: string) => {
  const highlight = await system(chosen.page(), "Highlight");
  await expect(chosen.first(), what).toHaveCSS("background-color", highlight);
  await chosen.first().focus();
  await chosen.page().keyboard.press("Shift");
  expect(await css(chosen, "outline-style"), `${what}, the focus`).toBe("solid");
  const inside = parseFloat(await css(chosen, "outline-offset")) < 0;
  expect(await css(chosen, "outline-color"), `${what}, the focus`).toBe(inside ? await system(chosen.page(), "HighlightText") : highlight);
  expect(await css(other, "background-color"), what).not.toBe(highlight);
};

const glass = (page: Page) => page.evaluate(() => document.documentElement.setAttribute("data-glass", ""));

const openForm = async (page: Page, title: string, edit: string) => {
  await eventBlock(page, title).click();
  await dialog(page).getByRole("button", { name: edit }).click();
  return dialog(page);
};

test.beforeEach(({ page }) => page.emulateMedia({ forcedColors: "active", reducedMotion: "reduce" }));

for (const style of STYLES) {
  test.describe(`in ${style}`, () => {
    test.use({ storage: look(style), viewport: { width: 1560, height: 800 } });

    test("every window over the calendar is opaque and has an edge", async ({ page, t }) => {
      await openApp(page);
      await eventBlock(page, "Dentist").click();
      await expectSurface(dialog(page), "the event card");
      await dialog(page).getByRole("button", { name: t.editor.edit }).click();
      await expectSurface(dialog(page), "the event form");
      const footer = dialog(page).getByRole("button", { name: t.common.save }).locator("xpath=ancestor::*[contains(@class, 'footer')]");
      expect(await css(footer, "background-color")).toBe(await system(page, "Canvas"));
      await page.keyboard.press("Escape");
      await page.keyboard.press("Escape");
      await expect(dialog(page)).toHaveCount(0);

      await page.getByRole("button", { name: t.toolbar.freeSlots }).click();
      await expectSurface(dialog(page), "Free time");
      await page.keyboard.press("Escape");
      await page.keyboard.press("Shift+?");
      await expectSurface(dialog(page), "the shortcuts");
      await page.keyboard.press("Escape");
      await page.keyboard.press("Control+k");
      await expectSurface(dialog(page), "Ctrl+K");
      await page.keyboard.type(t.welcome.command.slice(0, 6));
      await page.getByRole("option", { name: t.welcome.command }).click();
      await expectSurface(page.getByRole("complementary", { name: t.welcome.title }), "a corner card");
      await page.keyboard.press("Control+f");
      await page.keyboard.type("team");
      await expectSurface(page.locator("main header").getByRole("listbox").locator(".."), "the search results");
      await page.keyboard.press("Escape");
      await expectSurface(await openSettings(page, t), "Settings");
      await page.keyboard.press("Escape");

      await eventBlock(page, "Spanish class").click();
      await dialog(page).getByRole("button", { name: t.editor.delete }).click();
      await expectSurface(undoLine(page).getByRole("button", { name: t.editor.undo }).locator(".."), "the Deleted line");
    });

    test("the small windows are opaque and have an edge, with glass on too", async ({ page }) => {
      await page.goto("/?window=widget");
      const widget = page.locator('[class*="_card_"]');
      await expectSurface(widget, "the widget");
      await glass(page);
      await expectSurface(widget, "the widget with glass");
      await widget.locator('[class*="corner"]').click();
      await expectSurface(widget, "the compact widget");
      for (const name of ["alert", "agenda", "quick"]) {
        await page.goto(`/?window=${name}`);
        await expectSurface(page.locator('[class*="_glass_"]'), name, true);
      }
    });

    test("the main window has no glass", async ({ page }) => {
      await openApp(page);
      await glass(page);
      await page.evaluate(() => void window.dispatchEvent(new Event("blur")));
      await expect(page.locator("main header h2"), "the title without the focus").toHaveCSS("opacity", "1");
      const canvas = await system(page, "Canvas");
      for (const part of ["html", "aside", "main header", 'main [class*="_wrap_"]']) {
        await expect(page.locator(part).first(), part).toHaveCSS("background-color", canvas);
      }
      expect(await css(page.locator("aside"), "border-right-width"), "the side panel ends with a line").toBe("1px");
    });

    test("the fields and the switches have an edge, the open view and list are marked", async ({ page }) => {
      await openApp(page);
      const header = page.locator("main header");
      const side = page.locator("aside");
      const quick = side.locator('label:has(input[aria-keyshortcuts="N"])');
      await expectLine(quick, "quick add");
      await expectLine(header.locator("input"), "search");
      await expectLine(header.getByRole("tablist"), "the views");
      await expectLine(side.getByRole("tablist"), "the lists");
      await expectChosen(header.getByRole("tab", { selected: true }), header.getByRole("tab", { selected: false }), "the views");
      await expectChosen(side.getByRole("tab", { selected: true }), side.getByRole("tab", { selected: false }), "the lists");
      await quick.getByRole("textbox").focus();
      expect(await css(quick, "outline-style")).toBe("solid");
    });

    test("an answer to an invitation has an edge before it is given and is marked after", async ({ page, t }) => {
      await openApp(page);
      await eventBlock(page, "Quarterly planning").click();
      const [yes, no, maybe] = [t.editor.rsvpYes, t.editor.rsvpNo, t.editor.rsvpMaybe].map((name) =>
        dialog(page).getByRole("button", { name, exact: true }),
      );
      for (const answer of [yes, no, maybe]) await expectLine(answer, "an answer");
      await yes.click();
      await expect(yes).toHaveAttribute("aria-pressed", "true");
      await expectChosen(yes, no, "the answers");
    });

    test("today in the widget is marked, the days with events and the rows keep their colors", async ({ page }) => {
      await page.goto("/?window=widget");
      expect(await css(page.locator('[class*="_today_"] [class*="_num_"]'), "outline-style")).toBe("solid");
      const dot = page.locator('[class*="_dot_"]').first();
      await expect(dot).toBeAttached();
      expect(await css(dot, "background-color")).toBe(await system(page, "CanvasText"));
      const bars = () =>
        page.locator('[class*="_bar_"]').evaluateAll((rows) => rows.map((row) => getComputedStyle(row, "::before").backgroundColor));
      await expect(page.locator('[class*="_bar_"]').first()).toBeVisible();
      expect(new Set(await bars()).size).toBeGreaterThan(1);
      await page.goto("/?window=agenda");
      await expect(page.locator('[class*="_bar_"]').first()).toBeVisible();
      expect(new Set(await bars()).size).toBeGreaterThan(1);
    });

    test.describe("on Saturday", () => {
      test.use({ now: { ...NOW, day: 14 } });

      test("past events are paler than the coming ones, on the hours and all day", async ({ page }) => {
        await openApp(page);
        const faded = (title: string) =>
          css(page.locator("main button[data-event-key]").filter({ hasText: title }), "opacity").then((opacity) => Number(opacity) < 0.7);
        expect(await faded("Design sync")).toBe(true);
        expect(await faded("Mom's birthday")).toBe(true);
        expect(await faded("Sprint demo")).toBe(false);
        await page.keyboard.press("d");
        await expect(page.locator('main [class*="column"]')).toHaveCount(1);
        expect(await faded("Sprint demo")).toBe(false);
        await page.keyboard.press("ArrowLeft");
        await expect(eventBlock(page, "Morning run")).toBeVisible();
        expect(await faded("Morning run")).toBe(true);
        expect(await faded("Mom's birthday")).toBe(true);
      });
    });

    test("the week keeps hour lines, and events a mark of their calendar over an opaque tile", async ({ page }) => {
      await openApp(page);
      const canvas = await system(page, "Canvas");
      expect(await css(page.locator('main [class*="column"]'), "background-image", "::before")).toContain("gradient");
      const colors = new Set<string>();
      for (const title of ["Dentist", "Design sync", "Morning run"]) {
        const event = eventBlock(page, title);
        const mark = event.locator('[class*="eventTitle"]');
        expect(await css(event, "background-color")).toBe(canvas);
        expect(await css(mark, "display", "::before")).toBe("block");
        colors.add(await css(mark, "background-color", "::before"));
        await event.hover();
        expect(await css(event, "background-color")).toBe(canvas);
      }
      expect(colors.size).toBe(3);
      expect(await css(page.locator('main [class*="nowBadge"]'), "background-color")).toBe(canvas);
      const bar = page.locator("main button[data-event-key]").filter({ hasText: "Mom's birthday" });
      const inWeek = await css(bar, "background-color", "::before");
      expect(inWeek).not.toBe(canvas);
      await openMonth(page);
      await expect(page.locator("main [data-drop-day]").first()).toBeVisible();
      expect(await css(bar, "background-color", "::before")).toBe(inWeek);
    });
  });
}

test("the day a dragged task will land on has an outline, in the all-day row and in the month", async ({ page }) => {
  await openApp(page);
  await page.locator("aside").getByRole("tab").nth(1).click();
  const task = page.locator("aside").getByRole("button", { name: "Renew passport", exact: true });
  const day = page.locator('main [data-drop-day="2026-11-13"]');
  const other = page.locator('main [data-drop-day="2026-11-14"]');
  const expectMarked = async () => {
    await task.hover();
    await page.mouse.down();
    const { x, y, width } = (await day.boundingBox())!;
    await page.mouse.move(x + width / 2, y + 8, { steps: 8 });
    await expect(day).toHaveCSS("outline-style", "solid");
    expect(await css(day, "outline-color")).toBe(await system(page, "Highlight"));
    expect(await css(other, "outline-style")).toBe("none");
    await page.keyboard.press("Escape");
    await page.mouse.up();
    await expect(day).toHaveCSS("outline-style", "none");
  };
  await expectMarked();
  await openMonth(page);
  await expect(page.locator("main [data-drop-day]")).toHaveCount(42);
  await expectMarked();
});

test("a hidden calendar is an empty ring, a shown one is filled with its color", async ({ page }) => {
  await openApp(page);
  const row = page.locator("aside label", { has: page.locator("input[type=checkbox]") }).first();
  const swatch = row.locator('[class*="swatch"]');
  const shown = await css(swatch, "background-color");
  expect(shown).not.toBe(await system(page, "Canvas"));
  expect(await css(swatch, "border-top-color")).toBe(shown);
  await row.click();
  await expect(swatch).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  expect(await css(swatch, "border-top-color")).toBe(shown);
});

test("the colors of an event can be told apart, the calendar's own is a ring", async ({ page, t }) => {
  await openApp(page);
  await eventBlock(page, "Dentist").click();
  expect(await css(dialog(page).locator('dd [class*="swatch"]'), "background-color")).not.toBe(await system(page, "Canvas"));
  await dialog(page).getByRole("button", { name: t.editor.edit }).click();
  await showMore(dialog(page), t);
  const colors = dialog(page).getByRole("radiogroup", { name: t.editor.color }).getByRole("radio");
  const fills = await colors.evaluateAll((list) => list.slice(1).map((el) => getComputedStyle(el).backgroundColor));
  expect(new Set(fills).size).toBe(11);
  await expectLine(colors, "the calendar color");
  expect(await css(colors, "background-color")).toBe("rgba(0, 0, 0, 0)");
  expect(await css(colors, "box-shadow")).toBe("none");
  expect(parseFloat(await css(colors, "border-top-width"))).toBeLessThan(parseFloat(await css(colors, "width")) / 3);
  await colors.nth(1).focus();
  await page.keyboard.press("Shift");
  expect(await css(colors.nth(1), "outline-color")).toBe(await system(page, "Highlight"));
});

test("the chosen theme in Settings shows the focus", async ({ page, t }) => {
  await openApp(page);
  const themes = (await openSettings(page, t)).getByRole("radiogroup", { name: t.settings.theme });
  await expectChosen(themes.getByRole("radio", { checked: true }), themes.getByRole("radio", { checked: false }), "the themes");
});

test("a shown task list is filled with the text color, the app has none of its own for it", async ({ page }) => {
  await openApp(page);
  await page.locator("aside").getByRole("tab").nth(1).click();
  const swatch = page.locator('aside [class*="swatch"]');
  await expect(swatch.first()).toBeVisible();
  for (const property of ["background-color", "border-top-color"]) {
    expect(await css(swatch, property)).toBe(await system(page, "CanvasText"));
  }
});

test("the days of a repeat and the times of a list: the chosen ones are marked", async ({ page, t }) => {
  await openApp(page);
  const form = await openForm(page, "Dentist", t.editor.edit);
  await form.getByLabel(t.repeat.label).first().selectOption("custom");
  await form.getByRole("combobox", { name: t.repeat.period }).selectOption("WEEKLY");
  const days = form.locator("button[aria-pressed]");
  await expectChosen(days.and(page.locator('[aria-pressed="true"]')), days.and(page.locator('[aria-pressed="false"]')), "the days");
  await form.getByLabel(t.editor.startTime).press("F4");
  const times = page.getByRole("listbox").locator('[role="option"]');
  await expectChosen(times.and(page.locator('[aria-selected="true"]')), times.and(page.locator(':not([aria-selected="true"])')), "the times");
});

test("every text field of the form shows its edge and the focus", async ({ page, t }) => {
  await openApp(page);
  const form = await openForm(page, "Dentist", t.editor.edit);
  await showMore(form, t);
  for (const field of await form.locator("label select, label input:not([type=checkbox]), textarea").all()) {
    await expectLine(field, await field.evaluate((el) => el.outerHTML));
    await field.focus();
    await page.keyboard.press("Shift");
    expect(await css(field, "outline-style")).toBe("solid");
  }
});

test("the dot of an all-day bar stays round next to a title longer than the bar", async ({ page }) => {
  await page.setViewportSize({ width: 620, height: 700 });
  await openApp(page);
  const bar = page.locator("main button[data-event-key]").filter({ hasText: "Mom's birthday" });
  expect(await bar.evaluate((el) => el.clientWidth)).toBeLessThan(80);
  expect(await css(bar, "width", "::before")).toBe(await css(bar, "height", "::before"));
});

test("the view menu of a narrow window has an edge and marks the open view", async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 700 });
  await openApp(page);
  const button = page.locator('main header [aria-haspopup="menu"]');
  await expectLine(button, "the view menu");
  await button.click();
  await expectChosen(page.getByRole("menuitemradio", { checked: true }), page.getByRole("menuitemradio", { checked: false }), "the views");
});

test("outside of a contrast theme the same parts have no border", async ({ page, t }) => {
  await page.emulateMedia({ forcedColors: "none" });
  await openApp(page);
  const header = page.locator("main header");
  for (const part of [header.locator("input"), header.getByRole("tablist"), page.locator('aside label:has(input[aria-keyshortcuts="N"])')]) {
    expect(await css(part, "border-top-width")).toBe("0px");
  }
  expect(await css(page.locator('main [class*="column"]'), "content", "::before")).toBe("none");
  await eventBlock(page, "Quarterly planning").click();
  expect(await css(dialog(page), "border-top-width")).toBe("0px");
  expect(await css(dialog(page).getByRole("button", { name: t.editor.rsvpNo, exact: true }), "border-top-width")).toBe("0px");
});

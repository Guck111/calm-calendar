// Month and Schedule views, week numbers, holidays, search.
import { test, expect, setup, openApp, openMonth, openSettings as openSection, eventBlock, dialog, contrast, look, DICTS, NOW } from "./fixtures";
import type { Locator, Page } from "@playwright/test";
import type { en } from "@/shared/i18n/en";
import { STYLES } from "@/shared/lib/appearance";

const openSettings = (page: Page, t: typeof en) => openSection(page, t, "groupCalendar");

test("view switch: buttons and keys D, W, M, A", async ({ page, t }) => {
  await openApp(page);
  const tab = (id: keyof typeof t.toolbar.views) => page.getByRole("tab", { name: t.toolbar.views[id] });
  await expect(tab("week")).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("d");
  await expect(tab("day")).toHaveAttribute("aria-selected", "true");
  await expect(page.locator('main [class*="column"]')).toHaveCount(1);
  await page.keyboard.press("m");
  await expect(tab("month")).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("a");
  await expect(tab("agenda")).toHaveAttribute("aria-selected", "true");
  await tab("week").click();
  await expect(page.locator('main [class*="column"]')).toHaveCount(7);
  // the view is remembered
  await page.reload();
  await expect(tab("week")).toHaveAttribute("aria-selected", "true");
});

test("arrows and Today move through weeks", async ({ page, t }) => {
  await openApp(page);
  const title = page.locator("main header h2");
  await expect(title).toHaveText("9 – 15 November 2026");
  await page.keyboard.press("ArrowRight");
  await expect(title).toHaveText("16 – 22 November 2026");
  await page.getByRole("button", { name: t.toolbar.back }).click();
  await page.getByRole("button", { name: t.toolbar.back }).click();
  await expect(title).toHaveText("2 – 8 November 2026");
  await page.keyboard.press("t");
  await expect(title).toHaveText("9 – 15 November 2026");
});

test("month view: events, \"N more\" and a click on a day", async ({ page, t }) => {
  await openApp(page);
  await openMonth(page);
  const month = page.locator("main");
  await expect(month.getByTitle("Mom's birthday")).toBeVisible();
  await expect(month.getByTitle("Dentist")).toBeVisible();
  // Friday 13: the birthday, Morning run, Team standup, 1:1 with Sam, Dinner → two more than fit
  await expect(month.getByText(t.month.more(2))).toBeVisible();
  await month.getByTitle(t.common.openDay).filter({ hasText: /^13$/ }).first().click();
  await expect(page.getByRole("tab", { name: t.toolbar.views.day })).toHaveAttribute("aria-selected", "true");
  await expect(eventBlock(page, "1:1 with Sam")).toBeVisible();
});

test("schedule: four weeks by day, days without events skipped", async ({ page, t }) => {
  await openApp(page);
  await page.keyboard.press("a");
  const days = page.locator('main section button[title="' + t.common.openDay + '"]');
  await expect(days.first()).toHaveText("Wed 11 November");
  await expect(page.locator("main section").first()).toContainText("Dentist");
  // weekdays have the stand-up; weekends of the next weeks are empty
  await expect(days.filter({ hasText: "Fri 20 November" })).toHaveCount(1);
  await expect(days.filter({ hasText: "Sat 21 November" })).toHaveCount(0);
  await expect(days.last()).toHaveText("Tue 8 December");
  await page.locator("main li button").filter({ hasText: "Hiring panel" }).click();
  await expect(dialog(page).getByRole("heading", { name: "Hiring panel" })).toBeVisible();
});

test("week numbers in the title, the mini month and Month", async ({ page, t }) => {
  await openApp(page);
  const title = page.locator("main header h2");
  await expect(title).not.toContainText(t.time.week("46"));
  const settings = await openSettings(page, t);
  await settings.getByRole("switch", { name: t.settings.weekNumbers }).check();
  await settings.getByRole("button", { name: t.common.close }).click();
  await expect(title).toContainText(t.time.week("46"));
  await expect(page.locator('aside [class*="weekNo"]').filter({ hasText: /^46$/ })).toBeVisible();
  await page.keyboard.press("m");
  await expect(page.locator('main [class*="weekNo"]').filter({ hasText: /^46$/ })).toBeVisible();
  // the setting is remembered
  await page.reload();
  await expect(page.locator('main [class*="weekNo"]').first()).toBeVisible();
});

test("holidays: a country's calendar as a separate group, read only", async ({ page, t }) => {
  await openApp(page);
  const settings = await openSettings(page, t);
  await settings.getByLabel(t.settings.holidays).selectOption("PL");
  await settings.getByRole("button", { name: t.common.close }).click();
  const group = page.locator("aside").getByRole("group", { name: t.sidebar.holidays });
  await expect(group).toContainText("Poland");
  // the mock holiday calendar has a holiday on the 11th and the 25th of each month
  const holiday = page.locator("main").getByRole("button", { name: /en\.polish/ });
  await expect(holiday).toBeVisible();
  await holiday.click();
  await expect(dialog(page)).toContainText(t.editor.readOnly);
  await expect(dialog(page).getByRole("button", { name: t.editor.edit })).toHaveCount(0);
  await page.keyboard.press("Escape");
  // "Don't show" removes the group
  const again = await openSettings(page, t);
  await again.getByLabel(t.settings.holidays).selectOption("");
  await again.getByRole("button", { name: t.common.close }).click();
  await expect(group).toHaveCount(0);
});

test("search: Ctrl+F, results, a click opens the event on its day", async ({ page, t }) => {
  await openApp(page);
  await page.keyboard.press("Control+f");
  const field = page.getByRole("combobox", { name: t.search.label });
  await expect(field).toBeFocused();
  await field.fill("sprint");
  const result = page.getByRole("option").filter({ hasText: "Sprint demo" });
  await expect(result).toBeVisible();
  await result.click();
  await expect(dialog(page).getByRole("heading", { name: "Sprint demo" })).toBeVisible();
});

for (const where of ["search", "command menu"] as const) {
  test(`${where}: the accessibility tree has the field, its list, the chosen row and what is said`, async ({ page, t }) => {
    await openApp(page);
    const search = where === "search";
    await page.keyboard.press(search ? "Control+f" : "Control+k");
    const name = search ? t.search.label : t.commands.title;
    const field = page.getByRole("combobox", { name });
    await expect(field).toBeFocused();
    await field.fill(search ? "team" : "day");
    const list = page.getByRole("listbox", { name });
    await expect(list).toBeVisible();
    const cdp = await page.context().newCDPSession(page);
    type Value = { value?: unknown; relatedNodes?: { backendDOMNodeId: number }[] };
    type Node = { role?: Value; name?: Value; backendDOMNodeId: number; properties?: { name: string; value: Value }[] };
    const tree = async () => {
      const { nodes } = (await cdp.send("Accessibility.getFullAXTree")) as unknown as { nodes: Node[] };
      const prop = (n: Node | undefined, key: string) => n?.properties?.find((p) => p.name === key)?.value;
      const input = nodes.find((n) => prop(n, "focused")?.value === true && n.role?.value === "combobox");
      const options = nodes.filter((n) => n.role?.value === "option");
      const at = prop(input, "activedescendant")?.relatedNodes?.[0].backendDOMNodeId;
      return {
        expanded: prop(input, "expanded")?.value,
        chosen: options.filter((n) => prop(n, "selected")?.value === true).map((n) => n.name?.value),
        followed: options.filter((n) => n.backendDOMNodeId === at).map((n) => n.name?.value),
        options: options.length,
      };
    };
    const names = await list.getByRole("option").allTextContents();
    expect(names.length).toBeGreaterThan(1);
    const first = await tree();
    expect(first).toMatchObject({ expanded: true, options: names.length });
    expect(first.chosen).toHaveLength(1);
    expect(first.followed).toEqual(first.chosen);
    await page.keyboard.press("ArrowDown");
    const second = await tree();
    expect(second.followed).toEqual(second.chosen);
    expect(second.chosen).not.toEqual(first.chosen);
    const said = (search ? page.getByRole("combobox", { name: t.search.label }).locator("..") : page.getByRole("dialog")).locator("[aria-live=polite]");
    await expect(said).toHaveText(t.search.found(names.length));
    // a command is offered for any text: only a blank search finds nothing
    if (!search) return;
    await field.fill("zzzz");
    await expect(said).toHaveText(t.search.nothing);
    await expect(list).toHaveCount(0);
    expect((await tree()).expanded).toBe(false);
  });
}

test("hiding a calendar hides its events", async ({ page }) => {
  await openApp(page);
  await expect(eventBlock(page, "Yoga")).toBeVisible();
  await page.locator("aside label[title=\"Fitness\"]").click();
  await expect(page.locator("aside label[title=\"Fitness\"] input")).not.toBeChecked();
  await expect(eventBlock(page, "Yoga")).toHaveCount(0);
  await page.reload();
  await expect(eventBlock(page, "Dentist")).toBeVisible();
  await expect(eventBlock(page, "Yoga")).toHaveCount(0);
});

// "Now" is Wednesday 9:50: Monday's events and this morning's stand-up (9:30–9:45) are over
const opacity = (page: Page, selector: string, title: string) =>
  page.locator(selector).filter({ hasText: title }).first().evaluate((el) => Number(getComputedStyle(el).opacity));

/** a tile with volume has a gradient fill; a past one is flat */
const fill = (page: Page, title: string) =>
  page.locator("main button[title]").filter({ hasText: title }).first().evaluate((el) => getComputedStyle(el).backgroundImage);

test("past events are flat in Week and dimmed in Month and Schedule", async ({ page }) => {
  await openApp(page);
  expect(await fill(page, "Brunch with Anna")).toBe("none");
  expect(await fill(page, "Design sync")).toMatch(/^linear-gradient/);

  await openMonth(page);
  expect(await opacity(page, "main button[title]", "Brunch with Anna")).toBeLessThan(1);
  expect(await opacity(page, "main button[title]", "Dentist")).toBe(1);

  await page.keyboard.press("a");
  expect(await opacity(page, "main li button", "Team standup")).toBeLessThan(1);
  expect(await opacity(page, "main li button", "Design sync")).toBe(1);
});

/** the glow around the now line stays inside the grid: no sideways scroll, no empty scroll past midnight */
const expectNoOverflow = async (page: Page) => {
  const grid = page.locator('main [class*="scroll"]').first();
  await expect(grid.locator('[class*="nowSegment"]')).toBeAttached();
  const size = await grid.evaluate((el) => ({
    wide: el.scrollWidth - el.clientWidth,
    tall: el.scrollHeight - (el.firstElementChild as HTMLElement).offsetHeight,
  }));
  expect(size).toEqual({ wide: 0, tall: 0 });
};

test("the now line's glow keeps the Day view from scrolling sideways", async ({ page }) => {
  await openApp(page);
  await page.keyboard.press("d");
  await expectNoOverflow(page);
});

test.describe("today in the last column of the week, late at night", () => {
  test.use({ now: { ...NOW, day: 15, hour: 23, minute: 50 } });

  test("the now line's glow keeps the week from scrolling sideways or past midnight", async ({ page }) => {
    await openApp(page);
    await expectNoOverflow(page);
  });
});

const bottomOf = async (tile: Locator) => {
  const box = (await tile.boundingBox())!;
  return Math.round((box.y + box.height) * 10) / 10;
};

/** the cursor rests on the bottom edge; the tile must not slide out from under it and back */
const expectBottomHolds = async (page: Page, tile: Locator) => {
  const box = (await tile.boundingBox())!;
  const rest = await bottomOf(tile);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height - 1);
  await page.waitForTimeout(600);
  const bottoms: number[] = [];
  for (let i = 0; i < 4; i++) {
    bottoms.push(await bottomOf(tile));
    await page.waitForTimeout(100);
  }
  expect(bottoms).toEqual(Array(4).fill(rest));
  await page.mouse.move(0, 0);
  await page.waitForTimeout(600);
};

const standup = (page: Page, past: boolean) =>
  page.locator(`main button[title]${past ? "" : ":not([class*=past])"}`).filter({ hasText: "Team standup" }).first();

test("an event lifts under the mouse with its bottom edge in place, so the resize edge holds still", async ({ page }) => {
  await openApp(page);
  await expectBottomHolds(page, eventBlock(page, "Design sync"));
});

test("a short event, future or past, holds its bottom edge under the mouse too", async ({ page }) => {
  await openApp(page);
  await expectBottomHolds(page, standup(page, false));
  await expectBottomHolds(page, standup(page, true));
});

test("a pressed event sinks by a pixel at most and does not stretch down", async ({ page }) => {
  await openApp(page);
  for (const tile of [eventBlock(page, "Design sync"), standup(page, false)]) {
    const box = (await tile.boundingBox())!;
    const rest = await bottomOf(tile);
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(600);
    expect(await bottomOf(tile)).toBeLessThanOrEqual(rest + 1);
    await page.mouse.up();
    await page.keyboard.press("Escape");
    await page.mouse.move(0, 0);
    await page.waitForTimeout(600);
  }
});

/** presses the mouse on an event, carries it away by dx and dy and keeps the button down */
const carry = async (page: Page, title: string, dx: number, dy: number) => {
  const tile = eventBlock(page, title);
  await page.waitForTimeout(400);
  await tile.hover({ position: { x: 40, y: 8 } });
  const box = (await tile.boundingBox())!;
  const [x, y] = [box.x + 40, box.y + 8];
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 4 });
  await expect(page.locator('main [data-motion="lifted"]').first()).toBeAttached();
};

for (const [lang, onToday] of [["en", "Dentist"], ["ar", "1:1 with Sam"]] as const) {
  test.describe(`a carried event, ${lang}`, () => {
    test.use({ lang });

    test("does not make the Day view scroll sideways or past midnight", async ({ page }) => {
      await openApp(page);
      await page.keyboard.press("d");
      await expect(page.locator('main [class*="column"]')).toHaveCount(1);
      for (const dy of [60, 400]) {
        await carry(page, onToday, 0, dy);
        await expectNoOverflow(page);
        await page.keyboard.press("Escape");
        await page.mouse.up();
      }
    });

    test("does not make the Week scroll sideways from its last column", async ({ page }) => {
      await openApp(page);
      const last = page.locator('main [class*="column"]').last().locator("button[title]").first();
      const title = (await last.locator('[class*="eventTitle"]').innerText()).trim();
      await carry(page, title, lang === "ar" ? -20 : 20, 10);
      await expectNoOverflow(page);
      await page.keyboard.press("Escape");
      await page.mouse.up();
    });
  });
}

/** the whole text stands inside its own box and inside the event */
const wholeText = (text: Locator) =>
  text.evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    const { left, right, bottom, width } = range.getBoundingClientRect();
    return (
      width > 0 &&
      [el, el.closest("button")!]
        .map((box) => box.getBoundingClientRect())
        .every((box) => left >= box.left - 1 && right <= box.right + 1 && bottom <= box.bottom + 1)
    );
  });

for (const style of ["calm", "classic"]) {
  test.describe(`the time on a dragged event, ${style}`, () => {
    test.use({ storage: look(style), viewport: { width: 1180, height: 780 } });

    test("is the new one and whole, on a short event in a narrow column too", async ({ page }) => {
      await openApp(page);
      const tells = async (time: string) => {
        const told = page.locator('main [class*="dragged"] [class*="eventTime"]');
        await expect(told).toHaveText(time);
        expect(await wholeText(told)).toBe(true);
        await page.keyboard.press("Escape");
        await page.mouse.up();
      };
      const hour = (await page.locator('main [class*="column"]').first().boundingBox())!.height / 24;
      for (const view of ["w", "d"]) {
        await page.keyboard.press(view);
        await expect(page.locator('main [class*="column"]')).toHaveCount(view === "w" ? 7 : 1);
        await carry(page, "Design sync", 0, hour);
        await tells("12:00–13:00");
        await carry(page, "Team standup", 0, hour);
        await tells("10:30");
        const edge = eventBlock(page, "Team standup").locator('[class*="resize"]');
        await page.waitForTimeout(600);
        await edge.hover();
        const { x, y, height } = (await edge.boundingBox())!;
        await page.mouse.down();
        await page.mouse.move(x + 20, y + height / 2 - hour / 4, { steps: 4 });
        await tells("09:30–09:45");
      }
    });
  });
}

for (const style of ["calm", "classic"]) {
  for (const timeFormat of ["12h", "24h"]) {
    test.describe(`an event stretched in a narrow column, ${style}, ${timeFormat}`, () => {
      test.use({ storage: { ...look(style), timeFormat }, viewport: { width: 1180, height: 780 } });

      test("keeps its new end in sight, the only part that changes", async ({ page }) => {
        await openApp(page);
        const hour = (await page.locator('main [class*="column"]').first().boundingBox())!.height / 24;
        // a short event in a whole column, and one that shares its column with another
        for (const title of ["Team standup", "Dentist"]) {
          const edge = eventBlock(page, title).locator('[class*="resize"]');
          await edge.hover();
          await page.waitForTimeout(600);
          const { x, y, height } = (await edge.boundingBox())!;
          await page.mouse.move(x + 20, y + height / 2);
          await page.mouse.down();
          await page.mouse.move(x + 20, y + height / 2 + hour / 4, { steps: 4 });
          const told = page.locator('main [class*="dragged"] [class*="eventTime"]');
          await expect(told).toHaveText(/:00( [ap]m)?$/);
          const endInSight = await told.evaluate((el) => {
            const text = el.lastChild!;
            const end = document.createRange();
            end.setStart(text, text.textContent!.indexOf("–") + 1);
            end.setEnd(text, text.textContent!.length);
            const { left, right } = end.getBoundingClientRect();
            const tile = el.closest("button")!.getBoundingClientRect();
            return left >= tile.left - 2 && right <= tile.right;
          });
          expect(endInSight, title).toBe(true);
          await page.keyboard.press("Escape");
          await page.mouse.up();
        }
      });
    });
  }
}

test.describe("with reduce motion in Windows", () => {
  test("an event stays still under the mouse and the press", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await openApp(page);
    for (const tile of [eventBlock(page, "Design sync"), standup(page, false), standup(page, true)]) {
      const rest = await tile.boundingBox();
      await tile.hover();
      await expect(tile).toHaveCSS("transform", "none");
      expect(await tile.boundingBox()).toEqual(rest);
      await page.mouse.down();
      await expect(tile).toHaveCSS("transform", "none");
      expect(await tile.boundingBox()).toEqual(rest);
      await page.mouse.up();
      await page.keyboard.press("Escape");
    }
  });
});

const css = (scope: Locator, property: string) =>
  scope.first().evaluate((el, name) => getComputedStyle(el).getPropertyValue(name), property);

/** a color of the contrast theme as the page computes it */
const system = (page: Page, name: "Canvas" | "CanvasText" | "Highlight") =>
  page.evaluate((color) => {
    const probe = document.createElement("i");
    probe.style.backgroundColor = color;
    document.body.append(probe);
    const shown = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return shown;
  }, name);

for (const style of ["calm", "classic"]) {
  test.describe(`a Windows contrast theme, ${style}`, () => {
    test.use({ storage: look(style) });

    test("events keep an edge, the opened one and the now line stand out", async ({ page }) => {
      await page.emulateMedia({ forcedColors: "active" });
      await openApp(page);
      const bar = page.locator("main button[data-event-key]").filter({ hasText: "Mom's birthday" });
      for (const event of [eventBlock(page, "Dentist"), standup(page, true), bar]) {
        expect(await css(event, "border-top-style")).toBe("solid");
        expect(await css(event, "border-top-width")).toBe("1px");
      }
      expect(await css(page.locator('main [class*="nowSegment"]'), "background-color")).toBe(await system(page, "Highlight"));

      const opens = async (event: Locator) => {
        await event.first().click();
        await expect(event.first()).toHaveClass(/selected/);
        expect(await css(event, "outline-style")).toBe("solid");
        await page.keyboard.press("Escape");
      };
      const today = async (mark: Locator) => expect(await css(mark, "outline-style")).toBe("solid");
      const dotted = async (dots: Locator) => expect(await css(dots, "background-color")).not.toBe(await system(page, "Canvas"));
      await opens(eventBlock(page, "Dentist"));
      await today(page.locator('main [class*="dayHead"][class*="today"]'));
      await page.keyboard.press("m");
      await today(page.locator('main [data-drop-day] button[class*="today"]'));
      await dotted(page.locator('main [class*="dot"]'));
      const trip = page.locator("main [data-drop-day] button[class*=block]");
      expect(await css(trip, "border-top-style")).toBe("solid");
      await opens(trip);
      await page.keyboard.press("a");
      await today(page.locator('main [class*="today"] [class*="date"]'));
      await dotted(page.locator('main [class*="dot"]'));
      await opens(page.locator("main li button").filter({ hasText: "Dentist" }));
    });
  });
}

for (const lang of Object.keys(DICTS) as (keyof typeof DICTS)[]) {
  test.describe(`the head of today, ${lang}`, () => {
    test.use({ lang, viewport: { width: 1180, height: 780 } });

    test("is never cut in the default window", async ({ page }) => {
      await openApp(page);
      const parts = await page.locator('main [class*="dayHead"][class*="today"] [class*="weekday"]').evaluate((el) => {
        const box = el.getBoundingClientRect();
        return [...el.children].map((part) => {
          const { left, right, top, bottom } = part.getBoundingClientRect();
          return { below: top >= box.bottom - 1, whole: left >= box.left - 0.5 && right <= box.right + 0.5 && bottom <= box.bottom + 1 };
        });
      });
      expect(parts).toHaveLength(2);
      expect(parts[0].whole).toBe(true);
      // «· Aujourd’hui» is the only one with no room: it is left out whole
      expect(parts[1]).toMatchObject(lang === "fr" ? { below: true } : { whole: true });
    });
  });
}

for (const style of STYLES) {
  for (const theme of ["light", "dark"] as const) {
    test.describe(`${style}, ${theme}`, () => {
      test.use({ storage: look(style, theme) });

      test("the year next to the period and the license badge read well", async ({ page }) => {
        await openApp(page);
        await page.keyboard.press("m");
        expect(await contrast(page.locator("main header h2 span").first())).toBeGreaterThanOrEqual(4.5);
        expect(await contrast(page.locator('aside [class*="badge"]'))).toBeGreaterThanOrEqual(4.5);
      });
    });
  }
}

for (const style of STYLES) {
  test.describe(`titles of short events, ${style}`, () => {
    test.use({ storage: { appearance: { style, accent: "yellow", display: "manrope", text: "manrope" } } });

    test("keep their tails, and the time under them stays inside the tile", async ({ page }) => {
      await openApp(page);
      for (const tile of [eventBlock(page, "Dentist"), standup(page, false)]) {
        const room = await tile.evaluate((el) => {
          const title = el.querySelector('[class*="eventTitle"]')!;
          const time = el.querySelector('[class*="eventTime"]')!;
          const size = parseFloat(getComputedStyle(title).fontSize);
          return {
            title: title.getBoundingClientRect().height / size,
            time: el.getBoundingClientRect().bottom - time.getBoundingClientRect().bottom,
          };
        });
        expect(room.title).toBeGreaterThanOrEqual(1.34);
        expect(room.time).toBeGreaterThanOrEqual(1);
      }
    });
  });
}

for (const style of STYLES) {
  test.describe(`a long event title, ${style}`, () => {
    test.use({ storage: look(style) });

    test("ends in an ellipsis in Week, Day and Schedule, and its icons stay", async ({ page }) => {
      await openApp(page);
      const ellipsis = async (title: Locator) => {
        const end = await title.evaluate((el) => {
          const text = [...el.querySelectorAll("span")].pop() ?? el;
          text.textContent = "A very long title of an event ".repeat(20);
          const { display, textOverflow } = getComputedStyle(text);
          const icon = el.querySelector("svg")!.getBoundingClientRect().width >= 10;
          return { cut: text.scrollWidth > text.clientWidth, display, textOverflow, icon };
        });
        expect(end).toEqual({ cut: true, display: "block", textOverflow: "ellipsis", icon: true });
      };
      await ellipsis(eventBlock(page, "Team standup").locator('[class*="eventTitle"]'));
      await page.keyboard.press("d");
      await expect(page.locator('main [class*="column"]')).toHaveCount(1);
      await ellipsis(eventBlock(page, "Team standup").locator('[class*="eventTitle"]'));
      await page.keyboard.press("a");
      await ellipsis(page.locator("main li button").filter({ hasText: "Team standup" }).first().locator("span", { has: page.locator("svg") }));
    });

    test("of a short event is whole while there is room, the time gives way first", async ({ page }) => {
      await page.setViewportSize({ width: 1180, height: 780 });
      await openApp(page);
      const title = eventBlock(page, "1:1 with Sam").locator('[class*="ellipsis"]');
      expect(await title.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
      const tile = (await eventBlock(page, "1:1 with Sam").boundingBox())!;
      const text = await title.evaluate((el) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        return range.getBoundingClientRect().width - el.getBoundingClientRect().width;
      });
      expect(tile.width).toBeGreaterThan(90);
      expect(text).toBeLessThanOrEqual(0);
    });

    test("of a short event has its time after it whole or not at all", async ({ page }) => {
      await openApp(page);
      const seen = new Set<string>();
      for (const width of [1000, 1100, 1180, 1280, 1366, 1440, 1600, 1920]) {
        await page.setViewportSize({ width, height: 780 });
        for (const title of ["Team standup", "1:1 with Sam"]) {
          const time = eventBlock(page, title).locator('[class*="eventTime"]');
          seen.add(await time.evaluate((el) => {
            const text = document.createRange();
            text.selectNodeContents(el);
            const [box, { top, bottom, left, right }] = [el.getBoundingClientRect(), text.getBoundingClientRect()];
            if (bottom <= box.top + 1 || top >= box.bottom - 1) return "hidden";
            return left >= box.left - 0.5 && right <= box.right + 0.5 && top >= box.top - 1 && bottom <= box.bottom + 1 ? "whole" : "cut";
          }));
        }
      }
      expect([...seen].sort()).toEqual(["hidden", "whole"]);
    });
  });

  test.describe(`around the grid in a Windows contrast theme, ${style}`, () => {
    test.use({ storage: look(style), viewport: { width: 1180, height: 780 } });

    const part = (scope: Locator, pseudo: string, property: string) =>
      scope.first().evaluate((el, [name, key]) => getComputedStyle(el, name).getPropertyValue(key), [pseudo, property]);

    test("the folded search is a magnifier with an edge", async ({ page }) => {
      await page.emulateMedia({ forcedColors: "active" });
      await openApp(page);
      const search = page.locator("main header input");
      expect(await part(search.locator(".."), "::before", "background-color")).toBe(await system(page, "CanvasText"));
      expect(await part(search, "::placeholder", "opacity")).toBe("0");
      expect(await css(search, "border-top-style")).toBe("solid");
      await page.keyboard.press("Control+f");
      expect(await part(search, "::placeholder", "opacity")).toBe("1");
    });

    test("the mini month marks today and the open day", async ({ page }) => {
      await page.emulateMedia({ forcedColors: "active" });
      await openApp(page);
      const mini = page.locator('aside [class*="miniGrid"]');
      expect(await part(mini.locator('[class*="today"]'), "::after", "outline-style")).toBe("solid");
      await page.keyboard.press("d");
      await page.keyboard.press("ArrowRight");
      expect(await css(mini.locator('[class*="picked"]'), "outline-style")).toBe("solid");
    });
  });
}

test("the time on the now line keeps its glow past the edge of the hours column", async ({ page }) => {
  await openApp(page);
  const hours = page.locator('main [class*="nowBadge"]').locator("..");
  expect(await hours.evaluate((el) => getComputedStyle(el).overflowX)).toBe("visible");
});

for (const style of STYLES) {
  test.describe(`the time on the now line, ${style}`, () => {
    const storage = look(style);
    test.use({ storage });

    test("never lies on an hour label: the hour under it is left out, the others stay", async ({ page }) => {
      const left: string[] = [];
      for (const minute of [0, 8, 17, 24, 33, 44, 52]) {
        await page.addInitScript(setup, { now: { ...NOW, minute }, storage });
        await openApp(page);
        const seen = await page.locator('main [class*="hours"]').evaluate((hours) => {
          const badge = hours.querySelector('[class*="nowBadge"]')!.getBoundingClientRect();
          const shown = [...hours.children].filter((el) => {
            const { height } = el.getBoundingClientRect();
            return !el.className.includes("nowBadge") && el.textContent && height > 8;
          });
          const covered = shown.filter((el) => {
            const { top } = el.getBoundingClientRect();
            return top < badge.bottom && top + parseFloat(getComputedStyle(el).lineHeight) > badge.top;
          });
          return { shown: shown.length, covered: covered.map((el) => el.textContent) };
        });
        expect(seen.covered, `at 9:${minute}`).toEqual([]);
        expect(seen.shown).toBeGreaterThanOrEqual(22);
        left.push(seen.shown === 22 ? "out" : "all");
      }
      expect(left[0] === "out" || left[2] === "out").toBe(true);
      expect(left).toContain("all");
    });
  });
}

for (const style of ["calm", "classic"]) {
  for (const [hour, minute] of [[0, 2], [23, 59]]) {
    test.describe(`the time on the now line at ${hour}:${minute}, ${style}`, () => {
      test.use({ now: { ...NOW, hour, minute }, storage: look(style) });

      test("is whole at the edge of the day", async ({ page }) => {
        await openApp(page);
        const out = await page.locator('main [class*="nowBadge"]').evaluate((el) => {
          const [time, day] = [el.getBoundingClientRect(), el.parentElement!.getBoundingClientRect()];
          return { above: Math.max(0, day.top - time.top), below: Math.max(0, time.bottom - day.bottom) };
        });
        expect(out).toEqual({ above: expect.closeTo(0, 1), below: expect.closeTo(0, 1) });
      });
    });
  }
}

for (const lang of ["en", "ar"] as const) {
  test.describe(`the now line and the side panel pulled out over it, ${lang}`, () => {
    test.use({ lang, viewport: { width: 900, height: 780 } });

    test("the time and the light stay under the panel and its shade", async ({ page, t }) => {
      await openApp(page);
      const badge = page.locator('main [class*="nowBadge"]');
      // neither the time nor the light takes the mouse, so that a point would not find them
      await page.addStyleTag({ content: '[class*="nowBadge"], [class*="nowSegment"] { pointer-events: auto !important }' });
      const onTop = (mark: Locator) =>
        mark.evaluate((el) => {
          const { left, top, width, height } = el.getBoundingClientRect();
          return el.contains(document.elementFromPoint(left + width / 2, top + height / 2));
        });
      const light = page.locator('main [class*="nowSegment"]');
      expect([await onTop(badge), await onTop(light)]).toEqual([true, true]);
      await page.getByRole("button", { name: t.toolbar.sidebar }).click();
      await expect(page.locator("aside")).toBeVisible();
      expect([await onTop(badge), await onTop(light)]).toEqual([false, false]);
    });
  });
}

test.describe("the now line crosses events on other days", () => {
  test.use({ now: { ...NOW, hour: 14, minute: 30 } });

  test("the faint part of the now line runs under the events, not over them", async ({ page }) => {
    await openApp(page);
    const line = page.locator('main [class*="nowLine"]');
    const y = await line.evaluate((el) => {
      (el as HTMLElement).style.pointerEvents = "auto";
      return el.getBoundingClientRect().top + 0.5;
    });
    for (const title of ["Product review", "Focus time"]) {
      const tile = eventBlock(page, title);
      const box = (await tile.boundingBox())!;
      const x = box.x + box.width / 2;
      expect(await tile.evaluate((el, [x, y]) => el.contains(document.elementFromPoint(x, y)), [x, y])).toBe(true);
    }
  });
});

test("Schedule: a call link in the place reads as the service", async ({ page }) => {
  await openApp(page);
  await page.keyboard.press("a");
  const row = page.locator("main li").filter({ hasText: "Sprint demo" });
  await expect(row).toContainText("Zoom");
  await expect(row).not.toContainText("zoom.us/j/");
});

// The longest labels: Russian, the Schedule tab is the widest. The title is the main "where am I"
test.describe("nothing important is cut off", () => {
  test.use({ lang: "ru" });

  test("the period title fits in a 1280 px window", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openApp(page);
    for (const key of ["w", "a"]) {
      await page.keyboard.press(key);
      const title = page.locator("main header > h2");
      expect(await title.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
      // and the toolbar itself does not spill over
      expect(await page.locator("main header").evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
    }
  });

  test("a narrower window: the search folds into a magnifier, the buttons keep their size", async ({ page, t }) => {
    await page.setViewportSize({ width: 1000, height: 700 });
    await openApp(page);
    const header = page.locator("main header");
    const search = header.getByRole("combobox").or(header.getByRole("searchbox")).or(header.locator("input")).first();
    expect((await search.boundingBox())!.width).toBeLessThan(40);
    for (const name of [t.toolbar.freeSlots, t.toolbar.refresh, t.common.settings]) {
      expect((await header.getByRole("button", { name }).boundingBox())!.width).toBeGreaterThanOrEqual(30);
    }
    await page.keyboard.press("Control+f");
    await expect(search).toBeFocused();
    await expect.poll(async () => (await search.boundingBox())!.width).toBeGreaterThan(150);
    expect(await header.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
  });

  for (const reducedMotion of ["no-preference", "reduce"] as const) {
    test(`the period title is back to its size after a search, motion: ${reducedMotion}`, async ({ page }) => {
      await page.setViewportSize({ width: 1000, height: 700 });
      await page.emulateMedia({ reducedMotion });
      await openApp(page);
      const title = page.locator("main header > h2");
      const size = () => title.evaluate((el) => getComputedStyle(el).fontSize);
      await page.keyboard.press("ArrowRight");
      const rest = await size();
      await page.keyboard.press("Control+f");
      await page.locator("main header input").fill("Муай");
      await expect.poll(() => title.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
      await page.getByRole("option").first().click();
      await expect.poll(size).toBe(rest);
    });
  }

  test("the widget cuts the title, never the time left", async ({ page }) => {
    await page.setViewportSize({ width: 300, height: 600 });
    await page.goto("/?window=widget");
    await expect(page.locator("ul li").first()).toBeVisible();
    const time = page.locator('[class*="countdownText"]');
    await expect(time).toBeVisible();
    expect(await time.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
    const box = await time.boundingBox();
    const line = await page.locator('[class*="countdownLine"]').boundingBox();
    expect(box!.x + box!.width).toBeLessThanOrEqual(line!.x + line!.width + 0.5);
  });

  test("the widget puts Join under the countdown, in the full and the compact view", async ({ page, t }) => {
    await page.setViewportSize({ width: 300, height: 600 });
    await page.goto("/?window=widget");
    const line = page.locator('[class*="countdownLine"]');
    const join = page.getByRole("button", { name: t.meeting.join, exact: true });
    const joinUnderLine = async (view: string) => {
      await expect(join, view).toBeVisible();
      const [lineBox, joinBox] = [(await line.boundingBox())!, (await join.boundingBox())!];
      expect(joinBox.y, view).toBeGreaterThanOrEqual(lineBox.y + lineBox.height);
      expect(lineBox.width, view).toBeGreaterThan(200);
    };
    await joinUnderLine("full");
    await page.getByRole("button", { name: t.widget.collapse }).click();
    await joinUnderLine("compact");
    const corner = (await page.getByRole("button", { name: t.widget.expand }).boundingBox())!;
    const date = (await page.locator('[class*="shortDate"]').boundingBox())!;
    expect(date.x + date.width).toBeLessThanOrEqual(corner.x);
  });
});

const shortDateClearOfCorner = async (page: Page, t: typeof en) => {
  await page.setViewportSize({ width: 300, height: 600 });
  await page.goto("/?window=widget");
  await page.getByRole("button", { name: t.widget.collapse }).click();
  const corner = (await page.getByRole("button", { name: t.widget.expand }).boundingBox())!;
  const date = (await page.locator('[class*="shortDate"]').boundingBox())!;
  const card = (await page.locator('[class*="card"]').first().boundingBox())!;
  const apart =
    date.x >= corner.x + corner.width || date.x + date.width <= corner.x || date.y >= corner.y + corner.height || date.y + date.height <= corner.y;
  expect(apart, "the date is clear of the corner button").toBe(true);
  expect(date.x).toBeGreaterThanOrEqual(card.x);
  expect(date.x + date.width).toBeLessThanOrEqual(card.x + card.width);
};

test.describe("the compact widget at 12:58 on 30 September, the longest clock and date", () => {
  test.use({ now: { year: 2026, month: 8, day: 30, hour: 12, minute: 58 } });

  test.describe("in English with a 12-hour clock", () => {
    test.use({ locale: "en-US" });
    test("keeps the date clear of the corner button", async ({ page, t }) => shortDateClearOfCorner(page, t));
  });

  test.describe("in Spanish", () => {
    test.use({ lang: "es", locale: "es-ES" });
    test("keeps the date clear of the corner button", async ({ page, t }) => shortDateClearOfCorner(page, t));
  });

  test.describe("in Arabic, right to left", () => {
    test.use({ lang: "ar", locale: "ar-EG" });
    test("keeps the date clear of the corner button", async ({ page, t }) => shortDateClearOfCorner(page, t));
  });
});

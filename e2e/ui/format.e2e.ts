// The first day of the week and 12 or 24 hours chosen in the settings, over the region's (en-GB: Monday, 24 hours).
import type { Locator } from "@playwright/test";
import { test, expect, openApp, openSettings, eventBlock, dialog, timeText } from "./fixtures";

test.describe("Sunday first and 12 hours", () => {
  test.use({ storage: { weekStart: "sunday", timeFormat: "12h" } });

  test("the week starts on Sunday, times have am and pm, the form's time is typed either way", async ({ page, t }) => {
    await openApp(page);
    // the week of Wednesday 11 November starts on Sunday the 8th
    await expect(page.locator("main header > h2")).toHaveText(/^8\D+14 November/);
    await expect(page.getByText("9 am", { exact: true }).first()).toBeVisible();

    await eventBlock(page, "Design sync").click();
    await dialog(page).getByRole("button", { name: t.editor.edit }).click();
    const form = dialog(page);
    const start = form.getByLabel(t.editor.startTime);
    await expect(start).toHaveValue(/^\d{1,2}:\d\d\sam$/);
    await start.fill("2105");
    await start.blur();
    await expect(start).toHaveValue(/^9:05\spm$/);
    await start.press("ArrowUp");
    await expect(start).toHaveValue(/^9:10\spm$/);
    // the clock opens the list of hours, minutes and am/pm, as the browser's time field does
    await form.getByRole("button", { name: t.common.chooseTime }).first().click();
    await page.getByRole("listbox", { name: t.common.hours }).getByRole("option", { name: "10", exact: true }).click();
    await expect(start).toHaveValue(/^10:10\spm$/);
    await page.keyboard.press("Escape");
    await expect(start).toHaveValue(/^9:10\spm$/);
    await expect(form).toBeVisible();

    // the date is written as the region writes it, and its calendar starts the week on Sunday too
    const date = form.getByLabel(t.editor.startDate);
    await expect(date).toHaveValue(/^\d\d\/11\/2026$/);
    await date.fill("13/11/2026");
    await date.blur();
    await expect(date).toHaveValue("13/11/2026");
    await form.getByRole("button", { name: t.common.chooseDate }).first().click();
    const calendar = page.getByRole("application", { name: t.common.chooseDate });
    await expect(calendar.locator("[data-day]").first()).toHaveAttribute("data-day", "2026-11-01");
    await expect(calendar.getByRole("gridcell", { selected: true })).toHaveAttribute("data-day", "2026-11-13");
    await page.keyboard.press("ArrowRight");
    await expect(date).toHaveValue("14/11/2026");
    await calendar.getByRole("gridcell", { name: /20 November 2026/ }).click();
    await expect(calendar).toHaveCount(0);
    await expect(date).toHaveValue("20/11/2026");
    await expect(date).toBeFocused();
    await expect(form).toBeVisible();
  });
});

test("a choice in the settings changes the calendar at once", async ({ page, t }) => {
  await openApp(page);
  await expect(page.getByText("09:00", { exact: true }).first()).toBeVisible();
  const settings = await openSettings(page, t, "groupCalendar");
  await settings.getByLabel(t.settings.timeFormat).selectOption("12h");
  await expect(page.getByText("9 am", { exact: true }).first()).toBeVisible();
});

test("a calendar opened while the form is still rising stands under its field once the form is in place", async ({ page, t }) => {
  await openApp(page);
  // animations ten times slower, so the form is surely still rising when the calendar opens
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Animation.enable");
  await cdp.send("Animation.setPlaybackRate", { playbackRate: 0.1 });
  await page.locator("aside").getByRole("button", { name: t.sidebar.create }).click();
  const date = dialog(page).getByLabel(t.editor.startDate);
  // F4 right away, within the form's opening animation
  await date.evaluate((field) => {
    (field as HTMLInputElement).focus();
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "F4", bubbles: true }));
  });
  const calendar = page.getByRole("application", { name: t.common.chooseDate });
  await expect(calendar).toBeVisible();
  await expect
    .poll(async () => {
      const [field, popup] = [(await date.boundingBox())!, (await calendar.boundingBox())!];
      return [Math.round(popup.x - field.x), Math.round(popup.y - (field.y + field.height))];
    })
    .toEqual([0, 4]);
});

const STYLES = ["classic", "paper", "obsidian", "showcase", "mono", "calm"];

for (const way of ["Save", "Enter"]) {
  test(`${way} does not save a wrong date or time: the form stays open and says why`, async ({ page, t }) => {
    await openApp(page);
    await page.locator("aside").getByRole("button", { name: t.sidebar.create }).click();
    const form = dialog(page);
    await form.getByPlaceholder(t.editor.titlePlaceholder).fill("Typed wrong");
    for (const [label, wrong] of [[t.editor.startDate, "31/11/2026"], [t.editor.startDate, "13/11/202"], [t.editor.startTime, "24:30"]]) {
      const field = form.getByLabel(label);
      const before = await field.inputValue();
      await field.selectText();
      await field.pressSequentially(wrong);
      if (way === "Save") await form.getByRole("button", { name: t.common.save }).click();
      else await field.press("Enter");
      await expect(form).toBeVisible();
      await expect(field).toHaveValue(wrong);
      await expect(field).toBeFocused();
      expect(await field.evaluate((el) => (el as HTMLInputElement).validationMessage)).toBe(t.errors.checkDateTime);
      await field.fill(before);
    }
    await expect(eventBlock(page, "Typed wrong")).toHaveCount(0);
    await form.getByRole("button", { name: t.common.save }).click();
    await expect(form).toHaveCount(0);
    await expect(eventBlock(page, "Typed wrong")).toBeVisible();
  });
}

test("a date erased with Backspace and typed without a year keeps the year of the event", async ({ page, t }) => {
  await openApp(page);
  await page.locator("aside").getByRole("button", { name: t.sidebar.create }).click();
  const form = dialog(page);
  for (const label of [t.editor.startDate, t.editor.endDate]) {
    const date = form.getByLabel(label);
    await date.press("End");
    for (let i = 0; i < 10; i++) await date.press("Backspace");
    await expect(date).toHaveValue("");
    await date.pressSequentially("14/12");
    await date.blur();
    await expect(date).toHaveValue("14/12/2026");
    for (let i = 0; i < 5; i++) await date.press("Backspace");
    await date.blur();
    await expect(date).toHaveValue("14/12/2026");
  }
});

test("a series that ends before its start is not saved and the form says why", async ({ page, t }) => {
  await openApp(page);
  await page.locator("aside").getByRole("button", { name: t.sidebar.create }).click();
  const form = dialog(page);
  await form.getByRole("combobox", { name: t.repeat.label, exact: true }).selectOption("custom");
  await form.locator("[data-date-field]").last().fill("20/11/2026");
  await form.getByLabel(t.editor.startDate).fill("01/12/2026");
  await form.getByRole("button", { name: t.common.save }).click();
  await expect(form).toContainText(t.errors.repeatEndsBeforeStart);
});

test("an end typed before the start of a series is the one saved once the start moves before it", async ({ page, t }) => {
  await openApp(page);
  await page.locator("aside").getByRole("button", { name: t.sidebar.create }).click();
  const form = dialog(page);
  await form.getByPlaceholder(t.editor.titlePlaceholder).fill("Early end");
  await form.getByRole("combobox", { name: t.repeat.label, exact: true }).selectOption("custom");
  const until = form.locator("[data-date-field]").last();
  const start = form.getByLabel(t.editor.startDate);
  await until.selectText();
  await until.pressSequentially("10/11/2026");
  await start.selectText();
  expect(await until.evaluate((el: HTMLInputElement) => el.checkValidity())).toBe(false);
  await start.pressSequentially("02/11/2026");
  await expect(start).toHaveValue("02/11/2026");
  await start.blur();
  await expect(until).toHaveValue("10/11/2026");
  await form.getByRole("button", { name: t.common.save }).click();
  await expect(form).toHaveCount(0);
  await page.keyboard.press("ArrowLeft");
  await eventBlock(page, "Early end").first().click();
  await expect(dialog(page)).toContainText("until 10 November 2026");
});

test("a date typed for the end of a repeat chooses it, and Never or a number takes a wrong one away", async ({ page, t }) => {
  await openApp(page);
  await page.locator("aside").getByRole("button", { name: t.sidebar.create }).click();
  const form = dialog(page);
  await form.getByPlaceholder(t.editor.titlePlaceholder).fill("Ends on");
  await form.getByRole("combobox", { name: t.repeat.label, exact: true }).selectOption("custom");
  const until = form.locator("[data-date-field]").last();
  const [never, on, after] = await form.getByRole("radio").all();
  const typeEnd = async (text: string) => {
    await until.selectText();
    await until.pressSequentially(text);
    await expect(until).toHaveValue(text);
    await expect(on).toBeChecked();
  };
  for (const other of [never, after]) {
    await typeEnd("31/11/2026");
    await other.click();
    await expect(until).toHaveValue("11/02/2027");
  }
  await never.click();
  await typeEnd("20/12/2026");
  await until.blur();
  await expect(until).toHaveValue("20/12/2026");
  await typeEnd("31/11/2026");
  await form.getByRole("button", { name: t.common.save }).click();
  await expect(until).toBeFocused();
  await never.click();
  await form.getByRole("button", { name: t.common.save }).click();
  await expect(form).toHaveCount(0);
});

const standsStill = (form: Locator) => form.evaluate((el) => Promise.all(el.getAnimations().map((animation) => animation.finished)));

test("the time list stands whole over the edge of the form, which is a sheet that scrolls", async ({ page, t }) => {
  await openApp(page);
  await page.locator("aside").getByRole("button", { name: t.sidebar.create }).click();
  const form = dialog(page);
  await standsStill(form);
  await form.getByRole("button", { name: t.common.chooseTime }).first().click();
  const list = page.getByRole("application", { name: t.common.chooseTime });
  await expect(list).toBeVisible();
  const corners = await list.evaluate((popup) => {
    const { left, right, top, bottom } = popup.getBoundingClientRect();
    return [[left, top], [right, top], [left, bottom], [right, bottom]].map(([x, y]) => {
      const [inX, inY] = [x + (x === left ? 12 : -12), y + (y === top ? 12 : -12)];
      return popup.contains(document.elementFromPoint(inX, inY));
    });
  });
  expect(corners).toEqual([true, true, true, true]);
});

test.describe("Saturday first and 12 hours", () => {
  test.use({ storage: { weekStart: "saturday", timeFormat: "12h" } });

  test("the month starts its weeks on Saturday, and its lines and the schedule have am and pm", async ({ page, t }) => {
    await openApp(page);
    await page.getByRole("tab", { name: t.toolbar.views.month }).click();
    const standup = page.locator("main [data-event-key]").filter({ hasText: "Team standup" }).first();
    await expect(standup).toContainText(/9:30\sam/);
    await expect(page.locator('main [class*="weekdays"] > *').first()).toHaveText(/^Sat/i);
    await page.getByRole("tab", { name: t.toolbar.views.agenda }).click();
    await expect(standup).toContainText(/9:30\sam/);
  });

  for (const compact of [false, true]) {
    test.describe(compact ? "the compact widget" : "the widget", () => {
      test.use({ storage: { weekStart: "saturday", timeFormat: "12h", widgetCompact: compact } });

      test("has the clock in 12 hours and the month from Saturday", async ({ page }) => {
        await page.goto("/?window=widget");
        await expect(page.locator("body")).toContainText(/9:5\d\s*am/);
        if (!compact) await expect(page.locator('[class*="weekday" i]').first()).toHaveText("S");
        if (!compact) await expect(page.getByText(/^Tomorrow \d{1,2}:\d\d\s(am|pm)$/).first()).toBeVisible();
      });
    });
  }

  test("the tray agenda and the reminder window show am and pm", async ({ page }) => {
    await page.goto("/?window=agenda");
    await expect(page.locator("body")).toContainText(/9:30\sam–9:45\sam/);
    await page.goto("/?window=alert");
    await expect(page.locator("body")).toContainText(/\d{1,2}:\d\d\sam–\d{1,2}:\d\d\sam/);
  });
});

test("a task with a wrong date stays open when another task or the calendars are asked for", async ({ page, t }) => {
  await openApp(page);
  const panel = page.locator("aside");
  await panel.getByRole("tab", { name: t.tasks.title }).click();
  await panel.getByRole("button", { name: "Book flights to Lisbon" }).click();
  await page.getByRole("dialog").getByRole("button", { name: t.editor.edit }).click();
  const due = page.getByRole("dialog").getByRole("textbox", { name: t.tasks.due, exact: true });
  await due.selectText();
  await due.pressSequentially("31/11/2026");
  const others = [
    panel.getByRole("button", { name: "Renew passport" }),
    page.locator("main [data-task-key]").getByRole("button", { name: "Buy groceries" }),
    panel.getByRole("tab", { name: t.tasks.calendarsTab }),
  ];
  for (const other of others) {
    await other.click();
    await expect(due).toHaveValue("31/11/2026");
    await expect(due).toBeFocused();
  }
  await page.getByRole("button", { name: t.toolbar.sidebar }).click();
  await expect(panel).toBeHidden();
  await others[1].click();
  await expect(due).toHaveValue("31/11/2026");
  await expect(due).toBeFocused();
  await due.fill("13/11/2026");
  await others[0].click();
  await expect(panel.getByRole("button", { name: "Book flights to Lisbon" })).toBeVisible();
});

test.describe("a low window", () => {
  test.use({ viewport: { width: 1440, height: 520 } });

  test("shows the field that does not let the event be saved above the bar with Save", async ({ page, t }) => {
    await openApp(page);
    await page.locator("aside").getByRole("button", { name: t.sidebar.create }).click();
    const form = dialog(page);
    await form.getByRole("combobox", { name: t.repeat.label, exact: true }).selectOption("custom");
    const until = form.locator("[data-date-field]").last();
    await until.fill("31/11/2026");
    await form.evaluate((el) => el.scrollTo(0, 0));
    await form.getByRole("button", { name: t.common.save }).click();
    await expect(until).toBeFocused();
    const seen = () =>
      until.evaluate((el) => {
        const { left, right, top, bottom } = el.getBoundingClientRect();
        return [top + 2, bottom - 2].every((y) => document.elementFromPoint((left + right) / 2 - 10, y) === el);
      });
    await expect.poll(seen).toBe(true);
  });
});

test("a format chosen in this window or in another one is shown at once, what is typed stays", async ({ page, t, context }) => {
  const loads: string[] = [];
  await openApp(page);
  page.on("load", () => loads.push(page.url()));
  const settings = await openSettings(page, t, "groupCalendar");
  await settings.getByLabel(t.settings.timeFormat).selectOption("12h");
  await expect(page.getByText("9 am", { exact: true }).first()).toBeVisible();
  await page.keyboard.press("Escape");

  await page.locator("aside").getByRole("button", { name: t.sidebar.create }).click();
  const form = dialog(page);
  await form.getByPlaceholder(t.editor.titlePlaceholder).fill("Not saved yet");
  await expect(form.getByLabel(t.editor.startTime)).toHaveValue(/am$/);
  const other = await context.newPage();
  await other.goto("/?window=agenda");
  await other.evaluate(() => localStorage.setItem("calm.timeFormat", JSON.stringify("24h")));
  await expect(page.getByText("09:00", { exact: true }).first()).toBeVisible();
  await expect(form.getByLabel(t.editor.startTime)).toHaveValue(/^\d\d:\d\d$/);
  await expect(form.getByPlaceholder(t.editor.titlePlaceholder)).toHaveValue("Not saved yet");
  expect(loads).toEqual([]);
});

for (const lang of ["es", "ja", "zh", "bn", "en"] as const) {
  test.describe(`a second time zone in ${lang} and 12 hours`, () => {
    test.use({ lang, storage: { timeFormat: "12h", secondZone: { enabled: true, zone: "Asia/Kolkata" } } });

    test("has each hour on one line inside its column in every style", async ({ page }) => {
      await openApp(page);
      const hours = page.locator('main [class*="hours"] > [class*="hour"]').filter({ hasText: /\S/ });
      await expect(hours).toHaveCount(46);
      const breakingOut = await hours.evaluateAll(async (labels, styles) => {
        const found: string[] = [];
        for (const style of styles) {
          document.documentElement.dataset.style = style;
          await new Promise((resolve) => setTimeout(resolve, 150));
          await document.fonts.ready;
          for (const label of labels) {
            const range = document.createRange();
            range.selectNodeContents(label);
            const [text, column] = [range.getBoundingClientRect(), label.getBoundingClientRect()];
            if (text.height > 24 || text.left < column.left - 0.5) found.push(`${style}: ${label.textContent}`);
          }
        }
        return found;
      }, STYLES);
      expect(breakingOut).toEqual([]);
    });
  });
}

const cutInStyles = (fields: Locator) =>
  fields.evaluateAll(async (list, styles) => {
    const cut: string[] = [];
    for (const style of styles) {
      document.documentElement.dataset.style = style;
      await new Promise((resolve) => setTimeout(resolve, 150));
      await document.fonts.ready;
      for (const field of list as HTMLInputElement[]) if (field.scrollWidth > field.clientWidth) cut.push(`${style}: ${field.value}`);
    }
    return cut;
  }, STYLES);

for (const lang of ["es", "hi", "bn", "ja", "ru"] as const) {
  test.describe(`fields in ${lang} and 12 hours`, () => {
    test.use({ lang, storage: { timeFormat: "12h" } });

    test("show the whole reminder time, end of a repeat and task date in every style", async ({ page, t }) => {
      await openApp(page);
      await page.locator("aside").getByRole("button", { name: t.sidebar.create }).click();
      const form = dialog(page);
      await form.getByRole("combobox", { name: t.repeat.label, exact: true }).selectOption("custom");
      await form.getByRole("checkbox", { name: t.common.allDay }).check();
      await form.getByRole("combobox", { name: t.remind.label, exact: true }).first().selectOption({ label: t.repeat.custom });
      const time = form.getByRole("textbox", { name: t.remind.time, exact: true });
      await time.fill("10:45");
      await time.blur();
      await expect(time).toHaveValue((await timeText(page, [11, 10, 45]))[0]);
      const formFields = form.locator("[data-time-field], [data-date-field]");
      await expect(formFields).toHaveCount(4);
      expect(await cutInStyles(formFields)).toEqual([]);

      await page.keyboard.press("Escape");
      await expect(dialog(page)).toHaveCount(0);
      await page.locator("aside").getByRole("tab", { name: t.tasks.title }).click();
      await page.locator("aside li button").filter({ hasText: /\p{L}/u }).first().click();
      await page.getByRole("dialog").getByRole("button", { name: t.editor.edit }).click();
      const due = page.getByRole("dialog").getByRole("textbox", { name: t.tasks.due, exact: true });
      await due.fill("2026-11-12");
      await due.blur();
      expect(await cutInStyles(due)).toEqual([]);
    });
  });
}

test("a long text pasted into a date field keeps the form and the side panel from scrolling sideways", async ({ page, t }) => {
  const link = `https://example.com/${"notes".repeat(20)}`;
  const overflow = (box: Locator) => box.evaluate((el) => el.scrollWidth - el.clientWidth);
  await openApp(page);
  await page.locator("aside").getByRole("button", { name: t.sidebar.create }).click();
  const form = dialog(page);
  await form.getByRole("combobox", { name: t.repeat.label, exact: true }).selectOption("custom");
  await form.locator("[data-date-field]").last().fill(link);
  expect(await overflow(form)).toBe(0);
  await form.getByRole("checkbox", { name: t.common.allDay }).check();
  await form.getByRole("combobox", { name: t.remind.label, exact: true }).first().selectOption({ label: t.repeat.custom });
  await form.getByRole("textbox", { name: t.remind.time, exact: true }).fill(link);
  expect(await overflow(form)).toBe(0);

  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
  const panel = page.locator("aside");
  await panel.getByRole("tab", { name: t.tasks.title }).click();
  await panel.locator("li button").filter({ hasText: /\p{L}/u }).first().click();
  await page.getByRole("dialog").getByRole("button", { name: t.editor.edit }).click();
  await page.getByRole("dialog").getByRole("textbox", { name: t.tasks.due, exact: true }).fill(link);
  expect(await overflow(panel)).toBe(0);
});

for (const lang of ["es", "hi", "bn", "ja", "ru"] as const) {
  test.describe(`the now line in ${lang} and 12 hours`, () => {
    test.use({ lang, storage: { timeFormat: "12h" }, now: { year: 2026, month: 10, day: 11, hour: 12, minute: 48 } });

    test("has its time on one line inside the hours column in every style", async ({ page }) => {
      await openApp(page);
      const badge = page.locator('main [class*="nowBadge"]');
      const breakingOut = await badge.evaluate(async (el, styles) => {
        const found: string[] = [];
        for (const style of styles) {
          document.documentElement.dataset.style = style;
          await new Promise((resolve) => setTimeout(resolve, 150));
          await document.fonts.ready;
          const [time, hours] = [el.getBoundingClientRect(), (el.parentElement as HTMLElement).getBoundingClientRect()];
          if (time.height > 24 || time.left < hours.left || time.right > hours.right) found.push(style);
        }
        return found;
      }, STYLES);
      expect(breakingOut).toEqual([]);
    });
  });
}

test("the calendar is a grid: the arrows go to it from the opening, the focus stays on the chosen day", async ({ page, t }) => {
  await openApp(page);
  await page.locator("aside").getByRole("button", { name: t.sidebar.create }).click();
  const date = dialog(page).getByLabel(t.editor.startDate);
  await date.fill("11/11/2026");
  await date.press("F4");
  const grid = page.getByRole("application", { name: t.common.chooseDate }).getByRole("grid");
  const focused = grid.locator(":focus");
  for (const [key, day, month] of [
    ["", "2026-11-11", "November 2026"],
    ["ArrowRight", "2026-11-12", "November 2026"],
    ["ArrowLeft", "2026-11-11", "November 2026"],
    ["ArrowDown", "2026-11-18", "November 2026"],
    ["ArrowUp", "2026-11-11", "November 2026"],
    ["Home", "2026-11-09", "November 2026"],
    ["End", "2026-11-15", "November 2026"],
    ["PageDown", "2026-12-15", "December 2026"],
    ["PageUp", "2026-11-15", "November 2026"],
  ]) {
    if (key) await page.keyboard.press(key);
    await expect(focused).toHaveAttribute("data-day", day);
    await expect(focused).toHaveAttribute("aria-selected", "true");
    await expect(grid).toHaveAccessibleName(month);
    await expect(grid.getByRole("gridcell", { selected: true })).toHaveCount(1);
  }
  await page.keyboard.down("Space");
  await page.keyboard.down("Space");
  await page.keyboard.up("Space");
  await expect(grid).toHaveCount(0);
  await expect(date).toBeFocused();
  await expect(date).toHaveValue("15/11/2026");
  await page.keyboard.press("F4");
  await expect(focused).toHaveAttribute("data-day", "2026-11-15");
  await page.keyboard.down("t");
  await page.keyboard.down("t");
  await page.keyboard.up("t");
  await expect(focused).toHaveAttribute("data-day", "2026-11-11");
  await page.keyboard.press("Enter");
  await expect(grid).toHaveCount(0);
  await expect(date).toBeFocused();
  await expect(date).toHaveValue("11/11/2026");
});

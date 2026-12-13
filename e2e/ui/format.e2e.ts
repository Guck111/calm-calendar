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
    const calendar = page.getByRole("dialog", { name: t.common.chooseDate });
    await expect(calendar.locator("[data-day]").first()).toHaveAttribute("data-day", "2026-11-01");
    await expect(calendar.getByRole("button", { pressed: true })).toHaveAttribute("data-day", "2026-11-13");
    await page.keyboard.press("ArrowRight");
    await expect(date).toHaveValue("14/11/2026");
    await calendar.getByRole("button", { name: /20 November 2026/ }).click();
    await expect(calendar).toHaveCount(0);
    await expect(date).toHaveValue("20/11/2026");
    await expect(date).toBeFocused();
    await expect(form).toBeVisible();
  });
});

test("a choice in the settings reloads the calendar with it", async ({ page, t }) => {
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
  const calendar = page.getByRole("dialog", { name: t.common.chooseDate });
  await expect(calendar).toBeVisible();
  await expect
    .poll(async () => {
      const [field, popup] = [(await date.boundingBox())!, (await calendar.boundingBox())!];
      return [Math.round(popup.x - field.x), Math.round(popup.y - (field.y + field.height))];
    })
    .toEqual([0, 4]);
});

const STYLES = ["classic", "paper", "obsidian", "showcase", "mono"];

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

test("a task with a wrong date stays open when another task or the calendars are asked for", async ({ page, t }) => {
  await openApp(page);
  const panel = page.locator("aside");
  await panel.getByRole("tab", { name: t.tasks.title }).click();
  await panel.getByRole("button", { name: "Book flights to Lisbon" }).click();
  const due = panel.getByRole("textbox", { name: t.tasks.due, exact: true });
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

test("a format chosen in another window waits for the form that is being filled in", async ({ page, t, context }) => {
  await openApp(page);
  await page.locator("aside").getByRole("button", { name: t.sidebar.create }).click();
  const form = dialog(page);
  const title = form.getByPlaceholder(t.editor.titlePlaceholder);
  await title.fill("Not saved yet");
  const settings = await context.newPage();
  await settings.goto("/?window=agenda");
  await settings.evaluate(() => localStorage.setItem("calm.timeFormat", JSON.stringify("12h")));
  await page.waitForTimeout(500);
  await expect(title).toHaveValue("Not saved yet");
  await form.getByRole("button", { name: t.common.close }).click();
  await expect(page.getByText("9 am", { exact: true }).first()).toBeVisible();
});

for (const [key, value] of [["timeFormat", "12h"], ["weekStart", "sunday"], ["lang", "de"]]) {
  test(`a wrong date alone, in an event or a task, is not lost when another window changes ${key}`, async ({ page, t, context }) => {
    const loads: string[] = [];
    const settings = await context.newPage();
    const choose = async (chosen: string) => {
      await settings.evaluate(([k, v]) => localStorage.setItem(`calm.${k}`, JSON.stringify(v)), [key, chosen]);
      await page.waitForTimeout(500);
    };
    await openApp(page);
    await settings.goto("/?window=agenda");
    page.on("load", () => loads.push(key));
    const panel = page.locator("aside");
    await panel.getByRole("tab", { name: t.tasks.title }).click();
    await panel.getByRole("button", { name: "Book flights to Lisbon" }).click();
    const due = panel.getByRole("textbox", { name: t.tasks.due, exact: true });
    await due.press("End");
    await due.pressSequentially("x");
    await choose(value);
    await expect(due).toHaveValue("12/11/2026x");
    await due.press("Escape");
    await expect.poll(() => loads.length).toBe(1);
    await choose("system");
    await expect.poll(() => loads.length).toBe(2);

    await panel.getByRole("button", { name: t.sidebar.create }).click();
    const date = dialog(page).getByLabel(t.editor.startDate);
    await date.press("End");
    await date.pressSequentially("x");
    await choose(value);
    await expect(date).toHaveValue("11/11/2026x");
    expect(loads).toHaveLength(2);
    await dialog(page).getByRole("button", { name: t.common.close }).click();
    await expect.poll(() => loads.length).toBe(3);
  });
}

test("lines typed for a new event and a new task do not hold a new format back and come over with it", async ({ page, t, context }) => {
  await openApp(page);
  const panel = page.locator("aside");
  const [quick, task] = [panel.getByLabel(t.quick.label), panel.getByLabel(t.tasks.add).first()];
  await panel.getByRole("tab", { name: t.tasks.title }).click();
  await quick.fill("Dentist tomorrow");
  await task.fill("Buy milk");
  await page.getByRole("button", { name: t.toolbar.sidebar }).click();
  await expect(panel).toBeHidden();
  const settings = await context.newPage();
  await settings.goto("/?window=agenda");
  await settings.evaluate(() => localStorage.setItem("calm.timeFormat", JSON.stringify("12h")));
  await expect(page.getByText("9 am", { exact: true }).first()).toBeVisible();
  await page.getByRole("button", { name: t.toolbar.sidebar }).click();
  await expect(quick).toHaveValue("Dentist tomorrow");
  await expect(task).toHaveValue("Buy milk");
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
      const due = page.getByRole("textbox", { name: t.tasks.due, exact: true });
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
  await panel.getByRole("textbox", { name: t.tasks.due, exact: true }).fill(link);
  expect(await overflow(panel)).toBe(0);
});

// The first day of the week and 12 or 24 hours chosen in the settings, over the region's (en-GB: Monday, 24 hours).
import { test, expect, openApp, openSettings, eventBlock, dialog } from "./fixtures";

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

test("Enter on a date typed halfway saves the event on the date from before, not on a step on the way", async ({ page, t }) => {
  await openApp(page);
  await page.locator("aside").getByRole("button", { name: t.sidebar.create }).click();
  const form = dialog(page);
  await form.getByPlaceholder(t.editor.titlePlaceholder).fill("Typed halfway");
  const date = form.getByLabel(t.editor.startDate);
  const before = await date.inputValue();
  await date.selectText();
  // "13/11/20" on the way reads as 13 November 2020
  await date.pressSequentially("13/11/202");
  await date.press("Enter");
  await expect(form).toHaveCount(0);
  await expect(eventBlock(page, "Typed halfway")).toBeVisible();
  expect(before).toMatch(/^\d\d\/11\/2026$/);
});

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
  });
});

test("a choice in the settings reloads the calendar with it", async ({ page, t }) => {
  await openApp(page);
  await expect(page.getByText("09:00", { exact: true }).first()).toBeVisible();
  const settings = await openSettings(page, t, "groupCalendar");
  await settings.getByLabel(t.settings.timeFormat).selectOption("12h");
  await expect(page.getByText("9 am", { exact: true }).first()).toBeVisible();
});

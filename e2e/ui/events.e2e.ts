// The event card and the form, drag and resize in Week.
import { test, expect, openApp, eventBlock, dialog, rangeText, dayOfBlock, dayNumber, escapeRe, undoLine, shownDate } from "./fixtures";
import type { Page } from "@playwright/test";

const startsAt = async (page: Page, title: string, day: number, from: [number, number], to: [number, number]) => {
  const block = eventBlock(page, title);
  await expect(block).toHaveAttribute("title", new RegExp(`^${escapeRe(await rangeText(page, day, from, to))} `));
  expect(await dayOfBlock(page, block)).toBe(await dayNumber(page, day));
};

test.describe("event card", () => {
  test("shows the time, calendar, location and overlap; Esc closes it", async ({ page, t }) => {
    await openApp(page);
    await eventBlock(page, "Dentist").click();
    const card = dialog(page);
    await expect(card.getByRole("heading", { name: "Dentist" })).toBeVisible();
    await expect(card).toContainText("Main St Clinic");
    await expect(card).toContainText("Personal");
    // two accounts: the account is shown next to the calendar
    await expect(card).toContainText("me@example.com");
    // the work account has "Hiring panel" at the same time
    await expect(card).toContainText(t.accounts.conflict("").trim());
    await expect(card).toContainText("Hiring panel");
    await page.keyboard.press("Escape");
    await expect(card).toBeHidden();
  });

  test("a call has Join with the provider", async ({ page, t }) => {
    await openApp(page);
    await eventBlock(page, "Design sync").click();
    await expect(dialog(page).getByRole("button", { name: new RegExp(t.meeting.join) })).toContainText("Zoom");
  });

  test("edit: the new title and location are saved", async ({ page, t }) => {
    await openApp(page);
    await eventBlock(page, "Dentist").click();
    await dialog(page).getByRole("button", { name: t.editor.edit }).click();
    const form = dialog(page);
    await form.getByPlaceholder(t.editor.titlePlaceholder).fill("Dentist check-up");
    await form.getByLabel(t.common.location).fill("Oak St Clinic");
    await form.getByRole("button", { name: t.common.save }).click();
    await expect(form).toBeHidden();
    await startsAt(page, "Dentist check-up", 11, [16, 0], [16, 45]);
    await eventBlock(page, "Dentist check-up").click();
    await expect(dialog(page)).toContainText("Oak St Clinic");
  });

  test("delete at once, Undo brings the event back", async ({ page, t }) => {
    await openApp(page);
    await eventBlock(page, "Spanish class").click();
    await dialog(page).getByRole("button", { name: t.editor.delete }).click();
    await expect(dialog(page)).toBeHidden();
    await expect(eventBlock(page, "Spanish class")).toHaveCount(0);
    const toast = undoLine(page);
    await expect(toast).toContainText(t.editor.undoDeleted("Spanish class"));
    await toast.getByRole("button", { name: t.editor.undo }).click();
    await expect(eventBlock(page, "Spanish class")).toBeVisible();
    await expect(toast.getByRole("button", { name: t.editor.undo })).toHaveCount(0);
    // nothing reached Google: after a refresh the event is still there
    await page.getByRole("button", { name: t.toolbar.refresh }).click();
    await expect(eventBlock(page, "Spanish class")).toBeVisible();
  });

  test("the Undo line stays while the focus is on it, even when the mouse leaves", async ({ page, t }) => {
    await openApp(page);
    await eventBlock(page, "Spanish class").click();
    await dialog(page).getByRole("button", { name: t.editor.delete }).click();
    const toast = undoLine(page);
    const undo = toast.getByRole("button", { name: t.editor.undo });
    await undo.focus();
    await toast.hover();
    await page.mouse.move(10, 10);
    // the resume delay is 4 s: well past it, the line is still there because Undo has the focus
    await page.waitForTimeout(5000);
    await expect(undo).toBeVisible();
    await undo.click();
    await expect(eventBlock(page, "Spanish class")).toBeVisible();
  });

  test("delete goes to Google when the Undo line closes", async ({ page, t }) => {
    await openApp(page);
    await eventBlock(page, "Spanish class").click();
    await dialog(page).getByRole("button", { name: t.editor.delete }).click();
    const toast = undoLine(page);
    await toast.getByRole("button", { name: t.common.close }).click();
    await expect(toast.getByRole("button", { name: t.editor.undo })).toHaveCount(0);
    await page.getByRole("button", { name: t.toolbar.refresh }).click();
    await expect(eventBlock(page, "Spanish class")).toHaveCount(0);
  });
});

test.describe("event form", () => {
  test("Create opens an empty form; Save adds the event", async ({ page, t }) => {
    await openApp(page);
    await page.locator("aside").getByRole("button", { name: t.sidebar.create }).click();
    const form = page.getByRole("dialog", { name: t.common.newEvent });
    await form.getByPlaceholder(t.editor.titlePlaceholder).fill("Plan the trip");
    await form.getByLabel(t.editor.startDate).fill("2026-11-12");
    await form.getByLabel(t.editor.startTime).fill("08:00");
    await form.getByLabel(t.editor.endDate).fill("2026-11-12");
    await form.getByLabel(t.editor.endTime).fill("08:30");
    await form.getByRole("combobox", { name: t.common.calendar }).selectOption({ label: "Family" });
    await form.getByLabel(t.common.description).fill("Tickets and hotel");
    await form.getByRole("button", { name: t.common.save }).click();
    await expect(form).toBeHidden();
    await startsAt(page, "Plan the trip", 12, [8, 0], [8, 30]);
    await eventBlock(page, "Plan the trip").click();
    await expect(dialog(page)).toContainText("Family");
    await expect(dialog(page)).toContainText("Tickets and hotel");
  });

  test("a click on an empty half hour opens the form at that time", async ({ page, t }) => {
    await openApp(page);
    const thursday = page.locator('main [class*="column"]').nth(3);
    const box = (await thursday.boundingBox())!;
    // 20:10 in the day column → the form starts at 20:00
    await thursday.click({ position: { x: box.width / 2, y: (box.height * (20 * 60 + 10)) / 1440 } });
    const form = page.getByRole("dialog", { name: t.common.newEvent });
    await expect(form.getByLabel(t.editor.startDate)).toHaveValue(await shownDate(page, "2026-11-12"));
    await expect(form.getByLabel(t.editor.startTime)).toHaveValue("20:00");
  });

  test("a click goes through the veil of the past and the glow of the now line", async ({ page, t }) => {
    await openApp(page);
    const form = page.getByRole("dialog", { name: t.common.newEvent });
    const clickAt = async (column: number, minutes: number) => {
      const day = page.locator('main [class*="column"]').nth(column);
      const box = (await day.boundingBox())!;
      await page.mouse.click(box.x + box.width / 2, box.y + (box.height * minutes) / 1440);
    };
    // Monday is behind its veil: 15:10 → 15:00
    await clickAt(0, 15 * 60 + 10);
    await expect(form.getByLabel(t.editor.startDate)).toHaveValue(await shownDate(page, "2026-11-09"));
    await expect(form.getByLabel(t.editor.startTime)).toHaveValue("15:00");
    await page.keyboard.press("Escape");
    await expect(form).toHaveCount(0);
    // today, just under the now line (9:50), inside its halo: 9:58 → 9:30
    await clickAt(2, 9 * 60 + 58);
    await expect(form.getByLabel(t.editor.startDate)).toHaveValue(await shownDate(page, "2026-11-11"));
    await expect(form.getByLabel(t.editor.startTime)).toHaveValue("09:30");
  });

  test("an end before the start is refused", async ({ page, t }) => {
    await openApp(page);
    await page.locator("aside").getByRole("button", { name: t.sidebar.create }).click();
    const form = dialog(page);
    await form.getByPlaceholder(t.editor.titlePlaceholder).fill("Backwards");
    await form.getByLabel(t.editor.startTime).fill("15:00");
    await form.getByLabel(t.editor.endTime).fill("14:00");
    await form.getByRole("button", { name: t.common.save }).click();
    await expect(form).toContainText(t.errors.endBeforeStart);
  });
});

test.describe("drag and resize", () => {
  const pxPerMinute = async (page: Page) => {
    const box = (await page.locator('main [class*="column"]').first().boundingBox())!;
    return box.height / 1440;
  };

  test("dragging an event moves it an hour later and a day on", async ({ page }) => {
    await openApp(page);
    const block = eventBlock(page, "Dentist");
    const box = (await block.boundingBox())!;
    const column = (await page.locator('main [class*="column"]').first().boundingBox())!;
    const ppm = await pxPerMinute(page);
    const x = box.x + box.width / 2;
    const y = box.y + 5;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + column.width / 2, y + 30 * ppm, { steps: 5 });
    await page.mouse.move(x + column.width, y + 60 * ppm, { steps: 5 });
    await page.mouse.up();
    await startsAt(page, "Dentist", 12, [17, 0], [17, 45]);
  });

  test("dragging the bottom edge makes the event longer", async ({ page }) => {
    await openApp(page);
    const block = eventBlock(page, "Dentist");
    const handle = block.locator('[class*="resize"]');
    const box = (await handle.boundingBox())!;
    const ppm = await pxPerMinute(page);
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y + 30 * ppm, { steps: 6 });
    await page.mouse.up();
    await startsAt(page, "Dentist", 11, [16, 0], [17, 15]);
  });

  test("stretching an event does not open the form of a new one", async ({ page, t }) => {
    await openApp(page);
    for (const dy of [42, 45, 55]) {
      const box = (await eventBlock(page, "Dentist").locator('[class*="resize"]').boundingBox())!;
      const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x, y + dy, { steps: 6 });
      await page.mouse.up();
      await page.waitForTimeout(100);
      await expect(page.getByRole("dialog", { name: t.common.newEvent })).toHaveCount(0);
    }
  });

  test("Esc while dragging puts the event back and opens nothing; the next click works", async ({ page, t }) => {
    await openApp(page);
    const block = eventBlock(page, "Dentist");
    const box = (await block.boundingBox())!;
    const x = box.x + box.width / 2;
    await page.mouse.move(x, box.y + 5);
    await page.mouse.down();
    await page.mouse.move(x, box.y - 160, { steps: 5 });
    await page.keyboard.press("Escape");
    await page.mouse.up();
    await page.waitForTimeout(100);
    await expect(dialog(page)).toHaveCount(0);
    await startsAt(page, "Dentist", 11, [16, 0], [16, 45]);
    await page.mouse.click(x, box.y - 160);
    await expect(page.getByRole("dialog", { name: t.common.newEvent })).toBeVisible();
  });
});

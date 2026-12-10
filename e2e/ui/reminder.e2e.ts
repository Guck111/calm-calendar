// The "Reminder" field of the event form: the event's own reminders, several of them, a custom time, all-day events.
import { test, expect, openApp, eventBlock, dialog } from "./fixtures";
import type { Locator, Page } from "@playwright/test";
import type { en } from "../../src/shared/i18n/en";

const rows = (form: Locator, t: typeof en) => form.getByRole("combobox", { name: t.remind.label, exact: true });
const chosen = (form: Locator, t: typeof en) =>
  rows(form, t).evaluateAll((list) => list.map((el) => (el as HTMLSelectElement).selectedOptions[0].textContent));

const edit = async (page: Page, t: typeof en, title: string) => {
  await eventBlock(page, title).click();
  await dialog(page).getByRole("button", { name: t.editor.edit }).click();
  return dialog(page);
};

const save = async (page: Page, t: typeof en) => {
  await dialog(page).getByRole("button", { name: t.common.save }).click();
  await expect(dialog(page)).toBeHidden();
};

test("an event shows its own reminders; a third one with a custom time is saved", async ({ page, t }) => {
  await openApp(page);
  let form = await edit(page, t, "Dentist");
  expect(await chosen(form, t)).toEqual(["1 hour before", "1 day before"]);
  await form.getByRole("button", { name: t.remind.add }).click();
  expect(await chosen(form, t)).toEqual(["1 hour before", "1 day before", "10 minutes before"]);
  await rows(form, t).nth(2).selectOption({ label: t.repeat.custom });
  await form.getByRole("spinbutton", { name: t.remind.amount }).fill("45");
  await form.getByRole("button", { name: t.remind.remove }).first().click();
  expect(await chosen(form, t)).toEqual(["1 day before", "45 minutes before"]);
  await save(page, t);

  // the saved event comes back from Google a moment after the form closes
  await expect(async () => {
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    form = await edit(page, t, "Dentist");
    // reopened, the reminders come nearest to the start first
    expect(await chosen(form, t)).toEqual(["45 minutes before", "1 day before"]);
  }).toPass();
  await expect(form.getByRole("spinbutton", { name: t.remind.amount })).toHaveValue("45");
});

test("a new event follows the calendar; no reminder is kept after saving", async ({ page, t }) => {
  await openApp(page);
  await page.locator("aside").getByRole("button", { name: t.sidebar.create }).click();
  const form = dialog(page);
  expect(await chosen(form, t)).toEqual(["As in the calendar (10 minutes before)"]);
  await form.getByPlaceholder(t.editor.titlePlaceholder).fill("Painting");
  await form.getByLabel(t.editor.startDate).fill("2026-11-12");
  await form.getByLabel(t.editor.startTime).fill("08:00");
  await form.getByLabel(t.editor.endDate).fill("2026-11-12");
  await form.getByLabel(t.editor.endTime).fill("09:00");
  await rows(form, t).selectOption({ label: t.remind.none });
  await expect(form.getByRole("button", { name: t.remind.add })).toBeHidden();
  await save(page, t);

  expect(await chosen(await edit(page, t, "Painting"), t)).toEqual(["No reminder"]);
});

test("a move in the grid keeps the reminders of the event", async ({ page, t }) => {
  await openApp(page);
  const block = eventBlock(page, "Dentist");
  const box = await block.boundingBox();
  if (!box) throw new Error("Dentist is not on screen");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + 60, { steps: 6 });
  await page.mouse.up();
  await expect(page.getByText(t.editor.undoMoved("Dentist"))).toBeVisible();
  expect(await chosen(await edit(page, t, "Dentist"), t)).toEqual(["1 hour before", "1 day before"]);
});

test("an all-day event is reminded the day before at a time", async ({ page, t }) => {
  await openApp(page);
  await page.keyboard.press("m");
  await page.locator("main").getByTitle("Mom's birthday").click();
  await dialog(page).getByRole("button", { name: t.editor.edit }).click();
  const form = dialog(page);
  expect(await chosen(form, t)).toEqual(["1 day before, at 09:00"]);
  await rows(form, t).selectOption({ label: t.repeat.custom });
  await form.getByRole("spinbutton", { name: t.remind.daysBefore }).fill("3");
  await form.getByLabel(t.remind.time, { exact: true }).fill("07:30");
  expect(await chosen(form, t)).toEqual(["3 days before, at 07:30"]);
});

test.describe("in Russian", () => {
  test.use({ lang: "ru" });
  test("the field and its times are translated", async ({ page, t }) => {
    await openApp(page);
    const form = await edit(page, t, "Стоматолог");
    await expect(form.getByRole("group", { name: t.remind.label })).toBeVisible();
    expect(await chosen(form, t)).toEqual(["1 час до начала", "1 день до начала"]);
  });
});

test.describe("in Arabic", () => {
  test.use({ lang: "ar" });
  test("the cross of a row stands after its list in reading direction", async ({ page, t }) => {
    await openApp(page);
    const form = await edit(page, t, "Dentist");
    const [list, cross] = [await rows(form, t).first().boundingBox(), await form.getByRole("button", { name: t.remind.remove }).first().boundingBox()];
    expect(list && cross && cross.x < list.x).toBe(true);
  });
});

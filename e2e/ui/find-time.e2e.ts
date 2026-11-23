// Guests' availability in the event form. In the mock, anna@example.com is busy 14:00–15:00 on weekdays,
// addresses at unknown.test are people Google does not tell about, and my own accounts are busy with their events.
import type { Locator, Page } from "@playwright/test";
import type { en } from "../../src/shared/i18n/en";
import { test, expect, openApp, eventBlock, dialog, rangeText } from "./fixtures";

type Dict = typeof en;

/** the edit form of "Design sync": the work account's own event on Wednesday 11, 11:00–12:00 */
const openForm = async (page: Page, t: Dict): Promise<Locator> => {
  await openApp(page);
  await eventBlock(page, "Design sync").click();
  await dialog(page).getByRole("button", { name: t.editor.edit }).click();
  return dialog(page);
};

const addGuest = async (form: Locator, t: Dict, email: string) => {
  const field = form.getByRole("textbox", { name: t.editor.addGuest });
  await field.fill(email);
  await field.press("Enter");
};

const guest = (form: Locator, email: string) => form.locator("li").filter({ hasText: email });

test("each guest shows whether they are busy at the time of the event", async ({ page, t }) => {
  const form = await openForm(page, t);
  await expect(form.getByRole("button", { name: t.findTime.find })).toHaveCount(0);
  await addGuest(form, t, "anna@example.com");
  await addGuest(form, t, "bob@unknown.test");
  await expect(guest(form, "anna@example.com")).toContainText(t.findTime.free);
  await expect(guest(form, "bob@unknown.test")).toContainText(t.findTime.noData);

  // the event moves onto Anna's busy hour: no new question to Google is needed for that
  await form.locator('input[type="time"]').first().fill("14:30");
  await expect(guest(form, "anna@example.com")).toContainText(t.findTime.busy(await rangeText(page, 11, [14, 0], [15, 0])));
  await expect(guest(form, "bob@unknown.test")).toContainText(t.findTime.noData);
});

test("\"Find a time\" lists the nearest times when everyone is free, and a click sets the time", async ({ page, t }) => {
  const form = await openForm(page, t);
  await addGuest(form, t, "anna@example.com");
  await addGuest(form, t, "bob@unknown.test");
  await form.locator('input[type="time"]').first().fill("14:00");
  await expect(guest(form, "anna@example.com")).toContainText(t.findTime.busy(await rangeText(page, 11, [14, 0], [15, 0])));

  await form.getByRole("button", { name: t.findTime.find }).click();
  const options = form.locator("[data-find-time] li button");
  // it is 9:50 on Wednesday: the first free hour of everyone starts at 10:00; the event's own old hour (11–12) is free too
  await expect(options.first()).toContainText(await rangeText(page, 11, [10, 0], [11, 0]));
  expect(await options.count()).toBeLessThanOrEqual(6);
  const all = (await options.allInnerTexts()).join("\n");
  expect(all).toContain(await rangeText(page, 11, [11, 0], [12, 0]));
  expect(all).not.toContain(await rangeText(page, 11, [14, 0], [15, 0]));
  // the guest Google does not tell about is named, and does not block the list
  await expect(form.locator("[data-find-time]")).toContainText(t.findTime.unknown("bob@unknown.test"));

  await options.first().click();
  await expect(form.locator('input[type="time"]').first()).toHaveValue("10:00");
  await expect(form.locator('input[type="time"]').nth(1)).toHaveValue("11:00");
  await expect(guest(form, "anna@example.com")).toContainText(t.findTime.free);
});

test("an all-day event has no time to find", async ({ page, t }) => {
  const form = await openForm(page, t);
  await addGuest(form, t, "anna@example.com");
  await expect(form.getByRole("button", { name: t.findTime.find })).toBeVisible();
  await form.getByRole("checkbox", { name: t.common.allDay }).check({ force: true });
  await expect(form.getByRole("button", { name: t.findTime.find })).toHaveCount(0);
  await expect(guest(form, "anna@example.com")).not.toContainText(t.findTime.free);
});

test.describe("an account that has not allowed checking availability", () => {
  test.use({ storage: { mockFeatures: ["tasks", "drive"] } });

  test("is asked for access when a time is looked for", async ({ page, t }) => {
    const form = await openForm(page, t);
    await addGuest(form, t, "anna@example.com");
    await expect(guest(form, "anna@example.com")).not.toContainText(t.findTime.free);
    await expect(form.getByText(t.access.freebusy)).toHaveCount(0);
    await form.getByRole("button", { name: t.findTime.find }).click();
    await expect(form.getByText(t.access.freebusy)).toBeVisible();
    await form.getByRole("button", { name: t.access.give }).click();
    await expect(guest(form, "anna@example.com")).toContainText(t.findTime.free, { timeout: 8000 });
  });
});

// The event form: rare fields wait under "More", the buttons stay in view, notes come right after the place.
// "Design sync" has a Drive file attached in the mock data.
import { test, expect, openApp, eventBlock, dialog, listInsets, moreButton } from "./fixtures";

test("a new event: time zone, travel time, color and attachments wait under More", async ({ page, t }) => {
  await openApp(page);
  await page.locator("aside").getByRole("button", { name: t.sidebar.create }).click();
  const form = dialog(page);
  const more = moreButton(form, t);
  await expect(more).toHaveAttribute("aria-expanded", "false");
  await expect(form.getByLabel(t.editor.timeZone)).toHaveCount(0);
  await expect(form.getByLabel(t.editor.travel)).toHaveCount(0);
  await expect(form.getByRole("radiogroup", { name: t.editor.color })).toHaveCount(0);

  await more.click();
  await expect(more).toHaveAttribute("aria-expanded", "true");
  await expect(form.getByLabel(t.editor.timeZone)).toBeVisible();
  await expect(form.getByLabel(t.editor.travel)).toBeVisible();
  await expect(form.getByRole("radiogroup", { name: t.editor.color })).toBeVisible();
  await expect(form.getByRole("textbox", { name: t.editor.addAttachment })).toBeVisible();
});

test("an event that uses one of them opens with More expanded", async ({ page, t }) => {
  await openApp(page);
  await eventBlock(page, "Design sync").click();
  await dialog(page).getByRole("button", { name: t.editor.edit }).click();
  const form = dialog(page);
  await expect(moreButton(form, t)).toHaveAttribute("aria-expanded", "true");
  await expect(form.getByRole("textbox", { name: t.editor.addAttachment })).toBeVisible();
});

test("Save stays in view in a low window, also with everything expanded", async ({ page, t }) => {
  await page.setViewportSize({ width: 900, height: 520 });
  await openApp(page);
  await eventBlock(page, "Design sync").click();
  await dialog(page).getByRole("button", { name: t.editor.edit }).click();
  const form = dialog(page);
  await expect(form.getByRole("button", { name: t.common.save })).toBeInViewport();
  await expect(form.getByRole("button", { name: t.common.cancel })).toBeInViewport();
});

test("notes come right after the place, with a hint", async ({ page, t }) => {
  await openApp(page);
  await page.locator("aside").getByRole("button", { name: t.sidebar.create }).click();
  const form = dialog(page);
  const place = await form.getByLabel(t.common.location).boundingBox();
  const notes = form.getByLabel(t.common.description);
  await expect(notes).toHaveAttribute("placeholder", t.editor.descriptionHint);
  const notesBox = await notes.boundingBox();
  const guests = await form.getByRole("textbox", { name: t.editor.addGuest }).boundingBox();
  expect(place && notesBox && guests).toBeTruthy();
  expect(notesBox!.y).toBeGreaterThan(place!.y);
  expect(notesBox!.y).toBeLessThan(guests!.y);
});

test("Save is the wider main key of the form", async ({ page, t }) => {
  await openApp(page);
  await page.locator("aside").getByRole("button", { name: t.sidebar.create }).click();
  const save = dialog(page).getByRole("button", { name: t.common.save });
  expect(await save.evaluate((el) => getComputedStyle(el).paddingInlineStart)).toBe("18px");
});

for (const lang of ["en", "ar"] as const) {
  test.describe(`lists of the form in ${lang}`, () => {
    test.use({ lang });

    test("the arrow of every list stands off its edge, as in Settings", async ({ page, t }) => {
      await openApp(page);
      await page.locator("aside").getByRole("button", { name: t.sidebar.create }).click();
      const form = dialog(page);
      await moreButton(form, t).click();
      await form.getByLabel(t.repeat.label).first().selectOption("custom");
      await page.evaluate(() => (document.activeElement as HTMLElement).blur());
      const lists = await form.locator("select").all();
      expect(lists.length).toBeGreaterThanOrEqual(6);
      for (const list of lists) {
        const name = await list.evaluate((el: HTMLSelectElement) => el.options[el.selectedIndex].text);
        const { left, right } = await listInsets(list);
        expect(Math.min(left, right), name).toBeGreaterThanOrEqual(7);
        expect(lang === "ar" ? left : right, name).toBeLessThanOrEqual(13);
      }
    });
  });
}

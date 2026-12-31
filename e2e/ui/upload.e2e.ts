// A file from the computer attached to an event through Google Drive. In the browser the system dialog and Drive
// are the mock's: "Upload from computer" gives "Quarterly report.pdf" (window.calmMock.upload changes that).
import type { Locator, Page } from "@playwright/test";
import type { en } from "@/shared/i18n/en";
import { test, expect, openApp, eventBlock, dialog, showMore } from "./fixtures";

type Dict = typeof en;
type Mock = { upload: string | null; uploaded: string[]; shared: { fileId: string; email: string }[]; trashed: string[] };

const mock = (page: Page) => page.evaluate(() => (globalThis as unknown as { calmMock: Mock }).calmMock);
const setUpload = (page: Page, upload: string) =>
  page.evaluate((u) => void ((globalThis as unknown as { calmMock: Mock }).calmMock.upload = u), upload);

const FILE = "Quarterly report.pdf";

/** the edit form of "Design sync": the work account's own event, with one attachment and no guests */
const openForm = async (page: Page, t: Dict): Promise<Locator> => {
  await openApp(page);
  await eventBlock(page, "Design sync").click();
  await dialog(page).getByRole("button", { name: t.editor.edit }).click();
  await showMore(dialog(page), t);
  return dialog(page);
};

const upload = async (form: Locator, t: Dict) => {
  await form.getByRole("button", { name: t.editor.upload }).click();
  await expect(form.getByRole("button", { name: t.editor.removeAttachment(FILE) })).toBeVisible();
};

test("\"Upload from computer\" attaches the file, and it stays with the saved event", async ({ page, t }) => {
  const form = await openForm(page, t);
  await form.getByRole("button", { name: t.editor.upload }).click();
  // while the file is on its way the form can be edited but not saved
  await expect(form.getByRole("button", { name: t.editor.uploading })).toBeDisabled();
  await expect(form.getByRole("button", { name: t.common.save })).toBeDisabled();
  await expect(form.getByRole("button", { name: t.editor.removeAttachment(FILE) })).toBeVisible();
  await expect(form.getByRole("button", { name: t.common.save })).toBeEnabled();
  // no guests: nothing to ask
  await form.getByRole("button", { name: t.common.save }).click();
  await expect(form).toBeHidden();

  await expect(async () => {
    await page.keyboard.press("Escape");
    await eventBlock(page, "Design sync").click();
    await expect(dialog(page).getByRole("button", { name: FILE })).toBeVisible({ timeout: 500 });
  }).toPass({ timeout: 5000 });
  await expect(dialog(page).getByRole("button", { name: "Design sync agenda" })).toBeVisible();
  expect((await mock(page)).trashed).toEqual([]);
});

test("with guests, saving asks whether they may view the file", async ({ page, t }) => {
  const form = await openForm(page, t);
  const guest = form.getByRole("textbox", { name: t.editor.addGuest });
  await guest.fill("anna@example.com");
  await guest.press("Enter");
  await upload(form, t);
  await form.getByRole("button", { name: t.common.save }).click();
  const question = form.getByRole("group", { name: t.editor.shareTitle });
  await expect(question).toBeVisible();

  // Esc closes the question, not the form
  await page.keyboard.press("Escape");
  await expect(question).toBeHidden();
  await expect(form.getByRole("button", { name: t.common.save })).toBeVisible();

  await form.getByRole("button", { name: t.common.save }).click();
  await question.getByRole("button", { name: t.editor.share }).click();
  await expect(form).toBeHidden();
  await expect.poll(async () => (await mock(page)).shared.map((s) => s.email)).toEqual(["anna@example.com"]);
  const state = await mock(page);
  expect(state.shared[0].fileId).toBe(state.uploaded[0]);
  expect(state.trashed).toEqual([]);
});

test("\"Don't share\" saves the event and leaves the file private", async ({ page, t }) => {
  const form = await openForm(page, t);
  const guest = form.getByRole("textbox", { name: t.editor.addGuest });
  await guest.fill("anna@example.com");
  await guest.press("Enter");
  await upload(form, t);
  await form.getByRole("button", { name: t.common.save }).click();
  await form.getByRole("group", { name: t.editor.shareTitle }).getByRole("button", { name: t.editor.noShare }).click();
  await expect(form).toBeHidden();
  await page.waitForTimeout(600);
  expect((await mock(page)).shared).toEqual([]);
});

test("an uploaded file that is removed, or left in a form that is closed, goes to the Drive trash", async ({ page, t }) => {
  const form = await openForm(page, t);
  await upload(form, t);
  await form.getByRole("button", { name: t.editor.removeAttachment(FILE) }).click();
  await expect.poll(async () => (await mock(page)).trashed.length).toBe(1);
  // a file attached by its link is only taken off the event
  await form.getByRole("button", { name: t.editor.removeAttachment("Design sync agenda") }).click();
  // with nothing attached "More" folds again
  await showMore(form, t);
  await upload(form, t);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toBeHidden();
  await expect.poll(async () => (await mock(page)).trashed.length).toBe(2);
  const state = await mock(page);
  expect(state.trashed).toEqual(state.uploaded);
});

test("a file over the limit and a closed dialog leave the list as it was", async ({ page, t }) => {
  const form = await openForm(page, t);
  await setUpload(page, "too_large");
  await form.getByRole("button", { name: t.editor.upload }).click();
  await expect(form.getByText(t.editor.uploadTooLarge)).toBeVisible();
  await setUpload(page, "cancel");
  await form.getByRole("button", { name: t.editor.upload }).click();
  await expect(form.getByText(t.editor.uploadTooLarge)).toBeHidden();
  await expect(form.getByRole("button", { name: t.editor.upload })).toBeEnabled();
  await expect(form.getByRole("button", { name: t.editor.removeAttachment(FILE) })).toHaveCount(0);
});

for (const height of [720, 480]) {
  test(`the error of an upload is seen without scrolling in a window ${height} px high`, async ({ page, t }) => {
    await page.setViewportSize({ width: 900, height });
    const form = await openForm(page, t);
    await setUpload(page, "too_large");
    await form.getByRole("button", { name: t.editor.upload }).click();
    const error = form.getByText(t.editor.uploadTooLarge);
    await expect(error).toBeVisible();
    const onTop = await error.evaluate((el) => {
      const { left, right, top, bottom } = el.getBoundingClientRect();
      return [top + 2, bottom - 2].every((y) => document.elementFromPoint((left + right) / 2, y) === el);
    });
    expect(onTop).toBe(true);
  });
}

test.describe("an account that has not allowed Drive", () => {
  test.use({ storage: { mockFeatures: ["tasks"] } });

  test("is asked for access when a file is about to be uploaded", async ({ page, t }) => {
    const form = await openForm(page, t);
    await expect(form.getByText(t.access.drive)).toHaveCount(0);
    await form.getByRole("button", { name: t.editor.upload }).click();
    await expect(form.getByText(t.access.drive)).toBeVisible();
    expect((await mock(page)).uploaded).toEqual([]);
    await form.getByRole("button", { name: t.access.give }).click();
    await expect(form.getByText(t.access.drive)).toBeHidden({ timeout: 8000 });
    await upload(form, t);
  });
});

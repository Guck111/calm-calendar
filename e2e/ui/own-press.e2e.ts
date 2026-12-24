// A key press belongs to the control where it began: Enter that opens a window must not also press the button the window
// puts the focus on, nor may a key held down do it. By real presses: only the browser turns a key into a click.
import type { Page } from "@playwright/test";
import type { en } from "@/shared/i18n/en";
import { test, expect, openApp, eventBlock, dialog } from "./fixtures";

type Dict = typeof en;

/** a key held down: the second and later `down` are repeats */
const hold = async (page: Page, key: string) => {
  for (let i = 0; i < 4; i++) {
    await page.keyboard.down(key);
    await page.waitForTimeout(100);
  }
  await page.keyboard.up(key);
};
const press = (page: Page, key: string) => page.keyboard.press(key);

const search = async (page: Page, t: Dict) => {
  await page.getByRole("combobox", { name: t.search.label }).fill("Dentist");
  await expect(page.getByRole("option").first()).toBeVisible();
};
const isCard = async (page: Page, t: Dict) => {
  await expect(dialog(page).getByRole("button", { name: t.editor.edit })).toBeFocused();
  // the form would come a moment later
  await page.waitForTimeout(300);
  await expect(dialog(page).getByRole("button", { name: t.editor.edit })).toBeVisible();
};

for (const [name, act] of Object.entries({ pressed: press, "held down": hold })) {
  test(`Enter ${name} in the search opens the card, not the form`, async ({ page, t }) => {
    await openApp(page);
    await search(page, t);
    await act(page, "Enter");
    await isCard(page, t);
    // the next press is the card's own
    await page.keyboard.press("Enter");
    await expect(dialog(page).getByPlaceholder(t.editor.titlePlaceholder)).toBeVisible();
  });
}

for (const key of ["Enter", "Space"])
  test(`${key} held down on an event opens the card and leaves its button alone`, async ({ page, t }) => {
    await openApp(page);
    await eventBlock(page, "Dentist").focus();
    await hold(page, key);
    await isCard(page, t);
  });

test("Enter held down on a new event in the command menu does not save the form", async ({ page, t }) => {
  await openApp(page);
  await page.keyboard.press("Control+k");
  await page.getByRole("dialog", { name: t.commands.title }).getByRole("combobox").fill(t.common.newEvent);
  await hold(page, "Enter");
  await expect(dialog(page).getByPlaceholder(t.editor.titlePlaceholder)).toBeFocused();
});

test("Enter held down on a button that asks first only asks", async ({ page, t }) => {
  await openApp(page);
  await page.locator("aside").getByRole("tab", { name: t.tasks.title }).click();
  await page.locator("aside").getByRole("button", { name: "Buy groceries" }).click();
  await page.locator("aside").getByRole("button", { name: t.tasks.delete }).focus();
  await hold(page, "Enter");
  await expect(page.locator("aside").getByRole("button", { name: t.tasks.confirmDelete })).toBeFocused();
});

for (const key of ["Enter", "Space"])
  test(`${key} held down on Settings, Free time and Create leaves the window open`, async ({ page, t }) => {
    await openApp(page);
    for (const label of [t.common.settings, t.toolbar.freeSlots, t.sidebar.create]) {
      await page.getByRole("button", { name: label, exact: true }).focus();
      await hold(page, key);
      await expect(dialog(page).locator(":focus")).toHaveCount(1);
      await page.keyboard.press("Escape");
      await expect(dialog(page)).toHaveCount(0);
    }
  });

test("Enter held down on the arrow of the toolbar goes on turning the weeks", async ({ page, t }) => {
  await openApp(page);
  await page.getByRole("button", { name: t.toolbar.forward, exact: true }).focus();
  await hold(page, "Enter");
  await expect(page.locator("main header h2")).toHaveText(/December 2026/);
});

import type { Locator, Page } from "@playwright/test";
import type { en } from "../../src/shared/i18n/en";
import { test, expect, openApp } from "./fixtures";

const panel = (page: Page) => page.locator("aside");

const openTasks = async (page: Page, t: typeof en) => {
  await openApp(page);
  await panel(page).getByRole("tab", { name: t.tasks.title }).click();
};

const style = (scope: Locator, property: string) => scope.evaluate((el, name) => getComputedStyle(el).getPropertyValue(name), property);

test.describe("Calm takes the mockup values", () => {
  test("the switch is a small field with the chosen tab in accent glass", async ({ page, t }) => {
    await openApp(page);
    const tasks = panel(page).getByRole("tab", { name: t.tasks.title });
    const chosen = panel(page).getByRole("tab", { name: t.tasks.calendarsTab });
    expect(await tasks.boundingBox()).toMatchObject({ width: 30, height: 24 });
    expect(await style(chosen, "background-image")).toContain("linear-gradient");
    expect(await style(chosen, "transition-property")).toContain("transform");
    expect(await style(tasks, "background-image")).toBe("none");
  });

  test("a turned-off calendar is a ring with a dim name", async ({ page }) => {
    await openApp(page);
    const row = panel(page).locator("label").filter({ hasText: "Personal" });
    const name = row.getByText("Personal");
    const lit = await style(name, "color");
    await row.click();
    await expect(name).not.toHaveCSS("color", lit);
    await expect(row.locator("span").first()).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  });

  test("a done task's tick is lit with the accent gradient, an open one is a ring", async ({ page, t }) => {
    await openTasks(page, t);
    const done = page.locator("main [data-done=true] [role=checkbox]").first();
    const open = page.locator("main [data-done=false] [role=checkbox]").first();
    expect(await style(done, "background-image")).toContain("linear-gradient");
    expect(await style(done, "box-shadow")).not.toBe("none");
    expect(await style(open, "background-image")).toBe("none");
    expect(await open.boundingBox()).toMatchObject({ width: 14, height: 14 });
  });

  test("tasks in the grid have no fill, the title is light", async ({ page }) => {
    await openApp(page);
    const chip = page.locator("main [data-task-key]").first();
    expect(await style(chip, "background-color")).toBe("rgba(0, 0, 0, 0)");
    expect((await chip.boundingBox())!.height).toBe(22);
    expect(await style(chip.getByRole("button"), "font-weight")).toBe("300");
  });
});

test("the arrow of the completed tasks turns down when they open, in right-to-left too", async ({ page, t }) => {
  await openTasks(page, t);
  const summary = panel(page).locator("summary").first();
  const arrow = summary.locator("svg");
  expect(await style(arrow, "rotate")).toBe("none");
  await summary.click();
  await expect(arrow).toHaveCSS("rotate", "90deg");
  await page.evaluate(() => (document.documentElement.dir = "rtl"));
  await expect(arrow).toHaveCSS("rotate", "-90deg");
});

test("in forced colors a done tick and the task fields keep an edge", async ({ page, t }) => {
  await page.emulateMedia({ forcedColors: "active" });
  await openTasks(page, t);
  await panel(page).getByText("Renew passport").click();
  expect(await style(panel(page).getByRole("textbox", { name: t.tasks.name }), "border-top-style")).toBe("solid");
  const done = page.locator("main [data-done=true] [role=checkbox]").first();
  expect(await style(done, "border-top-color")).not.toBe("rgba(0, 0, 0, 0)");
});

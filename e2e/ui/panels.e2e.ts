// The side panel and the toolbar in every style: nothing scrolls sideways, checkboxes survive forced colors,
// Calm takes the mockup values, and the knobs of the panels leave the widget and Settings alone.
import type { Page } from "@playwright/test";
import { test, expect, openApp, dialog } from "./fixtures";

const STYLES = ["classic", "paper", "obsidian", "showcase", "mono", "calm"] as const;

const useStyle = (page: Page, style: (typeof STYLES)[number]) =>
  page.evaluate((name) => {
    if (name === "classic") delete document.documentElement.dataset.style;
    else document.documentElement.dataset.style = name;
  }, style);

const css = (page: Page, selector: string, property: string) =>
  page.locator(selector).first().evaluate((el, name) => getComputedStyle(el).getPropertyValue(name), property);

const knob = (page: Page, name: string) =>
  page.evaluate((variable) => {
    const probe = document.createElement("i");
    probe.style.color = `var(${variable})`;
    document.body.append(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
  }, name);

for (const style of STYLES) {
  test(`${style}: the side panel does not scroll sideways`, async ({ page }) => {
    await openApp(page);
    await useStyle(page, style);
    expect(await page.locator("aside").evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
  });
}

test("the app itself cannot be scrolled: the glows behind it are clipped", async ({ page }) => {
  await openApp(page);
  const shifted = await page.locator("main").evaluate((el) => {
    const app = el.parentElement!;
    app.scrollTop = 200;
    app.scrollLeft = 200;
    return app.scrollTop + app.scrollLeft;
  });
  expect(shifted).toBe(0);
});

test("in forced colors the form checkboxes fall back to the system ones", async ({ page, t }) => {
  await page.emulateMedia({ forcedColors: "active" });
  await openApp(page);
  await page.locator("aside").getByRole("button", { name: t.sidebar.create }).click();
  const boxes = dialog(page).getByRole("checkbox");
  await expect(boxes.first()).toBeVisible();
  for (const box of await boxes.all()) {
    expect(await box.evaluate((el) => getComputedStyle(el).appearance)).toBe("auto");
    expect(await box.evaluate((el) => getComputedStyle(el, "::after").content)).toBe("none");
  }
});

test("in forced colors the glass keys keep an edge", async ({ page, t }) => {
  await page.emulateMedia({ forcedColors: "active" });
  await openApp(page);
  const keys = [
    page.locator("aside").getByRole("button", { name: t.sidebar.create }),
    page.locator("main header").getByRole("button", { name: t.common.today }),
  ];
  for (const key of keys) expect(await key.evaluate((el) => getComputedStyle(el).borderTopStyle)).toBe("solid");
});

test("the chosen view tab lifts and presses on the same spring as the keys", async ({ page }) => {
  await openApp(page);
  expect(await css(page, 'main header [role="tab"][aria-selected="true"]', "transition-property")).toContain("transform");
});

test.describe("Calm takes the mockup values", () => {
  test("Create, the fields, the brand line and the search width", async ({ page, t }) => {
    await openApp(page);
    const create = page.locator("aside").getByRole("button", { name: t.sidebar.create });
    expect(await create.evaluate((el) => getComputedStyle(el).borderRadius)).toBe("14px");
    expect(await css(page, "main header input", "border-radius")).toBe("11px");
    expect(await css(page, "main header input", "width")).toBe("160px");
    expect(await css(page, 'aside label:has(input[aria-keyshortcuts="N"])', "border-radius")).toBe("12px");
    const brand = await page.locator("aside").getByText("Calm Calendar").boundingBox();
    expect(brand!.x).toBe((await create.boundingBox())!.x);
  });

  test("Today and the arrows are one group, the title stands apart", async ({ page, t }) => {
    await openApp(page);
    const header = page.locator("main header");
    const today = (await header.getByRole("button", { name: t.common.today }).boundingBox())!;
    const back = (await header.getByRole("button", { name: t.toolbar.back }).boundingBox())!;
    const forward = (await header.getByRole("button", { name: t.toolbar.forward }).boundingBox())!;
    const title = (await header.locator("h2").boundingBox())!;
    expect(back.x - (today.x + today.width)).toBe(4);
    expect(forward.x - (back.x + back.width)).toBe(4);
    expect(title.x - (forward.x + forward.width)).toBe(16);
  });

  test("the period title is large in a wide window and gives way only as the toolbar narrows", async ({ page }) => {
    const titleSize = async (width: number) => {
      await page.setViewportSize({ width, height: 800 });
      return parseFloat(await css(page, "main header h2", "font-size"));
    };
    await openApp(page);
    expect(await titleSize(1440)).toBe(28);
    const defaultWindow = await titleSize(1180);
    expect(defaultWindow).toBeGreaterThan(20);
    expect(await titleSize(1000)).toBeLessThan(defaultWindow);
  });

  test("in Day the chosen day is a ringed cell, not a week strip", async ({ page }) => {
    await openApp(page);
    await page.keyboard.press("d");
    await page.keyboard.press("ArrowRight");
    const picked = page.locator('aside [class*="picked"]');
    await expect(picked).toHaveCount(1);
    await expect(page.locator('aside [class*="inRange"]')).toHaveCount(0);
    expect(await picked.evaluate((el) => getComputedStyle(el).borderRadius)).toBe("9px");
    expect(await picked.evaluate((el) => getComputedStyle(el).boxShadow)).not.toBe("none");
  });
});

test.describe("the knobs of the panels stay in the panels", () => {
  test("the widget keeps its own month title and today number in Calm", async ({ page }) => {
    await page.goto("/?window=widget");
    await useStyle(page, "classic");
    const classic = [await css(page, "html", "--mini-head-size"), await css(page, "html", "--mini-today-radius")];
    await useStyle(page, "calm");
    expect([await css(page, "html", "--mini-head-size"), await css(page, "html", "--mini-today-radius")]).toEqual(classic);
  });

  test("the Settings switch keeps its own corners in Calm", async ({ page }) => {
    await openApp(page);
    await useStyle(page, "classic");
    const classic = [await css(page, "html", "--seg-radius"), await css(page, "html", "--seg-item-radius")];
    await useStyle(page, "calm");
    expect([await css(page, "html", "--seg-radius"), await css(page, "html", "--seg-item-radius")]).toEqual(classic);
  });

  for (const style of ["obsidian", "calm"] as const) {
    test(`${style}: the Settings switch keeps the plain surface for its chosen item`, async ({ page }) => {
      await openApp(page);
      await useStyle(page, style);
      expect(await knob(page, "--seg-active-bg")).toBe(await knob(page, "--surface"));
    });
  }
});

import type { Page } from "@playwright/test";
import { test, expect, openApp } from "./fixtures";
import { STYLES } from "../../src/shared/lib/appearance";

const look = async (page: Page, marks: Record<string, string>) => {
  await page.evaluate((set) => {
    for (const name of ["glass", "focused"]) delete document.documentElement.dataset[name];
    Object.assign(document.documentElement.dataset, set);
  }, marks);
  return page.evaluate(async () => {
    await Promise.all(document.getAnimations().filter((a) => a instanceof CSSTransition).map((a) => a.finished.catch(() => {})));
    const backdrop = (el: Element) => {
      const { backgroundColor, backgroundImage } = getComputedStyle(el);
      return `${backgroundColor} ${backgroundImage}`;
    };
    return [document.documentElement, document.body, ...document.querySelectorAll("aside, main, main > *")].map(backdrop);
  });
};

const opacity = async (page: Page) => {
  const card = page.locator("#root > *").first();
  const png = (await card.screenshot({ omitBackground: true })).toString("base64");
  return page.evaluate(async (data) => {
    const image = Object.assign(new Image(), { src: `data:image/png;base64,${data}` });
    await image.decode();
    const { width, height } = image;
    const canvas = Object.assign(document.createElement("canvas"), { width, height }).getContext("2d") as CanvasRenderingContext2D;
    canvas.drawImage(image, 0, 0);
    const inset = 32;
    const alpha = canvas.getImageData(inset, inset, width - 2 * inset, height - 2 * inset).data.filter((_, i) => i % 4 === 3);
    return alpha.reduce((sum, a) => sum + a, 0) / alpha.length / 255;
  }, png);
};

for (const style of STYLES) {
  test.describe(style, () => {
    test.use({ storage: { appearance: { style } } });

    test(style === "calm" ? "the main window keeps its own background with the glass on, in focus or not" : "the main window is see-through with the glass on, only in focus", async ({ page }) => {
      await openApp(page);
      const plain = await look(page, {});
      expect(await look(page, { glass: "" })).toEqual(plain);
      const focused = await look(page, { glass: "", focused: "" });
      if (style === "calm") expect(focused).toEqual(plain);
      else expect(focused[1]).toBe("rgba(0, 0, 0, 0) none");
    });

    for (const theme of ["light", "dark"]) {
      test(`the ${theme} widget is opaque unless glass is on`, async ({ page }) => {
        await page.goto("/?window=widget");
        await expect(page.locator("#root > *").first()).toBeVisible();
        expect(await page.locator("html").getAttribute("data-style")).toBe(style === "classic" ? null : style);
        await look(page, { theme });
        expect(await opacity(page)).toBe(1);
        await look(page, { theme, glass: "" });
        expect(await opacity(page)).toBeLessThan(0.9);
      });
    }
  });
}

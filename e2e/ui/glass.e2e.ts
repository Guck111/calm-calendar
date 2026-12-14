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
  });
}

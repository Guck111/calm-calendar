import type { Locator, Page } from "@playwright/test";
import { test, expect, openApp } from "./fixtures";
import { STYLES } from "@/shared/lib/appearance";

const look = async (page: Page, marks: Record<string, string>) => {
  await page.evaluate((set) => {
    delete document.documentElement.dataset.glass;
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

const opacity = async (card: Locator) => {
  const png = (await card.screenshot({ omitBackground: true })).toString("base64");
  return card.page().evaluate(async (data) => {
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

    test("the main window looks the same with the glass on, in focus or not", async ({ page }) => {
      await openApp(page);
      const plain = await look(page, {});
      const withGlass = await look(page, { glass: "" });
      if (style === "calm") expect(withGlass).toEqual(plain);
      else expect(withGlass[1]).toBe("rgba(0, 0, 0, 0) none");
      await page.evaluate(() => window.dispatchEvent(new Event("blur")));
      expect(await look(page, { glass: "" })).toEqual(withGlass);
    });

    test("the main window opens to the glass slowly and closes at once, as Windows puts it late and takes it away first", async ({ page }) => {
      await openApp(page);
      const plain = await look(page, {});
      const atOnce = (glass: boolean) =>
        page.evaluate((on) => {
          document.documentElement.toggleAttribute("data-glass", on);
          return getComputedStyle(document.documentElement).backgroundColor;
        }, glass);
      expect(plain[0]).toContain(await atOnce(true));
      await look(page, { glass: "" });
      const closed = await atOnce(false);
      expect(plain[0]).toContain(closed);
      expect(closed).not.toBe("rgba(0, 0, 0, 0)");
    });

    for (const widgetCompact of [false, true]) {
      test.describe(widgetCompact ? "compact" : "full", () => {
        test.use({ storage: { appearance: { style }, widgetCompact } });

        for (const theme of ["light", "dark"]) {
          test(`glass changes the ${theme} widget's opacity but keeps its corners`, async ({ page, t }) => {
            await page.goto("/?window=widget");
            const card = page.locator("#root > *").first();
            await expect(card.getByRole("button", { name: widgetCompact ? t.widget.expand : t.widget.collapse })).toBeVisible();
            expect(await page.locator("html").getAttribute("data-style")).toBe(style === "classic" ? null : style);
            await look(page, { theme });
            expect(await opacity(card)).toBe(1);
            await expect(card).toHaveCSS("border-radius", "8px");
            await look(page, { theme, glass: "" });
            expect(await opacity(card)).toBeLessThan(0.9);
            await expect(card).toHaveCSS("border-radius", "8px");
          });
        }
      });
    }
  });
}

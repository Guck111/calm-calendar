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

/** How opaque each control and the title of the header is, its parents included */
const inks = (page: Page) =>
  page.locator("main header").evaluate(async (header) => {
    await Promise.all(document.getAnimations().filter((a) => a instanceof CSSTransition).map((a) => a.finished.catch(() => {})));
    return [...header.querySelectorAll("button, h2, input")].map((el) => {
      let ink = 1;
      for (let at: Element | null = el; at; at = at.parentElement) ink *= Number(getComputedStyle(at).opacity);
      return Math.round(ink * 100) / 100;
    });
  });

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

    test("the background of the main window is the same with the glass on, in focus or not", async ({ page }) => {
      await openApp(page);
      const plain = await look(page, {});
      const withGlass = await look(page, { glass: "" });
      if (style === "calm") expect(withGlass).toEqual(plain);
      else expect(withGlass[1]).toBe("rgba(0, 0, 0, 0) none");
      await page.evaluate(() => window.dispatchEvent(new Event("blur")));
      expect(await look(page, { glass: "" })).toEqual(withGlass);
    });

    test("without the focus what stands on the header is paler with the glass on, and what opens from it is not", async ({ page, t }) => {
      await openApp(page);
      const focus = (event: "focus" | "blur") => page.evaluate((name) => void window.dispatchEvent(new Event(name)), event);
      const all = async () => [...new Set(await inks(page))];
      await focus("blur");
      await look(page, {});
      expect(await all()).toEqual([1]);
      await look(page, { glass: "" });
      const paler = style === "calm" ? 1 : 0.7;
      expect(await all()).toEqual([paler]);
      const results = page.locator("main header").getByRole("listbox");
      await page.keyboard.press("Control+f");
      await page.keyboard.type("team");
      await expect(results).toBeVisible();
      await focus("blur");
      expect(await all()).toContain(1);
      expect(await results.getByRole("option").nth(5).evaluate((el) => {
        const { x, y, width, height } = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(x + width / 2, y + height / 2));
      }), "over the calendar").toBe(true);
      await page.keyboard.press("Escape");
      await expect(results).toHaveCount(0);
      expect(await all()).toEqual([paler]);
      const period = page.locator("main header h2");
      const before = await period.innerText();
      await page.getByRole("button", { name: t.toolbar.forward }).click();
      await expect(period).not.toHaveText(before);
      await focus("focus");
      expect(await all()).toEqual([1]);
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

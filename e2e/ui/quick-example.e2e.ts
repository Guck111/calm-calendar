// The example in the quick add field of the side panel says what the field can do, so it is seen whole: in every language
// and style, in a low window too, where the scrollbar of the panel takes 10 px of the field.
import type { Locator } from "@playwright/test";
import type { Lang } from "@/shared/i18n";
import { STYLES } from "@/shared/lib/appearance";
import { test, expect, openApp, DICTS } from "./fixtures";

// headless Chrome draws no scrollbars unless asked
test.use({ launchOptions: { ignoreDefaultArgs: ["--hide-scrollbars"] }, viewport: { width: 1440, height: 540 } });

/** px left in the field beside its placeholder in each style; less than zero: the end is cut off */
const spare = (field: Locator) =>
  field.evaluate(async (el, styles) => {
    const input = el as HTMLInputElement;
    const left: Record<string, number> = {};
    for (const style of styles) {
      if (style === "classic") delete document.documentElement.dataset.style;
      else document.documentElement.dataset.style = style;
      const { font, letterSpacing } = getComputedStyle(input);
      await document.fonts.load(font, input.placeholder);
      const copy = document.createElement("span");
      Object.assign(copy.style, { position: "absolute", whiteSpace: "pre", font, letterSpacing });
      copy.textContent = input.placeholder;
      document.body.append(copy);
      left[style] = Math.round(input.clientWidth - copy.getBoundingClientRect().width);
      copy.remove();
    }
    return left;
  }, STYLES);

const cutOff = (left: Record<string, number>) => Object.entries(left).filter(([, px]) => px < 0);

for (const lang of Object.keys(DICTS) as Lang[]) {
  test.describe(lang, () => {
    test.use({ lang });

    test("the example of quick add is whole beside the N key in every style", async ({ page, t }) => {
      await openApp(page);
      const panel = page.locator("aside");
      expect(await panel.evaluate((el) => (el as HTMLElement).offsetWidth - el.clientWidth)).toBeGreaterThanOrEqual(10);
      await expect(panel.locator("kbd")).toBeVisible();
      const field = panel.getByRole("textbox", { name: t.quick.label });
      await expect(field).toHaveAttribute("placeholder", /\S \S/);
      expect(cutOff(await spare(field))).toEqual([]);
    });

    test("the longer example of the quick add window is whole in every style", async ({ page, t }) => {
      await page.setViewportSize({ width: 520, height: 200 });
      await page.goto("/?window=quick");
      expect(cutOff(await spare(page.getByRole("textbox", { name: t.quick.label })))).toEqual([]);
    });
  });
}

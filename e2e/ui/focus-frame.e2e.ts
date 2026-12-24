// The frame of a line you type in that has no field drawn around it: "New task", "New subtask", and the line of the
// widget. It is there after a click too, in every style; it is seen whole and nothing moves when it comes.
import type { Locator, Page } from "@playwright/test";
import type { en } from "@/shared/i18n/en";
import { ACCENTS, STYLES } from "@/shared/lib/appearance";
import { test, expect, openApp, look, contrast } from "./fixtures";

type Dict = typeof en;
type Line = { input: Locator; frame: Locator };

const tasks = async (page: Page, t: Dict) => {
  await openApp(page);
  await page.locator("aside").getByRole("tab", { name: t.tasks.title }).click();
};
/** the frame is around the whole line, its plus included */
const lineOf = (page: Page, name: string): Line => {
  const input = page.locator("aside").getByRole("textbox", { name }).first();
  return { input, frame: input.locator("..") };
};

/** Calm has three palettes, each with its own frame */
const LOOKS = [
  ...STYLES.map((style) => ({ style, accent: "yellow" })),
  ...ACCENTS.slice(1).map((accent) => ({ style: "calm", accent })),
].flatMap(({ style, accent }) =>
  (["light", "dark"] as const).map((theme) => {
    const { appearance } = look(style, theme);
    return { named: `${style}, ${accent}, ${theme}`, storage: { theme, appearance: { ...appearance, accent } } };
  }),
);

const LINES: Record<string, (page: Page, t: Dict) => Promise<Line>> = {
  "New task": async (page, t) => {
    await tasks(page, t);
    return lineOf(page, t.tasks.add);
  },
  "New subtask": async (page, t) => {
    await tasks(page, t);
    await page.locator("aside").getByRole("button", { name: "Buy groceries" }).first().click();
    await page.locator("aside").getByRole("button", { name: t.tasks.addSubtask }).click();
    return lineOf(page, t.tasks.newSubtask);
  },
  "the line of the widget": async (page, t) => {
    await page.goto("/?window=widget");
    // events and tasks come apart, and the line stands under them
    await expect(page.getByRole("button", { name: /Team standup/ }).first()).toBeVisible();
    await expect(page.getByRole("checkbox").first()).toBeVisible();
    const input = page.getByRole("textbox", { name: t.quick.label });
    return { input, frame: input };
  },
};

/** the frame as it is drawn: its thickness, and how far it goes out of what cuts it */
const drawn = (frame: Locator) =>
  frame.evaluate((el) => {
    const { outlineStyle, outlineWidth, outlineOffset } = getComputedStyle(el);
    const out = parseFloat(outlineWidth) + parseFloat(outlineOffset);
    const box = el.getBoundingClientRect();
    const edges = [box.left - out, box.top - out, -box.right - out, -box.bottom - out];
    let cut = Math.max(0, -edges[0], -edges[1], -innerWidth - edges[2], -innerHeight - edges[3]);
    for (let at = el.parentElement; at; at = at.parentElement) {
      const style = getComputedStyle(at);
      if (style.overflowX === "visible" && style.overflowY === "visible") continue;
      const own = at.getBoundingClientRect();
      const left = own.left + at.clientLeft;
      const top = own.top + at.clientTop;
      cut = Math.max(cut, left - edges[0], top - edges[1], -(left + at.clientWidth) - edges[2], -(top + at.clientHeight) - edges[3]);
    }
    return { style: outlineStyle, width: outlineWidth, cut };
  });

/** where everything of the page stands once it is still */
const places = (page: Page) =>
  page.evaluate(async () => {
    const moving = document.getAnimations().filter((a) => Number.isFinite(a.effect?.getComputedTiming().endTime));
    await Promise.allSettled(moving.map((a) => a.finished));
    return [...document.querySelectorAll("body *")].map((el) => {
      const { x, y, width, height } = el.getBoundingClientRect();
      return [el.tagName, x, y, width, height].join(" ");
    });
  });

for (const [name, open] of Object.entries(LINES)) {
  test.describe(name, () => {
    for (const { named, storage } of LOOKS)
      test.describe(named, () => {
        test.use({ storage });

        test(`${name}, ${named}: a click shows a whole frame and moves nothing`, async ({ page, t }) => {
          const { input, frame } = await open(page, t);
          // a button under the mouse may be lifted, so the mouse is on the line already
          await input.hover();
          // "New subtask" is there only with the focus: nothing to compare with
          const before = name === "New subtask" ? null : await places(page);
          await input.click();
          await expect(input).toBeFocused();
          expect(await drawn(frame)).toEqual({ style: "solid", width: "2px", cut: 0 });
          expect(await contrast(frame, "outlineColor")).toBeGreaterThanOrEqual(3);
          if (before) expect(await places(page)).toEqual(before);
        });
      });

    test.describe("a contrast theme", () => {
      test.use({ contextOptions: { forcedColors: "active" } });

      test(`${name}: one frame in a contrast theme`, async ({ page, t }) => {
        const { input, frame } = await open(page, t);
        await input.click();
        expect(await drawn(frame)).toEqual({ style: "solid", width: "2px", cut: 0 });
        const framed = await page.evaluate(
          () => [...document.querySelectorAll("label, input")].filter((el) => el.contains(document.activeElement) && getComputedStyle(el).outlineStyle !== "none").length,
        );
        expect(framed).toBe(1);
      });
    });
  });
}

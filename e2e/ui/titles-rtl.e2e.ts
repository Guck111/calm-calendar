// In a right-to-left interface a Latin title reads from its own beginning: it is cut at its end.
import { test, expect, openApp, openMonth, eventBlock, dialog, undoLine, look } from "./fixtures";
import type { Locator } from "@playwright/test";

const LATIN = "Quarterly planning with the whole team and the guests from Lisbon and Warsaw ".repeat(3);
const ARABIC = "اجتماع التخطيط الفصلي مع الفريق كله والضيوف من لشبونة ووارسو ".repeat(3);

/** writes the text into the box of a title and tells where its first letter and its line stand */
const place = async (box: Locator, text: string) => {
  await expect(box.first()).toBeVisible();
  return box.first().evaluate((el, written) => {
    const holder = [...el.querySelectorAll("s")].pop() ?? el;
    holder.textContent = written;
    const left = el.getBoundingClientRect().left + el.clientLeft;
    const right = left + el.clientWidth;
    const style = getComputedStyle(el);
    const [from, to] = [left + parseFloat(style.paddingLeft) - 1, right - parseFloat(style.paddingRight) + 1];
    const range = document.createRange();
    range.setStart(holder.firstChild!, 0);
    range.setEnd(holder.firstChild!, 1);
    const letter = range.getBoundingClientRect();
    range.selectNodeContents(holder);
    const line = range.getBoundingClientRect();
    return {
      starts: letter.left >= from && letter.right <= to,
      cut: el.scrollWidth > el.clientWidth,
      atEdge: Math.abs(line.right - (to - 1)) <= 1.5,
    };
  }, text);
};

const expectReadsFromStart = async (box: Locator, name: string) => {
  const long = { starts: true, cut: true };
  expect(await place(box, LATIN), `${name}, Latin`).toMatchObject(long);
  expect(await place(box, ARABIC), `${name}, Arabic`).toMatchObject(long);
  expect(await place(box, "Hike"), `${name}, a short one`).toMatchObject({ starts: true, cut: false, atEdge: true });
};

/** a title of two lines starts at the edge its neighbours start at */
const expectWrapsFromStart = async (box: Locator, name: string) => {
  for (const text of [LATIN, ARABIC]) {
    expect(await place(box, text), name).toMatchObject({ starts: true });
    expect(await box.first().evaluate((el) => el.clientHeight / parseFloat(getComputedStyle(el).lineHeight)), name).toBe(2);
  }
  expect(await place(box, "Hike"), `${name}, a short one`).toMatchObject({ starts: true, atEdge: true });
};

for (const style of ["calm", "classic"]) {
  test.describe(`long titles in Arabic, ${style}`, () => {
    test.use({ lang: "ar", storage: look(style) });

    test("are cut at their end in Week, Month, Schedule, the search and the side panel", async ({ page, t }) => {
      await openApp(page);
      await expectReadsFromStart(page.locator('main [class*="column"] button [class*="ellipsis"]'), "an event");
      await expectReadsFromStart(page.locator('main [class*="allDayEvent"] span'), "an all-day event");
      await expectReadsFromStart(page.locator("main [data-task-key] [class*='title']"), "a task");
      await expectReadsFromStart(page.locator('aside [class*="calendar"] [class*="name"]'), "a calendar");
      await expectReadsFromStart(page.locator('aside [class*="email"]'), "an account");
      await page.keyboard.press("a");
      await expectReadsFromStart(page.locator('main li [class*="ellipsis"]'), "an event in Schedule");
      await expectReadsFromStart(page.locator('main li [class*="location"]'), "the place of an event");
      await openMonth(page);
      await expectReadsFromStart(page.locator("main [data-drop-day] button[data-event-key] [class*=label]"), "an event in Month");
      await page.keyboard.press("Control+f");
      await page.keyboard.type("Team");
      await expectReadsFromStart(page.getByRole("option").locator('[class*="title"]'), "a search result");
      await page.keyboard.press("Escape");
      await page.getByRole("tab", { name: t.tasks.title }).click();
      await expectWrapsFromStart(page.locator("aside [data-task-title]:not([data-day])"), "a task in the side panel");
    });

    for (const name of ["widget", "agenda"]) {
      test(`are cut at their end in the ${name}`, async ({ page }) => {
        await page.setViewportSize({ width: 340, height: 520 });
        await page.goto(`/?window=${name}`);
        await expectReadsFromStart(page.locator('li button [class*="title"]'), "an event");
        await expectReadsFromStart(page.locator('li:has([role="checkbox"]) button[class*="title"]'), "a task");
        if (name === "widget") await expectReadsFromStart(page.locator('[class*="countdownLine"] b'), "the next event");
      });
    }
  });
}

test.describe("the preview of quick add in Arabic", () => {
  test.use({ lang: "ar" });

  test("cuts a long title, calendar and place at their end, and keeps short ones at the edge", async ({ page }) => {
    await page.setViewportSize({ width: 520, height: 200 });
    await page.goto("/?window=quick");
    await page.getByRole("textbox").fill("Hike 12.11 19:00 @Lisbon");
    const lines = page.locator("[aria-live=polite] button span");
    await expect(lines).toHaveCount(5);
    for (const [i, name] of [[0, "the title"], [2, "the calendar"], [3, "the place"]] as const)
      await expectReadsFromStart(lines.nth(i), name);
  });
});

for (const lang of ["ar", "en", "ja", "uk"] as const) {
  test.describe(`a phrase with a title in it, ${lang}`, () => {
    test.use({ lang });

    /** whether the first letter and the words of the phrase around the title are in sight, with a long title of either direction */
    const expectTitleFromStart = async (phrase: Locator, name: string) => {
      const seen = await phrase.evaluate(
        (el, texts) =>
          texts.map((text) => {
            const title = el.querySelector("bdi")!;
            title.textContent = text;
            const inside = (node: Node, length: number, box: Element) => {
              const range = document.createRange();
              range.setStart(node, 0);
              range.setEnd(node, length);
              const [words, edge] = [range.getBoundingClientRect(), box.getBoundingClientRect()];
              return words.left >= edge.left - 1 && words.right <= edge.right + 1 && words.bottom <= edge.bottom + 4;
            };
            const before = title.previousSibling;
            // the box of the title alone is not enough: uncut, it leaves the line together with the letter
            const letter = [title, el].every((box) => inside(title.firstChild!, 1, box));
            return [!before || inside(before, before.textContent!.length, el), letter];
          }),
        [LATIN, ARABIC],
      );
      expect(seen, name).toEqual([[true, true], [true, true]]);
    };

    test("shows its own words and the title from its beginning: Deleted, Make a subtask, Take out", async ({ page, t }) => {
      await openApp(page);
      await eventBlock(page, "Spanish class").click();
      await dialog(page).getByRole("button", { name: t.editor.delete }).click();
      await expect(undoLine(page)).toContainText(t.editor.undoDeleted("Spanish class"));
      await expectTitleFromStart(undoLine(page).locator('[class*="text"]'), "Deleted");

      await page.getByRole("tab", { name: t.tasks.title }).click();
      const side = page.locator("aside");
      await side.locator("[data-task-title]").filter({ hasText: "Call the bank" }).click();
      const into = side.getByRole("button", { name: t.tasks.moveUnder("Renew passport") });
      await expect(into).toBeVisible();
      await expectTitleFromStart(into.locator('[class*="phrase"]'), "Make a subtask");
      await page.keyboard.press("Escape");
      await expect(into).toBeHidden();
      await side.locator("[data-task-title]").filter({ hasText: "Order the cake" }).click();
      const out = side.getByRole("button", { name: t.tasks.moveOut("Plan the birthday party") });
      await expectTitleFromStart(out.locator('[class*="phrase"]'), "Take out");
    });
  });
}

test("an Arabic title in an English calendar is cut at its end too", async ({ page }) => {
  await openApp(page);
  const title = page.locator('main [class*="column"] button [class*="ellipsis"]');
  expect(await place(title, ARABIC)).toMatchObject({ starts: true, cut: true });
  expect(await place(title, LATIN)).toMatchObject({ starts: true, cut: true });
});

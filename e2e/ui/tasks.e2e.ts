// Google Tasks in the side panel: lists of every account, tick, create, edit, delete, completed tasks.
import type { Locator, Page } from "@playwright/test";
import type { en } from "@/shared/i18n/en";
import { test, expect, openApp, openMonth, dayOfBlock, rangeText, shownDate, look } from "./fixtures";

type Dict = typeof en;

const panel = (page: Page) => page.locator("aside");

/** the side panel shows tasks instead of calendars */
const openTasks = async (page: Page, t: Dict) => {
  await openApp(page);
  await panel(page).getByRole("tab", { name: t.tasks.title }).click();
};

/** a task list with its tasks, by the list's name */
const list = (page: Page, name: string) => panel(page).locator("[data-task-list]").filter({ has: page.getByText(name, { exact: true }) });

const row = (scope: Page | Locator, title: string) => scope.locator("li").filter({ hasText: title }).first();

/** titles of the open tasks of a list, top to bottom */
const openTitles = (page: Page, name: string) => list(page, name).locator("[data-open-tasks] > li [data-task-title]").allInnerTexts();

test("the tasks tab shows the lists of every account and is remembered", async ({ page, t }) => {
  await openTasks(page, t);
  const tasksTab = panel(page).getByRole("tab", { name: t.tasks.title });
  await expect(tasksTab).toHaveAttribute("aria-selected", "true");
  await expect(panel(page).getByRole("group", { name: "me@example.com" })).toContainText("My Tasks");
  await expect(panel(page).getByRole("group", { name: "me@example.com" })).toContainText("Home");
  await expect(panel(page).getByRole("group", { name: "work@example.com" })).toContainText("Office");
  expect(await openTitles(page, "My Tasks")).toEqual([
    "Book flights to Lisbon",
    "Renew passport",
    "Call the bank",
    "Plan the birthday party",
    "Order the cake",
    "Send invitations",
  ]);
  // the mini month and "Create" stay where they were
  await expect(panel(page).getByRole("button", { name: t.sidebar.create })).toBeVisible();
  await expect(panel(page).getByRole("button", { name: t.common.nextMonth })).toBeVisible();

  await page.reload();
  await expect(tasksTab).toHaveAttribute("aria-selected", "true");
  await expect(list(page, "Home")).toBeVisible();

  await panel(page).getByRole("tab", { name: t.tasks.calendarsTab }).click();
  await expect(panel(page).getByText("Personal", { exact: true })).toBeVisible();
  await expect(panel(page).locator("[data-task-list]")).toHaveCount(0);
});

test("a subtask stands indented under its task; a task shows its day, an overdue one in red", async ({ page, t }) => {
  await openTasks(page, t);
  const parent = row(list(page, "My Tasks"), "Plan the birthday party");
  const child = row(list(page, "My Tasks"), "Order the cake");
  await expect(child).toHaveAttribute("data-depth", "1");
  const [a, b] = [await parent.getByRole("checkbox").boundingBox(), await child.getByRole("checkbox").boundingBox()];
  expect(b!.x).toBeGreaterThan(a!.x + 8);

  await expect(row(list(page, "Home"), "Buy groceries").locator("[data-task-due]")).toHaveText("Sat 14 Nov");
  await expect(row(list(page, "My Tasks"), "Book flights to Lisbon").locator("[data-task-due]")).toHaveText(t.common.tomorrow);
  const overdue = row(list(page, "My Tasks"), "Call the bank").locator("[data-task-due]");
  await expect(overdue).toHaveAttribute("data-overdue", "true");
  await expect(row(list(page, "My Tasks"), "Renew passport").locator("[data-task-due]")).toHaveCount(0);
});

const LONG = {
  en: "Compare the three offers for the kitchen and call the craftsman back",
  de: "Geschwindigkeitsbegrenzungsüberschreitung bezahlen und die Versicherungsgesellschaft anrufen",
  ja: "週末までに台所の改装の見積もりを三つ比べて職人に電話をかけ直す",
  ko: "주말까지 부엌 수리 견적 세 개를 비교하고 기술자에게 다시 전화하기",
  ar: "مقارنة عروض IKEA و Leroy Merlin لتجديد المطبخ والاتصال بالحرفي قبل نهاية الأسبوع",
};
for (const lang of ["en", "de", "ja", "ko", "ar"] as const) {
  for (const style of ["calm", "classic"]) {
    test.describe(`a long title, ${lang}, ${style}`, () => {
      test.use({ lang, storage: look(style) });

      test("a long title takes two lines, its day stays on the first", async ({ page, t }) => {
        await openTasks(page, t);
        // a task and a subtask, both with a day
        for (const n of [1, 2]) {
          const title = list(page, "My Tasks").locator("[data-task-title][data-day]").nth(n);
          const day = title.locator("xpath=following-sibling::*[@data-task-due]");
          const boxes = async () => ({ title: (await title.boundingBox())!, day: (await day.boundingBox())! });
          const short = await boxes();
          for (const text of [LONG[lang], `https://example.com/${"withoutabreak".repeat(9)}`]) {
            await title.evaluate((el, words) => (el.textContent = words), text);
            const long = await boxes();
            expect(long.title).toEqual({ ...short.title, height: 40 });
            expect(long.day).toEqual(short.day);
            // where each line of the text stands: the first beside the day, the second under it too
            const lines = await title.evaluate((el) => {
              const range = document.createRange();
              range.selectNodeContents(el);
              const rects = [...range.getClientRects()];
              return [0, 1].map((n) => {
                const top = el.getBoundingClientRect().top + n * 20;
                const on = rects.filter((r) => r.top + r.height / 2 > top && r.top + r.height / 2 < top + 20);
                return { from: Math.min(...on.map((r) => r.left)), to: Math.max(...on.map((r) => r.right)) };
              });
            });
            for (const line of lines) expect(line.to).toBeGreaterThan(line.from);
            const rtl = lang === "ar";
            expect(rtl ? lines[0].from : -lines[0].to).toBeGreaterThanOrEqual(rtl ? long.day.x + long.day.width : -long.day.x);
            expect(rtl ? -lines[1].from : lines[1].to).toBeGreaterThan(rtl ? -(long.day.x + long.day.width) : long.day.x);
          }
        }
      });
    });
  }
}

test("Enter in \"New task\" adds the task first in its list", async ({ page, t }) => {
  await openTasks(page, t);
  const field = list(page, "Home").getByPlaceholder(t.tasks.add);
  await field.fill("Water the plants");
  await field.press("Enter");
  await expect(field).toHaveValue("");
  await expect.poll(() => openTitles(page, "Home")).toEqual(["Water the plants", "Buy groceries", "Fix the kitchen tap"]);
  // the keys of the calendar do not fire while typing a task
  await field.pressSequentially("dm");
  await expect(page.getByRole("tab", { name: t.toolbar.views.week })).toHaveAttribute("aria-selected", "true");
});

test("a ticked task moves to Completed, and un-ticking brings it back", async ({ page, t }) => {
  await openTasks(page, t);
  const mine = list(page, "My Tasks");
  const completed = mine.locator("details");
  await expect(completed.locator("summary")).toHaveText(t.tasks.completed(1));
  await mine.getByRole("checkbox", { name: t.tasks.done("Call the bank") }).click();
  await expect(completed.locator("summary")).toHaveText(t.tasks.completed(2));
  expect(await openTitles(page, "My Tasks")).not.toContain("Call the bank");

  await completed.locator("summary").click();
  await expect(completed.getByText("Call the bank")).toBeVisible();
  await completed.getByRole("checkbox", { name: t.tasks.undone("Call the bank") }).click();
  await expect(completed.locator("summary")).toHaveText(t.tasks.completed(1));
  await expect.poll(() => openTitles(page, "My Tasks")).toContain("Call the bank");
});

test("a click on a task opens it for editing: title, notes and day", async ({ page, t }) => {
  await openTasks(page, t);
  const mine = list(page, "My Tasks");
  await mine.getByRole("button", { name: "Renew passport", exact: true }).click();
  const title = mine.getByRole("textbox", { name: t.tasks.name });
  await expect(title).toBeFocused();
  await expect(title).toHaveValue("Renew passport");
  await expect(mine.getByRole("textbox", { name: t.tasks.notes })).toHaveValue("Photos are in the top drawer");
  await title.fill("Renew the passport");
  // the date's calendar stands over the panel and keeps the task open while a day is chosen in it
  await mine.getByRole("button", { name: t.common.chooseDate }).click();
  const calendar = page.getByRole("application", { name: t.common.chooseDate });
  await calendar.locator('[data-day="2026-11-10"]').click();
  await expect(calendar).toHaveCount(0);
  await expect(mine.getByLabel(t.tasks.due, { exact: true })).toHaveValue(await shownDate(page, "2026-11-10"));
  await mine.getByLabel(t.tasks.due, { exact: true }).fill("2026-11-11");
  await title.press("Enter");
  const changed = row(mine, "Renew the passport");
  await expect(changed.locator("[data-task-due]")).toHaveText(t.common.today);
  await expect(mine.getByRole("textbox", { name: t.tasks.name })).toHaveCount(0);

  // Esc leaves the task as it was; "No date" takes the day away
  await mine.getByRole("button", { name: "Renew the passport", exact: true }).click();
  await mine.getByRole("textbox", { name: t.tasks.name }).fill("Something else");
  await page.keyboard.press("Escape");
  await expect(row(mine, "Renew the passport")).toBeVisible();
  await mine.getByRole("button", { name: "Renew the passport", exact: true }).click();
  await mine.getByRole("button", { name: t.tasks.noDue }).click();
  await mine.getByRole("button", { name: t.common.save }).click();
  await expect(row(mine, "Renew the passport").locator("[data-task-due]")).toHaveCount(0);
});

for (const lang of ["en", "ar"] as const) {
  for (const style of ["calm", "classic"]) {
    test.describe(`the fields of an open task, ${lang}, ${style}`, () => {
      test.use({ lang, storage: look(style) });

      test("grow and shrink with their text", async ({ page, t }) => {
        await openTasks(page, t);
        const mine = list(page, "My Tasks");
        await mine.getByRole("button", { name: "Renew passport", exact: true }).click();
        for (const name of [t.tasks.name, t.tasks.notes]) {
          const field = mine.getByRole("textbox", { name });
          const height = () => field.evaluate((el) => el.clientHeight);
          const whole = () => field.evaluate((el) => el.scrollHeight <= el.clientHeight);
          const short = await height();
          await field.fill(`${LONG[lang]} ${LONG[lang]}`);
          expect(await height()).toBeGreaterThan(short + 15);
          expect(await whole()).toBe(true);
          await field.fill("a");
          expect(await height()).toBe(short);
        }
      });

      test("leave Save in reach however long the texts are, in the smallest window", async ({ page, t }) => {
        await page.setViewportSize({ width: 760, height: 540 });
        await openApp(page);
        await page.getByRole("button", { name: t.toolbar.sidebar }).click();
        await page.locator("aside").getByRole("tab", { name: t.tasks.title }).click();
        const mine = list(page, "My Tasks");
        await mine.getByRole("button", { name: "Renew passport", exact: true }).click();
        const [title, notes] = [t.tasks.name, t.tasks.notes].map((name) => mine.getByRole("textbox", { name }));
        for (const field of [notes, title]) await field.fill(LONG[lang].repeat(40));
        const save = mine.getByRole("button", { name: t.common.save });
        // one screen holds the field that is typed in and the button
        await save.evaluate((el) => el.scrollIntoView({ block: "end" }));
        await expect(save).toBeInViewport();
        await expect(title).toBeInViewport();
        await title.focus();
        await page.keyboard.press("Tab");
        await expect(notes).toBeFocused();
      });
    });
  }
}

test("line breaks pasted into the title become spaces, and Ctrl+Z takes the paste back", async ({ page, t }) => {
  await openTasks(page, t);
  const mine = list(page, "My Tasks");
  await mine.getByRole("button", { name: "Renew passport", exact: true }).click();
  const title = mine.getByRole("textbox", { name: t.tasks.name });
  const paste = (text: string) =>
    title.evaluate((el, words) => {
      const clipboardData = new DataTransfer();
      clipboardData.setData("text/plain", words);
      return el.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
    }, text);
  // text of one line is left to the browser
  expect(await paste(" today")).toBe(true);
  expect(await paste(" and\r\nthe\nvisa")).toBe(false);
  await expect(title).toHaveValue("Renew passport and the visa");
  await page.keyboard.press("Control+z");
  await expect(title).toHaveValue("Renew passport");
  await paste("\nand visa");
  await title.press("Enter");
  await expect(row(mine, "Renew passport and visa")).toBeVisible();
});

test("the typed text of an open task is back after the sign-in expired, in fields as tall as it; Ctrl+Z works in them", async ({ page, t }) => {
  const expired = (on: boolean) => page.evaluate((v) => localStorage.setItem("calm.mockExpired", JSON.stringify(v)), on);
  await openTasks(page, t);
  await page.locator("aside").getByRole("button", { name: "Renew passport", exact: true }).click();
  const title = page.locator("aside").getByRole("textbox", { name: t.tasks.name });
  const notes = page.locator("aside").getByRole("textbox", { name: t.tasks.notes });
  await title.fill(`${LONG.en}, ${LONG.en}`);
  await notes.fill(`${LONG.en}. `.repeat(3).trim());
  const height = async () => [(await title.boundingBox())!.height, (await notes.boundingBox())!.height];
  const before = await height();
  expect(before[0]).toBeGreaterThan(60);
  await expired(true);
  // not a click of the mouse: that would leave the task and save it
  await page.getByRole("button", { name: t.toolbar.refresh }).evaluate((el: HTMLButtonElement) => el.click());
  await expect(title).toHaveCount(0);
  await expired(false);
  await page.getByRole("button", { name: t.auth.signIn }).first().click();
  await expect(title).toHaveValue(`${LONG.en}, ${LONG.en}`);
  expect(await height()).toEqual(before);
  await title.press("End");
  await page.keyboard.type("!");
  await page.keyboard.press("Control+z");
  await expect(title).toHaveValue(`${LONG.en}, ${LONG.en}`);
  // Enter saves, and the focus goes to the line of the task
  await title.press("Enter");
  await expect(title).toHaveCount(0);
  await expect(page.locator("aside [data-task-title]:focus")).toHaveText(`${LONG.en}, ${LONG.en}`);
});

test.describe("the text is back also when the save itself finds the sign-in expired", () => {
  const expired = (page: Page, on: boolean) => page.evaluate((v) => localStorage.setItem("calm.mockExpired", JSON.stringify(v)), on);
  const signInAgain = async (page: Page, t: Dict) => {
    await expect(list(page, "My Tasks")).toHaveCount(0);
    await expired(page, false);
    await page.getByRole("button", { name: t.auth.signIn }).first().click();
  };

  test("of a task, and what is typed in the line of a new one stays", async ({ page, t }) => {
    await openTasks(page, t);
    const mine = list(page, "My Tasks");
    const [notes, line] = [t.tasks.notes, t.tasks.add].map((name) => mine.getByRole("textbox", { name }));
    await line.fill("Water the pl");
    await mine.getByRole("button", { name: "Renew passport", exact: true }).click();
    await notes.fill("Ask Anna");
    await expired(page, true);
    // leaving the task saves it
    await line.focus();
    await signInAgain(page, t);
    await expect(notes).toHaveValue("Ask Anna");
    await expect(line).toHaveValue("Water the pl");
  });

  test("of a new task", async ({ page, t }) => {
    await openTasks(page, t);
    const line = list(page, "My Tasks").getByRole("textbox", { name: t.tasks.add });
    // typed before: the lists leave the panel with the first refusal, and there is no line to type in
    await line.fill("Water the plants");
    await expired(page, true);
    await line.press("Enter");
    await signInAgain(page, t);
    await expect(line).toHaveValue("Water the plants");
  });
});

test("a paste longer than Google keeps is cut at the limit, with line breaks too, and the app says so", async ({ page, t }) => {
  await openTasks(page, t);
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  const mine = list(page, "My Tasks");
  await mine.getByRole("button", { name: "Renew passport", exact: true }).click();
  for (const [name, max] of [[t.tasks.name, 1024], [t.tasks.notes, 8192]] as const) {
    const field = mine.getByRole("textbox", { name });
    await page.evaluate((text) => navigator.clipboard.writeText(text), "two words\n".repeat(1000));
    await field.press("Control+a");
    await page.keyboard.press("Control+v");
    expect((await field.inputValue()).length).toBe(max);
    await expect(page.getByText(t.tasks.pasteCut(max))).toBeVisible();
  }
});

test("Enter held down saves a task and leaves it closed, and held on its line leaves it open", async ({ page, t }) => {
  await openTasks(page, t);
  const cdp = await page.context().newCDPSession(page);
  const enter = { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r", unmodifiedText: "\r" };
  const hold = async () => {
    await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", ...enter });
    for (let i = 0; i < 5; i++) await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", autoRepeat: true, ...enter });
    await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", ...enter });
  };
  const title = page.locator("aside").getByRole("textbox", { name: t.tasks.name });
  const line = page.locator("aside").getByRole("button", { name: "Renew passport", exact: true });
  await line.focus();
  await hold();
  await expect(title).toBeFocused();
  await hold();
  await expect(title).toHaveCount(0);
  await expect(line).toBeFocused();
});

test("a long title just added takes its two lines at once, and can be opened when Google has answered", async ({ page, t }) => {
  await openTasks(page, t);
  const slow = (ms: number) => page.evaluate((v) => ((globalThis as unknown as { calmMock: { slow: number } }).calmMock.slow = v), ms);
  await slow(1500);
  const field = list(page, "Home").getByRole("textbox", { name: t.tasks.add });
  await field.fill(LONG.en);
  await field.press("Enter");
  const added = list(page, "Home").getByRole("button", { name: LONG.en });
  await expect(added).toBeDisabled();
  const height = () => added.evaluate((el) => el.clientHeight);
  expect(await height()).toBe(40);
  await expect(added).toBeEnabled();
  expect(await height()).toBe(40);
  await expect(field).toBeFocused();
  await added.click();
  await expect(page.locator("aside").getByRole("textbox", { name: t.tasks.name })).toHaveValue(LONG.en);
});

test("with the date's calendar open, keys stay in it and a click elsewhere in the panel saves the task", async ({ page, t }) => {
  await openTasks(page, t);
  const mine = list(page, "My Tasks");
  await mine.getByRole("button", { name: "Renew passport", exact: true }).click();
  await mine.getByRole("textbox", { name: t.tasks.name }).fill("Renew the passport");
  await mine.getByRole("button", { name: t.common.chooseDate }).click();
  const calendar = page.getByRole("application", { name: t.common.chooseDate });
  await expect(calendar).toBeVisible();
  // M is the Month view's key everywhere else
  await page.keyboard.press("m");
  await expect(page.locator("main header > h2")).not.toHaveText(/^November 2026$/);
  await expect(calendar).toBeVisible();
  await mine.getByRole("button", { name: "Call the bank", exact: true }).click();
  await expect(calendar).toHaveCount(0);
  await expect(row(mine, "Renew the passport")).toBeVisible();
  await expect(mine.getByRole("textbox", { name: t.tasks.name })).toHaveCount(0);
});

test("Delete asks a second time", async ({ page, t }) => {
  await openTasks(page, t);
  const home = list(page, "Home");
  await home.getByRole("button", { name: "Fix the kitchen tap", exact: true }).click();
  await home.getByRole("button", { name: t.tasks.delete, exact: true }).click();
  await expect(home.getByRole("textbox", { name: t.tasks.name })).toHaveValue("Fix the kitchen tap");
  await home.getByRole("button", { name: t.tasks.confirmDelete, exact: true }).click();
  await expect.poll(() => openTitles(page, "Home")).toEqual(["Buy groceries"]);
});

test("completed tasks: delete one, clear them all", async ({ page, t }) => {
  await openTasks(page, t);
  const mine = list(page, "My Tasks");
  await mine.getByRole("checkbox", { name: t.tasks.done("Call the bank") }).click();
  const completed = mine.locator("details");
  await completed.locator("summary").click();
  await completed.getByRole("button", { name: t.tasks.deleteTask("Pay rent") }).click();
  await expect(completed.locator("summary")).toHaveText(t.tasks.completed(1));
  await expect(completed.getByText("Pay rent")).toHaveCount(0);

  await completed.getByRole("button", { name: t.tasks.clearCompleted }).click();
  await expect(completed.getByText("Call the bank")).toBeVisible();
  await completed.getByRole("button", { name: t.tasks.confirmClear }).click();
  await expect(mine.locator("details")).toHaveCount(0);
  // nothing came back after the list was read again
  await page.waitForTimeout(800);
  await expect(mine.locator("details")).toHaveCount(0);
});

test.describe("an account that has not allowed tasks", () => {
  test.use({ storage: { mockFeatures: [] } });

  test("is asked for access, and the tasks come after it", async ({ page, t }) => {
    await openTasks(page, t);
    const mine = panel(page).getByRole("group", { name: "me@example.com" });
    await expect(mine).toContainText(t.access.tasks);
    await expect(panel(page).locator("[data-task-list]")).toHaveCount(0);
    await mine.getByRole("button", { name: t.access.give }).click();
    await expect(list(page, "My Tasks")).toBeVisible();
    await expect(panel(page).getByText(t.access.tasks)).toHaveCount(0);
  });
});

test("without a network a tick goes back and the reason is shown", async ({ page, t }) => {
  await openTasks(page, t);
  const mine = list(page, "My Tasks");
  await expect(row(mine, "Call the bank")).toBeVisible();
  await page.evaluate(() => ((globalThis as unknown as { calmMock: { outage: string } }).calmMock.outage = "network"));
  await mine.getByRole("checkbox", { name: t.tasks.done("Call the bank") }).click();
  await expect(page.getByText(t.tasks.saveFailed(t.errors.network))).toBeVisible();
  await expect.poll(() => openTitles(page, "My Tasks")).toContain("Call the bank");
  await expect(mine.locator("details summary")).toHaveText(t.tasks.completed(1));
});

test("without a network what was typed in a task and in the line of a new one stays, and goes with the next try", async ({ page, t }) => {
  await openTasks(page, t);
  const mine = list(page, "My Tasks");
  const outage = (kind: string) => page.evaluate((v) => ((globalThis as unknown as { calmMock: { outage: string } }).calmMock.outage = v), kind);
  const notes = mine.getByRole("textbox", { name: t.tasks.notes });
  const line = mine.getByRole("textbox", { name: t.tasks.add });
  await outage("network");
  await mine.getByRole("button", { name: "Call the bank", exact: true }).click();
  await notes.fill("Ask Anna");
  await mine.getByRole("button", { name: t.common.save }).click();
  await expect(page.getByText(t.tasks.textKept("Call the bank", t.errors.network))).toBeVisible();
  await expect(notes).toHaveValue("Ask Anna");
  await page.keyboard.press("Escape");
  await line.fill("Water the plants");
  await line.press("Enter");
  await expect(page.getByText(t.tasks.mayBeAdded(t.errors.network))).toBeVisible();
  await expect(line).toHaveValue("Water the plants");
  await expect(line).toBeFocused();
  await outage("");
  await line.press("Enter");
  await expect(line).toHaveValue("");
  await expect.poll(() => openTitles(page, "My Tasks")).toContain("Water the plants");
});

test("Ctrl+K: \"Tasks\" opens the tasks in the panel", async ({ page, t }) => {
  await openApp(page);
  await page.keyboard.press("Control+k");
  await page.getByRole("dialog").getByRole("combobox").fill(t.tasks.title);
  await page.getByRole("option", { name: t.tasks.title, exact: true }).click();
  await expect(panel(page).getByRole("tab", { name: t.tasks.title })).toHaveAttribute("aria-selected", "true");
  await expect(list(page, "My Tasks")).toBeVisible();
});

test.describe("Arabic", () => {
  test.use({ lang: "ar" });

  test("the panel is mirrored: the tick is at the start of the line, on the right", async ({ page, t }) => {
    await openTasks(page, t);
    const first = panel(page).locator("[data-open-tasks] > li").first();
    const tick = await first.getByRole("checkbox").boundingBox();
    const title = await first.locator("[data-task-title]").boundingBox();
    expect(tick!.x).toBeGreaterThan(title!.x + title!.width - 1);
  });
});

// --- tasks with a day in the calendar ---

/** a task in Week, Day, Month or Schedule */
const chip = (page: Page, title: string) => page.locator("main [data-task-key]").filter({ hasText: title });

test("Week: a task stands in the all-day row of its day, a completed one struck through", async ({ page }) => {
  await openApp(page);
  await expect(chip(page, "Buy groceries")).toBeVisible();
  expect(await dayOfBlock(page, chip(page, "Buy groceries"))).toBe("14");
  expect(await dayOfBlock(page, chip(page, "Book flights to Lisbon"))).toBe("12");
  expect(await dayOfBlock(page, chip(page, "Call the bank"))).toBe("9");
  expect(await dayOfBlock(page, chip(page, "Order the cake"))).toBe("15");
  expect(await dayOfBlock(page, chip(page, "Prepare the quarterly report"))).toBe("14");
  expect(await dayOfBlock(page, chip(page, "Pay rent"))).toBe("9");
  await expect(chip(page, "Pay rent")).toHaveAttribute("data-done", "true");
  await expect(chip(page, "Buy groceries")).toHaveAttribute("data-done", "false");
  // tasks without a day stay in the panel only
  await expect(chip(page, "Renew passport")).toHaveCount(0);
});

test("Day: the all-day row shows for a task alone", async ({ page, t }) => {
  await openApp(page);
  await page.keyboard.press("d");
  // Thursday has no all-day event, only the task
  await page.keyboard.press("ArrowRight");
  await expect(chip(page, "Book flights to Lisbon")).toBeVisible();
  await expect(page.locator("main").getByText(t.common.allDayLower, { exact: true })).toBeVisible();
  await expect(chip(page, "Call the bank")).toHaveCount(0);
});

test("Month and Schedule show the tasks of each day", async ({ page, t }) => {
  await openApp(page);
  await openMonth(page);
  const cell = page.locator('main [class*="cell"]').filter({ has: page.getByText("12", { exact: true }) });
  await expect(cell.locator("[data-task-key]")).toHaveText(/Book flights to Lisbon/);
  await page.keyboard.press("a");
  const thursday = page.locator("main section").filter({ hasText: "12 November" });
  await expect(thursday.locator("[data-task-key]")).toContainText("Book flights to Lisbon");
  await expect(thursday.locator("[data-task-key]")).toContainText(t.tasks.label);
  // a task is the first line of its day
  await expect(thursday.locator("li").first()).toContainText("Book flights to Lisbon");
});

test("a tick in the calendar completes the task there and in the panel", async ({ page, t }) => {
  await openTasks(page, t);
  await chip(page, "Buy groceries").getByRole("checkbox", { name: t.tasks.done("Buy groceries") }).click();
  await expect(chip(page, "Buy groceries")).toHaveAttribute("data-done", "true");
  await expect(list(page, "Home").locator("details summary")).toHaveText(t.tasks.completed(1));
  await chip(page, "Buy groceries").getByRole("checkbox", { name: t.tasks.undone("Buy groceries") }).click();
  await expect(chip(page, "Buy groceries")).toHaveAttribute("data-done", "false");
});

test("the switch of a list hides its tasks in the calendar and is remembered", async ({ page, t }) => {
  await openTasks(page, t);
  await expect(chip(page, "Buy groceries")).toBeVisible();
  await list(page, "Home").getByRole("checkbox", { name: t.tasks.showInCalendar("Home") }).uncheck({ force: true });
  await expect(chip(page, "Buy groceries")).toHaveCount(0);
  await expect(chip(page, "Call the bank")).toBeVisible();
  // the task itself stays in the panel
  await expect(row(list(page, "Home"), "Buy groceries")).toBeVisible();
  await page.reload();
  await expect(chip(page, "Call the bank")).toBeVisible();
  await expect(chip(page, "Buy groceries")).toHaveCount(0);
});

test("a click on a task in the calendar opens it in the panel", async ({ page, t }) => {
  await openApp(page);
  await chip(page, "Buy groceries").getByRole("button", { name: "Buy groceries", exact: true }).click();
  await expect(panel(page).getByRole("tab", { name: t.tasks.title })).toHaveAttribute("aria-selected", "true");
  await expect(list(page, "Home").getByRole("textbox", { name: t.tasks.name })).toHaveValue("Buy groceries");
});

test.describe("no account allowed tasks", () => {
  test.use({ storage: { mockFeatures: [] } });

  test("the calendar has no tasks", async ({ page }) => {
    await openApp(page);
    await expect(page.locator("main [data-task-key]")).toHaveCount(0);
  });
});

// --- dragging a task ---

const center = async (target: Locator) => {
  const box = (await target.boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};

/** press on a task, move to a point in a few steps (as a hand does), and stay there with the button down */
const dragTo = async (page: Page, from: Locator, to: { x: number; y: number }) => {
  await from.scrollIntoViewIfNeeded();
  const start = await center(from);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 6, start.y + 6, { steps: 2 });
  await page.mouse.move(to.x, to.y, { steps: 8 });
};

const dayCell = (page: Page, day: string) => page.locator(`main [data-drop-day="${day}"]`);

/** the cell's fill is the accent tint that marks the drop target */
const lit = (cell: Locator) =>
  cell.evaluate((el) => {
    const probe = document.createElement("div");
    probe.style.background = "var(--accent-soft)";
    el.append(probe);
    const tint = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return getComputedStyle(el).backgroundColor === tint;
  });

test("a task from the panel dropped on a day of the all-day row gets that day", async ({ page, t }) => {
  await openTasks(page, t);
  const mine = list(page, "My Tasks");
  await dragTo(page, mine.getByRole("button", { name: "Renew passport", exact: true }), await center(dayCell(page, "2026-11-13")));
  // the task follows the pointer and the day under it is marked
  await expect(page.locator("[data-task-drag]")).toHaveText("Renew passport");
  await expect(dayCell(page, "2026-11-13")).toHaveAttribute("data-drop-over", "true");
  await page.mouse.up();
  await expect(page.locator("[data-task-drag]")).toHaveCount(0);
  await expect(row(mine, "Renew passport").locator("[data-task-due]")).toHaveText("Fri 13 Nov");
  expect(await dayOfBlock(page, chip(page, "Renew passport"))).toBe("13");
  // the drag was not a click: the task is not open for editing
  await expect(mine.getByRole("textbox", { name: t.tasks.name })).toHaveCount(0);
});

test("the all-day row is there to drop on even when the week has nothing in it", async ({ page, t }) => {
  await openTasks(page, t);
  await page.keyboard.press("ArrowRight");
  await expect(page.locator("main header h2")).toHaveText("16 – 22 November 2026");
  await expect(dayCell(page, "2026-11-18")).toHaveCount(0);
  const mine = list(page, "My Tasks");
  const title = mine.getByRole("button", { name: "Send invitations", exact: true });
  const start = await center(title);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 8, start.y + 8, { steps: 2 });
  await expect(dayCell(page, "2026-11-18")).toBeVisible();
  await page.mouse.move((await center(dayCell(page, "2026-11-18"))).x, (await center(dayCell(page, "2026-11-18"))).y, { steps: 8 });
  await page.mouse.up();
  await expect(chip(page, "Send invitations")).toBeVisible();
  expect(await dayOfBlock(page, chip(page, "Send invitations"))).toBe("18");
});

test("Month: a task moves from its day to another", async ({ page, t }) => {
  await openApp(page);
  await openMonth(page);
  // the day under the pointer is lit, also a day of the next month and also while the mouse hovers it
  await dragTo(page, chip(page, "Call the bank").getByRole("button", { name: "Call the bank", exact: true }), await center(dayCell(page, "2026-12-05")));
  await expect.poll(() => lit(dayCell(page, "2026-12-05"))).toBe(true);
  const target = await center(dayCell(page, "2026-11-18"));
  await page.mouse.move(target.x, target.y, { steps: 4 });
  await expect.poll(() => lit(dayCell(page, "2026-11-18"))).toBe(true);
  await page.mouse.up();
  await expect(dayCell(page, "2026-11-18").locator("[data-task-key]")).toHaveText(/Call the bank/);
  await expect(dayCell(page, "2026-11-09").locator("[data-task-key]").filter({ hasText: "Call the bank" })).toHaveCount(0);
  await expect(panel(page).getByRole("tab", { name: t.tasks.title })).toHaveAttribute("aria-selected", "false");
});

test("a task dropped into the time grid becomes an hour-long event, and the task gets that day", async ({ page, t }) => {
  await openTasks(page, t);
  const home = list(page, "Home");
  const column = (await page.locator('main [data-drop-time="2026-11-11"]').boundingBox())!;
  // a little below the 14:00 line of Wednesday
  const at = { x: column.x + column.width / 2, y: column.y + (column.height * 14) / 24 + 4 };
  await dragTo(page, home.getByRole("button", { name: "Fix the kitchen tap", exact: true }), at);
  const ghost = page.locator("main [data-task-ghost]");
  await expect(ghost).toBeVisible();
  await expect(ghost).toContainText(await rangeText(page, 11, [14, 0], [15, 0]));
  await page.mouse.up();
  // the task of the same name stands in the all-day row: the event is the block in the day column
  const block = page.locator("main button[data-event-key]").filter({ hasText: "Fix the kitchen tap" });
  await expect(block).toBeVisible();
  await expect(block).toHaveAttribute("title", new RegExp(await rangeText(page, 11, [14, 0], [15, 0])));
  expect(await dayOfBlock(page, block)).toBe("11");
  // the task stays, on the day of the event
  await expect(row(home, "Fix the kitchen tap").locator("[data-task-due]")).toHaveText(t.common.today);
  await expect(chip(page, "Fix the kitchen tap")).toBeVisible();
});

test("Esc while dragging leaves everything as it was", async ({ page, t }) => {
  await openTasks(page, t);
  const mine = list(page, "My Tasks");
  await dragTo(page, mine.getByRole("button", { name: "Renew passport", exact: true }), await center(dayCell(page, "2026-11-13")));
  await expect(page.locator("[data-task-drag]")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator("[data-task-drag]")).toHaveCount(0);
  await page.mouse.up();
  await expect(row(mine, "Renew passport").locator("[data-task-due]")).toHaveCount(0);
  await expect(chip(page, "Renew passport")).toHaveCount(0);
  await expect(mine.getByRole("textbox", { name: t.tasks.name })).toHaveCount(0);
});

test("a completed task stays where it is", async ({ page }) => {
  await openApp(page);
  const done = chip(page, "Pay rent");
  await dragTo(page, done.locator("span, button").last(), await center(dayCell(page, "2026-11-13")));
  await expect(page.locator("[data-task-drag]")).toHaveCount(0);
  await page.mouse.up();
  expect(await dayOfBlock(page, chip(page, "Pay rent"))).toBe("9");
});

test("a collapsed list shows its open tasks as a number, after a restart too; the calendar keeps them", async ({ page, t }) => {
  await openTasks(page, t);
  const mine = list(page, "My Tasks");
  const arrow = mine.getByRole("button", { name: /^My Tasks/ });
  await arrow.focus();
  await page.keyboard.press("Enter");
  await expect(arrow).toHaveAttribute("aria-expanded", "false");
  await expect(mine.getByText("6", { exact: true })).toBeVisible();
  await expect(row(mine, "Call the bank")).toBeHidden();
  await expect(mine.getByRole("textbox", { name: t.tasks.add })).toBeHidden();
  await expect(chip(page, "Call the bank")).toBeVisible();

  await page.reload();
  await expect(arrow).toHaveAttribute("aria-expanded", "false");
  await expect(row(mine, "Call the bank")).toBeHidden();
  // a click on its task in the calendar brings the list back
  await chip(page, "Call the bank").getByRole("button", { name: "Call the bank" }).click();
  await expect(arrow).toHaveAttribute("aria-expanded", "true");
  await expect(mine.getByRole("textbox", { name: t.tasks.name })).toBeFocused();
});

test("collapsing saves an open task and adds a typed subtask, as a click elsewhere does; the focus stays on the arrow", async ({ page, t }) => {
  await openTasks(page, t);
  const mine = list(page, "My Tasks");
  const arrow = mine.getByRole("button", { name: /^My Tasks/ });
  await row(mine, "Call the bank").getByRole("button", { name: "Call the bank" }).click();
  await mine.getByRole("textbox", { name: t.tasks.notes }).fill("Ask about the card");
  await arrow.click();
  await expect(arrow).toBeFocused();
  await arrow.click();
  await expect(mine.getByRole("textbox", { name: t.tasks.notes })).toHaveCount(0);
  await row(mine, "Call the bank").getByRole("button", { name: "Call the bank" }).click();
  await expect(mine.getByRole("textbox", { name: t.tasks.notes })).toHaveValue("Ask about the card");

  await mine.getByRole("button", { name: t.tasks.addSubtask }).click();
  await mine.getByRole("textbox", { name: t.tasks.newSubtask }).fill("Find the number");
  await arrow.click();
  await expect(arrow).toBeFocused();
  await arrow.click();
  await expect(mine.getByRole("textbox", { name: t.tasks.newSubtask })).toHaveCount(0);
  await expect(row(mine, "Find the number")).toBeVisible();
});

test("an open task with a wrong date stays open in a collapsed list, with its text", async ({ page, t }) => {
  await openTasks(page, t);
  const mine = list(page, "My Tasks");
  const arrow = mine.getByRole("button", { name: /^My Tasks/ });
  await row(mine, "Call the bank").getByRole("button", { name: "Call the bank" }).click();
  await mine.getByRole("textbox", { name: t.tasks.notes }).fill("Ask about the card");
  await mine.getByRole("textbox", { name: t.tasks.due }).fill("31.02.2026");
  await arrow.click();
  await expect(mine.getByRole("textbox", { name: t.tasks.notes })).toBeHidden();
  await arrow.click();
  await expect(mine.getByRole("textbox", { name: t.tasks.due })).toHaveValue("31.02.2026");
  await expect(mine.getByRole("textbox", { name: t.tasks.notes })).toHaveValue("Ask about the card");
});

// Japanese, Chinese and other languages are typed through an input method: a word is composed under the cursor, and Enter,
// Esc, arrows and Tab choose, confirm or drop it. Those keys are the input method's, not the app's (src/shared/lib/ime.ts).
// The browser's own composition is made here by its debug protocol; a real input method of Windows is a check by hand.
import type { CDPSession, Locator, Page } from "@playwright/test";
import type { en } from "@/shared/i18n/en";
import { test, expect, openApp, openSettings, showMore } from "./fixtures";

type Open = (page: Page, t: typeof en) => Promise<Locator>;

const newEvent: (field: (form: Locator, t: typeof en) => Locator) => Open = (field) => async (page, t) => {
  await openApp(page);
  await page.locator("aside").getByRole("button", { name: t.sidebar.create }).click();
  const form = page.getByRole("dialog");
  await showMore(form, t);
  return field(form, t);
};
const tasks: (field: (panel: Locator, t: typeof en) => Promise<Locator> | Locator) => Open = (field) => async (page, t) => {
  await openApp(page);
  const panel = page.locator("aside");
  await panel.getByRole("tab", { name: t.tasks.title }).click();
  return field(panel, t);
};
const openTask = async (panel: Locator) => {
  await panel.getByRole("button", { name: "Renew passport", exact: true }).click();
  return panel;
};

const FIELDS: Record<string, Open> = {
  "quick add": async (page, t) => (await openApp(page), page.locator("aside").getByRole("textbox", { name: t.quick.label })),
  "quick add in its own window": async (page, t) => (await page.goto("/?window=quick"), page.getByRole("textbox", { name: t.quick.label })),
  "quick add in the widget": async (page, t) => (await page.goto("/?window=widget"), page.getByRole("textbox", { name: t.quick.label })),
  search: async (page, t) => (await openApp(page), page.getByRole("combobox", { name: t.search.label })),
  "command menu": async (page, t) => {
    await openApp(page);
    await page.keyboard.press("Control+k");
    return page.getByRole("combobox", { name: t.commands.title });
  },
  "new task": tasks((panel, t) => panel.getByRole("textbox", { name: t.tasks.add }).first()),
  "new subtask": tasks(async (panel, t) => {
    await (await openTask(panel)).getByRole("button", { name: t.tasks.addSubtask }).click();
    return panel.getByRole("textbox", { name: t.tasks.newSubtask });
  }),
  "title of a task": tasks(async (panel, t) => (await openTask(panel)).getByRole("textbox", { name: t.tasks.name })),
  "notes of a task": tasks(async (panel, t) => (await openTask(panel)).getByRole("textbox", { name: t.tasks.notes })),
  "title of an event": newEvent((form, t) => form.getByPlaceholder(t.editor.titlePlaceholder)),
  "place of an event": newEvent((form, t) => form.getByLabel(t.common.location)),
  "description of an event": newEvent((form, t) => form.getByLabel(t.common.description)),
  guests: newEvent((form, t) => form.getByRole("textbox", { name: t.editor.addGuest })),
  "link of an attachment": newEvent((form, t) => form.getByRole("textbox", { name: t.editor.addAttachment })),
  "date of an event": newEvent((form, t) => form.getByLabel(t.editor.startDate, { exact: true })),
  "time of an event": newEvent((form, t) => form.getByLabel(t.editor.startTime, { exact: true })),
  "link of a subscription": async (page, t) => (await openApp(page), (await openSettings(page, t, "groupCalendar")).getByRole("textbox", { name: t.settings.feedUrl })),
  "link of a subscription in the window of settings": async (page, t) => {
    await page.goto("/?window=settings");
    await page.getByRole("tab", { name: t.settings.groupCalendar }).click();
    return page.getByRole("textbox", { name: t.settings.feedUrl });
  },
  "message to support": async (page, t) => {
    await openApp(page);
    const settings = await openSettings(page, t, "groupHelp");
    return settings.getByRole("textbox", { name: t.settings.feedbackMessage });
  },
};

const KEYS = ["Enter", "Escape", "ArrowDown", "ArrowUp", "Tab"];
const CODES: Record<string, number> = { Enter: 13, Escape: 27, ArrowDown: 40, ArrowUp: 38, Tab: 9 };

/** a key the input method takes: Windows gives it as VK_PROCESSKEY, 229, and the browser marks it as part of a composition */
const imeKey = async (cdp: CDPSession, key: string) => {
  await cdp.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key, code: key, windowsVirtualKeyCode: 229 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key, code: key, windowsVirtualKeyCode: CODES[key] });
};
const compose = (cdp: CDPSession, text: string) =>
  cdp.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });

/** all the app shows, the field with its text and the focus */
const state = (field: Locator) =>
  field.evaluate(
    (el) => [document.activeElement === el, (el as HTMLInputElement).value, document.body.innerText.replace(/\d+/g, ""), document.querySelectorAll('[role="dialog"], [role="option"][aria-selected="true"]').length].join("\\n"),
    undefined,
    { timeout: 1000 },
  );

for (const [name, open] of Object.entries(FIELDS)) {
  test(`${name}: the keys of an input method do nothing in the app`, async ({ page, t }) => {
    test.setTimeout(60_000);
    const cdp = await page.context().newCDPSession(page);
    const acted: string[] = [];
    let field = await open(page, t);
    const start = async () => {
      await field.focus();
      await compose(cdp, "かいぎ");
      // the search answers after a pause in typing
      await page.waitForTimeout(1200);
    };
    await start();
    for (const key of KEYS) {
      const before = await state(field);
      await imeKey(cdp, key);
      await page.waitForTimeout(60);
      const after = await state(field).catch(() => "gone");
      if (after === before) continue;
      acted.push(key);
      field = await open(page, t);
      await start();
    }
    expect(acted).toEqual([]);
  });
}

const word = async (cdp: CDPSession, text: string) => {
  await compose(cdp, "かい");
  await imeKey(cdp, "Enter");
  await cdp.send("Input.insertText", { text });
};

test("Enter right after a word is confirmed adds the task whole, and once", async ({ page, t }) => {
  const cdp = await page.context().newCDPSession(page);
  const field = await FIELDS["new task"](page, t);
  await field.focus();
  await word(cdp, "会議");
  await word(cdp, "の準備");
  await expect(field).toHaveValue("会議の準備");
  await page.keyboard.press("Enter");
  await expect(field).toHaveValue("");
  await expect(page.locator("aside [data-task-title]").filter({ hasText: "会議" })).toHaveText(["会議の準備"]);
});

test("leaving a field in the middle of a word keeps all that is on screen", async ({ page, t }) => {
  const cdp = await page.context().newCDPSession(page);
  const field = await FIELDS["new subtask"](page, t);
  await field.focus();
  await word(cdp, "会議");
  await compose(cdp, "の");
  await expect(field).toHaveValue("会議の");
  await page.locator("aside").getByRole("button", { name: "Call the bank", exact: true }).click();
  await expect(page.locator("aside [data-task-title]").filter({ hasText: "会議" })).toHaveText(["会議の"]);
  const title = page.locator("aside").getByRole("textbox", { name: t.tasks.name });
  await title.focus();
  await page.keyboard.press("End");
  await compose(cdp, "へ");
  await page.locator("aside").getByRole("button", { name: "Plan the birthday party", exact: true }).click();
  await expect(page.locator("aside").getByRole("button", { name: "Call the bankへ", exact: true })).toBeVisible();
});

test("a form is not sent by the Enter that confirms a word, and is by the next one", async ({ page, t }) => {
  const cdp = await page.context().newCDPSession(page);
  const field = await FIELDS["title of an event"](page, t);
  await field.focus();
  await word(cdp, "会議");
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(field).toHaveValue("会議");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.locator("main").getByText("会議").first()).toBeVisible();
});

// a Korean word ends with the key that comes after it: its space and its new line belong to the text
for (const [name, key, code, text] of [["space", " ", "Space", " "], ["Enter", "Enter", "Enter", "\r"]] as const) {
  test(`${name} that ends a word stays in the text, held down too`, async ({ page, t }) => {
    const cdp = await page.context().newCDPSession(page);
    const field = await FIELDS["description of an event"](page, t);
    await field.focus();
    const typed = text === "\r" ? "\n" : text;
    for (const repeats of [0, 3]) {
      await field.fill("");
      await compose(cdp, "회의");
      await cdp.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key, code, windowsVirtualKeyCode: 229 });
      await cdp.send("Input.insertText", { text: "회의" });
      await cdp.send("Input.dispatchKeyEvent", { type: "char", key, code, text });
      for (let i = 0; i < repeats; i++) await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key, code, text, autoRepeat: true, windowsVirtualKeyCode: text.charCodeAt(0) });
      await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: text.charCodeAt(0) });
      await expect(field).toHaveValue(`회의${typed.repeat(repeats + 1)}`);
    }
  });
}

test("a letter of a word in one field does not take the space of another", async ({ page, t }) => {
  const cdp = await page.context().newCDPSession(page);
  const field = await FIELDS["description of an event"](page, t);
  await page.getByPlaceholder(t.editor.titlePlaceholder).focus();
  await cdp.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Process", code: "KeyG", windowsVirtualKeyCode: 229 });
  await compose(cdp, "회");
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "g", code: "KeyG", windowsVirtualKeyCode: 71 });
  await field.click();
  for (const text of ["a", " ", "b"]) await cdp.send("Input.dispatchKeyEvent", { type: "char", text, key: text });
  await expect(field).toHaveValue("a b");
});

test("a space sent as a character, without a key, stays in the text", async ({ page, t }) => {
  const cdp = await page.context().newCDPSession(page);
  const field = await FIELDS["description of an event"](page, t);
  await field.focus();
  for (const text of ["a", " ", "b"]) await cdp.send("Input.dispatchKeyEvent", { type: "char", text, key: text });
  await expect(field).toHaveValue("a b");
});

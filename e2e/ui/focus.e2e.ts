// Where the focus goes: back to where it came from when a window closes, to the neighbour when something is gone, never
// to the page. And what a screen reader is told when something changes by itself.
import type { Locator, Page } from "@playwright/test";
import type { en } from "@/shared/i18n/en";
import { test, expect, openApp, command, eventBlock, dialog, dayOfBlock, blockOn, showMore } from "./fixtures";

type Dict = typeof en;

const told = (page: Page, text: string | RegExp) => page.locator('[aria-live="polite"]').filter({ hasText: text });

const editForm = async (page: Page, title = "Design sync"): Promise<Locator> => {
  await openApp(page);
  await eventBlock(page, title).focus();
  await page.keyboard.press("e");
  return dialog(page);
};

test.describe("a window that closes", () => {
  const OPENERS: Record<string, (t: Dict) => string> = {
    Create: (t) => t.sidebar.create,
    "Free time": (t) => t.toolbar.freeSlots,
    Settings: (t) => t.common.settings,
  };
  for (const [name, label] of Object.entries(OPENERS)) {
    test(`${name}: takes the focus, and Esc gives it back to the button`, async ({ page, t }) => {
      await openApp(page);
      const button = page.getByRole("button", { name: label(t), exact: true });
      await button.focus();
      await page.keyboard.press("Enter");
      await expect(dialog(page).locator(":focus")).toHaveCount(1);
      await page.keyboard.press("Escape");
      await expect(dialog(page)).toHaveCount(0);
      await expect(button).toBeFocused();
    });
  }

  test("the command menu gives the focus back to the event, also through the form it opened", async ({ page, t }) => {
    await openApp(page);
    const event = eventBlock(page, "Dentist");
    await event.focus();
    await page.keyboard.press("Control+k");
    await expect(dialog(page).getByRole("combobox")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(event).toBeFocused();
    await command(page, t, t.common.newEvent);
    await expect(dialog(page).getByPlaceholder(t.editor.titlePlaceholder)).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(event).toBeFocused();
  });

  test("the side panel pulled out over the calendar takes the focus and gives it back to its button", async ({ page, t }) => {
    await page.setViewportSize({ width: 760, height: 700 });
    await openApp(page);
    const button = page.getByRole("button", { name: t.toolbar.sidebar });
    await button.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("button", { name: t.sidebar.create })).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(page.locator("aside :focus")).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(button).toBeFocused();
  });

  test("opened and closed with the mouse, a card leaves the arrows to the weeks", async ({ page }) => {
    await openApp(page);
    const heading = page.locator("main header h2");
    const week = await heading.innerText();
    await eventBlock(page, "Dentist").click();
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toBeHidden();
    await page.keyboard.press("ArrowRight");
    await expect(heading).not.toHaveText(week);
    // nor does a list or a view chosen with the mouse take them
    const [tasks, calendars] = [page.locator("aside").getByRole("tab").last(), page.locator("aside").getByRole("tab").first()];
    const [month, weeks] = [page.locator("main").getByRole("tab", { name: "Month" }), page.locator("main").getByRole("tab", { name: "Week" })];
    for (const [first, tab] of [[tasks, calendars], [month, weeks]]) {
      await first.click();
      await tab.click();
      const before = await heading.innerText();
      await page.keyboard.press("ArrowRight");
      await expect(heading).not.toHaveText(before);
      await expect(tab).toHaveAttribute("aria-selected", "true");
      // nor once the command menu has been open over it
      await page.keyboard.press("Control+k");
      await expect(dialog(page)).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(tab).toBeFocused();
      const again = await heading.innerText();
      await page.keyboard.press("ArrowRight");
      await expect(heading).not.toHaveText(again);
      await expect(tab).toHaveAttribute("aria-selected", "true");
    }
  });
});

test("a window opened after Esc in the search leaves the letters to the calendar", async ({ page, t }) => {
  await openApp(page);
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("/");
  const search = page.getByRole("combobox", { name: t.search.label });
  await expect(search).toBeFocused();
  await page.keyboard.press("Escape");
  await page.keyboard.press("?");
  await expect(dialog(page).locator(":focus")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
  // the focus would come back a little after the window is gone
  await page.waitForTimeout(300);
  await page.keyboard.press("t");
  await expect(page.locator("main header h2")).toHaveText("9 – 15 November 2026");
  await expect(search).toHaveValue("");
});

test("an event opened from the search gives the focus back to it", async ({ page, t }) => {
  await openApp(page);
  await page.keyboard.press("/");
  const search = page.getByRole("combobox", { name: t.search.label });
  await search.fill("Dentist");
  await expect(page.getByRole("option").first()).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(dialog(page).locator(":focus")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
  await expect(search).toBeFocused();
});

test.describe("after the mouse", () => {
  test("a task ticked with it leaves the arrows to the weeks and the focus where it was", async ({ page, t }) => {
    await openApp(page);
    await page.locator("aside").getByRole("tab", { name: t.tasks.title }).click();
    await page.locator("aside").getByRole("checkbox", { name: t.tasks.done("Buy groceries") }).click();
    await expect(page.locator("aside").getByRole("checkbox", { name: t.tasks.done("Buy groceries") })).toHaveCount(0);
    await page.keyboard.press("ArrowRight");
    await expect(page.locator("main header h2")).toHaveText("16 – 22 November 2026");
    await expect(page.locator(":focus")).toHaveCount(0);
  });
});

test.describe("a button that its own press turns off", () => {
  test("the head of a day opens the day, and a card opened there gives the focus back", async ({ page }) => {
    await openApp(page);
    await page.locator("main").getByRole("button", { name: "Wednesday, 11 November 2026" }).press("Enter");
    await expect(page.locator("main :focus")).toHaveCount(1);
    await eventBlock(page, "Design sync").focus();
    await page.keyboard.press("Enter");
    await expect(dialog(page).locator(":focus")).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(eventBlock(page, "Design sync")).toBeFocused();
  });

  test("the month of the widget: back to the current one, then back month by month", async ({ page, t }) => {
    await page.goto("/?window=widget");
    await page.getByRole("button", { name: t.common.nextMonth }).press("Enter");
    await page.getByRole("button", { name: "December 2026", exact: true }).press("Enter");
    const back = page.getByRole("button", { name: t.common.prevMonth });
    await expect(back).toBeFocused();
    for (const month of ["October 2026", "September 2026"]) {
      await page.keyboard.press("Enter");
      await expect(page.getByRole("button", { name: month, exact: true })).toBeVisible();
      await expect(back).toBeFocused();
    }
  });
});

test("the field of guests looks as the fields next to it", async ({ page, t }) => {
  const form = await editForm(page);
  const look = (field: Locator) => field.evaluate((el) => [getComputedStyle(el).fontSize, getComputedStyle(el).color]);
  expect(await look(form.getByRole("textbox", { name: t.editor.addGuest }))).toEqual(await look(form.getByLabel(t.common.location)));
});

test.describe("Esc closes the top window only", () => {
  test("the command menu, the calendar of a date and the list of a time over the form", async ({ page, t }) => {
    const form = await editForm(page);
    const title = form.getByPlaceholder(t.editor.titlePlaceholder);
    await title.fill("Typed");
    await page.keyboard.press("Control+k");
    const menu = page.getByRole("dialog", { name: t.commands.title });
    await expect(menu.getByRole("combobox")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await expect(title).toHaveValue("Typed");
    await expect(title).toBeFocused();
    for (const name of [t.editor.startDate, t.editor.startTime]) {
      const field = form.getByRole("textbox", { name });
      await field.focus();
      await page.keyboard.press("Alt+ArrowDown");
      const popup = page.locator("[data-field-popup]");
      await expect(popup.locator(":focus")).toHaveCount(1);
      await page.keyboard.press("Escape");
      await expect(popup).toHaveCount(0);
      await expect(field).toBeFocused();
    }
    await expect(title).toHaveValue("Typed");
  });

  for (const name of ["Free time", "the list of shortcuts"]) {
    test(`${name} over a new event: Tab stays in it, what was typed stays under it`, async ({ page, t }) => {
      const [label, told] = name === "Free time" ? [t.toolbar.freeSlots, t.free.title] : [t.shortcuts.title, t.shortcuts.title];
      await openApp(page);
      await page.getByRole("button", { name: t.sidebar.create }).press("Enter");
      const title = page.getByPlaceholder(t.editor.titlePlaceholder);
      await title.fill("Typed");
      await command(page, t, label);
      const over = page.getByRole("dialog", { name: told });
      for (const key of ["Tab", "Tab", "Shift+Tab", "Shift+Tab", "Shift+Tab"]) {
        await page.keyboard.press(key);
        await expect(over.locator(":focus")).toHaveCount(1);
      }
      await page.keyboard.press("Escape");
      await expect(over).toHaveCount(0);
      await expect(title).toHaveValue("Typed");
      await expect(title).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(title).toHaveCount(0);
      await expect(page.getByRole("button", { name: t.sidebar.create })).toBeFocused();
    });
  }

  for (const name of ["a new event", "an event being edited"]) {
    test(`no command over the form of ${name} takes away what is typed`, async ({ page, t }) => {
      if (name === "a new event") {
        await openApp(page);
        await page.getByRole("button", { name: t.sidebar.create }).press("Enter");
      } else await editForm(page);
      const title = page.getByPlaceholder(t.editor.titlePlaceholder);
      await title.fill("Typed");
      const menu = page.getByRole("dialog", { name: t.commands.title });
      const options = menu.getByRole("option");
      await page.keyboard.press("Control+k");
      await expect(options.first()).toBeVisible();
      const labels = await options.allInnerTexts();
      await page.keyboard.type("dentist");
      await expect(options).toHaveCount(0);
      await page.keyboard.press("Escape");
      for (const label of [...labels, t.free.title, t.tasks.title]) {
        await command(page, t, label);
        await expect(title).toHaveValue("Typed");
        // what the command has opened closes first
        const over = page.getByRole("dialog").filter({ hasNot: title });
        if (await over.count()) await page.keyboard.press("Escape");
        await expect(over).toHaveCount(0);
        await expect(title).toHaveValue("Typed");
      }
    });
  }

  test("Ctrl+K right after a save: the chosen command stays once the form closes under it", async ({ page, t }) => {
    const form = await editForm(page);
    await form.getByPlaceholder(t.editor.titlePlaceholder).fill("Typed");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Control+k");
    const menu = page.getByRole("dialog", { name: t.commands.title });
    const chosen = menu.getByRole("option", { selected: true });
    while ((await chosen.innerText()) !== t.toolbar.views.month) await page.keyboard.press("ArrowDown");
    await expect(page.getByPlaceholder(t.editor.titlePlaceholder)).toHaveCount(0);
    await expect(menu.getByRole("option", { name: t.common.newEvent })).toBeVisible();
    await expect(chosen).toHaveText(t.toolbar.views.month);
    await expect(menu.getByRole("option", { name: t.commands.moveTomorrow })).toHaveCount(0);
  });

  test("a new event over Free time is on top: seen, and closed first", async ({ page, t }) => {
    await openApp(page);
    await page.getByRole("button", { name: t.toolbar.freeSlots }).press("Enter");
    const free = page.getByRole("dialog", { name: t.free.title });
    await expect(free.locator(":focus")).toHaveCount(1);
    await command(page, t, t.common.newEvent);
    // a click checks that nothing lies over it
    await page.getByPlaceholder(t.editor.titlePlaceholder).click();
    await page.keyboard.press("Escape");
    await expect(page.getByPlaceholder(t.editor.titlePlaceholder)).toHaveCount(0);
    await expect(free).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(free).toHaveCount(0);
  });

  test("a new event in the window of a card that Free time covers comes on top", async ({ page, t }) => {
    await openApp(page);
    await eventBlock(page, "Dentist").focus();
    await page.keyboard.press("Enter");
    await command(page, t, t.toolbar.freeSlots);
    const free = page.getByRole("dialog", { name: t.free.title });
    await expect(free.locator(":focus")).toHaveCount(1);
    await command(page, t, t.common.newEvent);
    await page.getByPlaceholder(t.editor.titlePlaceholder).click();
    await page.keyboard.press("Tab");
    await expect(free.locator(":focus")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(page.getByPlaceholder(t.editor.titlePlaceholder)).toHaveCount(0);
    await expect(free.locator(":focus")).toHaveCount(1);
  });

  test("a form over the side panel pulled out: one Esc, one of them; the keys of the calendar wait for both", async ({ page, t }) => {
    await page.setViewportSize({ width: 760, height: 700 });
    await openApp(page);
    const period = page.locator("main header h2");
    const week = await period.innerText();
    const button = page.getByRole("button", { name: t.toolbar.sidebar });
    await button.press("Enter");
    const create = page.getByRole("button", { name: t.sidebar.create });
    await expect(create).toBeFocused();
    await create.press("Enter");
    await expect(page.getByPlaceholder(t.editor.titlePlaceholder)).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toHaveCount(0);
    await expect(create).toBeFocused();
    for (const key of ["ArrowRight", "m", "?", "/"]) await page.keyboard.press(key);
    await expect(dialog(page)).toHaveCount(0);
    await expect(period).toHaveText(week);
    await expect(create).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(button).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect(period).not.toHaveText(week);
  });

  test("the question about a series gives the focus back to the form", async ({ page, t }) => {
    const form = await editForm(page, "Team standup");
    await form.getByPlaceholder(t.editor.titlePlaceholder).fill("Standup");
    await page.keyboard.press("Enter");
    const question = form.getByRole("group", { name: t.scope.saveTitle });
    await expect(question.locator(":focus")).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(question).toHaveCount(0);
    await expect(form.locator(":focus")).toHaveCount(1);
  });
});

test.describe("something is gone", () => {
  test("a deleted event: the focus goes to the next one of the day", async ({ page, t }) => {
    await openApp(page);
    await eventBlock(page, "Hiring panel").focus();
    await page.keyboard.press("Delete");
    await expect(dialog(page).getByRole("button", { name: t.editor.delete })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(eventBlock(page, "Hiring panel")).toHaveCount(0);
    await expect(eventBlock(page, "Dentist")).toBeFocused();
  });

  test("Undo by a key: the focus rests on the period, not on another event", async ({ page, t }) => {
    await openApp(page);
    await eventBlock(page, "Dentist").focus();
    await page.keyboard.press("Delete");
    await expect(dialog(page).getByRole("button", { name: t.editor.delete })).toBeFocused();
    await page.keyboard.press("Enter");
    await page.getByRole("button", { name: t.editor.undo }).press("Enter");
    await expect(eventBlock(page, "Dentist")).toBeVisible();
    await expect(page.locator("main header h2")).toBeFocused();
    // a window opened from there gives it back
    await page.keyboard.press("Control+k");
    await expect(dialog(page).getByRole("combobox")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.locator("main header h2")).toBeFocused();
  });

  test("the only event of a day alone on screen: the focus rests on the date", async ({ page, t }) => {
    await openApp(page);
    // without the tasks of the day too
    await page.locator("aside").getByRole("tab", { name: t.tasks.title }).click();
    for (const list of ["Home", "Office"]) await page.locator("aside").getByText(list, { exact: true }).click();
    await page.getByRole("button", { name: "Saturday, 14 November 2026" }).last().click();
    const events = page.locator("main [data-event-key]");
    await expect(page.locator("main header h2")).toContainText("14");
    for (let left = await events.count(); left > 0; left--) {
      await events.first().focus();
      await page.keyboard.press("Delete");
      await expect(dialog(page).getByRole("button", { name: t.editor.delete })).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(events).toHaveCount(left - 1);
    }
    await expect(page.locator("main header h2")).toBeFocused();
  });

  test("a guest, a reminder and a subscription", async ({ page, t }) => {
    const form = await editForm(page);
    const guests = form.getByRole("textbox", { name: t.editor.addGuest });
    for (const email of ["anna@example.com", "bob@example.com"]) {
      await guests.fill(email);
      await page.keyboard.press("Enter");
    }
    await form.getByRole("button", { name: t.editor.removeGuest("anna@example.com") }).focus();
    await page.keyboard.press("Enter");
    await expect(form.getByRole("button", { name: t.editor.removeGuest("bob@example.com") })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(guests).toBeFocused();
    await form.getByRole("combobox", { name: t.remind.label }).selectOption({ index: 2 });
    await form.getByRole("button", { name: t.remind.add }).press("Enter");
    await form.getByRole("button", { name: t.remind.remove }).last().press("Enter");
    await expect(form.getByRole("button", { name: t.remind.remove })).toHaveCount(0);
    await expect(form.getByRole("button", { name: t.remind.add })).toBeFocused();
  });

  test("a subscription in Settings: added, the line keeps the focus; removed, the focus stays in the section", async ({ page, t }) => {
    await page.goto("/?window=settings");
    await page.getByRole("tab", { name: t.settings.groupCalendar }).click();
    const link = page.getByRole("textbox", { name: t.settings.feedUrl });
    await link.fill("https://example.com/studio.ics");
    await page.keyboard.press("Enter");
    const remove = page.getByRole("button", { name: t.settings.feedRemove("Studio schedule") });
    await expect(remove).toBeVisible();
    await expect(link).toBeFocused();
    await remove.press("Enter");
    await expect(remove).toHaveCount(0);
    await expect(link).toBeFocused();
  });

  test("a completed task and a card in the corner", async ({ page, t }) => {
    await openApp(page);
    await page.locator("aside").getByRole("tab", { name: t.tasks.title }).click();
    await page.locator("aside summary").first().press("Enter");
    const remove = page.locator("aside details[open]").getByRole("button", { name: /^Delete “/ });
    const count = await remove.count();
    await remove.first().press("Enter");
    await expect(remove).toHaveCount(count - 1);
    // it was the only one: the list of the completed is gone with it
    expect(count).toBe(1);
    await expect(page.locator("aside").getByRole("textbox", { name: t.tasks.add }).first()).toBeFocused();
    await command(page, t, t.welcome.command);
    await page.getByRole("complementary", { name: t.welcome.title }).getByRole("button", { name: t.welcome.done }).press("Enter");
    await expect(page.locator("main header h2")).toBeFocused();
  });
});

test.describe("what the mouse drags, by keyboard", () => {
  test("Ctrl+K moves an event to tomorrow and an hour later, the focus goes with it", async ({ page, t }) => {
    await openApp(page);
    await eventBlock(page, "Dentist").focus();
    const day = Number(await dayOfBlock(page, page.locator(":focus")));
    await command(page, t, t.commands.moveTomorrow);
    await expect(await blockOn(page, "Dentist", day + 1)).toBeFocused();
    await command(page, t, t.commands.hourLater);
    await expect(eventBlock(page, "Dentist")).toHaveAttribute("title", /^17:00–17:45 /);
    await expect(eventBlock(page, "Dentist")).toBeFocused();
  });

  test("the form changes the length of an event", async ({ page, t }) => {
    const form = await editForm(page, "Dentist");
    await form.getByRole("textbox", { name: t.editor.endTime }).focus();
    await page.keyboard.press("Shift+ArrowUp");
    await page.keyboard.press("Enter");
    await expect(form).toHaveCount(0);
    await expect(eventBlock(page, "Dentist")).toHaveAttribute("title", /^16:00–17:45 /);
    await expect(eventBlock(page, "Dentist")).toBeFocused();
    await expect(told(page, t.editor.saved("Dentist"))).toHaveCount(1);
  });

  test("the date of a task puts it on another day", async ({ page, t }) => {
    await openApp(page);
    await page.locator("aside").getByRole("tab", { name: t.tasks.title }).click();
    await page.locator("aside").getByRole("button", { name: "Buy groceries" }).press("Enter");
    await page.locator("aside").getByRole("textbox", { name: t.tasks.due }).focus();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect(page.locator('main [data-drop-day="2026-11-13"]')).toContainText("Buy groceries");
    await expect(page.locator("aside").getByRole("button", { name: "Buy groceries" })).toBeFocused();
  });
});

test.describe("told by itself", () => {
  test("the period after a turn, the refresh, an event from quick add", async ({ page, t }) => {
    await openApp(page);
    await page.keyboard.press("ArrowRight");
    await expect(told(page, "16 – 22 November 2026")).toHaveCount(1);
    await page.getByRole("button", { name: t.toolbar.refresh }).press("Enter");
    await expect(told(page, t.common.loading)).toHaveCount(1);
    await expect(told(page, t.common.loading)).toHaveCount(0);
    // the first one is on screen in the side panel
    await expect(told(page, /^Updated /)).toHaveCount(1);
    await page.evaluate(() => void Object.assign((globalThis as unknown as { calmMock: object }).calmMock, { outage: "network" }));
    await page.getByRole("button", { name: t.toolbar.refresh }).press("Enter");
    await expect(page.getByRole("button", { name: t.sync.retry })).toBeVisible();
    await expect(told(page, t.common.loading)).toHaveCount(0);
    await page.evaluate(() => void Object.assign((globalThis as unknown as { calmMock: object }).calmMock, { outage: null }));
    const quick = page.getByRole("textbox", { name: t.quick.label });
    await quick.fill("tomorrow 6am Trial");
    await page.keyboard.press("Enter");
    await expect(told(page, t.editor.saved("Trial"))).toHaveCount(1);
    await expect(quick).toBeFocused();
  });

  test("a mistake in the form and the answer of a guest", async ({ page, t }) => {
    const form = await editForm(page);
    const guests = form.getByRole("textbox", { name: t.editor.addGuest });
    await guests.fill("anna");
    await page.keyboard.press("Enter");
    await expect(form.getByRole("alert")).toHaveText(t.editor.badEmail);
    await guests.fill("anna@example.com");
    await page.keyboard.press("Enter");
    await expect(told(page, `anna@example.com: ${t.findTime.free}`)).toHaveCount(1);
    await form.getByRole("button", { name: t.findTime.find }).press("Enter");
    await expect(told(page, t.search.found(6))).toHaveCount(1);
    await showMore(form, t);
    await form.getByRole("textbox", { name: t.editor.addAttachment }).fill("not a link");
    await page.keyboard.press("Enter");
    await expect(form.getByRole("alert")).toHaveText(t.editor.badAttachment);
  });
});

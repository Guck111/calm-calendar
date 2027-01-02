// Every screen by keyboard: see walker.ts for what is checked. A new screen is one more line of SCREENS.
import type { Page } from "@playwright/test";
import type { en } from "@/shared/i18n/en";
import { test, expect, openApp, command, eventBlock, dialog, showMore, undoLine, windowsLanguages } from "./fixtures";
import { walk } from "./walker";

// a full Month is a hundred stops: 16 seconds on a machine of CI
test.setTimeout(60_000);

type Dict = typeof en;
type Screen = {
  open: (page: Page, t: Dict) => Promise<unknown>;
  storage?: Record<string, unknown>;
  /** what is new on this screen, as a selector; without it the whole window is walked */
  within?: string;
};

const tasks = async (page: Page, t: Dict) => {
  await openApp(page);
  await page.locator("aside").getByRole("tab", { name: t.tasks.title }).click();
};
const card = async (page: Page, title: string) => {
  await openApp(page);
  await eventBlock(page, title).focus();
  await page.keyboard.press("Enter");
  await expect(dialog(page)).toBeVisible();
};
const deletedOffline = async (page: Page, t: Dict) => {
  await card(page, "Dentist");
  await mock(page, { outage: "network" });
  await dialog(page).getByRole("button", { name: t.editor.delete }).click();
  await undoLine(page).getByRole("button", { name: t.common.close }).click();
  await expect(page.getByRole("button", { name: t.unsent.show })).toBeVisible();
};
const form = async (page: Page, t: Dict, title = "Design sync") => {
  await openApp(page);
  await eventBlock(page, title).focus();
  await page.keyboard.press("e");
  await expect(dialog(page).getByPlaceholder(t.editor.titlePlaceholder)).toBeVisible();
};
const newEvent = async (page: Page, t: Dict) => {
  await openApp(page);
  await page.getByRole("button", { name: t.sidebar.create }).click();
  await showMore(dialog(page), t);
};
const settings = (section: "groupLook" | "groupCalendar" | "groupReminders" | "groupQuick" | "groupHelp") => async (page: Page, t: Dict) => {
  await page.goto("/?window=settings");
  await page.getByRole("tab", { name: t.settings[section] }).click();
};
const view = (key: string) => async (page: Page) => {
  await openApp(page);
  await page.keyboard.press(key);
};
const small = (kind: string) => async (page: Page) => {
  await page.goto(`/?window=${kind}`);
  if (kind === "alert") return expect(page.getByRole("button").first()).toBeVisible();
  // events and tasks come apart
  await expect(page.getByRole("button", { name: /Team standup/ }).first()).toBeVisible();
  await expect(page.getByRole("checkbox").first()).toBeVisible();
};

const mock = (page: Page, change: Record<string, unknown>) =>
  page.evaluate((state) => void Object.assign((globalThis as unknown as { calmMock: object }).calmMock, state), change);
const addAccount = (signIn: string) => async (page: Page, t: Dict) => {
  await openApp(page);
  await mock(page, { signIn });
  await page.locator("aside").getByRole("button", { name: t.accounts.add }).press("Enter");
  await expect(page.locator("aside").getByRole("button", { name: signIn === "hang" ? t.auth.copyLink : t.calendarAccess.retry })).toBeVisible();
};

const SCREENS: Record<string, Screen> = {
  Week: { open: (page) => openApp(page) },
  Day: { open: view("d") },
  "another day": {
    open: async (page) => {
      await view("d")(page);
      await page.keyboard.press("ArrowRight");
    },
  },
  Month: { open: view("m") },
  Schedule: { open: view("a") },
  "an empty week": {
    open: async (page, t) => {
      await openApp(page);
      for (const name of ["Personal", "Fitness", "Family", "Work"]) await page.locator("aside").getByText(name, { exact: true }).click();
      for (let i = 0; i < 3; i++) await page.getByRole("button", { name: t.toolbar.forward, exact: true }).click();
      await expect(page.locator("main [data-event-key]")).toHaveCount(0);
    },
    within: "main",
  },
  tasks: { open: tasks, within: "aside" },
  "an open task": {
    within: "aside",
    open: async (page, t) => {
      await tasks(page, t);
      await page.locator("aside").getByRole("button", { name: "Buy groceries" }).first().click();
    },
  },
  "a new subtask": {
    within: "aside",
    open: async (page, t) => {
      await tasks(page, t);
      await page.locator("aside").getByRole("button", { name: "Buy groceries" }).first().click();
      await page.locator("aside").getByRole("button", { name: t.tasks.addSubtask }).click();
      await expect(page.getByRole("textbox", { name: t.tasks.newSubtask })).toBeFocused();
    },
  },
  "a collapsed task list": {
    within: "aside",
    open: async (page, t) => {
      await tasks(page, t);
      await page.locator("aside").getByRole("button", { name: "Home", exact: true }).click();
    },
  },
  "completed tasks": {
    within: "aside",
    open: async (page, t) => {
      await tasks(page, t);
      await page.locator("aside summary").first().click();
    },
  },
  "a narrow window with the side panel": {
    open: async (page, t) => {
      await page.setViewportSize({ width: 760, height: 700 });
      await openApp(page);
      await page.getByRole("button", { name: t.toolbar.sidebar }).click();
    },
  },
  "the menu of views": {
    open: async (page, t) => {
      await page.setViewportSize({ width: 760, height: 700 });
      await openApp(page);
      await page.getByRole("button", { name: new RegExp(`^${t.toolbar.view}:`) }).click();
    },
  },
  "a card": { open: (page) => card(page, "Design sync") },
  "a card of a recurring event": { open: (page) => card(page, "Team standup") },
  "the form": { open: (page, t) => form(page, t) },
  "the form with guests and Find a time": {
    open: async (page, t) => {
      await form(page, t);
      const field = dialog(page).getByRole("textbox", { name: t.editor.addGuest });
      for (const email of ["anna@example.com", "bob@unknown.test"]) {
        await field.fill(email);
        await field.press("Enter");
      }
      await dialog(page).getByRole("button", { name: t.findTime.find }).click();
      await expect(dialog(page).locator("[data-find-time] li button").first()).toBeVisible();
    },
  },
  "a new event with More open": { open: newEvent },
  "a custom repeat and reminder": {
    open: async (page, t) => {
      await newEvent(page, t);
      await dialog(page).getByLabel(t.repeat.label).selectOption("custom");
      await dialog(page).getByRole("combobox", { name: t.remind.label }).selectOption("custom");
      await dialog(page).getByRole("button", { name: t.remind.add }).click();
    },
  },
  "the question about a series": {
    open: async (page, t) => {
      await form(page, t, "Team standup");
      await dialog(page).getByPlaceholder(t.editor.titlePlaceholder).fill("Standup");
      await dialog(page).getByRole("button", { name: t.common.save }).click();
      await expect(dialog(page).getByRole("group", { name: t.scope.saveTitle })).toBeVisible();
    },
  },
  "the question about guests' access": {
    open: async (page, t) => {
      await form(page, t);
      await showMore(dialog(page), t);
      const field = dialog(page).getByRole("textbox", { name: t.editor.addGuest });
      await field.fill("anna@example.com");
      await field.press("Enter");
      await dialog(page).getByRole("button", { name: t.editor.upload }).click();
      await expect(dialog(page).getByRole("button", { name: t.common.save })).toBeEnabled();
      await dialog(page).getByRole("button", { name: t.common.save }).click();
      await expect(dialog(page).getByRole("group", { name: t.editor.shareTitle })).toBeVisible();
    },
  },
  "quick add": {
    within: "aside",
    open: async (page, t) => {
      await openApp(page);
      await page.getByRole("textbox", { name: t.quick.label }).fill("tomorrow 6am Trial");
    },
  },
  search: {
    within: "main header",
    open: async (page, t) => {
      await openApp(page);
      await page.getByRole("combobox", { name: t.search.label }).fill("sync");
      await expect(page.getByRole("option").first()).toBeVisible();
    },
  },
  "the command menu": {
    open: async (page) => {
      await openApp(page);
      await page.keyboard.press("Control+k");
    },
  },
  "free time": {
    open: async (page, t) => {
      await openApp(page);
      await page.getByRole("button", { name: t.toolbar.freeSlots }).click();
    },
  },
  "keyboard shortcuts": { open: view("?") },
  "free time over a card": {
    open: async (page, t) => {
      await card(page, "Design sync");
      await command(page, t, t.toolbar.freeSlots);
      await expect(page.getByRole("dialog", { name: t.free.title })).toBeVisible();
    },
  },
  "keyboard shortcuts over the form": {
    open: async (page, t) => {
      await form(page, t);
      await command(page, t, t.shortcuts.title);
      await expect(page.getByRole("dialog", { name: t.shortcuts.title })).toBeVisible();
    },
  },
  "the form over free time": {
    open: async (page, t) => {
      await openApp(page);
      await page.getByRole("button", { name: t.toolbar.freeSlots }).click();
      await command(page, t, t.common.newEvent);
      await expect(page.getByPlaceholder(t.editor.titlePlaceholder)).toBeVisible();
    },
  },
  "the form over the side panel": {
    open: async (page, t) => {
      await page.setViewportSize({ width: 760, height: 700 });
      await openApp(page);
      await page.getByRole("button", { name: t.toolbar.sidebar }).click();
      await page.getByRole("button", { name: t.sidebar.create }).click();
      await expect(page.getByPlaceholder(t.editor.titlePlaceholder)).toBeVisible();
    },
  },
  "the command menu over the question about an update": {
    storage: { mockUpdate: "0.20.0" },
    open: async (page, t) => {
      await openApp(page);
      await page.locator("aside").getByRole("button", { name: t.update.now, exact: true }).click();
      await page.keyboard.press("Control+k");
      // a click finds out what lies over it
      await page.getByRole("dialog", { name: t.commands.title }).getByRole("combobox").click();
    },
  },
  "the first-run card": { open: (page) => openApp(page), storage: { welcome: false }, within: "aside[aria-labelledby]" },
  "the card about statistics": { open: (page) => openApp(page), storage: { mockStatsNotice: true }, within: "aside[aria-labelledby]" },
  "the card about an update": { open: (page) => openApp(page), storage: { mockUpdate: "0.20.0" }, within: "aside[aria-labelledby]" },
  "the question about an update": {
    storage: { mockUpdate: "0.20.0" },
    open: async (page, t) => {
      await openApp(page);
      await page.locator("aside").getByRole("button", { name: t.update.now, exact: true }).click();
    },
  },
  "the card asking for a rating": { open: (page) => openApp(page), storage: { mockStore: true, rating: { since: "2026-10-28", answered: false } }, within: "aside[aria-labelledby]" },
  "the card about Korean": {
    storage: { mockEarlierRun: true, appearance: { style: "calm", accent: "yellow", display: "auto", text: "auto" } },
    within: "aside[aria-labelledby]",
    open: async (page) => {
      await windowsLanguages(page, ["en-GB", "ko-KR"]);
      await openApp(page);
    },
  },
  "sign-in over the examples": { open: (page, t) => page.goto("/").then(() => expect(page.getByRole("dialog", { name: t.auth.signIn })).toBeVisible()), storage: { mockDemo: true } },
  "the client of Google": { open: (page) => page.goto("/").then(() => expect(page.locator("textarea")).toBeVisible()), storage: { mockDemo: true, mockNoClient: true } },
  "an expired sign-in": { open: (page, t) => page.goto("/").then(() => expect(page.getByRole("button", { name: t.auth.signIn })).toBeVisible()), storage: { mockExpired: true } },
  "waiting for the browser with the sign-in": { open: addAccount("hang"), within: "aside" },
  "a sign-in without the access to the calendar": { open: addAccount("missing_scope"), within: "aside" },
  "tasks without the access": { open: tasks, storage: { mockFeatures: [] }, within: "aside" },
  "no network": {
    open: async (page, t) => {
      await openApp(page);
      await mock(page, { outage: "network" });
      await page.getByRole("button", { name: t.toolbar.refresh }).press("Enter");
      await expect(page.getByRole("button", { name: t.sync.retry })).toBeVisible();
    },
    within: "main [role=status]",
  },
  "Undo after a deletion": {
    within: '[aria-live="polite"][aria-atomic="true"]',
    open: async (page, t) => {
      await card(page, "Dentist");
      await dialog(page).getByRole("button", { name: t.editor.delete }).click();
      await expect(page.getByRole("button", { name: t.editor.undo })).toBeVisible();
    },
  },
  "what is not sent": {
    open: async (page, t) => {
      await deletedOffline(page, t);
      await page.getByRole("button", { name: t.unsent.show }).press("Enter");
      await expect(page.getByRole("dialog", { name: t.unsent.title })).toBeVisible();
    },
  },
  "the bar of what is not sent": { open: (page, t) => deletedOffline(page, t), within: "main [role=status]" },
  "a change the end of the app cut off": {
    storage: { mockMine: [["c", JSON.stringify({ kind: "change", title: "Dentist", from: { day: "2026-11-10" }, calendarId: "me@example.com\u0000primary", eventId: "e" })]] },
    open: async (page, t) => {
      await openApp(page);
      // told after ten seconds
      await page.getByRole("button", { name: t.unsent.show }).press("Enter", { timeout: 20_000 });
      await expect(page.getByRole("dialog", { name: t.unsent.titleCutOff })).toBeVisible();
    },
  },
  "the question at a sign-out": {
    within: '[role="alertdialog"]',
    open: async (page, t) => {
      await card(page, "Dentist");
      await mock(page, { outage: "network" });
      await dialog(page).getByRole("button", { name: t.editor.delete }).click();
      await page.getByTitle(t.accounts.signOutTitle("me@example.com")).click();
      await page.getByRole("button", { name: t.accounts.confirmSignOut }).click();
      await expect(page.getByRole("alertdialog")).toBeVisible();
    },
  },
  "Settings over the page": {
    open: async (page, t) => {
      await openApp(page);
      await page.getByRole("button", { name: t.common.settings }).click();
    },
  },
  "Settings, Appearance": { open: settings("groupLook"), storage: { appearance: { style: "calm", accent: "yellow", display: "auto", text: "auto" } } },
  "Settings, Calendar": { open: settings("groupCalendar"), storage: { feeds: [{ id: "f1", url: "https://example.com/a.ics", name: "Football", color: "#33a" }] } },
  "Settings, Reminders": { open: settings("groupReminders") },
  "Settings, Quick access": { open: settings("groupQuick") },
  "Settings, Help": { open: settings("groupHelp") },
  widget: { open: small("widget") },
  "the compact widget": {
    open: async (page, t) => {
      await small("widget")(page);
      await page.getByRole("button", { name: t.widget.collapse }).click();
    },
  },
  "tray agenda": { open: small("agenda") },
  "quick add window": {
    open: async (page, t) => {
      await page.goto("/?window=quick");
      await page.getByRole("textbox", { name: t.quick.label }).fill("tomorrow 6am Trial");
    },
  },
  alert: { open: small("alert") },
  "a window that failed": { open: (page) => page.goto("/?crash=1") },
};

for (const [name, { open, storage = {}, within }] of Object.entries(SCREENS)) {
  test.describe(name, () => {
    test.use({ storage });

    test(`${name}: every control by keyboard, seen and named`, async ({ page, t }) => {
      await open(page, t);
      expect(await walk(page, { within })).toEqual([]);
    });
  });
}

// a contrast theme of Windows drops fills and shadows: a mark of the focus drawn with them is gone there
for (const name of ["Week", "another day", "Month", "Schedule", "tasks", "an open task", "the menu of views", "a card", "a custom repeat and reminder", "free time", "the command menu", "Settings, Appearance", "Settings, Calendar", "Settings, Help", "the first-run card", "sign-in over the examples", "the client of Google", "widget", "tray agenda", "alert", "quick add window"]) {
  const { open, storage = {}, within } = SCREENS[name];
  test.describe(name, () => {
    test.use({ storage, contextOptions: { forcedColors: "active" } });

    test(`${name}: the focus is seen in a contrast theme`, async ({ page, t }) => {
      await open(page, t);
      expect(await walk(page, { within, onlySeen: true })).toEqual([]);
    });
  });
}

test.describe("right to left", () => {
  test.use({ lang: "ar" });

  for (const name of ["Week", "Month", "a custom repeat and reminder", "Settings, Appearance", "widget"]) {
    test(`${name}: Tab follows the mirrored screen`, async ({ page, t }) => {
      const { open, within } = SCREENS[name];
      await open(page, t);
      expect(await walk(page, { within })).toEqual([]);
    });
  }
});

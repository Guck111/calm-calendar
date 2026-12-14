// Settings, the sign-out confirmation, the window error screen, right-to-left Arabic, the widget page.
import { test, expect, openApp, openSettings, eventBlock, DICTS } from "./fixtures";
import { STYLES } from "../../src/shared/lib/appearance";

test.describe("settings", () => {
  test("theme: Dark and Light are applied and remembered", async ({ page, t }) => {
    await openApp(page);
    await page.getByRole("button", { name: t.common.settings }).click();
    const settings = page.getByRole("dialog", { name: t.common.settings });
    await settings.getByRole("radio", { name: t.settings.themes.dark }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await page.keyboard.press("Escape");
    await expect(settings).toBeHidden();
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  });

  test("style and fonts: applied at once, remembered, back to the style's own font", async ({ page, t }) => {
    await openApp(page);
    const html = page.locator("html");
    await expect(html).toHaveAttribute("data-style", "calm");
    await page.getByRole("button", { name: t.common.settings }).click();
    const settings = page.getByRole("dialog", { name: t.common.settings });

    await settings.getByRole("radio", { name: t.settings.styles.paper }).click();
    await expect(html).toHaveAttribute("data-style", "paper");
    await expect(settings.getByRole("radio", { name: t.settings.styles.paper })).toHaveAttribute("aria-checked", "true");
    // the style's own fonts are named in the "auto" option
    await expect(settings.getByLabel(t.settings.displayFont)).toContainText(t.settings.fontAuto("Cormorant Garamond"));
    const titleFont = () =>
      page.getByRole("heading", { level: 2 }).first().evaluate((el) => getComputedStyle(el).fontFamily);
    expect(await titleFont()).toContain("Cormorant Garamond");

    await settings.getByLabel(t.settings.displayFont).selectOption("geistMono");
    expect(await titleFont()).toContain("Geist Mono");
    await settings.getByLabel(t.settings.textFont).selectOption("manrope");
    expect(await page.locator("body").evaluate((el) => getComputedStyle(el).fontFamily)).toContain("Manrope");
    // display-only fonts are not offered for text
    await expect(settings.getByLabel(t.settings.textFont).locator('option[value="unbounded"]')).toHaveCount(0);

    await page.reload();
    await expect(html).toHaveAttribute("data-style", "paper");
    expect(await titleFont()).toContain("Geist Mono");

    await page.getByRole("button", { name: t.common.settings }).click();
    await settings.getByLabel(t.settings.displayFont).selectOption("auto");
    expect(await titleFont()).toContain("Cormorant Garamond");
    await settings.getByRole("radio", { name: t.settings.styles.classic }).click();
    await expect(html).not.toHaveAttribute("data-style", /./);
  });

  test("language: German changes the interface at once", async ({ page, t }) => {
    await openApp(page);
    const settings = await openSettings(page, t, "groupCalendar");
    await settings.getByLabel(t.settings.language, { exact: true }).selectOption("de");
    await expect(page.getByRole("button", { name: DICTS.de.common.today, exact: true })).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("lang", /^de/);
  });

  test("notifications and the alert are off in the browser (they need the app)", async ({ page, t }) => {
    await openApp(page);
    const settings = await openSettings(page, t, "groupReminders");
    await expect(settings.getByRole("switch", { name: t.settings.notifications })).toBeDisabled();
    await expect(settings.getByLabel(t.alert.label)).toBeDisabled();
  });
});

test.describe("sign out", () => {
  test("shows on hover or focus of its account, not all the time", async ({ page, t }) => {
    await openApp(page);
    const group = page.locator("aside").getByRole("group", { name: "work@example.com" });
    const button = group.getByRole("button", { name: t.sidebar.signOut, exact: true });
    const opacity = () => button.evaluate((el) => Number(getComputedStyle(el).opacity));
    await page.mouse.move(600, 400);
    await expect.poll(opacity).toBe(0);
    await group.hover();
    await expect.poll(opacity).toBe(1);
    await page.mouse.move(600, 400);
    await button.focus();
    await expect.poll(opacity).toBe(1);
  });

  test("asks a second time; Esc and leaving the button take it back", async ({ page, t }) => {
    await openApp(page);
    const group = page.locator("aside").getByRole("group", { name: "work@example.com" });
    const button = group.getByRole("button", { name: t.sidebar.signOut, exact: true });
    await button.click();
    const asking = group.getByRole("button", { name: t.accounts.confirmSignOut });
    await expect(asking).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(button).toBeVisible();
    await button.click();
    await expect(asking).toBeVisible();
    await page.locator("main header h2").click();
    await expect(button).toBeVisible();
    // nothing was signed out
    await expect(eventBlock(page, "Team standup")).toBeVisible();
  });

  test("goes back by itself after 5 seconds", async ({ page, t }) => {
    await openApp(page);
    const group = page.locator("aside").getByRole("group", { name: "work@example.com" });
    await group.getByRole("button", { name: t.sidebar.signOut, exact: true }).click();
    await expect(group.getByRole("button", { name: t.accounts.confirmSignOut })).toBeVisible();
    await expect(group.getByRole("button", { name: t.sidebar.signOut, exact: true })).toBeVisible({ timeout: 7000 });
  });

  test("the second click signs out of that account only", async ({ page, t }) => {
    await openApp(page);
    const group = page.locator("aside").getByRole("group", { name: "work@example.com" });
    await group.getByRole("button", { name: t.sidebar.signOut, exact: true }).click();
    await group.getByRole("button", { name: t.accounts.confirmSignOut }).click();
    await expect(group).toHaveCount(0);
    await expect(eventBlock(page, "Team standup")).toHaveCount(0);
    await expect(eventBlock(page, "Dentist")).toBeVisible();
  });
});

test.describe("sign in", () => {
  // the browser tab was closed or got lost: the wait has a way out
  test("while waiting for the browser: open the page again or cancel", async ({ page, t }) => {
    await openApp(page);
    await page.evaluate(() => {
      (globalThis as unknown as { calmMock: { signIn: string } }).calmMock.signIn = "hang";
    });
    const aside = page.locator("aside");
    await aside.getByRole("button", { name: t.accounts.add }).click();
    await expect(aside.getByText(t.auth.finishInBrowser)).toBeVisible();

    await aside.getByRole("button", { name: t.auth.reopen }).click();
    await expect
      .poll(() => page.evaluate(() => (globalThis as unknown as { calmMock: { reopened: number } }).calmMock.reopened))
      .toBe(1);

    await aside.getByRole("button", { name: t.common.cancel }).click();
    await expect(aside.getByRole("button", { name: t.accounts.add })).toBeEnabled();
    await expect(aside.getByRole("button", { name: t.auth.reopen })).toHaveCount(0);
    // cancelling is not an error
    await expect(aside.getByText(t.errors.timeout)).toHaveCount(0);
    await expect(eventBlock(page, "Team standup")).toBeVisible();
  });
});

test.describe("sign-in link", () => {
  test.use({ contextOptions: { permissions: ["clipboard-read", "clipboard-write"] } });

  // the browser did not open or opened unseen: the link can be pasted by hand
  test("while waiting for the browser the sign-in link can be copied", async ({ page, t }) => {
    await openApp(page);
    await page.evaluate(() => {
      (globalThis as unknown as { calmMock: { signIn: string } }).calmMock.signIn = "hang";
    });
    const aside = page.locator("aside");
    await aside.getByRole("button", { name: t.accounts.add }).click();
    await expect(aside.getByText(t.auth.pasteHint)).toBeVisible();

    await aside.getByRole("button", { name: t.auth.copyLink }).click();
    await expect(aside.getByText(t.auth.linkCopied)).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(/^https:\/\/accounts\.google\.com\/o\/oauth2\/v2\/auth\?/);

    await aside.getByRole("button", { name: t.common.cancel }).click();
    await expect(aside.getByRole("button", { name: t.auth.copyLink })).toHaveCount(0);
  });
});

test.describe("calendar access not ticked", () => {
  test.use({ viewport: { width: 1440, height: 640 } });

  test("sign-in without the calendar boxes shows what to tick, and Try again signs in", async ({ page, t }) => {
    await openApp(page);
    const aside = page.locator("aside");
    const work = aside.getByRole("group", { name: "work@example.com" });
    await work.getByRole("button", { name: t.sidebar.signOut, exact: true }).click();
    await work.getByRole("button", { name: t.accounts.confirmSignOut }).click();
    await expect(work).toHaveCount(0);
    // signing out reloads the calendars of the remaining account; rows that arrive later would push the screen down
    await expect(aside.getByRole("group", { name: "me@example.com" }).getByText("Family")).toBeVisible();
    await page.evaluate(() => {
      (globalThis as unknown as { calmMock: { signIn: string } }).calmMock.signIn = "missing_scope";
    });
    await aside.getByRole("button", { name: t.accounts.add }).click();
    const screen = aside.getByRole("region", { name: t.calendarAccess.title });
    await expect(screen).toContainText(t.calendarAccess.text);
    await expect(screen.getByRole("listitem")).toHaveText([t.calendarAccess.calendarList, t.calendarAccess.events]);
    await expect(aside.getByText(t.errors.missingScope)).toHaveCount(0);
    // the panel is taller than the window: the screen scrolls into view down to its button
    await expect(screen.getByRole("button", { name: t.calendarAccess.retry })).toBeInViewport({ ratio: 1 });

    await screen.getByRole("button", { name: t.calendarAccess.retry }).click();
    await expect(work).toBeVisible();
    await expect(screen).toHaveCount(0);
  });
});

test.describe("window error screen", () => {
  test("the main window offers to restart instead of a blank page", async ({ page, t }) => {
    await page.goto("/?crash=1");
    const alert = page.getByRole("alert");
    await expect(alert.getByRole("heading", { name: t.errors.crashTitle })).toBeVisible();
    await expect(alert).toContainText(t.errors.crashText);
    await expect(alert.getByRole("button", { name: t.errors.reload })).toBeVisible();
  });

  test("the widget shows a short version", async ({ page, t }) => {
    await page.goto("/?window=widget&crash=1");
    const alert = page.getByRole("alert");
    await expect(alert.getByRole("heading", { name: t.errors.crashTitle })).toBeVisible();
    await expect(alert).not.toContainText(t.errors.crashText);
  });

  for (const style of STYLES) {
    test(`the widget's one does not show the desktop through in ${style}`, async ({ page }) => {
      await page.addInitScript((id) => localStorage.setItem("calm.appearance", JSON.stringify({ style: id })), style);
      await page.goto("/?window=widget&crash=1");
      const opacity = await page.getByRole("alert").evaluate((el) => {
        const paper = document.createElement("canvas").getContext("2d")!;
        paper.fillStyle = getComputedStyle(el).backgroundColor;
        paper.fillRect(0, 0, 1, 1);
        return paper.getImageData(0, 0, 1, 1).data[3];
      });
      expect(opacity).toBe(255);
    });
  }

  test.describe("in Russian", () => {
    test.use({ lang: "ru" });
    test("the text follows the language", async ({ page, t }) => {
      await page.goto("/?crash=1");
      await expect(page.getByRole("heading", { name: t.errors.crashTitle })).toBeVisible();
    });
  });
});

test.describe("Arabic, right to left", () => {
  test.use({ lang: "ar" });

  test("the page is mirrored: sidebar on the right, days from right to left", async ({ page }) => {
    await openApp(page);
    await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
    await expect(page.locator("html")).toHaveAttribute("lang", /^ar/);
    const aside = (await page.locator("aside").boundingBox())!;
    const main = (await page.locator("main").boundingBox())!;
    expect(aside.x).toBeGreaterThan(main.x);
    const heads = page.locator('main [class*="dayHead"]');
    const first = (await heads.first().boundingBox())!;
    const last = (await heads.last().boundingBox())!;
    expect(first.x).toBeGreaterThan(last.x);
    // nothing sticks out sideways
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });

  test("the left arrow goes forward, as the buttons do", async ({ page, t }) => {
    await openApp(page);
    const title = page.locator("main header h2");
    const before = await title.innerText();
    await page.keyboard.press("ArrowLeft");
    await expect(title).not.toHaveText(before);
    await page.locator("main header").getByRole("button", { name: t.toolbar.back, exact: true }).click();
    await expect(title).toHaveText(before);
  });

  test("the event form and the card work", async ({ page, t }) => {
    await openApp(page);
    await page.locator("aside").getByRole("button", { name: t.sidebar.create }).click();
    const form = page.getByRole("dialog", { name: t.common.newEvent });
    await form.getByPlaceholder(t.editor.titlePlaceholder).fill("اجتماع");
    await form.getByLabel(t.editor.startDate).fill("2026-11-12");
    await form.getByLabel(t.editor.startTime).fill("12:00");
    await form.getByLabel(t.editor.endDate).fill("2026-11-12");
    await form.getByLabel(t.editor.endTime).fill("13:00");
    await form.getByRole("button", { name: t.common.save }).click();
    await expect(form).toBeHidden();
    await eventBlock(page, "اجتماع").click();
    await expect(page.getByRole("dialog").getByRole("heading", { name: "اجتماع" })).toBeVisible();
  });
});

test.describe("widget page", () => {
  test("clock, month, the next events and quick add", async ({ page, t }) => {
    await page.goto("/?window=widget");
    await expect(page.getByRole("button", { name: t.common.prevMonth })).toBeVisible();
    // the next events: the design sync is today at 11:00
    await expect(page.locator("ul").getByText("Design sync")).toBeVisible();
    const quick = page.getByRole("textbox", { name: t.quick.label });
    await quick.fill("tomorrow 8am Gym");
    await quick.press("Enter");
    await expect(quick).toHaveValue("");
    await expect(page.locator("ul").getByText("Gym")).toBeVisible();
  });
});

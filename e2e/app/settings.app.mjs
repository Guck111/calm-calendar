// The real app: Settings open in a window of their own (it can be dragged outside the calendar),
// and what is changed there reaches the main window.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { DEBUG_PORT, readLog, resetAppData, startApp, switchToWindow, useEnglish, waitForText } from "./driver.mjs";
import { fetchTargets } from "./start.mjs";

let app;

before(async () => {
  // the widget is shown, as after "Show widget" in the tray menu
  resetAppData({ widget: true });
  app = await startApp();
});

after(async () => {
  await app?.stop();
});

test("the gear clicked twice opens Settings in one separate window", async () => {
  const { browser } = app;
  await switchToWindow(browser, "main");
  await useEnglish(browser);
  await waitForText(browser, "main button", "Team standup");
  // Month view: week numbers show up there in the cells
  await browser.execute(() =>
    [...document.querySelectorAll("[role=tab]")].find((el) => el.textContent?.startsWith("Month"))?.click(),
  );
  await browser.$('button[aria-label="Settings"]').waitForClickable();
  // the second click comes while Windows still makes the window
  await browser.execute(() => {
    const gear = document.querySelector('button[aria-label="Settings"]');
    gear.click();
    gear.click();
  });
  assert.equal(await browser.$("[role=dialog]").isExisting(), false, "no dialog inside the main window");

  await switchToWindow(browser, "settings");
  await browser.$('[role=dialog][aria-label="Settings"]').waitForExist({ timeout: 15_000 });
  const opened = (await fetchTargets(DEBUG_PORT)).filter(({ url }) => url.includes("window=settings"));
  assert.equal(opened.length, 1);
  assert.doesNotMatch(readLog(), /settings window not made/);
});

test("the window has the list of sections, the app version and, under Help, the form and the log folder", async () => {
  const { browser } = app;
  await switchToWindow(browser, "settings");
  const seen = await browser.execute(() => ({
    tabs: [...document.querySelectorAll("[role=tablist] [role=tab]")].map((el) => el.textContent?.trim()),
    width: window.innerWidth,
    version: document.body.textContent?.match(/Version \d+\.\d+\.\d+/)?.[0] ?? null,
  }));
  assert.deepEqual(seen.tabs, ["Appearance", "Calendar", "Reminders", "Quick access", "Help"]);
  assert.equal(seen.width, 720);
  assert.match(seen.version ?? "", /^Version \d+\.\d+\.\d+$/);

  await browser.execute(() =>
    [...document.querySelectorAll("[role=tab]")].find((el) => el.textContent?.trim() === "Help")?.click(),
  );
  const help = await browser.execute(() => {
    const open = [...document.querySelectorAll("[role=tabpanel]")].filter((el) => !el.hidden);
    return { count: open.length, text: open[0]?.textContent ?? "" };
  });
  assert.equal(help.count, 1);
  assert.match(help.text, /Write to us/);
  assert.match(help.text, /support@calmcalendar\.co\.uk/);
  assert.match(help.text, /Open log folder/);
});

test("week numbers turned on in Settings appear in the main window", async () => {
  const { browser } = app;
  await switchToWindow(browser, "settings");
  await browser.execute(() => {
    const label = [...document.querySelectorAll("label")].find((l) => l.textContent?.includes("Week numbers"));
    label?.querySelector("input")?.click();
  });
  await switchToWindow(browser, "main");
  await browser.waitUntil(() => browser.execute(() => document.querySelectorAll('main [title^="Week "]:not([role=tab])').length > 0), {
    timeout: 5_000,
    timeoutMsg: "no week numbers in the month view",
  });
});

test("week numbers and the second time zone switched on and at once off stay off in the main window", async () => {
  const { browser } = app;
  const clicks = (label, pauses) =>
    browser.execute(
      async (text, waits) => {
        const input = [...document.querySelectorAll("label")].find((l) => l.textContent?.includes(text))?.querySelector("input");
        for (const ms of waits) {
          input?.click();
          await new Promise((done) => setTimeout(done, ms));
        }
        return input?.checked;
      },
      label,
      pauses,
    );
  const stored = (key) => browser.execute((k) => JSON.parse(localStorage.getItem(k) ?? "null"), key);

  const openView = (name) =>
    browser.execute((want) => [...document.querySelectorAll("[role=tab]")].find((el) => el.textContent?.startsWith(want))?.click(), name);
  const secondZoneShown = async () => {
    await switchToWindow(browser, "main");
    await openView("Week");
    const shown = await browser.execute(() =>
      [...document.querySelectorAll("main *")].some((el) => !el.childElementCount && /^(UTC|GMT)/.test(el.textContent.trim())),
    );
    await openView("Month");
    return shown;
  };

  await switchToWindow(browser, "settings");
  assert.equal(await clicks("Week numbers", [500]), false, "week numbers were on");
  assert.equal(await clicks("Second time zone", [500]), true);
  assert.equal(await secondZoneShown(), true, "no column of the second time zone");
  await switchToWindow(browser, "settings");
  assert.equal(await clicks("Second time zone", [500]), false);
  for (const pause of [0, 2, 8, 16, 30, 60]) {
    await switchToWindow(browser, "settings");
    assert.equal(await clicks("Week numbers", [pause, 500]), false);
    assert.equal(await clicks("Second time zone", [pause, 500]), false);
    for (const kind of ["settings", "main"]) {
      await switchToWindow(browser, kind);
      assert.notEqual(await stored("calm.weekNumbers"), true, `week numbers, ${pause} ms, ${kind}`);
      assert.notEqual((await stored("calm.secondZone"))?.enabled, true, `second time zone, ${pause} ms, ${kind}`);
    }
    assert.equal(await browser.execute(() => document.querySelectorAll('main [title^="Week "]:not([role=tab])').length), 0);
    assert.equal(await secondZoneShown(), false, `the column of the second time zone, ${pause} ms`);
  }
});

test("another language and time format reach the main window and the widget without a reload", async () => {
  const { browser } = app;
  const choose = async (value) => {
    await switchToWindow(browser, "settings");
    await browser.execute((want) => {
      const select = [...document.querySelectorAll("select")].find((el) => [...el.options].some((o) => o.value === want));
      select.value = want;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    }, value);
  };
  // gone if the page loads again
  const mark = () => browser.execute(() => (window.sameLoad = true));

  await switchToWindow(browser, "main");
  await mark();
  await switchToWindow(browser, "widget");
  await mark();
  await browser.$('input[aria-label="Quick add an event"]').setValue("Dentist tomorrow 15:00");

  await switchToWindow(browser, "settings");
  await mark();
  // both, as the region of the computer may have either
  for (const [format, range] of [["24h", "15:00–16:00"], ["12h", "3:00–4:00\\s?pm"]]) {
    await choose(format);
    await switchToWindow(browser, "widget");
    await browser.waitUntil(() => browser.execute((r) => new RegExp(r, "i").test(document.body.textContent), range), {
      timeout: 5_000,
      timeoutMsg: `the widget does not read the line as ${range}`,
    });
  }

  await choose("de");
  // words that are there at any time of the day: the widget has no row of today once the last event is over
  for (const [kind, selector, text] of [
    ["settings", "body", "Kalender"],
    ["widget", 'button[aria-label="Nächster Monat"]', ""],
    ["main", "body", "Woche"],
  ]) {
    await switchToWindow(browser, kind);
    await browser.waitUntil(() => browser.execute(() => document.documentElement.lang === "de"), {
      timeout: 5_000,
      timeoutMsg: `${kind} stays in the old language`,
    });
    await waitForText(browser, selector, text, 5_000);
    assert.equal(await browser.execute(() => window.sameLoad), true, `${kind} was loaded again`);
  }
  await switchToWindow(browser, "widget");
  assert.doesNotMatch(await browser.$("body").getText(), /Today|Tomorrow/, "the widget keeps a word of the old language");
  assert.equal(await browser.$("input:not([type=checkbox])").getValue(), "Dentist tomorrow 15:00");

  await choose("en");
});

test("Esc closes the Settings window", async () => {
  const { browser } = app;
  await switchToWindow(browser, "settings");
  await browser.keys("Escape");
  await browser.waitUntil(
    async () => {
      for (const handle of await browser.getWindowHandles()) {
        await browser.switchToWindow(handle);
        if (new URL(await browser.getUrl()).searchParams.get("window") === "settings") return false;
      }
      return true;
    },
    { timeout: 5_000, timeoutMsg: "the settings window is still open" },
  );
  assert.doesNotMatch(readLog(), /window not made/);
});

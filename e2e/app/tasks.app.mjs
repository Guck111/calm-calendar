// The real app: Google Tasks in the side panel and in the calendar on mock data, with the pointer of WebView2.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { readLog, resetAppData, startApp, switchToWindow, useEnglish, waitForText } from "./driver.mjs";

let app;

before(async () => {
  resetAppData();
  app = await startApp();
});

after(async () => {
  await app?.stop();
});

/** the middle of the first element that matches, in window coordinates */
const centerOf = (browser, selector, text) =>
  browser.execute(
    (sel, want) => {
      const el = [...document.querySelectorAll(sel)].find((e) => !want || e.textContent?.includes(want));
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
    },
    selector,
    text ?? "",
  );

test("the tasks tab lists the tasks of both accounts, and a tick completes one", async () => {
  const { browser } = app;
  await switchToWindow(browser, "main");
  await useEnglish(browser);
  await waitForText(browser, "main button", "Team standup");
  await browser.$('aside [role=tab][aria-label="Tasks"]').click();
  await waitForText(browser, "aside [data-task-list]", "My Tasks");
  await waitForText(browser, "aside [data-task-list]", "Office");
  // tasks with a day stand in the calendar too
  await waitForText(browser, "main [data-task-key]", "Call the bank");

  await browser.$('aside [role=checkbox][aria-label="Mark “Call the bank” as done"]').click();
  await waitForText(browser, "aside summary", "Completed (2)");
  await browser.waitUntil(
    () => browser.execute(() => document.querySelector('main [data-task-key][data-done="true"]')?.textContent?.includes("Call the bank") ?? false),
    { timeoutMsg: "the task is not struck through in the calendar" },
  );
});

test("a task dragged from the panel onto a day gets that day", async () => {
  const { browser } = app;
  await switchToWindow(browser, "main");
  const from = await centerOf(browser, "aside [data-task-title]", "Renew passport");
  const to = await centerOf(browser, "main [data-drop-day]");
  assert.ok(from && to, "the task and a day to drop it on are on screen");
  await browser
    .action("pointer", { parameters: { pointerType: "mouse" } })
    .move({ x: from.x, y: from.y })
    .down()
    .move({ x: from.x + 10, y: from.y + 10, duration: 100 })
    .move({ x: to.x, y: to.y, duration: 300 })
    .pause(100)
    .up()
    .perform();
  await waitForText(browser, "main [data-task-key]", "Renew passport");
  const due = await browser.execute(() => {
    const row = [...document.querySelectorAll("aside [data-open-tasks] > li")].find((li) => li.textContent?.includes("Renew passport"));
    return row?.querySelector("[data-task-due]")?.textContent ?? null;
  });
  assert.ok(due, "the task shows its new day in the panel");
});

test("the log has no task titles", async () => {
  const log = readLog();
  for (const secret of ["Call the bank", "Renew passport", "My Tasks"]) {
    assert.ok(!log.includes(secret), `the log has "${secret}"`);
  }
});

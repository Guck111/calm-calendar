// The real app: its pages die, one or all of them with the engine, and the app brings them back by itself.
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { closeMainWindow, crashPage, engineProcess, showMainWindow, shownWindows, waitForPages } from "./crash.mjs";
import { DEBUG_PORT, readLog, resetAppData, startAgain, startApp } from "./driver.mjs";
import { waitFor } from "./start.mjs";

const WINDOWS = ["main", "widget", "alert"];
const MESSAGE_BOX = "#32770";

let app;
let pages;
/** the windows with a page: one given up is left out */
let alive = WINDOWS;

before(async () => {
  resetAppData({ widget: true });
  app = await startApp({ CALM_DEMO_ALERT: "1", CALM_DEMO_QUICK: "1" });
  await app.browser.deleteSession();
  // it opens last and takes the keyboard
  const { quick } = await waitForPages(DEBUG_PORT, ["quick"]);
  await quick.waitFor("document.hasFocus()");
});

after(async () => {
  await app?.stop();
});

beforeEach(async () => {
  pages = await waitForPages(DEBUG_PORT, alive);
  await Promise.all(alive.map((kind) => pages[kind].evaluate("window.before = true")));
});

const isMain = ({ left, right }) => right - left > 700;

/** the fourth time is one too many */
const crashFourTimes = async (kind) => {
  let page = pages[kind];
  for (let falls = 1; falls < 4; falls++) {
    await crashPage(page);
    page = (await waitForPages(DEBUG_PORT, [kind], "before"))[kind];
    await page.evaluate("window.before = true");
  }
  await crashPage(page);
};

const hasEvents = (main) => main.waitFor("document.querySelector('main')?.innerText.includes('Team standup')");

test("a page that crashed comes back with the calendar, its window and the other pages stay as they were", async () => {
  const windows = await shownWindows(app.pid);
  await crashPage(pages.main);
  const { main, widget } = await waitForPages(DEBUG_PORT, ["main"], "before");
  await hasEvents(main);
  assert.equal(await widget.evaluate("window.before"), true);
  assert.deepEqual(await shownWindows(app.pid), windows);
  assert.match(readLog(), /page of main: Page kind 1 .*-> Reload/);
});

test("the page of the window in front has the keyboard again after a crash", async () => {
  await pages.quick.evaluate("window.before = true");
  await crashPage(pages.quick);
  const { quick } = await waitForPages(DEBUG_PORT, ["quick"], "before");
  await quick.waitFor("document.hasFocus()");
});

test("with the engine gone every window comes back where it was, the open reminder too, and the app goes on", async () => {
  const windows = await shownWindows(app.pid);
  const { quick } = await waitForPages(DEBUG_PORT, ["quick"]);
  await quick.waitFor("document.hasFocus()");
  await quick.evaluate("window.before = true");
  const engine = await engineProcess(app.pid);
  process.kill(engine);
  const { main, alert, quick: again } = await waitForPages(DEBUG_PORT, [...WINDOWS, "quick"], "before");
  await hasEvents(main);
  await again.waitFor("document.hasFocus()");
  await alert.waitFor("document.querySelector('h1')?.innerText === 'Design sync'");
  assert.notEqual(await engineProcess(app.pid), engine);
  assert.equal(app.exited(), null);
  assert.deepEqual(await shownWindows(app.pid), windows);
});

test("a main window maximized and then minimized is maximized again when it is restored after the engine is gone", async () => {
  const mainWindow = async () => (await shownWindows(app.pid)).find((w) => w.minimized || isMain(w));
  const before = await mainWindow();
  await showMainWindow(app.pid, "maximize");
  await showMainWindow(app.pid, "minimize");
  await waitFor(async () => (await mainWindow()).minimized, "the main window was not minimized");
  process.kill(await engineProcess(app.pid));
  await waitForPages(DEBUG_PORT, WINDOWS, "before");
  await waitFor(async () => (await mainWindow())?.minimized, "the main window did not come back minimized");
  await showMainWindow(app.pid, "restore");
  assert.equal((await mainWindow()).maximized, true);
  await showMainWindow(app.pid, "restore");
  assert.deepEqual(await mainWindow(), before);
});

test("the main window hidden in the tray stays hidden when the engine is gone", async () => {
  await closeMainWindow(app.pid);
  await waitFor(async () => !(await shownWindows(app.pid)).some(isMain), "the main window did not hide");
  const windows = await shownWindows(app.pid);
  process.kill(await engineProcess(app.pid));
  const { main } = await waitForPages(DEBUG_PORT, WINDOWS, "before");
  await hasEvents(main);
  assert.deepEqual(await shownWindows(app.pid), windows);
});

test("a page that keeps crashing is given up, and the app says so over its window", async () => {
  alive = ["main", "alert"];
  await crashFourTimes("widget");
  await waitFor(async () => (await shownWindows(app.pid)).some(({ kind }) => kind === MESSAGE_BOX), "no message of Windows");
  assert.match(readLog(), /page of widget: Page kind 1 .*-> GiveUp/);
});

test("a window given up works again when the person starts the app again", async () => {
  await crashFourTimes("main");
  await waitFor(() => /page of main: Page kind 1 .*-> GiveUp/.test(readLog()), "the main window was not given up");
  assert.equal((await shownWindows(app.pid)).some(isMain), false);
  await startAgain();
  const { main } = await waitForPages(DEBUG_PORT, ["main"], "before");
  await hasEvents(main);
  assert.equal((await shownWindows(app.pid)).some(isMain), true);
});

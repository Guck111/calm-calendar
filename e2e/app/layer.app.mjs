// The real app: the engine falls, and the windows made anew stand on top or among the ordinary ones as the settings say now
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { engineProcess, openOtherProgram, shownWindows, waitForPages } from "./crash.mjs";
import { CONFIG_DIR, DEBUG_PORT, resetAppData, startApp } from "./driver.mjs";
import { waitFor } from "./start.mjs";

const WINDOWS = ["main", "widget", "alert"];

let app;
let closeOther;

before(async () => {
  resetAppData({ widget: true });
  app = await startApp({ CALM_DEMO_ALERT: "1" });
  await app.browser.deleteSession();
  // the old neighbour of the widget
  closeOther = await openOtherProgram();
});

after(async () => {
  await closeOther?.();
  await app?.stop();
});

/** the reminder has the title of the main window */
const nameOf = ({ title, left, right }) => (title.endsWith("widget") ? "widget" : `${title}, ${right - left} wide`);
const layersOf = (windows) => Object.fromEntries(windows.filter(({ kind }) => kind === "Tauri Window").map((window) => [nameOf(window), window.onTop]));

/** Which windows are on top. The switch is saved, and the engine falls before the window has heard of it */
const fallWithSwitch = async (onTop) => {
  const pages = await waitForPages(DEBUG_PORT, WINDOWS);
  await Promise.all(WINDOWS.map((kind) => pages[kind].evaluate("window.before = true")));
  const windows = await shownWindows(app.pid);
  writeFileSync(join(CONFIG_DIR, "widget.json"), JSON.stringify({ visible: true, on_top: onTop }));
  process.kill(await engineProcess(app.pid));
  const { main } = await waitForPages(DEBUG_PORT, WINDOWS, "before");
  await main.waitFor("document.querySelector('main')?.innerText.includes('Team standup')");
  let now = {};
  const allShown = async () => Object.keys((now = layersOf(await shownWindows(app.pid)))).length === WINDOWS.length;
  await waitFor(allShown, () => `not every window is shown: ${Object.keys(now).join("; ")}`);
  return { was: layersOf(windows), now };
};

for (const onTop of [true, false]) {
  test(`the widget comes back ${onTop ? "on top" : "among the ordinary windows"} when its switch was turned ${onTop ? "on" : "off"} meanwhile, the others as they were`, async () => {
    const { was, now } = await fallWithSwitch(onTop);
    const { widget, ...others } = was;
    assert.equal(widget, !onTop);
    assert.deepEqual(Object.values(others).toSorted(), [false, true]);
    assert.deepEqual(now, { ...others, widget: onTop });
  });
}

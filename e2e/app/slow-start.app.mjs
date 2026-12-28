// The real app at a slow start: the window of the widget comes seconds after the page of the main one (the debug hook
// CALM_DEMO_SLOW_WIDGET), and the widget gets its events all the same.
import { after, before, test } from "node:test";
import { DEBUG_PORT, resetAppData, startApp } from "./driver.mjs";
import { waitForPages } from "./crash.mjs";

let app;

before(async () => {
  resetAppData({ widget: true });
  app = await startApp({ CALM_DEMO_SLOW_WIDGET: "3000" });
  await app.browser.deleteSession();
});

after(async () => {
  await app?.stop();
});

test("the widget has its events though its window was made long after the main one", async () => {
  const { widget } = await waitForPages(DEBUG_PORT, ["main", "widget"]);
  // the list with a name is of the tasks: those come another way
  await widget.waitFor("document.querySelectorAll('ul:not([aria-label]) li').length > 0");
});

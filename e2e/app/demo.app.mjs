import { test } from "node:test";
import assert from "node:assert/strict";
import { resetAppData, startApp, switchToWindow, useEnglish, waitForText } from "./driver.mjs";

test("the signed-out calendar shares examples with the widget and drops edits at sign-in", async () => {
  resetAppData({ widget: true });
  let app = await startApp();
  let { browser } = app;
  try {
    await switchToWindow(browser, "main");
    await useEnglish(browser);
    await waitForText(browser, "main", "Team standup");
    await browser.execute(() => {
      localStorage.setItem("calm.mockDemo", "true");
      localStorage.removeItem("calm.demoIntro");
      localStorage.removeItem("calm.sidebarMode");
      localStorage.removeItem("calm.sidebar");
    });
    await browser.refresh();
    await waitForText(browser, '[role="dialog"]', "Sign in with Google");
    await browser.execute(() => document.querySelector('[role="dialog"] button[aria-label="Close"]').click());
    await waitForText(browser, "aside", "keep both calendar access boxes checked");
    await waitForText(browser, "main", "This is an example");
    await waitForText(browser, "main", "Team meeting");
    const editExamples = async () => {
      const input = await browser.$('input[aria-label="Quick add an event"]');
      await input.setValue("tomorrow 6am Trial appointment 30 min");
      await browser.keys("Enter");
      await browser.waitUntil(async () => (await input.getValue()) === "");
      await browser.execute(() => document.querySelector('aside [role="tab"][aria-label="Tasks"]').click());
      await waitForText(browser, "aside", "Buy groceries");
      await browser.execute(() => document.querySelector('aside [role="checkbox"]').click());
      await waitForText(browser, "aside", "Completed (1)");
    };
    await editExamples();
    await browser.execute(() => localStorage.setItem("calm.sidebar", "false"));
    await browser.refresh();
    await waitForText(browser, "main", "This is an example");
    assert.equal(await browser.execute(() => localStorage.getItem("calm.sidebarMode")), '"tasks"');
    assert.equal(await browser.$("aside").isDisplayed(), false);
    assert.equal(await browser.$('[role="dialog"]').isExisting(), false);
    await switchToWindow(browser, "widget");
    await browser.refresh();
    await waitForText(browser, "button", "This is an example");
    await waitForText(browser, "li", "Trial appointment");
    await browser.execute(() => [...document.querySelectorAll("button")].find((b) => b.textContent.includes("This is an example")).click());
    await switchToWindow(browser, "main");
    await waitForText(browser, "aside", "Sign in with Google");
    assert.equal(await browser.$("aside").isDisplayed(), true);
    assert.equal(await browser.execute(() => JSON.stringify(localStorage).includes("Trial appointment")), false);
    const settings = { lang: "en", view: "month", theme: "dark", appearance: { style: "paper", display: "auto", text: "auto" }, widgetCompact: true };
    const checkSettings = async () => assert.deepEqual(await browser.execute((keys) =>
      Object.fromEntries(keys.map((key) => [key, JSON.parse(localStorage.getItem("calm." + key))])), Object.keys(settings)), settings);
    await browser.execute((values) => {
      for (const [k, v] of Object.entries(values)) localStorage.setItem("calm." + k, JSON.stringify(v));
    }, settings);
    await browser.refresh();
    await waitForText(browser, "main", "Trial appointment");
    await browser.execute(() => document.querySelector('aside [role="tab"][aria-label="Tasks"]').click());
    await waitForText(browser, "aside", "Completed (1)");
    await app.stop({ restart: true });
    app = await startApp({ CALM_DEMO_QUICK: "1", CALM_DEMO_AGENDA: "1" });
    browser = app.browser;
    for (const kind of ["agenda", "quick"]) {
      await switchToWindow(browser, kind);
      await waitForText(browser, "body", "This is an example");
      if (kind === "agenda") await waitForText(browser, "body", "Team meeting");
      else await browser.$("input").waitForExist();
    }
    await switchToWindow(browser, "main");
    await waitForText(browser, "main", "Team meeting");
    await checkSettings();
    assert.equal(await browser.execute(() => document.body.innerText.includes("Trial appointment")), false);
    await waitForText(browser, "aside", "Buy groceries");
    assert.equal(await browser.execute(() => document.body.innerText.includes("Completed (1)")), false);
    await editExamples();
    await waitForText(browser, "main", "Trial appointment");
    await browser.execute(() => document.querySelector("aside [role=tab]").click());
    await waitForText(browser, "aside", "Sign in with Google");
    await browser.execute(() => [...document.querySelectorAll("aside button")].find((b) => b.textContent === "Sign in with Google").click());
    await waitForText(browser, "main", "Team standup");
    assert.equal(await browser.execute(() => document.body.innerText.includes("This is an example")), false);
    await checkSettings();
    for (const kind of ["agenda", "quick"]) {
      await switchToWindow(browser, kind);
      await browser.waitUntil(() => browser.execute(() => !document.body.innerText.includes("This is an example") && !!document.querySelector("input, section")));
    }
    await switchToWindow(browser, "widget");
    await browser.waitUntil(() => browser.execute(() => !document.body.innerText.includes("This is an example") && !!document.querySelector("button")));
    assert.equal(await browser.execute(() => document.body.innerText.includes("Trial appointment")), false);
    await switchToWindow(browser, "main");
    for (const count of [2, 1]) {
      await browser.waitUntil(() => browser.execute((n) => [...document.querySelectorAll("aside button")].filter((b) => b.textContent === "Sign out").length === n, count));
      for (const label of ["Sign out", "Sign out?"]) {
        await browser.execute((text) => [...document.querySelectorAll("aside button")].find((b) => b.textContent === text).click(), label);
      }
    }
    await waitForText(browser, '[role="dialog"]', "Sign in with Google");
    await browser.execute(() => document.querySelector('[role="dialog"] button[aria-label="Close"]').click());
    await waitForText(browser, "main", "This is an example");
    await waitForText(browser, "main", "Team meeting");
    await checkSettings();
    await browser.execute(() => document.querySelector('aside [role="tab"][aria-label="Tasks"]').click());
    await waitForText(browser, "aside", "Buy groceries");
    assert.equal(await browser.execute(() => /Trial appointment|Completed \(1\)/.test(document.body.innerText)), false);
    for (const kind of ["widget", "quick", "agenda"]) {
      await switchToWindow(browser, kind);
      await waitForText(browser, "body", "This is an example");
    }
  } finally {
    await app.stop();
  }
});

test("an expired sign-in asks to sign in in every window, shows no examples and keeps a typed line", async () => {
  resetAppData({ widget: true });
  const app = await startApp({ CALM_DEMO_QUICK: "1", CALM_DEMO_AGENDA: "1" });
  const { browser } = app;
  const typed = "tomorrow 6am Dentist 30 min";
  const asked = "Sign in to Google in the calendar window";
  const showsExamples = () => browser.execute(() => document.body.innerText.includes("This is an example"));
  try {
    await switchToWindow(browser, "main");
    await useEnglish(browser);
    await waitForText(browser, "main", "Team standup");
    await switchToWindow(browser, "quick");
    await browser.$("input").waitForExist();
    await browser.execute((text) => {
      const input = document.querySelector("input");
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, text);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }, typed);

    await switchToWindow(browser, "main");
    await browser.$('input[aria-label="Quick add an event"]').setValue("tomorrow 7am Run 30 min");
    // in one step: any window that asks Google in between would put the sign-in screen in place of the line
    await browser.execute(() => {
      localStorage.setItem("calm.mockExpired", "true");
      document.querySelector('input[aria-label="Quick add an event"]').dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await waitForText(browser, "button", "Sign in with Google");
    assert.equal(await showsExamples(), false);
    for (const kind of ["widget", "quick", "agenda"]) {
      await switchToWindow(browser, kind);
      await waitForText(browser, "body", asked);
      assert.equal(await showsExamples(), false);
      assert.equal(await browser.$("input").isExisting(), false);
    }

    await switchToWindow(browser, "main");
    await browser.execute(() => [...document.querySelectorAll("button")].find((b) => b.textContent === "Sign in with Google").click());
    await waitForText(browser, "main", "Team standup");
    await switchToWindow(browser, "quick");
    await browser.$("input").waitForExist();
    assert.equal(await browser.execute(() => document.querySelector("input").value), typed);
  } finally {
    await app.stop();
  }
});

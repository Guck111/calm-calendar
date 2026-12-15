// @vitest-environment jsdom
// The scripts of the website on its built pages: the theme, the palette of Calm and the light or dark screenshot of a style.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";

const SITE = join(dirname(fileURLToPath(import.meta.url)), "..", "site");
const root = document.documentElement;

const run = (code) => window.eval(code);
const headScript = (html) => html.match(/<head>[\s\S]*?<script>([\s\S]*?)<\/script>/)[1];

/** what the visitor sees first: the page with the script of its head done and the rest not yet */
const openHead = (page) => {
  const html = readFileSync(join(SITE, page), "utf8");
  const built = new DOMParser().parseFromString(html, "text/html");
  for (const element of built.querySelectorAll("script, link")) element.remove();
  root.className = built.documentElement.className;
  root.dir = built.documentElement.dir;
  document.body.replaceChildren(...built.body.childNodes);
  document.head.replaceChildren(...built.head.childNodes);
  run(headScript(html));
};
const open = (page) => {
  openHead(page);
  run(readFileSync(join(SITE, "site.js"), "utf8"));
};

const $ = (selector) => document.querySelector(selector);
const themeButton = () => $(".theme-button");
const swatch = (name) => $(`[data-palette="${name}"]`);
const press = (element, key) => element.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
const chosen = () => [...document.querySelectorAll('[role="radio"][aria-checked="true"]')].map((s) => s.dataset.palette);
const back = () => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));

beforeEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("website: theme", () => {
  it.each(["index.html", "styles.html", "privacy.html", "terms.html", "whats-new.html", "ar/index.html"])("%s is dark at first", (page) => {
    openHead(page);
    expect([...root.classList]).toEqual(expect.arrayContaining(["t-dark", "p-yellow"]));
    expect(root.classList).not.toContain("t-light");
  });

  it("is already right before the page is drawn, on every page", () => {
    localStorage.setItem("theme", "light");
    for (const page of ["index.html", "styles.html", "privacy.html", "ru/index.html", "whats-new.html"]) {
      openHead(page);
      expect(root.classList, page).toContain("t-light");
      expect(root.classList, page).not.toContain("t-dark");
    }
  });

  it("the button turns the light theme on and off, and the next page keeps it", () => {
    open("index.html");
    themeButton().click();
    expect(root.classList).toContain("t-light");
    open("privacy.html");
    expect(root.classList).toContain("t-light");
    themeButton().click();
    expect(root.classList).toContain("t-dark");
    open("index.html");
    expect(root.classList).toContain("t-dark");
  });

  it.each([
    ["index.html", "Switch to the light theme", "Switch to the dark theme"],
    ["ru/index.html", "Включить светлую тему", "Включить тёмную тему"],
  ])("%s: the button says what it will do", (page, toLight, toDark) => {
    open(page);
    expect(themeButton().getAttribute("aria-label")).toBe(toLight);
    themeButton().click();
    expect(themeButton().getAttribute("aria-label")).toBe(toDark);
    expect(themeButton().title).toBe(toDark);
    open(page);
    expect(themeButton().getAttribute("aria-label")).toBe(toDark);
  });

  it("works when the browser refuses to remember anything", () => {
    for (const method of ["getItem", "setItem"]) {
      vi.spyOn(Storage.prototype, method).mockImplementation(() => {
        throw new Error("denied");
      });
    }
    open("index.html");
    themeButton().click();
    expect(root.classList).toContain("t-light");
    swatch("violet").click();
    expect(root.classList).toContain("p-violet");
  });

  it("tells the browser the theme and its background color", () => {
    open("index.html");
    document.head.insertAdjacentHTML("beforeend", "<style>.t-dark { background-color: rgb(1, 2, 3) } .t-light { background-color: rgb(250, 251, 252) }</style>");
    const meta = () => ["color-scheme", "theme-color"].map((name) => $(`meta[name="${name}"]`).content);
    themeButton().click();
    expect(meta()).toEqual(["light", "rgb(250, 251, 252)"]);
    themeButton().click();
    expect(meta()).toEqual(["dark", "rgb(1, 2, 3)"]);
  });

  it("a page the Back button takes from memory gets the theme and palette chosen on another page", () => {
    open("index.html");
    localStorage.setItem("theme", "light");
    localStorage.setItem("palette", "violet");
    back();
    expect([...root.classList].sort()).toEqual(["js", "p-violet", "t-light"]);
    expect(themeButton().getAttribute("aria-label")).toBe("Switch to the dark theme");
    expect(chosen()).toEqual(["violet"]);
  });

  it("the Back button keeps the look when nothing usable is remembered", () => {
    open("index.html");
    themeButton().click();
    swatch("scarlet").click();
    localStorage.setItem("theme", "blue");
    localStorage.removeItem("palette");
    back();
    expect([...root.classList].sort()).toEqual(["js", "p-scarlet", "t-light"]);
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("denied");
    });
    back();
    expect([...root.classList].sort()).toEqual(["js", "p-scarlet", "t-light"]);
  });

  it("a value it does not know means the first look", () => {
    localStorage.setItem("theme", "blue");
    localStorage.setItem("palette", "green t-light");
    open("index.html");
    expect([...root.classList].sort()).toEqual(["js", "p-yellow", "t-dark"]);
    expect(chosen()).toEqual(["yellow"]);
  });
});

describe("website: palette of Calm", () => {
  it("a swatch changes the palette of the page and is the only one chosen", () => {
    open("index.html");
    expect(chosen()).toEqual(["yellow"]);
    swatch("scarlet").click();
    expect([...root.classList].filter((name) => name.startsWith("p-"))).toEqual(["p-scarlet"]);
    expect(chosen()).toEqual(["scarlet"]);
  });

  it("is remembered for the other pages", () => {
    open("index.html");
    swatch("violet").click();
    openHead("terms.html");
    expect(root.classList).toContain("p-violet");
    expect(root.classList).not.toContain("p-yellow");
    open("styles.html");
    expect(chosen()).toEqual(["violet"]);
  });

  it("Tab stops at the chosen swatch only, the arrows move the choice round and round", () => {
    open("index.html");
    const stops = () => [...document.querySelectorAll('[role="radio"]')].filter((s) => s.tabIndex === 0).map((s) => s.dataset.palette);
    expect(stops()).toEqual(["yellow"]);
    for (const [key, next] of [["ArrowRight", "scarlet"], ["ArrowDown", "violet"], ["ArrowRight", "yellow"], ["ArrowLeft", "violet"], ["ArrowUp", "scarlet"]]) {
      press($('[role="radio"][aria-checked="true"]'), key);
      expect(chosen(), key).toEqual([next]);
      expect(stops(), key).toEqual([next]);
      expect(document.activeElement, key).toBe(swatch(next));
    }
  });

  it("in Arabic the left arrow goes to the next swatch, which is on the left", () => {
    open("ar/index.html");
    press(swatch("yellow"), "ArrowLeft");
    expect(chosen()).toEqual(["scarlet"]);
    press(swatch("scarlet"), "ArrowRight");
    expect(chosen()).toEqual(["yellow"]);
  });

  it("other keys do nothing", () => {
    open("index.html");
    press(swatch("yellow"), "a");
    expect(chosen()).toEqual(["yellow"]);
  });
});

describe("website: light or dark screenshot of one style", () => {
  const section = (id) => document.getElementById(id);
  const pressed = (id) => [...section(id).querySelectorAll('[data-show][aria-pressed="true"]')].map((b) => b.dataset.show);
  const show = (id, mode) => section(id).querySelector(`[data-show="${mode}"]`).click();

  it("starts from the theme of the site and follows it", () => {
    open("styles.html");
    expect(pressed("paper")).toEqual(["dark"]);
    themeButton().click();
    expect(pressed("paper")).toEqual(["light"]);
    open("styles.html");
    expect(pressed("paper")).toEqual(["light"]);
  });

  it("a button switches its own section and nothing else", () => {
    open("styles.html");
    show("paper", "light");
    expect(section("paper").dataset.shown).toBe("light");
    expect(pressed("paper")).toEqual(["light"]);
    expect(pressed("classic")).toEqual(["dark"]);
    expect(section("classic").dataset.shown).toBeUndefined();
    expect(root.classList).toContain("t-dark");
    expect(localStorage.getItem("theme")).toBeNull();
  });

  it("a section set by hand keeps its choice when the theme changes", () => {
    open("styles.html");
    show("paper", "dark");
    themeButton().click();
    expect(pressed("paper")).toEqual(["dark"]);
    expect(pressed("classic")).toEqual(["light"]);
  });
});

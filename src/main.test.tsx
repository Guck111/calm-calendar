// @vitest-environment jsdom
// One page for every window: ?window= picks what it draws. The real page starts here with every module of the app; only
// Rust, on the other side of Tauri's bridge, and what jsdom lacks are replaced. So the tests know the text on the
// screen, the attributes of <html> the styles read, the storage, and the commands and events shared with Rust, no module
import { cleanup, configure, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { emit } from "@tauri-apps/api/event";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closePage, emptyPage } from "./page.test-utils";

// a busy computer needs more than the usual second to draw a whole window
configure({ asyncUtilTimeout: 10_000 });

type Command = { name: string; args: unknown };

const page = document.documentElement;
const root = () => document.getElementById("root") as HTMLElement;
const store = (settings: Record<string, unknown>) => {
  for (const [key, value] of Object.entries(settings)) localStorage.setItem(`calm.${key}`, JSON.stringify(value));
};

/** what Rust was asked for by the page, in order; "drawn" is where the first thing came to the screen */
let asked: Command[] = [];
/** what Rust answers; a function is called for the answer */
let rust: Record<string, unknown> = {};
/** <html> and the text of the window as they first came to the screen */
let firstSeen: { html: DOMStringMap; lang: string; text: string } | undefined;

const names = () => asked.map(({ name }) => name);
const argsOf = (command: string) => asked.filter(({ name }) => name === command).map(({ args }) => args);
const logged = () => argsOf("log_message").map((args) => (args as { message: string }).message);

/** The page of a test before hears no keys and messages of the next one */
const closings: (() => void)[] = [];
const closeWithTest = (target: Window | Document) => {
  const listen = target.addEventListener.bind(target);
  vi.spyOn(target, "addEventListener").mockImplementation((type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) => {
    listen(type, listener, options);
    closings.push(() => target.removeEventListener(type, listener, options));
  });
};

beforeEach(() => {
  // the page takes its language from the settings, as the app does, and not the one other tests are written in
  vi.stubEnv("MODE", "production");
  store({ lang: "en", timeFormat: "24h", demoIntro: true, appearance: { style: "calm", accent: "scarlet" } });
  closeWithTest(window);
  closeWithTest(document);
  asked = [];
  firstSeen = undefined;
  const start = Date.now() + 60_000;
  rust = {
    // nobody is signed in: the calendar shows its examples
    auth_status: { client_source: "file", accounts: [] },
    demo_generation: 0,
    demo_read: [0, null, 0],
    demo_write: true,
    first_run: false,
    get_alerts: [{ key: "sync", title: "Design sync", start, end: start + 1_800_000 }],
    get_desktop: { widget: false, on_top: false, autostart: false },
    get_settings: {},
    mine_read: [],
    stats_notice: false,
    store_rating_available: false,
    take_held: [],
    update_found: null,
    update_not_installed: null,
    windows_languages: ["en-GB"],
  };
});
afterEach(() => {
  cleanup();
  closePage();
  closings.splice(0).forEach((close) => close());
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  localStorage.clear();
  window.history.replaceState(null, "", "/");
  for (const { name } of [...page.attributes]) page.removeAttribute(name);
});

/** Starts the page at the address */
const start = async (search: string) => {
  window.history.replaceState(null, "", `/${search}`);
  emptyPage();
  mockWindows("main");
  const askedHere = asked;
  mockIPC(async (name, args) => {
    askedHere.push({ name, args });
    const answer = rust[name];
    const answered: unknown = await (typeof answer === "function" ? (answer as () => unknown)() : answer);
    // the test is over: its page goes no further, or it would write into the storage of the next one
    return askedHere === asked ? answered : new Promise(() => {});
  }, { shouldMockEvents: true });
  const drawing = new MutationObserver(() => {
    drawing.disconnect();
    asked.push({ name: "drawn", args: undefined });
    firstSeen = { html: { ...page.dataset }, lang: page.lang, text: root().textContent };
  });
  drawing.observe(root(), { childList: true });
  await import("./main");
};

/** Starts the page and waits for its first drawing */
const open = async (search: string) => {
  await start(search);
  await waitFor(() => expect(firstSeen).toBeDefined());
};

/** a setting chosen in another window: it is in the storage they share, and the windows are told */
const chosenElsewhere = async (settings: Record<string, unknown>, message: string) => {
  store(settings);
  await emit(message);
};

const mainQuickAdd = () => screen.findByRole("textbox", { name: "Quick add an event" });

/** the small windows, and what only this one of them has */
const SMALL = [
  ["widget", () => screen.findByRole("button", { name: /^\d\d:\d\d, Open calendar$/ })],
  ["alert", () => screen.findByRole("heading", { name: "Design sync" })],
  ["agenda", () => screen.findByRole("heading", { name: /^Tomorrow/ })],
  // pressed until it is heard: the window listens to its keys a moment after it is drawn
  ["quick", () => waitFor(() => {
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(names()).toContain("hide_quick");
  })],
  ["settings", () => screen.findByRole("dialog", { name: "Settings" })],
] as const;

describe("the address", () => {
  it.each(["", "?window=main", "?window=unknown"])("'%s' opens the main window", async (search) => {
    await open(search);
    await mainQuickAdd();
    expect(page.dataset.window).toBe("main");
  });

  it.each(SMALL)("?window=%s opens its own window", async (kind, isShown) => {
    await open(`?window=${kind}`);
    await isShown();
    expect(page.dataset.window).toBe(kind);
  });
});

describe.each(["main", ...SMALL.map(([kind]) => kind)])("the %s window", (kind) => {
  it("keeps a held key with the control where it began, and the keys of an input method from every handler", async () => {
    await open(`?window=${kind}`);
    expect(fireEvent.keyDown(document.body, { key: "Enter", repeat: true })).toBe(false);

    const heard = vi.fn();
    const field = document.body.appendChild(document.createElement("input"));
    field.addEventListener("keydown", heard);
    fireEvent.keyDown(field, { key: "Enter", isComposing: true });
    expect(heard).not.toHaveBeenCalled();
    // held on after the word is confirmed, the key still belongs to the field
    expect(fireEvent.keyDown(field, { key: "Enter", repeat: true })).toBe(true);
    expect(heard).toHaveBeenCalledOnce();
  });

  it("offers to restart when it cannot be drawn: ?crash=1 breaks it in development", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubEnv("DEV", true);
    await open(`?window=${kind}&crash=1`);
    const failure = within(await screen.findByRole("alert"));
    expect(failure.getByRole("heading", { name: "Something went wrong" })).toBeTruthy();
    expect(failure.getByRole("button", { name: "Restart window" })).toBeTruthy();
    // the small windows have no room for more than that
    expect(failure.queryByText(/^This window could not be drawn/) === null).toBe(kind !== "main");
    expect(logged()).toContainEqual(expect.stringContaining("test crash (?crash=1)"));
  });
});

describe.each(["main", "widget"])("the %s window", (kind) => {
  it("writes the errors nobody handled to the log", async () => {
    await open(`?window=${kind}`);
    window.dispatchEvent(new ErrorEvent("error", { error: new Error("broken script") }));
    window.dispatchEvent(Object.assign(new Event("unhandledrejection"), { reason: new Error("broken promise") }));
    expect(logged()).toContainEqual(expect.stringContaining("broken script"));
    expect(logged()).toContainEqual(expect.stringContaining("broken promise"));
  });

  it("answers the end of the app", async () => {
    await open(`?window=${kind}`);
    expect(names()).not.toContain("quit_ready");
    await emit("quit-asked");
    await waitFor(() => expect(names()).toContain("quit_ready"));
  });

  it("takes the theme, the style and the glass chosen in another window", async () => {
    await open(`?window=${kind}`);
    await chosenElsewhere({ theme: "dark" }, "theme-changed");
    await chosenElsewhere({ appearance: { style: "paper" } }, "appearance-changed");
    expect(page.dataset).toMatchObject({ theme: "dark", style: "paper" });
    expect(page.dataset).not.toHaveProperty("glass");
    await emit("glass-changed", { glass: true, widget_glass: true });
    expect(page.dataset).toHaveProperty("glass");
  });
});

describe("the focus of the keyboard", () => {
  it.each([
    ["main", "Sign in"],
    ["settings", "Settings"],
  ])("stays inside the dialog over the page in the %s window", async (kind, name) => {
    store({ demoIntro: false });
    await open(`?window=${kind}`);
    const dialog = await screen.findByRole("dialog", { name: new RegExp(name) });
    const outside = document.body.appendChild(document.createElement("button"));
    outside.focus();
    expect(fireEvent.keyDown(outside, { key: "Tab" })).toBe(false);
    expect(dialog.contains(document.activeElement)).toBe(true);
  });

  it.each(["widget", "alert", "agenda", "quick"])("goes to what stands next when what had it is gone from the %s window", async (kind) => {
    await open(`?window=${kind}`);
    document.body.insertAdjacentHTML("beforeend", "<div><button>First</button><button>Second</button></div>");
    const first = screen.getByRole("button", { name: "First" });
    fireEvent.keyDown(first, { key: "Tab" });
    first.focus();
    first.remove();
    await waitFor(() => expect(document.activeElement?.textContent).toBe("Second"));
  });
});

describe("before anything is on the screen", () => {
  it.each(["", "?window=widget"])("at '%s' the theme, the style, the language and the time format are in place", async (search) => {
    store({ theme: "dark", appearance: { style: "obsidian", accent: "violet" }, lang: "de", timeFormat: "12h" });
    await open(search);
    expect(firstSeen).toMatchObject({ html: { theme: "dark", style: "obsidian", accent: "violet" }, lang: "de" });
    if (search) expect(firstSeen?.text).toMatch(/\d[AP]M\S*(tag|woch)/);
  });

  it.each(["", "?window=widget"])("at '%s' a new person's style is known, though Rust takes its time to say who is new", async (search) => {
    localStorage.removeItem("calm.appearance");
    rust.first_run = () => new Promise((answer) => setTimeout(() => answer(true), 30));
    await open(search);
    expect(firstSeen?.html.style).toBe("calm");
  });

  it("the main window has read the deletions that wait for Google", async () => {
    rust.mine_read = () => new Promise((answer) => setTimeout(() => {
      asked.push({ name: "deletions read", args: undefined });
      answer([]);
    }, 30));
    await open("");
    expect(names().filter((name) => ["deletions read", "drawn"].includes(name))).toEqual(["deletions read", "drawn"]);
  });

  it("the main window answers the end of the app while the disk with the deletions does not answer", async () => {
    rust.mine_read = () => new Promise(() => {});
    void start("");
    await waitFor(() => expect(names()).toContain("mine_read"));
    await emit("quit-asked");
    await waitFor(() => expect(names()).toContain("quit_ready"));
    expect(names()).not.toContain("drawn");
  });

  it("the main window does not wait for the deletions that cannot be read", async () => {
    rust.mine_read = () => Promise.reject({ kind: "other", message: "the file is shut" });
    await open("");
    await mainQuickAdd();
    expect(names()).toContain("mine_read");
  });
});

describe("what one window does for all", () => {
  const FEED = { id: "kept", url: "https://example.com/a.ics", name: "Kept", color: "#8e63ce" };
  beforeEach(() => {
    store({ feeds: [FEED], "feedCache.kept": "", "feedCache.removed": "" });
  });

  it("the main window tells Rust the language, the tray icon and its solid background, and cleans up after removed subscriptions", async () => {
    await open("");
    await waitFor(() => expect(argsOf("set_language")).toEqual([{ language: "en" }]));
    expect(argsOf("set_tray_icon")).toContainEqual({ palette: "scarlet" });
    expect(argsOf("set_solid_main")).toContainEqual({ solid: true });
    expect(localStorage.getItem("calm.feedCache.kept")).not.toBeNull();
    expect(localStorage.getItem("calm.feedCache.removed")).toBeNull();
  });

  it.each(SMALL)("the %s window leaves it to the main one", async (kind, isShown) => {
    await open(`?window=${kind}`);
    await isShown();
    for (const command of ["set_language", "set_tray_icon", "set_solid_main", "mine_read"]) expect(names()).not.toContain(command);
    expect(localStorage.getItem("calm.feedCache.removed")).not.toBeNull();
  });
});

describe("a choice in another window", () => {
  it("of the language is drawn in place: what is typed stays", async () => {
    await open("");
    const input = await mainQuickAdd();
    fireEvent.change(input, { target: { value: "Dinner" } });
    await chosenElsewhere({ lang: "de" }, "lang-changed");
    expect(await screen.findByRole("textbox", { name: "Termin schnell hinzufügen" })).toBe(input);
    expect((input as HTMLInputElement).value).toBe("Dinner");
  });

  it.each(["main", "widget"])("of the language and the time format reaches the %s window", async (kind) => {
    await open(`?window=${kind}`);
    await waitFor(() => expect(document.body.textContent).toMatch(/\d\d:\d\d/));
    expect(document.body.textContent).not.toMatch(/\d\s?[AP]M/);
    await chosenElsewhere({ lang: "de" }, "lang-changed");
    await chosenElsewhere({ timeFormat: "12h" }, "format-changed");
    await waitFor(() => expect(document.body.textContent).toMatch(/\d\s?[AP]M/));
    expect(page.lang).toBe("de");
  });

  it("of the sounds is heard", async () => {
    const sounds = vi.fn();
    vi.stubGlobal("AudioContext", sounds);
    await open("");
    fireEvent.click(await screen.findByRole("tab", { name: "Tasks" }));
    expect(sounds).not.toHaveBeenCalled();
    await chosenElsewhere({ uiSound: true }, "ui-sound-changed");
    fireEvent.click(screen.getByRole("tab", { name: "Calendars" }));
    expect(sounds).toHaveBeenCalled();
  });
});

it.each([
  ["a release build", "?crash=1", false],
  ["development without ?crash", "", true],
])("%s never breaks on purpose", async (_, search, isDevelopment) => {
  vi.stubEnv("DEV", isDevelopment);
  await open(search);
  await mainQuickAdd();
});

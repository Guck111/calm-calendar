// @vitest-environment jsdom
// One page for every window: ?window= picks what it draws; looks and language are set up before the first render
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { mocks, step } = vi.hoisted(() => {
  const mocks = {
    render: vi.fn(),
    createRoot: vi.fn(),
    setup: [] as string[],
    isMineShut: false,
    App: () => null,
    Widget: () => null,
    AlertWindow: () => null,
    AgendaWindow: () => null,
    QuickWindow: () => null,
    SettingsWindow: () => null,
  };
  /** a setup call that only records itself */
  const step =
    (name: string, result?: unknown) =>
    (...args: unknown[]) => {
      mocks.setup.push(args.length ? `${name}(${args.join()})` : name);
      return result;
    };
  return { mocks, step };
});

vi.mock("react-dom/client", () => ({ createRoot: mocks.createRoot }));
vi.mock("./app/App", () => ({ App: mocks.App }));
vi.mock("./widget/Widget", () => ({ Widget: mocks.Widget }));
vi.mock("./alert/AlertWindow", () => ({ AlertWindow: mocks.AlertWindow }));
vi.mock("./agenda/AgendaWindow", () => ({ AgendaWindow: mocks.AgendaWindow }));
vi.mock("./quick/QuickWindow", () => ({ QuickWindow: mocks.QuickWindow }));
vi.mock("./settings/SettingsWindow", () => ({ SettingsWindow: mocks.SettingsWindow }));
vi.mock("./shared/lib/log", async (real) => ({ ...(await real<object>()), catchUnhandled: step("catchUnhandled") }));
vi.mock("./shared/lib/glass", () => ({ initGlass: step("initGlass") }));
vi.mock("./shared/lib/theme", () => ({
  readTheme: step("readTheme", "dark"),
  applyTheme: step("applyTheme"),
  followTheme: step("followTheme"),
}));
vi.mock("./shared/api/install", () => ({ readFirstRun: Object.assign(async () => false, { toString: () => "readFirstRun" }) }));
vi.mock("./shared/api/quit", () => ({ answerQuit: step("answerQuit"), onQuit: () => {} }));
vi.mock("./shared/api/mine", () => ({
  readMine: async () => {
    mocks.setup.push("readMine");
    if (mocks.isMineShut) throw new Error("shut");
    return [];
  },
}));
vi.mock("./shared/api/feeds", () => ({ dropRemovedFeeds: step("dropRemovedFeeds") }));
vi.mock("./shared/lib/appearance", () => ({
  startingAppearance: (...args: unknown[]) => {
    step("startingAppearance")(...args);
    return new Promise((answer) => setTimeout(() => answer(step("answered", "soft")()), 0));
  },
  applyAppearance: step("applyAppearance"),
  followAppearance: step("followAppearance"),
  syncTrayIcon: step("syncTrayIcon", Promise.resolve()),
  syncSolidMain: step("syncSolidMain", Promise.resolve()),
}));
vi.mock("./model/ui-sound", () => ({ followUiSound: step("followUiSound") }));
vi.mock("./shared/i18n", async (real) => ({
  ...(await real<object>()),
  followLang: step("followLang"),
  followFormat: step("followFormat"),
  syncLangToRust: step("syncLangToRust", Promise.resolve()),
}));

beforeEach(() => {
  document.body.innerHTML = '<div id="root"></div>';
  mocks.setup.length = 0;
  // the pages of the tests before still draw themselves when the language changes
  mocks.render = vi.fn();
  mocks.createRoot.mockClear().mockImplementation(() => ({ render: mocks.render }));
});
afterEach(() => {
  vi.unstubAllEnvs();
  window.history.replaceState(null, "", "/");
  delete document.documentElement.dataset.window;
});

/** open the page at the address; what it rendered: the window and whether its error screen is compact */
const open = async (search: string) => {
  window.history.replaceState(null, "", `/${search}`);
  mocks.render.mockClear();
  mocks.createRoot.mockClear();
  vi.resetModules();
  await import("./main");
  const { StrictMode } = await import("react");
  const { ErrorBoundary } = await import("./ui/ErrorBoundary");
  expect(mocks.createRoot).toHaveBeenCalledWith(document.getElementById("root"));
  expect(mocks.render).toHaveBeenCalledOnce();
  const strict = mocks.render.mock.calls[0][0] as ReactElement<{ children: ReactElement<{ compact: boolean; children: ReactElement }> }>;
  expect(strict.type).toBe(StrictMode);
  const boundary = strict.props.children;
  expect(boundary.type).toBe(ErrorBoundary);
  return { Root: boundary.props.children.type, compact: boundary.props.compact };
};

describe("the page", () => {
  it.each([
    ["", "main", mocks.App, false],
    ["?window=main", "main", mocks.App, false],
    ["?window=unknown", "main", mocks.App, false],
    ["?window=widget", "widget", mocks.Widget, true],
    ["?window=alert", "alert", mocks.AlertWindow, true],
    ["?window=agenda", "agenda", mocks.AgendaWindow, true],
    ["?window=quick", "quick", mocks.QuickWindow, true],
    ["?window=settings", "settings", mocks.SettingsWindow, true],
  ])("at '%s' is the %s window", async (search, kind, Window, compact) => {
    expect(await open(search)).toEqual({ Root: Window, compact });
    expect(document.documentElement.dataset.window).toBe(kind);
  });

  it.each(["", "?window=widget", "?window=settings"])("at '%s' keeps Tab inside a window over the page", async (search) => {
    await open(search);
    document.body.insertAdjacentHTML("beforeend", '<div role="dialog" aria-modal="true"><button type="button">Close</button></div>');
    // the page has loaded its modules anew
    const { openLayer } = await import("./ui/layers");
    const close = openLayer(document.body.lastElementChild as HTMLElement, () => {});
    const tab = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
    document.body.dispatchEvent(tab);
    expect(tab.defaultPrevented).toBe(true);
    expect(document.activeElement?.textContent).toBe("Close");
    close();
  });

  it.each(["", "?window=widget", "?window=quick", "?window=settings", "?window=agenda", "?window=alert"])("at '%s' keeps a press with the control where it began", async (search) => {
    await open(search);
    const held = new KeyboardEvent("keydown", { key: "Enter", repeat: true, bubbles: true, cancelable: true });
    document.body.dispatchEvent(held);
    expect(held.defaultPrevented).toBe(true);
  });

  it.each(["", "?window=widget", "?window=quick", "?window=settings", "?window=agenda", "?window=alert"])("at '%s' keeps the keys of an input method from every handler", async (search) => {
    await open(search);
    const heard = vi.fn();
    const field = document.body.appendChild(document.createElement("input"));
    field.addEventListener("keydown", heard);
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, isComposing: true }));
    expect(heard).not.toHaveBeenCalled();
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(heard).toHaveBeenCalledOnce();
  });

  it("sets up the looks, the language and the date format before the first render; only the main window tells Rust the language, the tray palette and whether its background is solid and cleans up after removed subscriptions", async () => {
    mocks.render.mockImplementation(() => mocks.setup.push("render"));
    await open("");
    expect(mocks.setup).toEqual([
      "catchUnhandled",
      "readTheme",
      "applyTheme(dark)",
      "followTheme",
      "startingAppearance(readFirstRun)",
      "answered",
      "applyAppearance(soft)",
      "followAppearance",
      "followUiSound",
      "answerQuit",
      "initGlass",
      "followLang",
      "followFormat",
      "syncLangToRust",
      "syncTrayIcon(soft)",
      "syncSolidMain(soft)",
      "dropRemovedFeeds",
      "readMine",
      "render",
    ]);
    mocks.setup.length = 0;
    await open("?window=widget");
    expect(mocks.setup).not.toContain("syncLangToRust");
    expect(mocks.setup).not.toContain("syncTrayIcon(soft)");
    expect(mocks.setup).not.toContain("syncSolidMain(soft)");
    expect(mocks.setup).not.toContain("dropRemovedFeeds");
    expect(mocks.setup).not.toContain("readMine");
    expect(mocks.setup).toContain("followLang");
    expect(mocks.setup).toContain("followFormat");
    expect(mocks.setup).toContain("answerQuit");
  });

  it("opens the main window also when the waiting deletions are not read", async () => {
    mocks.isMineShut = true;
    await open("");
    mocks.isMineShut = false;
    expect(mocks.setup).toContain("readMine");
    expect(mocks.render).toHaveBeenCalled();
  });

  it("draws the same window again in place when the language or a format changes", async () => {
    const { Root } = await open("?window=widget");
    const i18n = await import("./shared/i18n");
    i18n.saveFormatSetting({ timeFormat: i18n.uses12h() ? "24h" : "12h" });
    expect(mocks.createRoot).toHaveBeenCalledOnce();
    expect(mocks.render).toHaveBeenCalledTimes(2);
    const drawn = mocks.render.mock.calls.map(([strict]) => strict.props.children as ReactElement<{ children: ReactElement }>);
    expect(drawn[1].props.children.type).toBe(Root);
    expect(drawn[1]).not.toBe(drawn[0]);
    expect(drawn[1].props.children).not.toBe(drawn[0].props.children);
    expect(drawn.map((b) => [b.key, b.props.children.key])).toEqual([[null, null], [null, null]]);
    localStorage.clear();
  });

  it("breaks on purpose at ?crash=1 in development, so autotests can see the error screen", async () => {
    vi.stubEnv("DEV", true);
    const { Root, compact } = await open("?window=widget&crash=1");
    expect(compact).toBe(true);
    expect(Root).not.toBe(mocks.Widget);
    expect(() => (Root as () => never)()).toThrow("test crash (?crash=1)");
  });

  it("never breaks on purpose in a release build", async () => {
    vi.stubEnv("DEV", false);
    expect((await open("?crash=1")).Root).toBe(mocks.App);
  });

  it("draws the window as usual in development without ?crash", async () => {
    vi.stubEnv("DEV", true);
    expect((await open("?window=quick")).Root).toBe(mocks.QuickWindow);
  });
});

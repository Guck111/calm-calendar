// @vitest-environment jsdom
// The main window with its real parts: what it shows for each sign-in state, and its timers, bus messages and hotkeys.
// Replaced are Rust, the messages between windows, the statistics and what jsdom lacks
import { setCurrent } from "@/shared/api/active-account";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { allSettled, createWatch, fork, type Scope, type Unit } from "effector";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { $editingClient, $status, appStarted, clientEditCancelled, clientEditRequested, fetchStatusFx, sessionLost, $statusError, statusRetryClicked } from "@/model/auth";
import { fetchCalendarsFx } from "@/model/calendars";
import { connectionChanged, offlineText } from "@/model/connection";
import { deletionAnswered } from "@/model/deletions";
import { $draft, deleteRequested, draftOpened, editorClosed, eventMoved, moveFx, saveClicked, saveFx } from "@/model/editor";
import { scheduleAsked, windowsShown } from "@/model/schedule";
import { actionFailed, fetchEventsFx, refreshRequested, reloadRequested } from "@/model/events";
import { $ratingState } from "@/model/rating";
import { signInPanelRequested, tasksPanelRequested } from "@/model/sidebar";
import { scheduleTaskFx, taskDragStarted } from "@/model/task-drag";
import { quickFocusRequested } from "@/model/quick";
import { $tasks, taskOpened } from "@/model/tasks";
import { taskSavedElsewhere, tasksSyncDue, tasksWindowShown } from "@/model/tasks-reading";
import { tasksShareAsked } from "@/model/tasks-shared";
import { retryClicked, retryFx } from "@/model/sync";
import { $undo, undoDismissed } from "@/model/undo-bar";
import { $welcomeOpen } from "@/model/welcome";
import { $cursor, dayOpened, minuteTicked, nextClicked, prevClicked, todayClicked, viewChanged } from "@/model/view";
import type { AppError, EventDraft } from "@/shared/api/types";
import { setLang } from "@/shared/i18n";
import type { ViewMode } from "@/shared/lib/date";
import { CALENDARS, ME, MINE, appScope, event, renderIn } from "@/ui/app-scope.test-utils";
import { $weekNumbers } from "@/model/display";
import { $secondZone } from "@/model/zones";
import { ErrorBoundary } from "@/ui/ErrorBoundary";
import { openLayer } from "@/ui/layers";
import { App } from "./App";

vi.hoisted(() => {
  window.matchMedia ??= ((media: string) => ({ matches: false, media, addEventListener() {}, removeEventListener() {} })) as never;
});

const mocks = vi.hoisted(() => ({
  listeners: new Map<string, (payload: unknown) => void>(),
  track: vi.fn(),
  tauri: true,
  held: [] as { name: string; payload: unknown }[],
  invoke: vi.fn(async (_command: string): Promise<unknown> => undefined),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("@/shared/telemetry", async (real) => ({ ...(await real<object>()), track: mocks.track }));
vi.mock("@/shared/api/bus", async (real) => ({
  ...(await real<object>()),
  get inTauri() {
    return mocks.tauri;
  },
  subscribe: (name: string, handler: (payload: unknown) => void, listening?: () => void) => {
    mocks.listeners.set(name, handler);
    listening?.();
    return () => mocks.listeners.delete(name);
  },
}));

/** what Rust answers on an ordinary start; the rest is answered with nothing */
const RUST: Record<string, unknown> = {
  // nobody is signed in: the window shows its examples
  auth_status: { client_source: "build", accounts: [] },
  demo_generation: 0,
  demo_read: [0, null, 0],
  demo_write: true,
  first_run: false,
  get_desktop: { widget: false, on_top: false, autostart: false },
  get_settings: {},
  stats_notice: false,
  store_rating_available: false,
  take_held: [],
  update_found: null,
  update_not_installed: null,
  windows_languages: ["en-GB"],
};

/** the cards in the corner; one of them is on screen at a time */
const CARDS = ["What else Calm Calendar can do", "A new style: Calm", "이제 한국어를 지원합니다", "Enjoying Calm Calendar?"];
const signInScreen = () => screen.queryByRole("heading", { name: "Calm Calendar", level: 1 });
const sidePanel = () => screen.queryByRole("region", { name: "Calendars" });

beforeEach(() => {
  mocks.held = [];
  mocks.invoke.mockImplementation(async (command) => (command === "take_held" ? mocks.held.splice(0) : RUST[command]));
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  Object.defineProperty(document, "fonts", { value: new EventTarget(), configurable: true });
  setLang("en");
  localStorage.clear();
  window.history.replaceState(null, "", "/");
});
afterEach(() => {
  setCurrent(null);
  mocks.tauri = true;
  vi.unstubAllGlobals();
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  mocks.listeners.clear();
  document.body.innerHTML = "";
  setLang("ru");
});

/** every call of the given events, in order */
const watch = (scope: Scope, events: Record<string, Unit<unknown>>) => {
  const calls: [string, unknown][] = [];
  for (const [name, unit] of Object.entries(events)) createWatch({ unit, scope, fn: (p) => calls.push([name, p]) });
  return calls;
};

const signedInApp = async ({ view = "week" as ViewMode } = {}) => {
  const scope = await appScope();
  await allSettled(viewChanged, { scope, params: view });
  return scope;
};

const show = (scope: Scope) => renderIn(scope, <App />);

const DRAFT: EventDraft = {
  calendarId: MINE, title: "Lunch", allDay: false, startDate: "2026-11-19", endDate: "2026-11-19",
  startTime: "12:00", endTime: "13:00", location: "", description: "", recurrence: [],
};

it.each(["header", "toolbar"])("reports a real dismissal before opening Day through %s", async (via) => {
  const scope = fork();
  show(scope);
  await screen.findByRole("dialog", { name: "Sign in with Google" });
  expect(mocks.track).not.toHaveBeenCalledWith("demo_closed", {});
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  const calendar = within(screen.getByRole("main"));
  fireEvent.click(via === "header" ? calendar.getByRole("button", { current: "date" }) : calendar.getByRole("tab", { name: "Day" }));
  expect(mocks.track.mock.calls.filter(([name]) => name.startsWith("demo_"))).toEqual([["demo_closed", {}], ["demo_used", {}]]);
});

it("a saved event is told, one without a title too, and nothing before the first save", async () => {
  for (const [title, words] of [["Lunch", "Saved: Lunch"], ["", "Saved: (no title)"]]) {
    show(await appScope({ handlers: [[saveFx, async () => undefined]] }));
    send("open-draft", { ...DRAFT, title });
    expect(screen.queryByText(/^Saved/)).toBeNull();
    // a region that comes together with its text is often not read
    const silent = [...document.querySelectorAll("[aria-live]")].filter((region) => !region.textContent);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(silent).toContain(await screen.findByText(words));
    cleanup();
  }
});

it("rechecks the main session on expiry reported by another window", async () => {
  const scope = await signedInApp();
  const calls = watch(scope, { sessionLost });
  show(scope);
  send("auth-changed");
  send("auth-changed", {});
  expect(calls).toEqual([]);
  send("auth-changed", { expired: true });
  expect(calls).toEqual([["sessionLost", undefined]]);
});

describe("the preview", () => {
  const INTRO = "calm.demoIntro";
  const demoApp = () => appScope({ accounts: ["demo"], calendars: [] });
  const intro = () => screen.queryByRole("dialog", { name: "Sign in with Google" });
  const close = () => fireEvent.click(within(intro()!).getByRole("button", { name: "Close" }));

  it("opens under the sign-in card once and is labeled as an example", async () => {
    const scope = await demoApp();
    const { unmount } = show(scope);
    expect(intro()).toBeTruthy();
    close();
    expect(intro()).toBeNull();
    const calendar = within(screen.getByRole("main"));
    const toolbar = calendar.getByRole("tablist", { name: "View" });
    const bar = calendar.getByRole("button", { name: "This is an example · Sign in with Google" });
    const today = calendar.getByRole("button", { current: "date" });
    expect(toolbar.compareDocumentPosition(bar)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(bar.compareDocumentPosition(today)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    unmount();
    show(scope);
    expect(intro()).toBeNull();
  });

  it("comes back from the bar above the calendar, wherever the side panel is", async () => {
    localStorage.setItem(INTRO, "true");
    show(await demoApp());
    expect(intro()).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "This is an example · Sign in with Google" }));
    expect(intro()).toBeTruthy();
  });

  it("closes the card with Esc, and with no other key", async () => {
    show(await demoApp());
    press("Enter");
    expect(intro()).toBeTruthy();
    press("Escape");
    expect(intro()).toBeNull();
    press("Escape");
    expect(mocks.track.mock.calls.filter(([name]) => name === "demo_closed")).toHaveLength(1);
  });

  it("Esc closes only the card: a draft that came from quick add meanwhile stays under it", async () => {
    const scope = await demoApp();
    show(scope);
    send("open-draft", { ...DRAFT, calendarId: "demo\u0000sample" });
    expect(scope.getState($draft)?.title).toBe("Lunch");
    press("Escape");
    expect(intro()).toBeNull();
    expect(scope.getState($draft)?.title).toBe("Lunch");
    expect(document.activeElement).toBe(screen.getByDisplayValue("Lunch"));
    press("Escape");
    expect(scope.getState($draft)).toBeNull();
  });

  it("gives the keyboard the bar that brings the card back once the card closes", async () => {
    show(await demoApp());
    const bar = () => screen.getByRole("button", { name: "This is an example · Sign in with Google" });
    press("Escape");
    expect(document.activeElement).toBe(bar());
    fireEvent.click(bar());
    expect(document.activeElement).not.toBe(bar());
    close();
    expect(document.activeElement).toBe(bar());
    cleanup();
    show(await demoApp());
    expect(intro()).toBeNull();
    expect(document.activeElement).toBe(document.body);
  });

  it("a sign-in from the open card takes the bar away with it", async () => {
    let email = "demo";
    const scope = fork({ handlers: [
      [fetchStatusFx, async () => ({ clientSource: "build", accounts: [{ email, signedIn: true, features: [] }] })],
      [fetchCalendarsFx, async () => ({ calendars: [], failed: [], lost: [] })],
    ] as never });
    await allSettled(fetchStatusFx, { scope });
    show(scope);
    expect(intro()).toBeTruthy();
    email = "me@example.com";
    await act(() => allSettled(fetchStatusFx, { scope }));
    expect(intro()).toBeNull();
    expect(screen.queryByRole("button", { name: /This is an example/ })).toBeNull();
  });

  it("switches off everything under the open card: the hotkeys, Ctrl+K and the focus", async () => {
    const scope = await demoApp();
    const calls = watch(scope, { viewChanged });
    const { container } = show(scope);
    const app = container.querySelector("main")!.parentElement!;
    press("d");
    press("k", { ctrlKey: true });
    press("?");
    expect(calls).toEqual([]);
    expect(app.hasAttribute("inert")).toBe(true);
    expect(screen.getAllByRole("dialog", { hidden: true })).toEqual([intro()]);
    close();
    press("d");
    expect(calls).toEqual([["viewChanged", "day"]]);
    expect(app.hasAttribute("inert")).toBe(false);
    expect(openWindows()).toEqual(["Commands", "Keyboard shortcuts"]);
  });

  it("Esc gives up a change of the client begun on the open card", async () => {
    const scope = await demoApp();
    show(scope);
    await act(() => allSettled(clientEditRequested, { scope }));
    press("Escape");
    expect(scope.getState($editingClient)).toBe(false);
    expect(mocks.track).not.toHaveBeenCalledWith("demo_closed", {});
  });

  it("focuses × unless a client is to be entered: then the first field takes the focus", async () => {
    show(await demoApp());
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Close" }));
    cleanup();
    localStorage.setItem(INTRO, "true");
    const scope = await demoApp();
    show(scope);
    await act(() => allSettled(clientEditRequested, { scope }));
    expect(document.activeElement).toBe(within(intro()!).getAllByRole("textbox")[0]);
  });

  it("listens to the other windows when the status comes after the window, and leaves the card for the next start until it is closed", async () => {
    const scope = fork({ handlers: [
      [fetchStatusFx, async () => ({ clientSource: "build", accounts: [{ email: "demo", signedIn: true, features: [] }] })],
      [fetchCalendarsFx, async () => ({ calendars: [], failed: [], lost: [] })],
    ] as never });
    const calls = watch(scope, { signInPanelRequested, draftOpened });
    show(scope);
    expect(await screen.findByRole("dialog")).toBeTruthy();
    expect(localStorage.getItem(INTRO)).toBeNull();
    const draft = { ...DRAFT, calendarId: "demo\u0000sample" };
    send("open-sign-in");
    send("open-draft", draft);
    expect(calls).toEqual([["signInPanelRequested", undefined], ["draftOpened", draft]]);
    close();
    expect(localStorage.getItem(INTRO)).toBe("true");
  });

  it("does not use up the card for someone signed in", async () => {
    show(await signedInApp());
    press("Escape");
    expect(localStorage.getItem(INTRO)).toBeNull();
  });

  it("brings the card back to change the client, and closing it gives the change up", async () => {
    localStorage.setItem(INTRO, "true");
    const scope = await demoApp();
    const calls = watch(scope, { clientEditCancelled });
    show(scope);
    expect(intro()).toBeNull();
    await act(() => allSettled(clientEditRequested, { scope }));
    expect(intro()).toBeTruthy();
    close();
    expect(intro()).toBeNull();
    expect(scope.getState($editingClient)).toBe(false);
    expect(calls).toHaveLength(1);
    expect(mocks.track).not.toHaveBeenCalledWith("demo_closed", {});
  });

  it("closing the card with no client being changed cancels nothing", async () => {
    const scope = await demoApp();
    const calls = watch(scope, { clientEditCancelled });
    show(scope);
    close();
    expect(calls).toEqual([]);
  });

  it("shows the sign-in panel when another window asks, and only in the preview", async () => {
    const scope = await demoApp();
    const calls = watch(scope, { signInPanelRequested });
    const { unmount } = show(scope);
    send("open-sign-in");
    expect(calls).toEqual([["signInPanelRequested", undefined]]);
    unmount();
    expect(mocks.listeners.size).toBe(0);
    show(await signedInApp());
    expect(mocks.listeners.has("open-sign-in")).toBe(false);
  });
});

describe("an expired sign-in", () => {
  const account = (signedIn: boolean) => ({ clientSource: "build", accounts: [{ email: ME, signedIn, features: [] }] });
  const expiringApp = async (handlers: [unknown, unknown][] = []) => {
    let signedIn = true;
    const scope = await appScope({ handlers: [[fetchStatusFx, async () => account(signedIn)], ...handlers] });
    show(scope);
    const setSignedIn = async (next: boolean) => {
      signedIn = next;
      await act(() => allSettled(fetchStatusFx, { scope }));
    };
    return { scope, setSignedIn, expire: () => (signedIn = false) };
  };

  it("asks to sign in and shows no examples", async () => {
    const { setSignedIn } = await expiringApp();
    await setSignedIn(false);
    expect(signInScreen()).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(sidePanel()).toBeNull();
  });

  it("keeps a draft sent by quick add until the new sign-in", async () => {
    const { scope, setSignedIn } = await expiringApp();
    await setSignedIn(false);
    send("open-draft", DRAFT);
    await setSignedIn(true);
    expect(scope.getState($draft)).toMatchObject(DRAFT);
  });

  it("the reason a move failed waits for the new sign-in", async () => {
    const { scope, setSignedIn, expire } = await expiringApp([
      [moveFx, async () => Promise.reject({ kind: "not_signed_in", message: "Please sign in again" })],
    ]);
    expire();
    const moved = event();
    await act(() => allSettled(eventMoved, { scope, params: { event: moved, start: moved.end, end: new Date(+moved.end + 1) } }));
    expect(signInScreen()).toBeTruthy();
    await setSignedIn(true);
    expect(screen.getAllByRole("status")[0].textContent).toContain("Please sign in again");
  });

  it("the form whose save was refused waits with its text and the reason for the new sign-in", async () => {
    const { scope, setSignedIn, expire } = await expiringApp([
      [saveFx, async () => Promise.reject({ kind: "not_signed_in", message: "Please sign in again" })],
    ]);
    const form = () => screen.queryByDisplayValue("Lunch");
    await act(() => allSettled(draftOpened, { scope, params: DRAFT }));
    expire();
    await act(() => allSettled(saveClicked, { scope }));
    expect(signInScreen()).toBeTruthy();
    await setSignedIn(true);
    expect(form()).toBeTruthy();
    expect(screen.getByText("Please sign in again")).toBeTruthy();
  });

  it("says once that the accounts could not be read: on the open sign-in card, then in the bar above the calendar", async () => {
    const locked = async () => Promise.reject({ kind: "unavailable", message: "file locked" });
    const scope = await appScope({ accounts: ["demo"], calendars: [], handlers: [[fetchStatusFx, locked], [retryFx, async () => Promise.reject(new Error("no retry here"))]] });
    show(scope);
    await act(async () => void (await allSettled(sessionLost, { scope })));
    expect(scope.getState($statusError)).toBe("file locked");
    const signIn = within(screen.getByRole("dialog", { name: "Sign in with Google" }));
    expect(screen.getAllByText("file locked")).toEqual([signIn.getByText("file locked")]);
    fireEvent.click(signIn.getByRole("button", { name: "Close" }));
    expect(screen.getAllByText("file locked")).toEqual([within(screen.getByRole("status")).getByText("file locked")]);
  });

  it("says that the accounts could not be read after a new sign-in, instead of asking to sign in without a word", async () => {
    let locked = false;
    const { scope, setSignedIn } = await expiringApp([
      [fetchStatusFx, async () => {
        if (locked) throw { kind: "unavailable", message: "file locked" };
        return account(false);
      }],
      [retryFx, () => new Promise(() => {})],
    ]);
    await setSignedIn(false);
    expect(signInScreen()).toBeTruthy();
    locked = true;
    act(() => void allSettled(sessionLost, { scope }));
    expect((await screen.findByRole("alert")).textContent).toContain("file locked");
    locked = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(signInScreen()).toBeTruthy());
  });

  it("the reason a save failed under a closed form waits for the new sign-in", async () => {
    let refuse = (_: unknown) => {};
    const { scope, setSignedIn, expire } = await expiringApp([
      [saveFx, () => new Promise((_, reject) => (refuse = reject))],
    ]);
    await act(() => allSettled(draftOpened, { scope, params: DRAFT }));
    act(() => void allSettled(saveClicked, { scope }));
    act(() => void allSettled(editorClosed, { scope }));
    expire();
    await act(async () => {
      refuse({ kind: "not_signed_in", message: "Please sign in again" });
      await allSettled(scope);
    });
    expect(signInScreen()).toBeTruthy();
    await setSignedIn(true);
    expect(screen.getAllByRole("status")[0].textContent).toContain("Please sign in again");
  });
});

describe("the arrow keys on the events", () => {
  const focusFirst = () => {
    const main = document.createElement("main");
    const block = document.createElement("button");
    block.dataset.eventKey = "k";
    block.getBoundingClientRect = () => ({ width: 100, height: 40 }) as DOMRect;
    main.append(block);
    document.body.append(main);
    press("ArrowDown");
    return document.activeElement === block;
  };

  it("work in the preview and not on the sign-in screen", async () => {
    localStorage.setItem("calm.demoIntro", "true");
    show(await appScope({ accounts: ["demo"], calendars: [] }));
    expect(focusFirst()).toBe(true);
    cleanup();
    document.body.innerHTML = "";
    const scope = signedOut();
    await allSettled(fetchStatusFx, { scope });
    show(scope);
    expect(focusFirst()).toBe(false);
  });
});

const signedOut = () =>
  fork({
    handlers: [
      [fetchStatusFx, async () => ({ clientSource: "build", accounts: [] })],
      [fetchCalendarsFx, async () => ({ calendars: CALENDARS, failed: [], lost: [] })],
    ] as never,
  });

const send = (name: string, payload?: unknown) => act(() => mocks.listeners.get(name)!(payload));

/** the requests Google got: the method, the calendar or the event, the title */
const requests = () =>
  (mocks.invoke.mock.calls as unknown as [string, { method: string; path: string; body?: { summary: string; id: string } }][])
    .filter(([command]) => command === "google_request")
    .map(([, { method, path, body }]) => [method, path, ...(body ? [body.summary, body.id] : [])]);
const LUNCH_ADDED = ["POST", expect.stringMatching(/\/events$/), "Lunch", "abc12"];

/** Ctrl+K and "?": the windows each of them opens, closed again */
const openWindows = () =>
  ["k", "?"].flatMap((key) => {
    press(key, { ctrlKey: key === "k" });
    const names = screen.queryAllByRole("dialog").map((dialog) => dialog.getAttribute("aria-label"));
    press("Escape");
    return names;
  });

const press = (key: string, init: KeyboardEventInit = {}, target: Element = document.body) =>
  fireEvent.keyDown(target, { key, code: key.length === 1 ? `Key${key.toUpperCase()}` : key, ...init });

describe("what the window shows", () => {
  it("a blank splash while the sign-in status is on its way", async () => {
    const scope = fork({ handlers: [[fetchStatusFx, () => new Promise(() => {})]] as never });
    const calls = watch(scope, { appStarted });
    mocks.invoke.mockImplementation(async (command) => ({ ...RUST, update_found: "0.99.0" })[command]);
    const { container } = show(scope);
    expect(calls).toEqual([["appStarted", undefined]]);
    // an update waits for the first screen too
    await act(() => new Promise((done) => setTimeout(done)));
    expect(container.textContent).toBe("");
    expect(container.firstElementChild).not.toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says when the status could not be read and asks again on Retry", async () => {
    let fails = true;
    const scope = fork({
      handlers: [
        [
          fetchStatusFx,
          async () => {
            if (fails) throw new Error("keyring locked");
            return { clientSource: "build", accounts: [] };
          },
        ],
      ] as never,
    });
    const calls = watch(scope, { statusRetryClicked });
    show(scope);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Something went wrong");
    expect(alert.textContent).toContain("keyring locked");

    fails = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(calls).toEqual([["statusRetryClicked", undefined]]);
    await waitFor(() => expect(signInScreen()).toBeTruthy());
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("the sign-in screen when no account is signed in", async () => {
    const scope = signedOut();
    await allSettled(fetchStatusFx, { scope });
    show(scope);
    expect(signInScreen()).toBeTruthy();
    expect(sidePanel()).toBeNull();
  });

  it("offers an update on the sign-in screen too: a sign-in the next version fixes is not a dead end", async () => {
    const scope = signedOut();
    await allSettled(fetchStatusFx, { scope });
    show(scope);
    send("update-found", "0.99.0");
    expect(screen.getByRole("complementary", { name: "Version 0.99.0 is out" })).toBeTruthy();
  });

  it("the calendar with all its parts once signed in", async () => {
    const lunch = event({ title: "Lunch" });
    const task = { key: "list\u0000task", id: "task", listId: "list", account: ME, title: "Call", completed: false, position: "1" };
    const scope = await signedInApp();
    show(scope);
    expect(signInScreen()).toBeNull();
    expect(sidePanel()).toBeTruthy();
    expect(screen.getByRole("tablist", { name: "View" })).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe("");
    expect(openWindows()).toEqual(["Commands", "Keyboard shortcuts"]);
    send("update-found", "0.99.0");
    expect(screen.getByRole("complementary", { name: "Version 0.99.0 is out" })).toBeTruthy();
    send("open-draft", DRAFT);
    expect(within(screen.getByRole("dialog", { name: "New event" })).getByDisplayValue("Lunch")).toBeTruthy();
    press("Escape");
    act(() => void allSettled(deleteRequested, { scope, params: { scope: "this", event: lunch } }));
    expect(screen.getByRole("button", { name: "Undo" })).toBeTruthy();
    act(() => void allSettled(taskDragStarted, { scope, params: task }));
    expect(screen.getByText("Call")).toBeTruthy();
  });

  it.each([
    [CARDS[0], { welcome: true }],
    [CARDS[1], { calm: true }],
    [CARDS[2], { rust: { windows_languages: ["ko-KR"] } }],
    [CARDS[3], { rust: { store_rating_available: true } }],
  ])("the card “%s” in the corner once signed in, and not among the examples", async (name, due: { welcome?: boolean; calm?: boolean; rust?: object }) => {
    const answers: Record<string, unknown> = { ...RUST, ...due.rust };
    mocks.invoke.mockImplementation(async (command) => answers[command]);
    const shown = async (account: string) => {
      localStorage.clear();
      localStorage.setItem("calm.calmHint", String(due.calm ?? false));
      show(await appScope({ accounts: [account], values: [[$welcomeOpen, due.welcome ?? false], [$ratingState, { since: "2026-01-01", answered: false }]] }));
      // each card is decided by an answer of Rust
      await act(() => new Promise((done) => setTimeout(done)));
      const names = CARDS.filter((title) => screen.queryByRole("complementary", { name: title }));
      cleanup();
      return names;
    };
    expect(await shown(ME)).toEqual([name]);
    expect(await shown("demo")).toEqual([]);
  });

  it.each([
    ["day", 1, true],
    ["week", 7, true],
    ["month", 42, false],
    ["agenda", 0, false],
  ] as const)("the %s view: %i days to choose from, with hours: %s", async (view, days, hasHours) => {
    show(await signedInApp({ view }));
    const calendar = within(screen.getByRole("main"));
    expect(calendar.queryAllByRole("button", { name: /^\w+day, / })).toHaveLength(days);
    expect(calendar.queryAllByText(/^\d+(:00)?\s?[AP]M$/).length > 0).toBe(hasHours);
    // the schedule has neither: it says that it has no events
    expect(calendar.queryByText("No events on these days") !== null).toBe(view === "agenda");
  });
});

describe("the bar above the calendar", () => {
  it("shows a load error with Retry, which waits while loading", async () => {
    let held: Promise<void> | undefined;
    let release = () => {};
    let failing = false;
    const loadCalendars = async () => {
      await held;
      if (failing) throw { kind: "network", message: "Could not load" };
      return { calendars: CALENDARS, failed: [], lost: [] };
    };
    const noRetry = async () => {
      throw new Error("no retries in this test");
    };
    const scope = await appScope({ handlers: [[fetchCalendarsFx, loadCalendars], [retryFx, noRetry]] });
    const calls = watch(scope, { retryClicked });
    show(scope);
    failing = true;
    await act(() => allSettled(refreshRequested, { scope }));
    expect(screen.getByRole("status").textContent).toBe("Could not loadRetry");

    held = new Promise<void>((done) => (release = done));
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(calls).toEqual([["retryClicked", undefined]]);
    const retrying = screen.getByRole("button", { name: "Trying again…" }) as HTMLButtonElement;
    expect(retrying.disabled).toBe(true);

    await act(async () => {
      release();
      await allSettled(scope);
    });
    expect((screen.getByRole("button", { name: "Retry" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("says the calendar is offline when no error covers it", async () => {
    const scope = await signedInApp();
    show(scope);
    const since = new Date(2026, 10, 11, 9, 5).getTime();
    await act(() => allSettled(connectionChanged, { scope, params: since }));
    expect(screen.getByRole("status").textContent).toBe(`${offlineText(since)}Retry`);

    await act(() => allSettled(actionFailed, { scope, params: "Could not save" }));
    expect(screen.getAllByRole("status").map((bar) => bar.textContent)).toEqual([
      "Could not saveClose",
      `${offlineText(since)}Retry`,
    ]);
  });

  const LOST: AppError = { kind: "network", message: "offline. The event may have been added", draft: { creation: { id: "a1", calendarId: MINE, tried: [] } } };
  it.each<[string, AppError, Partial<EventDraft>, string]>([
    ["a new event without an answer: it may be there", LOST, {}, LOST.message],
    ["a refusal: the change is not there", { kind: "google", message: "403" }, {}, "Couldn't change the event: 403"],
    ["a split of a series without an answer: as before", LOST, { id: "e1" }, `Couldn't change the event: ${LOST.message}`],
  ])("a save failed after its form was closed, %s", async (_, error, over, text) => {
    let fail!: () => void;
    const scope = await appScope({ handlers: [[saveFx, () => new Promise((_ok, no) => (fail = () => no(error)))]] });
    show(scope);
    const saving = allSettled(saveFx, { scope, params: { draft: { ...DRAFT, ...over }, scope: "this" } }).catch(() => {});
    await act(async () => void allSettled(editorClosed, { scope }));
    fail();
    await act(() => saving);
    expect(screen.getAllByRole("status").map((bar) => bar.textContent)).toContain(`${text}Close`);
  });

  it("a task dropped on a time, and the answer to its event is lost: the reason does not say that there is no event", async () => {
    const task = { key: "list\u0000task", id: "task", listId: "list", account: ME, title: "Call", completed: false, position: "1" };
    const scope = await appScope({ handlers: [[scheduleTaskFx, async () => Promise.reject(LOST)]] });
    show(scope);
    await act(() => allSettled(scheduleTaskFx, { scope, params: { draft: DRAFT, task, day: "2026-11-19" } }).then(() => {}));
    expect(screen.getAllByRole("status").map((bar) => bar.textContent)).toContain(`${LOST.message}Close`);
  });

  it("shows a failed action above a load error, with Close instead of Retry", async () => {
    let failing = false;
    const loadCalendars = async () => {
      if (failing) throw { kind: "network", message: "Could not load" };
      return { calendars: CALENDARS, failed: [], lost: [] };
    };
    const noRetry = async () => {
      throw new Error("no retries in this test");
    };
    const scope = await appScope({ handlers: [[fetchCalendarsFx, loadCalendars], [retryFx, noRetry]] });
    const calls = watch(scope, { retryClicked });
    show(scope);
    failing = true;
    await act(() => allSettled(refreshRequested, { scope }));
    await act(() => allSettled(actionFailed, { scope, params: "Could not delete" }));
    expect(screen.getAllByRole("status").map((bar) => bar.textContent)).toEqual([
      "Could not deleteClose",
      "Could not loadRetry",
    ]);

    await act(async () => {
      fireEvent.click(within(screen.getAllByRole("status")[0]).getByRole("button", { name: "Close" }));
      await allSettled(scope);
    });
    expect(screen.getByRole("status").textContent).toBe("Could not loadRetry");
    expect(calls).toEqual([]);
  });
});

describe("messages from other windows", () => {
  it.each([["demo", "me@example.com"], ["me@example.com", "demo"]])("ignores delayed drafts and task completions after switching from %s to %s", async (old, current) => {
    const task = { key: "list\u0000task", id: "task", listId: "list", account: current, title: "Call", completed: false, position: "1" };
    const scope = await appScope({ accounts: [current], calendars: [], values: [[$tasks, [task]]] });
    const calls = watch(scope, { dayOpened, draftOpened, taskSavedElsewhere });
    show(scope);
    const deliver = (account: string) => {
      const draft = { ...DRAFT, calendarId: account + "\u0000sample", startDate: "2027-01-19", endDate: "2027-01-19" };
      const ticked = { ...task, account, completed: true };
      send("open-draft", draft);
      send("tasks-changed", { from: "widget", task: ticked });
      return { draft, ticked };
    };
    const cursor = scope.getState($cursor);
    deliver(old);
    expect(calls).toEqual([]);
    expect(scope.getState($cursor)).toEqual(cursor);
    expect(scope.getState($draft)).toBeNull();
    expect(scope.getState($tasks)).toEqual([task]);
    const { draft, ticked } = deliver(current);
    expect(scope.getState($cursor)).toEqual(new Date(2027, 0, 19));
    expect(scope.getState($draft)).toMatchObject(draft);
    expect(scope.getState($tasks)).toEqual([ticked]);
  });

  it("opens the day from the address", async () => {
    window.history.replaceState(null, "", "/?date=2026-11-20");
    const scope = await signedInApp();
    const calls = watch(scope, { dayOpened });
    show(scope);
    expect(calls).toEqual([["dayOpened", new Date(2026, 10, 20)]]);
  });

  it("opens nothing without a date in the address", async () => {
    window.history.replaceState(null, "", "/?window=main");
    const scope = await signedInApp();
    const calls = watch(scope, { dayOpened });
    show(scope);
    expect(calls).toEqual([]);
  });

  it("opens a day, or a draft on its day, sent by the widget", async () => {
    const scope = await signedInApp();
    const calls = watch(scope, { dayOpened, draftOpened });
    show(scope);
    send("open-date", { date: "2026-11-18" });
    const draft = { ...DRAFT, calendarId: CALENDARS[0].id };
    send("open-draft", draft);
    expect(calls).toEqual([
      ["dayOpened", new Date(2026, 10, 18)],
      ["dayOpened", new Date(2026, 10, 19)],
      ["draftOpened", draft],
    ]);
  });

  it("reads all again after a change in the settings", async () => {
    const scope = await signedInApp();
    const calls = watch(scope, { reloadRequested });
    show(scope);
    send("events-changed");
    expect(calls).toEqual([["reloadRequested", undefined]]);
  });

  it("reads the events of the small windows on screen, sends them when asked, and reads all again when one asks for it", async () => {
    const scope = await signedInApp();
    const calls = watch(scope, { windowsShown, scheduleAsked, refreshRequested });
    show(scope);
    calls.length = 0;
    send("windows-shown", { widget: true, agenda: false, number: 1 });
    send("events-asked", { month: "2026-12-01" });
    send("refresh-asked");
    expect(calls).toEqual([
      ["windowsShown", { widget: true, agenda: false, number: 1 }],
      ["scheduleAsked", { month: "2026-12-01" }],
      ["refreshRequested", undefined],
    ]);
  });

  it("goes on for the small windows when the calendar fails to draw: reads again, sends them the events, adds what they ask for", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    vi.spyOn(console, "error").mockImplementation(() => {});
    const scope = await signedInApp();
    // the grid cannot be drawn without it
    vi.stubGlobal("ResizeObserver", undefined);
    renderIn(scope, <ErrorBoundary><App /></ErrorBoundary>);
    expect(screen.getByRole("alert").textContent).toContain("Restart window");
    const calls = watch(scope, { windowsShown, scheduleAsked, refreshRequested, viewChanged });
    send("windows-shown", { widget: true, agenda: false, number: 1 });
    send("events-asked", {});
    const asked = { id: "1", at: Date.now(), draft: { ...DRAFT, creation: { id: "abc12", calendarId: MINE, tried: [] } } };
    send("event-asked", asked);
    act(() => void vi.advanceTimersByTime(5 * 60_000));
    fireEvent.keyDown(document.body, { code: "KeyM", key: "m" });
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(requests()).toContainEqual(LUNCH_ADDED);
    expect(calls).toEqual([
      ["windowsShown", { widget: true, agenda: false, number: 1 }],
      ["scheduleAsked", {}],
      ["refreshRequested", undefined],
    ]);
  });

  it("opens what was asked of it while its page was not there, once the calendar is on screen", async () => {
    const scope = signedOut();
    const calls = watch(scope, { dayOpened, draftOpened, tasksPanelRequested });
    mocks.held = [{ name: "open-date", payload: { date: "2026-11-20" } }, { name: "open-draft", payload: DRAFT }, { name: "open-tasks", payload: {} }, { name: "theme-changed", payload: null }];
    show(scope);
    await act(() => allSettled(scope));
    expect(calls).toEqual([]);
    await act(() => allSettled(fetchStatusFx, { scope, params: undefined }));
    expect(calls).toEqual([]);
    cleanup();

    const signedIn = await signedInApp();
    const opened = watch(signedIn, { dayOpened, draftOpened, tasksPanelRequested });
    show(signedIn);
    await act(() => allSettled(signedIn));
    expect(opened).toEqual([
      ["dayOpened", new Date(2026, 10, 20)],
      ["dayOpened", new Date(2026, 10, 19)],
      ["draftOpened", expect.objectContaining({ title: "Lunch", calendarId: MINE })],
      ["tasksPanelRequested", undefined],
    ]);
  });

  it("keeps to what came to it while something older was on its way from Rust, and opens the older draft after the newer", async () => {
    let answer = (_: unknown) => {};
    mocks.invoke.mockImplementation((command) => new Promise((done) => (command === "take_held" ? (answer = done) : done(RUST[command]))));
    const scope = await signedInApp();
    show(scope);
    send("open-draft", { ...DRAFT, title: "newer" });
    await act(async () => answer([{ name: "open-draft", payload: { ...DRAFT, title: "older" } }]));
    expect(scope.getState($draft)?.title).toBe("newer");
    act(() => void allSettled(editorClosed, { scope }));
    expect(scope.getState($draft)?.title).toBe("older");
    cleanup();

    const days = await signedInApp();
    show(days);
    send("open-date", { date: "2026-11-25" });
    await act(async () => answer([{ name: "open-date", payload: { date: "2026-11-20" } }]));
    expect(days.getState($cursor)).toEqual(new Date(2026, 10, 25));
  });

  it("opens a draft once that came while the sign-in was still read, though Rust held it too", async () => {
    const scope = signedOut();
    const calls = watch(scope, { draftOpened });
    show(scope);
    await act(() => allSettled(scope));
    send("open-draft", DRAFT);
    send("open-draft", { ...DRAFT, title: "Gym" });
    mocks.held = [{ name: "open-draft", payload: DRAFT }];
    await act(() => allSettled($status, { scope, params: { clientSource: "build", accounts: [{ email: ME, signedIn: true, features: [] }] } }));
    expect(mocks.held).toEqual([]);
    act(() => void allSettled(editorClosed, { scope }));
    expect(scope.getState($draft)?.title).toBe("Gym");
    act(() => void allSettled(editorClosed, { scope }));
    expect(calls).toHaveLength(2);
    expect(scope.getState($draft)).toBeNull();
  });

  it("opens both drafts when the second came between two listeners, to Rust alone", async () => {
    const scope = signedOut();
    show(scope);
    await act(() => allSettled(scope));
    send("open-draft", DRAFT);
    mocks.held = [{ name: "open-draft", payload: { ...DRAFT, title: "Gym" } }];
    await act(() => allSettled($status, { scope, params: { clientSource: "build", accounts: [{ email: ME, signedIn: true, features: [] }] } }));
    expect(scope.getState($draft)?.title).toBe("Lunch");
    act(() => void allSettled(editorClosed, { scope }));
    expect(scope.getState($draft)?.title).toBe("Gym");
  });

  it("opens a draft for the examples that came before the window knew it shows them", async () => {
    const scope = fork({ handlers: [[fetchStatusFx, () => new Promise(() => {})], [fetchCalendarsFx, async () => ({ calendars: [], failed: [], lost: [] })]] as never });
    show(scope);
    const draft = { ...DRAFT, calendarId: "demo\u0000sample" };
    send("open-draft", draft);
    mocks.held = [{ name: "open-draft", payload: draft }];
    await act(async () => void allSettled($status, { scope, params: { clientSource: "build", accounts: [{ email: "demo", signedIn: true, features: [] }] } }));
    await waitFor(() => expect(scope.getState($draft)?.title).toBe("Lunch"));
  });

  it("opens nothing it was asked for when it is gone before Rust answers", async () => {
    let answer = (_: unknown) => {};
    mocks.invoke.mockImplementation((command) => new Promise((done) => (command === "take_held" ? (answer = done) : done(RUST[command]))));
    const scope = await signedInApp();
    const calls = watch(scope, { dayOpened });
    show(scope);
    cleanup();
    await act(async () => answer([{ name: "open-date", payload: { date: "2026-11-20" } }]));
    expect(calls).toEqual([]);
  });

  it("takes a task ticked in the widget among the examples, once the window knows it shows them", async () => {
    const scope = fork({ handlers: [[fetchStatusFx, async () => ({ clientSource: "build", accounts: [{ email: "demo", signedIn: true, features: [] }] })], [fetchCalendarsFx, async () => ({ calendars: [], failed: [], lost: [] })]] as never });
    show(scope);
    await act(() => allSettled(scope));
    const calls = watch(scope, { taskSavedElsewhere });
    const task = { key: "list\u0000task", id: "task", listId: "list", account: "demo", title: "Call", completed: true, position: "1" };
    send("tasks-changed", { task });
    expect(calls).toEqual([["taskSavedElsewhere", task]]);
  });

  it("takes what was held only once it listens itself, and never in a browser", async () => {
    const heard: number[] = [];
    mocks.invoke.mockImplementation(async (command) => {
      if (command === "take_held") heard.push(["open-date", "open-draft", "open-tasks"].filter((name) => mocks.listeners.has(name)).length);
      return RUST[command];
    });
    show(await signedInApp());
    expect(heard).toEqual([3]);
    cleanup();
    mocks.tauri = false;
    show(await signedInApp());
    expect(heard).toEqual([3]);
  });

  it("asks Rust which small windows are on screen once it listens; in a browser there is nobody to ask", async () => {
    const asked = () => mocks.invoke.mock.calls.filter(([command]) => command === "ask_shown_windows").length;
    show(await signedInApp());
    expect(asked()).toBe(1);
    cleanup();
    mocks.tauri = false;
    show(await signedInApp());
    expect(asked()).toBe(1);
  });

  it("adds an event the widget or the quick add window asks for", async () => {
    show(await signedInApp());
    const asked = { id: "1", at: Date.now(), draft: { ...DRAFT, creation: { id: "abc12", calendarId: MINE, tried: [] } } };
    send("event-asked", asked);
    await waitFor(() => expect(requests()).toContainEqual(LUNCH_ADDED));
  });

  it.each([
    ["added", undefined, true],
    ["perhaps added, as the answer was lost", { kind: "network", message: "offline" }, true],
    ["refused", { kind: "google", message: "Google API 403: not allowed" }, false],
  ])("an event of a small window is %s: its calendar is read again unless it cannot be there, and the failure this window tells of stays", async (_, failure, isRead) => {
    const scope = await appScope({ handlers: [[fetchEventsFx, fetchEventsFx.use.getCurrent()]] });
    mocks.invoke.mockImplementation(async (...[command, request]: unknown[]) => {
      if (command !== "google_request") return RUST[command as string];
      if ((request as { method: string }).method === "POST" && failure) throw failure;
      return { items: [] };
    });
    show(scope);
    await act(() => allSettled(reloadRequested, { scope }));
    await act(() => allSettled(actionFailed, { scope, params: "Could not move" }));
    mocks.invoke.mockClear();
    send("event-asked", { id: "1", at: Date.now(), draft: { ...DRAFT, creation: { id: "abc12", calendarId: MINE, tried: [] } } });
    await act(() => allSettled(scope));
    expect(requests()[0]).toEqual(LUNCH_ADDED);
    expect(requests().slice(1).some(([method, path]) => method === "GET" && path === requests()[0][1])).toBe(isRead);
    expect(screen.getAllByRole("status").map((bar) => bar.textContent)).toContain("Could not moveClose");
  });

  it("shows a task ticked in the widget or the tray agenda as Google answered, sends them the tasks they ask for, and opens a task or the task panel they ask for", async () => {
    const scope = await signedInApp();
    const calls = watch(scope, { taskSavedElsewhere, tasksShareAsked, taskOpened, tasksPanelRequested });
    show(scope);
    const ticked = { key: "list\u0000task", id: "task", listId: "list", account: "me@gmail.com", title: "Call", completed: true, position: "1" };
    send("tasks-changed", { from: "main" });
    send("tasks-changed", { from: "widget", task: ticked });
    send("tasks-asked");
    send("open-tasks", { key: "list\u0000task" });
    send("open-tasks", {});
    expect(calls).toEqual([
      ["taskSavedElsewhere", ticked],
      ["tasksShareAsked", undefined],
      ["taskOpened", "list\u0000task"],
      // opening a task brings the task panel on screen
      ["tasksPanelRequested", undefined],
      ["tasksPanelRequested", undefined],
    ]);
  });

  it("tells the statistics when the task panel is asked for", async () => {
    const scope = await signedInApp();
    show(scope);
    send("open-tasks", {});
    expect(mocks.track).toHaveBeenCalledWith("tasks_panel_opened", {});
  });

  it("a task asked for elsewhere does not open over a task with a wrong date: the panel comes on screen with that one", async () => {
    const scope = await signedInApp();
    const calls = watch(scope, { taskOpened, tasksPanelRequested });
    show(scope);
    const editor = document.createElement("form");
    editor.dataset.taskEditor = "";
    editor.appendChild(document.createElement("input")).setCustomValidity("wrong");
    document.body.append(editor);
    send("open-tasks", { key: "list\u0000task" });
    expect(calls).toEqual([["tasksPanelRequested", undefined]]);
    editor.remove();
  });

  it("rereads the display settings changed in the settings window", async () => {
    show(await signedInApp());
    localStorage.setItem("calm.weekNumbers", "true");
    localStorage.setItem("calm.secondZone", JSON.stringify({ enabled: true, zone: "Asia/Tokyo" }));
    send("display-changed");
    expect([$weekNumbers.getState(), $secondZone.getState()]).toEqual([true, "Asia/Tokyo"]);
    localStorage.clear();
    send("display-changed");
    expect([$weekNumbers.getState(), $secondZone.getState()]).toEqual([false, null]);
  });

  it("stops listening when closed", async () => {
    const { unmount } = show(await signedInApp());
    expect([...mocks.listeners.keys()].sort()).toEqual(["auth-changed", "display-changed", "event-asked", "events-asked", "events-changed", "open-date", "open-draft", "open-tasks", "refresh-asked", "tasks-asked", "tasks-changed", "update-found", "windows-shown"]);
    unmount();
    expect(mocks.listeners.size).toBe(0);
  });
});

describe("timers", () => {
  const fakeTime = (at: Date) => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    vi.setSystemTime(at);
  };

  it("ticks at each minute boundary", async () => {
    const scope = await signedInApp();
    const calls = watch(scope, { minuteTicked });
    fakeTime(new Date(2026, 10, 11, 12, 0, 40));
    const { unmount } = show(scope);
    act(() => void vi.advanceTimersByTime(19_999));
    expect(calls).toEqual([]);
    act(() => void vi.advanceTimersByTime(1));
    expect(calls).toEqual([["minuteTicked", new Date(2026, 10, 11, 12, 1)]]);
    act(() => void vi.advanceTimersByTime(60_000));
    expect(calls.at(-1)).toEqual(["minuteTicked", new Date(2026, 10, 11, 12, 2)]);
    unmount();
    act(() => void vi.advanceTimersByTime(120_000));
    expect(calls).toHaveLength(2);
  });

  it("does not tick after closing before the first minute", async () => {
    const scope = await signedInApp();
    const calls = watch(scope, { minuteTicked });
    fakeTime(new Date(2026, 10, 11, 12, 0, 40));
    show(scope).unmount();
    act(() => void vi.advanceTimersByTime(120_000));
    expect(calls).toEqual([]);
  });

  it("refreshes every five minutes and on coming back after half a minute", async () => {
    const scope = await signedInApp();
    const calls = watch(scope, { refreshRequested });
    fakeTime(new Date(2026, 10, 11, 12));
    const { unmount } = show(scope);
    const visibility = vi.spyOn(Document.prototype, "visibilityState", "get");

    act(() => void window.dispatchEvent(new Event("focus")));
    act(() => void vi.advanceTimersByTime(29_999));
    act(() => void window.dispatchEvent(new Event("focus")));
    expect(calls).toEqual([]);
    act(() => void vi.advanceTimersByTime(1));
    act(() => void window.dispatchEvent(new Event("focus")));
    expect(calls).toHaveLength(1);

    act(() => void vi.advanceTimersByTime(30_000));
    visibility.mockReturnValue("hidden");
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
    expect(calls).toHaveLength(1);
    visibility.mockReturnValue("visible");
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
    expect(calls).toHaveLength(2);

    act(() => void vi.advanceTimersByTime(5 * 60_000 - 60_000 - 1));
    expect(calls).toHaveLength(2);
    act(() => void vi.advanceTimersByTime(1));
    expect(calls).toHaveLength(3);
    // the timed refresh counts too: coming back right after it does not repeat it
    act(() => void window.dispatchEvent(new Event("focus")));
    expect(calls).toHaveLength(3);

    unmount();
    act(() => void vi.advanceTimersByTime(10 * 60_000));
    act(() => void window.dispatchEvent(new Event("focus")));
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
    expect(calls).toHaveLength(3);
  });

  it("starts asking the tasks every five minutes once an account signs in", async () => {
    let accounts: object[] = [];
    const scope = fork({
      handlers: [
        [fetchStatusFx, async () => ({ clientSource: "build", accounts })],
        [fetchCalendarsFx, async () => ({ calendars: CALENDARS, failed: [], lost: [] })],
      ] as never,
    });
    await allSettled(fetchStatusFx, { scope });
    const calls = watch(scope, { tasksSyncDue });
    fakeTime(new Date(2026, 10, 11, 12));
    show(scope);
    accounts = [{ email: "me@gmail.com", signedIn: true, features: ["tasks"] }];
    await act(() => allSettled(fetchStatusFx, { scope }));
    act(() => void vi.advanceTimersByTime(5 * 60_000));
    expect(calls).toEqual([["tasksSyncDue", undefined]]);
  });

  it("asks the tasks every five minutes whether their hourly reading is due, and says each time the window comes back", async () => {
    const scope = await signedInApp();
    const calls = watch(scope, { tasksSyncDue, tasksWindowShown });
    fakeTime(new Date(2026, 10, 11, 12));
    const { unmount } = show(scope);
    const visibility = vi.spyOn(Document.prototype, "visibilityState", "get");

    act(() => void vi.advanceTimersByTime(5 * 60_000 - 1));
    expect(calls).toEqual([]);
    act(() => void vi.advanceTimersByTime(1));
    expect(calls).toEqual([["tasksSyncDue", undefined]]);

    act(() => void window.dispatchEvent(new Event("focus")));
    visibility.mockReturnValue("hidden");
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
    visibility.mockReturnValue("visible");
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
    expect(calls.slice(1)).toEqual([
      ["tasksWindowShown", undefined],
      ["tasksWindowShown", undefined],
    ]);

    unmount();
    act(() => void vi.advanceTimersByTime(10 * 60_000));
    expect(calls).toHaveLength(3);
  });

  it("does not refresh while signed out", async () => {
    const scope = signedOut();
    await allSettled(fetchStatusFx, { scope });
    const calls = watch(scope, { refreshRequested, tasksSyncDue, tasksWindowShown });
    fakeTime(new Date(2026, 10, 11, 12));
    show(scope);
    act(() => void vi.advanceTimersByTime(2 * 60 * 60_000));
    act(() => void window.dispatchEvent(new Event("focus")));
    expect(calls).toEqual([]);
  });
});

describe("hotkeys", () => {
  const keys = { prevClicked, nextClicked, todayClicked, viewChanged, quickFocusRequested };

  it("do nothing under an open window, Free time for one", async () => {
    const scope = await signedInApp();
    const calls = watch(scope, keys);
    show(scope);
    const close = openLayer(document.body.appendChild(document.createElement("div")), () => {});
    for (const key of ["ArrowRight", "d", "n"]) press(key);
    close();
    expect(calls).toEqual([]);
    press("d");
    expect(calls).toEqual([["viewChanged", "day"]]);
  });

  it("page, jump to today, switch the view and add an event", async () => {
    const scope = await signedInApp();
    const calls = watch(scope, keys);
    show(scope);
    for (const key of ["ArrowLeft", "ArrowRight", "t", "d", "w", "m", "a", "n"]) expect(press(key)).toBe(false);
    expect(calls).toEqual([
      ["prevClicked", undefined],
      ["nextClicked", undefined],
      ["todayClicked", undefined],
      ["viewChanged", "day"],
      ["viewChanged", "week"],
      ["viewChanged", "month"],
      ["viewChanged", "agenda"],
      ["quickFocusRequested", undefined],
    ]);
  });

  it("go by the key's place, so they work in any keyboard layout", async () => {
    const scope = await signedInApp();
    const calls = watch(scope, keys);
    show(scope);
    press("е", { code: "KeyT" });
    press("t", { code: "KeyY" });
    expect(calls).toEqual([["todayClicked", undefined]]);
  });

  it("swap the arrows in right-to-left", async () => {
    setLang("ar");
    const scope = await signedInApp();
    const calls = watch(scope, keys);
    show(scope);
    press("ArrowLeft");
    press("ArrowRight");
    expect(calls).toEqual([
      ["nextClicked", undefined],
      ["prevClicked", undefined],
    ]);
  });

  it("leave other keys and combinations alone", async () => {
    const scope = await signedInApp();
    const calls = watch(scope, keys);
    show(scope);
    expect(press("x")).toBe(true);
    expect(press("ArrowUp")).toBe(true);
    for (const modifier of ["ctrlKey", "metaKey", "altKey"]) expect(press("t", { [modifier]: true })).toBe(true);
    expect(calls).toEqual([]);
  });

  it("leave typing alone", async () => {
    const scope = await signedInApp();
    const calls = watch(scope, keys);
    show(scope);
    const fields = ["input", "textarea", "select"].map((tag) => document.createElement(tag));
    const editable = document.createElement("div");
    editable.contentEditable = "true";
    Object.defineProperty(editable, "isContentEditable", { value: true });
    for (const field of [...fields, editable]) {
      document.body.append(field);
      press("t", {}, field);
      press("ArrowLeft", {}, field);
    }
    const button = document.createElement("button");
    document.body.append(button);
    press("t", {}, button);
    expect(calls).toEqual([["todayClicked", undefined]]);
  });

  it("leave the arrows to a selected event, but not the letters", async () => {
    const scope = await signedInApp();
    const calls = watch(scope, keys);
    show(scope);
    const block = document.createElement("button");
    block.dataset.eventKey = "k1";
    document.querySelector("main")!.append(block);
    press("ArrowLeft", {}, block);
    press("ArrowRight", {}, block);
    press("t", {}, block);
    expect(calls).toEqual([["todayClicked", undefined]]);
  });

  it("work once the sign-in status has come", async () => {
    let come = (_: unknown) => {};
    const scope = fork({
      handlers: [
        [fetchStatusFx, () => new Promise((resolve) => (come = resolve))],
        [fetchCalendarsFx, async () => ({ calendars: CALENDARS, failed: [], lost: [] })],
      ] as never,
    });
    const calls = watch(scope, { todayClicked });
    show(scope);
    press("t");
    expect(calls).toEqual([]);
    await act(async () => come({ clientSource: "build", accounts: [{ email: ME, signedIn: true, features: [] }] }));
    press("t");
    expect(calls).toEqual([["todayClicked", undefined]]);
  });

  it("are off while signed out and after closing", async () => {
    const scope = signedOut();
    await allSettled(fetchStatusFx, { scope });
    const calls = watch(scope, keys);
    show(scope);
    press("t");
    cleanup();
    const signedIn = await signedInApp();
    const later = watch(signedIn, keys);
    show(signedIn).unmount();
    press("t");
    expect([...calls, ...later]).toEqual([]);
  });
});

it("a deletion goes to Google once its bar is closed: the bar alone, without what sends it, would lose it", async () => {
  const lunch = event({ id: "lunch", title: "Lunch" });
  const scope = await appScope({ events: [lunch] });
  const sent = vi.fn();
  createWatch({ unit: deletionAnswered, scope, fn: sent });
  show(scope);
  await act(async () => void allSettled(deleteRequested, { scope, params: { scope: "this", event: lunch } }));
  expect(scope.getState($undo)).toMatchObject({ kind: "deleted", title: lunch.title });
  expect(sent).not.toHaveBeenCalled();
  await act(async () => void allSettled(undoDismissed, { scope }));
  await act(async () => vi.waitFor(() => expect(sent).toHaveBeenCalledTimes(1)));
});

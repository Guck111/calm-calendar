// @vitest-environment jsdom
import type { EventsChanged } from "@/shared/api/changes";
import { written } from "@/shared/api/changes.test-utils";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { allSettled, fork, type Scope } from "effector";
import { Provider } from "effector-react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Task } from "@/shared/api/tasks";
import type { AuthStatus, Calendar, CalendarEvent } from "@/shared/api/types";
import { setLang } from "@/shared/i18n";
import { formatTime } from "@/shared/lib/date";
import { CALENDARS, ME, MINE, SHARED, event } from "@/ui/app-scope.test-utils";
import { schedule } from "./schedule.test-utils";
import {
  $month,
  $now,
  $status,
  $today,
  fetchStatusFx,
  monthShifted,
  refreshRequested,
  completeTaskFx,
  askScheduleFx,
  askTasksFx,
  widgetStarted,
} from "./model";
import { Widget } from "./Widget";

const mocks = vi.hoisted(() => ({
  tauri: false,
  openMain: vi.fn((_date?: string) => {}),
  broadcast: vi.fn((_name: string, _payload?: unknown) => {}),
  listeners: new Map<string, (payload?: unknown) => void>(),
  openExternal: vi.fn(async (_url: string) => {}),
  saveEvent: vi.fn(async (_draft: object) => {}),
  onEventsChanged: vi.fn((_: (change: EventsChanged) => void): (() => void) => () => {}),
  setSize: vi.fn(async (_size: unknown) => {}),
  setPosition: vi.fn(async (_position: unknown) => {}),
  startDragging: vi.fn(async () => {}),
  /** the window's place in physical pixels and the work area of its screen */
  frame: { x: 40, y: 40, height: 400, scale: 1 },
  monitor: { position: { x: 0, y: 0 }, size: { width: 1920, height: 1000 } } as object | null,
}));
const track = vi.hoisted(() => vi.fn());
vi.mock("@/shared/telemetry", async (real) => ({ ...(await real<object>()), track }));
vi.mock("@/shared/api/bus", async (real) => ({
  ...(await real<object>()),
  get inTauri() {
    return mocks.tauri;
  },
  openMain: mocks.openMain,
  broadcast: mocks.broadcast,
  subscribe: (name: string, handler: () => void, listening?: () => void) => {
    mocks.listeners.set(name, handler);
    listening?.();
    return () => mocks.listeners.delete(name);
  },
}));
vi.mock("@/shared/api/open", () => ({ openExternal: mocks.openExternal }));
vi.mock("@/shared/api/event-save", async (real) => ({ ...(await real<object>()), saveEvent: mocks.saveEvent }));
vi.mock("@/shared/api/changes", async (real) => ({ ...(await real<object>()), onEventsChanged: mocks.onEventsChanged }));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    setSize: mocks.setSize,
    setPosition: mocks.setPosition,
    startDragging: mocks.startDragging,
    outerPosition: async () => ({ x: mocks.frame.x, y: mocks.frame.y }),
    outerSize: async () => ({ width: 300 * mocks.frame.scale, height: mocks.frame.height }),
    scaleFactor: async () => mocks.frame.scale,
  }),
  currentMonitor: async () => (mocks.monitor ? { workArea: mocks.monitor } : null),
  LogicalSize: class {
    constructor(
      public width: number,
      public height: number,
    ) {}
  },
  PhysicalPosition: class {
    constructor(
      public x: number,
      public y: number,
    ) {}
  },
}));

// Wednesday, November 11, 2026, 12:00
const NOW = new Date(2026, 10, 11, 12, 0);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "setInterval", "clearTimeout", "clearInterval"] });
  vi.setSystemTime(NOW);
  setLang("en");
  localStorage.clear();
  mocks.tauri = false;
  mocks.frame = { x: 40, y: 40, height: 400, scale: 1 };
  mocks.monitor = { position: { x: 0, y: 0 }, size: { width: 1920, height: 1000 } };
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.clearAllMocks();
  mocks.listeners.clear();
  setLang("ru");
});

const signedIn: AuthStatus = { clientSource: "build", accounts: [{ email: ME, signedIn: true, features: [] }] };

type Setup = {
  status?: AuthStatus | (() => AuthStatus);
  calendars?: Calendar[];
  /** null: the main window has not read them yet */
  upcoming?: CalendarEvent[] | null;
  month?: CalendarEvent[];
  /** some calendars did not load */
  failed?: boolean;
  offlineSince?: number;
  tasks?: Task[];
  /** Google refuses a tick with this message */
  tickRefused?: string;
};

const flush = () => act(async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
});

const show = async ({ status = signedIn, calendars = CALENDARS, upcoming = [], month = [], offlineSince, tasks = [], tickRefused, failed = false }: Setup = {}) => {
  const loads = { upcoming: vi.fn(), month: vi.fn(), completed: vi.fn() };
  const scope: Scope = fork({
    values: [[$now, NOW], [$today, new Date(2026, 10, 11)], [$month, new Date(2026, 10, 1)]] as never,
    handlers: [
      [fetchStatusFx, async () => (typeof status === "function" ? status() : status)],
      [
        askScheduleFx,
        async ({ accounts, month: m }: { accounts: string[]; month: Date }) => {
          loads.upcoming();
          loads.month(m);
          return accounts.length ? schedule({ accounts, calendars, events: upcoming, monthEvents: month, failed, offlineSince: offlineSince ?? null }) : null;
        },
      ],
      [
        askTasksFx,
        async () => {
          mocks.broadcast("tasks-asked");
          return null;
        },
      ],
      [
        completeTaskFx,
        async (x: Task) => {
          loads.completed(x.title);
          if (tickRefused) throw { kind: "network", message: tickRefused };
          return { ...x, completed: true };
        },
      ],
    ] as never,
  });
  await allSettled(widgetStarted, { scope });
  const view = render(
    <Provider value={scope}>
      <Widget />
    </Provider>,
  );
  await flush();
  if (tasks.length) await send(tasks);
  return { scope, loads, container: view.container };
};

/** the main window sends its tasks */
const send = async (tasks: Task[]) => {
  act(() => mocks.listeners.get("tasks-shared")?.({ tasks }));
  await flush();
};

const days = () => screen.getAllByTitle("Open the day in the calendar");
const dayOf = (n: number) => days().find((b) => b.textContent === String(n) && !b.className.includes("outside")) as HTMLElement;
const timed = (key: string, title: string, start: Date, end: Date, over: Partial<CalendarEvent> = {}) =>
  event({ key, id: key, title, start, end, ...over });

describe("clock and date", () => {
  it("the time and the date; the clock opens the calendar", async () => {
    await show();
    const clock = screen.getByRole("button", { name: /12:00/ });
    expect(clock.title).toBe("Open calendar");
    expect(clock.textContent).toBe("12:00PM");
    expect(clock.querySelector("span")?.className).not.toMatch(/leading/);
    expect(clock.getAttribute("aria-label")).toMatch(/^12:00\sPM, Open calendar$/);
    expect(screen.getByText("Wednesday, November 11")).toBeTruthy();
    fireEvent.click(clock);
    expect(mocks.openMain).toHaveBeenCalledWith();
  });

  it("a 24-hour language shows no AM or PM", async () => {
    setLang("de");
    const { container } = await show();
    expect(container.querySelector("[class*=period]")).toBeNull();
  });

  it("the clock moves on at the next minute and then every minute", async () => {
    vi.setSystemTime(new Date(2026, 10, 11, 12, 0, 30));
    await show();
    act(() => void vi.advanceTimersByTime(30_050));
    expect(screen.getByRole("button", { name: /12:01/ })).toBeTruthy();
    act(() => void vi.advanceTimersByTime(60_000));
    expect(screen.getByRole("button", { name: /12:02/ })).toBeTruthy();
  });
});

describe("the month", () => {
  it("the grid of the month: other months' days apart, today marked, days with events dotted", async () => {
    await show({ month: [timed("a", "Gym", new Date(2026, 10, 20, 18), new Date(2026, 10, 20, 19))] });
    expect(screen.getByText("November 2026")).toBeTruthy();
    expect(days()).toHaveLength(42);
    expect([...document.querySelectorAll("[class*=weekday]")].map((x) => x.textContent).join("")).toMatch(/^[SMTWF]{7}$/);
    expect(dayOf(11).className).toContain("today");
    expect(dayOf(12).className).not.toContain("today");
    expect([11, 12].map((n) => dayOf(n).getAttribute("aria-current"))).toEqual(["date", null]);
    expect([20, 21].map((n) => dayOf(n).getAttribute("aria-label"))).toEqual(["Friday, November 20, 2026, has events", "Saturday, November 21, 2026"]);
    expect(dayOf(20).querySelector("[class*=dot]")).not.toBeNull();
    expect(dayOf(21).querySelector("[class*=dot]")).toBeNull();
    expect(days().filter((d) => d.className.includes("outside")).length).toBeGreaterThan(0);
  });

  it("a day opens it in the calendar", async () => {
    await show();
    fireEvent.click(dayOf(20));
    expect(mocks.openMain).toHaveBeenCalledWith("2026-11-20");
  });

  it("arrows page the months and load each; the title brings the current month back", async () => {
    const { loads } = await show();
    const title = screen.getByRole("button", { name: "November 2026" }) as HTMLButtonElement;
    expect(title.disabled).toBe(true);
    expect(title.title).toBe("");
    fireEvent.click(screen.getByRole("button", { name: "Next month" }));
    await flush();
    const december = screen.getByRole("button", { name: "December 2026" }) as HTMLButtonElement;
    expect(december.disabled).toBe(false);
    expect(december.title).toBe("Back to the current month");
    expect(december.className).toContain("monthOther");
    expect(loads.month).toHaveBeenLastCalledWith(new Date(2026, 11, 1));
    fireEvent.click(screen.getByRole("button", { name: "Previous month" }));
    fireEvent.click(screen.getByRole("button", { name: "Previous month" }));
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "October 2026" }));
    await flush();
    expect(screen.getByRole("button", { name: "November 2026" })).toBeTruthy();
  });
});

describe("upcoming events", () => {
  it("not signed in: a hint that opens the calendar, no quick add", async () => {
    await show({ status: { clientSource: "build", accounts: [] } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in to Google in the calendar window" }));
    expect(mocks.openMain).toHaveBeenCalledWith();
    expect(screen.queryByRole("textbox", { name: "Quick add an event" })).toBeNull();
  });

  it("before the status is known nothing is said", async () => {
    const scope = fork({ handlers: [[fetchStatusFx, () => new Promise(() => {})]] as never });
    render(
      <Provider value={scope}>
        <Widget />
      </Provider>,
    );
    await flush();
    expect(screen.queryByText(/Sign in|No upcoming|Loading/)).toBeNull();
  });

  it.each([false, true])("accounts that could not be read the first time: the widget says so and reads them again at a click (compact: %s)", async (compact) => {
    let locked = true;
    await show({ status: () => {
      if (locked) throw { kind: "unavailable", message: "locked" };
      return signedIn;
    } });
    if (compact) fireEvent.click(screen.getByRole("button", { name: "Collapse" }));
    const name = "Couldn't load events. Retry";
    expect(screen.queryByText(/Sign in|No upcoming|Loading/)).toBeNull();
    locked = false;
    fireEvent.click(screen.getByRole("button", { name }));
    await flush();
    expect(screen.queryByRole("button", { name })).toBeNull();
    if (compact) fireEvent.click(screen.getByRole("button", { name: "Expand" }));
    expect(screen.getByText("No upcoming events")).toBeTruthy();
  });

  it("nothing ahead says so; a load error offers to retry", async () => {
    await show();
    expect(screen.getByText("No upcoming events")).toBeTruthy();
    cleanup();
    const { loads } = await show({ upcoming: null, failed: true });
    const retry = screen.getByRole("button", { name: "Couldn't load events. Retry" });
    const before = loads.upcoming.mock.calls.length;
    fireEvent.click(retry);
    await flush();
    expect(loads.upcoming.mock.calls.length).toBe(before + 1);
  });

  it.each([false, true])("beside the events of one account says that another did not load (compact: %s)", async (compact) => {
    await show({ upcoming: [event({ title: "Standup" })], failed: true });
    if (compact) fireEvent.click(screen.getByRole("button", { name: "Collapse" }));
    expect(screen.getAllByText(/Standup/).length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "Couldn't load events. Retry" })).toBeTruthy();
  });

  it("until the main window has read the events it says it is loading", async () => {
    await show({ upcoming: null });
    expect(screen.getByText("Loading…")).toBeTruthy();
  });

  it("the next five, sorted, all-day first on a day; ended ones left out", async () => {
    const at = (d: number, h: number) => new Date(2026, 10, d, h);
    await show({
      upcoming: [
        timed("f", "Later", at(16, 9), at(16, 10)),
        timed("b", "Lunch", at(11, 13), at(11, 14)),
        timed("x", "Over", at(11, 9), at(11, 10)),
        timed("c", "Dinner", at(12, 19), at(12, 20)),
        timed("a", "Trip", new Date(2026, 10, 10), new Date(2026, 10, 13), { allDay: true }),
        timed("d", "Holiday", new Date(2026, 10, 12), new Date(2026, 10, 13), { allDay: true }),
        timed("e", "Gym", at(13, 18), at(13, 19)),
      ],
    });
    const rows = within(screen.getByRole("list")).getAllByRole("listitem").map((li) => li.textContent);
    expect(rows).toEqual([
      "TodayTrip",
      `Today ${formatTime(at(11, 13))}Lunch`,
      "TomorrowHoliday",
      `Tomorrow ${formatTime(at(12, 19))}Dinner`,
      `Fri, 13 ${formatTime(at(13, 18))}Gym`,
    ]);
  });

  it("a row opens its day; one that started earlier opens today", async () => {
    await show({
      upcoming: [
        timed("a", "Trip", new Date(2026, 10, 10), new Date(2026, 10, 13), { allDay: true }),
        timed("b", "Gym", new Date(2026, 10, 13, 18), new Date(2026, 10, 13, 19)),
      ],
    });
    fireEvent.click(screen.getByRole("button", { name: /Trip/ }));
    expect(mocks.openMain).toHaveBeenLastCalledWith("2026-11-11");
    fireEvent.click(screen.getByRole("button", { name: /Gym/ }));
    expect(mocks.openMain).toHaveBeenLastCalledWith("2026-11-13");
  });

  it("rows take the event color, then the calendar color", async () => {
    await show({
      calendars: [{ ...CALENDARS[0], color: "#123456" }],
      upcoming: [
        timed("a", "Mine", new Date(2026, 10, 12, 9), new Date(2026, 10, 12, 10)),
        timed("b", "Red", new Date(2026, 10, 12, 11), new Date(2026, 10, 12, 12), { colorId: "11" }),
        timed("c", "Unknown", new Date(2026, 10, 12, 13), new Date(2026, 10, 12, 14), { calendarId: "gone" }),
      ],
    });
    const c = (name: string) => screen.getByRole("button", { name: new RegExp(name) }).style.getPropertyValue("--c");
    expect(c("Mine")).toBe("#123456");
    expect(c("Red")).not.toBe("#123456");
    expect(c("Red")).toMatch(/^#/);
    expect(c("Unknown")).toBe("var(--accent)");
  });
});

describe("the next meeting", () => {
  const call = (start: Date, end: Date) =>
    timed("m", "Standup", start, end, { meeting: { provider: "Google Meet", url: "https://meet.google.com/x" } as CalendarEvent["meeting"] });

  it("soon: counts down and offers Join in the card and in its row", async () => {
    await show({ upcoming: [call(new Date(2026, 10, 11, 12, 10), new Date(2026, 10, 11, 12, 30))] });
    const countdown = document.querySelector("[class*=countdownLine]") as HTMLElement;
    expect(countdown.textContent).toBe("Standup in 10 min");
    const card = screen.getByRole("button", { name: "Join" });
    expect(card.title).toBe("Join with Google Meet");
    const joins = [card, screen.getByRole("button", { name: "Join with Google Meet" })];
    expect(screen.getByRole("button", { name: /Standup/ }).className).toContain("withJoin");
    for (const join of joins) fireEvent.click(join);
    expect(mocks.openExternal).toHaveBeenCalledTimes(2);
    expect(mocks.openExternal).toHaveBeenCalledWith("https://meet.google.com/x");
  });

  it("later in the day: counted down, nothing to join yet", async () => {
    await show({ upcoming: [call(new Date(2026, 10, 11, 15), new Date(2026, 10, 11, 16))] });
    expect((document.querySelector("[class*=countdownLine]") as HTMLElement).textContent).toBe("Standup in 3 h");
    expect(screen.queryByRole("button", { name: /Join/ })).toBeNull();
    expect(screen.getByRole("button", { name: /Standup/ }).className).not.toContain("withJoin");
  });

  it("without a title it is named by the placeholder, in the countdown and in its row", async () => {
    await show({ upcoming: [timed("m", "", new Date(2026, 10, 11, 15), new Date(2026, 10, 11, 16))] });
    expect((document.querySelector("[class*=countdownLine]") as HTMLElement).textContent).toBe("(no title) in 3 h");
    expect(within(screen.getByRole("list")).getByText("(no title)")).toBeTruthy();
  });

  it("nothing timed ahead: no countdown", async () => {
    const { container } = await show({
      upcoming: [timed("a", "Holiday", new Date(2026, 10, 12), new Date(2026, 10, 13), { allDay: true })],
    });
    expect(container.querySelector("[class*=countdown]")).toBeNull();
  });
});

describe("following the main window", () => {
  it("shows what the main window sends, and asks for nothing by itself", async () => {
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    mocks.tauri = true;
    const { loads } = await show();
    const n = loads.upcoming.mock.calls.length;
    const gym = timed("a", "Gym", new Date(2026, 10, 11, 18), new Date(2026, 10, 11, 19));
    act(() => mocks.listeners.get("events-shared")?.(JSON.parse(JSON.stringify(schedule({ events: [gym] })))));
    expect(screen.getByRole("button", { name: /Today.*Gym/ })).toBeTruthy();
    act(() => void vi.advanceTimersByTime(10 * 60_000));
    window.dispatchEvent(new StorageEvent("storage", { key: "calm.calendarVisibility" }));
    await flush();
    expect(loads.upcoming.mock.calls.length).toBe(n);
    expect(mocks.broadcast).not.toHaveBeenCalledWith("refresh-asked");
  });

  it("once closed it stops listening and ticking", async () => {
    const { loads } = await show();
    cleanup();
    const n = loads.upcoming.mock.calls.length;
    act(() => void vi.advanceTimersByTime(10 * 60_000));
    await flush();
    expect(loads.upcoming.mock.calls.length).toBe(n);
    expect(mocks.listeners.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("quick add in the widget", () => {
  it("sends the main window what Google answered to a change made here, until it closes", async () => {
    const change = written({ calendarId: MINE, raw: { id: "e" } });
    const listeners = new Set<(change: EventsChanged) => void>();
    mocks.onEventsChanged.mockImplementation((l) => (listeners.add(l), () => listeners.delete(l)));
    await show();
    listeners.forEach((l) => l(change));
    expect(mocks.broadcast.mock.calls.filter(([name]) => name === "events-written")).toEqual([["events-written", change]]);
    cleanup();
    expect(listeners.size).toBe(0);
  });

  it("creates in a writable calendar, and tells the main window to read that calendar again", async () => {
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    mocks.tauri = true;
    const { loads } = await show({ calendars: [CALENDARS.find((c) => c.id === SHARED) as Calendar, CALENDARS[0]] });
    const line = screen.getByRole("textbox", { name: "Quick add an event" });
    expect(line.getAttribute("placeholder")).toBe("+ New event");
    const n = loads.upcoming.mock.calls.length;
    fireEvent.change(line, { target: { value: "tomorrow 7pm gym" } });
    fireEvent.keyDown(line, { key: "Enter" });
    await flush();
    expect(mocks.saveEvent).toHaveBeenCalledWith(expect.objectContaining({ calendarId: MINE, title: "Gym" }));
    expect(loads.upcoming.mock.calls.length).toBe(n);
    expect(mocks.broadcast).toHaveBeenCalledWith("events-changed", { calendarId: MINE });
    expect(track.mock.calls).toEqual([["event_created", { via: "quick_add" }]]);
  });

  it.each([
    ["was refused", {}, 0],
    ["may be in Google", { draft: {} }, 1],
  ])("an event that %s is not counted; the calendar is read again when it may be there", async (_, left, times) => {
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    mocks.saveEvent.mockRejectedValueOnce({ kind: "network", message: "offline", ...left });
    mocks.tauri = true;
    await show();
    const line = screen.getByRole("textbox", { name: "Quick add an event" });
    fireEvent.change(line, { target: { value: "tomorrow 7pm gym" } });
    fireEvent.keyDown(line, { key: "Enter" });
    await flush();
    expect(mocks.saveEvent).toHaveBeenCalled();
    expect(track).not.toHaveBeenCalled();
    expect(mocks.broadcast.mock.calls.filter(([name]) => name === "events-changed")).toHaveLength(times);
  });

  it("in a browser, where there is no main window, reads the events again itself", async () => {
    const { loads } = await show();
    const n = loads.upcoming.mock.calls.length;
    const line = screen.getByRole("textbox", { name: "Quick add an event" });
    fireEvent.change(line, { target: { value: "tomorrow 7pm gym" } });
    fireEvent.keyDown(line, { key: "Enter" });
    await flush();
    expect(loads.upcoming.mock.calls.length).toBe(n + 1);
    expect(mocks.broadcast.mock.calls.filter(([name]) => name === "events-changed")).toEqual([]);
  });

  it("Ctrl+Enter opens the calendar on that day with the form", async () => {
    await show();
    const line = screen.getByRole("textbox", { name: "Quick add an event" });
    fireEvent.change(line, { target: { value: "tomorrow 7pm gym" } });
    fireEvent.keyDown(line, { key: "Enter", ctrlKey: true });
    expect(mocks.openMain).toHaveBeenCalledWith("2026-11-12");
    expect(mocks.broadcast).toHaveBeenCalledWith("open-draft", expect.objectContaining({ title: "Gym" }));
  });
});

describe("the widget window", () => {
  it("offline: says since when", async () => {
    const { container } = await show({ offlineSince: new Date(2026, 10, 11, 11).getTime() });
    expect(container.querySelector("[class*=offline]")?.textContent).toMatch(/^Offline/);
    cleanup();
    const online = await show();
    expect(online.container.querySelector("[class*=offline]")).toBeNull();
  });

  it("in the app the window drags by the card but not by its buttons or the line, and only by the left button", async () => {
    mocks.tauri = true;
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        disconnect() {}
      },
    );
    const { container } = await show();
    const card = container.firstElementChild as HTMLElement;
    fireEvent.mouseDown(card, { button: 2 });
    fireEvent.mouseDown(screen.getByRole("button", { name: "Next month" }), { button: 0 });
    fireEvent.mouseDown(screen.getByRole("textbox", { name: "Quick add an event" }), { button: 0 });
    await flush();
    expect(mocks.startDragging).not.toHaveBeenCalled();
    fireEvent.mouseDown(card.querySelector("[class*=date]") as HTMLElement, { button: 0 });
    await flush();
    expect(mocks.startDragging).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });

  it("in a browser the card doesn't drag or resize anything", async () => {
    const { container } = await show();
    fireEvent.mouseDown(container.firstElementChild as HTMLElement, { button: 0 });
    await flush();
    expect(mocks.startDragging).not.toHaveBeenCalled();
    expect(mocks.setSize).not.toHaveBeenCalled();
  });

  it("in the app the window takes the card's height whenever it changes", async () => {
    mocks.tauri = true;
    let changed = () => {};
    const observe = vi.fn();
    const disconnect = vi.fn();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: () => void) {
          changed = callback;
        }
        observe = observe;
        disconnect = disconnect;
      },
    );
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", { configurable: true, get: () => 412.2 });
    const { container } = await show();
    expect(observe).toHaveBeenCalledWith(container.firstElementChild);
    changed();
    await flush();
    expect(mocks.setSize).toHaveBeenCalledWith(expect.objectContaining({ width: 300, height: 413 }));
    expect(mocks.setPosition).not.toHaveBeenCalled();
    cleanup();
    expect(disconnect).toHaveBeenCalled();
    delete (HTMLElement.prototype as { offsetHeight?: number }).offsetHeight;
    vi.unstubAllGlobals();
  });

  describe("the window grows away from the screen edge it sits at", () => {
    const resizeTo = async (height: number, { closedAtOnce = false } = {}) => {
      mocks.tauri = true;
      let changed = () => {};
      vi.stubGlobal(
        "ResizeObserver",
        class {
          constructor(callback: () => void) {
            changed = callback;
          }
          observe() {}
          disconnect() {}
        },
      );
      Object.defineProperty(HTMLElement.prototype, "offsetHeight", { configurable: true, get: () => height });
      await show();
      changed();
      if (closedAtOnce) cleanup();
      await flush();
      delete (HTMLElement.prototype as { offsetHeight?: number }).offsetHeight;
      vi.unstubAllGlobals();
    };

    it("at the bottom it keeps its bottom edge, in physical pixels of a scaled screen", async () => {
      mocks.frame = { x: 40, y: 1200, height: 300, scale: 1.5 };
      mocks.monitor = { position: { x: 0, y: 0 }, size: { width: 2880, height: 1560 } };
      await resizeTo(412.2);
      expect(mocks.setPosition).toHaveBeenCalledWith(expect.objectContaining({ x: 40, y: 880 }));
      expect(mocks.setSize).toHaveBeenCalledWith(expect.objectContaining({ width: 300, height: 413 }));
    });

    /** a window that takes every height and place, and the widget on it with a card of these heights */
    const liveWindow = async (frame: typeof mocks.frame) => {
      mocks.tauri = true;
      mocks.frame = frame;
      const steps: string[] = [];
      mocks.setPosition.mockImplementation(async (to) => {
        const { x, y } = to as { x: number; y: number };
        steps.push(`move ${y}`);
        mocks.frame = { ...mocks.frame, x, y };
      });
      mocks.setSize.mockImplementation(async (to) => {
        const { height } = to as { height: number };
        steps.push(`height ${height}`);
        mocks.frame = { ...mocks.frame, height: Math.round(height * mocks.frame.scale) };
      });
      let changed = () => {};
      vi.stubGlobal(
        "ResizeObserver",
        class {
          constructor(callback: () => void) {
            changed = callback;
          }
          observe() {}
          disconnect() {}
        },
      );
      let card = 0;
      Object.defineProperty(HTMLElement.prototype, "offsetHeight", { configurable: true, get: () => card });
      await show();
      const become = async (height: number) => {
        card = height;
        changed();
        await flush();
        return mocks.frame.y;
      };
      const restart = async () => {
        cleanup();
        await show();
      };
      return { become, restart, steps };
    };

    afterEach(() => {
      mocks.setPosition.mockReset().mockImplementation(async () => {});
      mocks.setSize.mockReset().mockImplementation(async () => {});
      delete (HTMLElement.prototype as { offsetHeight?: number }).offsetHeight;
      vi.unstubAllGlobals();
    });

    it("opened and folded it is back where the person put it, after a restart too", async () => {
      const { become, restart } = await liveWindow({ x: 40, y: 450, height: 130, scale: 1 });
      expect(await become(650)).toBe(350);
      expect(await become(130)).toBe(450);
      expect(await become(650)).toBe(350);
      expect(JSON.parse(localStorage.getItem("calm.widgetPlace")!)).toEqual({ x: 40, top: 350, edge: "top", at: 450 });
      await restart();
      expect(await become(130)).toBe(450);
    });

    it("moved by the person it holds its new place from then on", async () => {
      const { become } = await liveWindow({ x: 40, y: 450, height: 130, scale: 1 });
      expect(await become(650)).toBe(350);
      mocks.frame = { ...mocks.frame, y: 60 };
      expect(await become(130)).toBe(60);
      expect(await become(650)).toBe(60);
    });

    it("at the bottom it grows after it moved and moves after it shrank, so it never hangs over the edge", async () => {
      const { become, steps } = await liveWindow({ x: 40, y: 820, height: 130, scale: 1 });
      await become(650);
      await become(130);
      expect(steps).toEqual(["move 300", "height 650", "height 130", "move 820"]);
    });

    it("the same height moves nothing, even a widget partly below the edge", async () => {
      const { become, steps } = await liveWindow({ x: 40, y: 900, height: 130, scale: 1 });
      await become(130);
      expect(steps).toEqual(["height 130"]);
    });

    it("a move the window refused is not taken for its place", async () => {
      const { become } = await liveWindow({ x: 40, y: 450, height: 130, scale: 1 });
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      mocks.setPosition.mockRejectedValueOnce(new Error("not allowed"));
      await become(650);
      expect(localStorage.getItem("calm.widgetPlace")).toBeNull();
      warn.mockRestore();
    });

    it("a widget closed before the window answers is left as it is", async () => {
      mocks.frame = { x: 40, y: 900, height: 300, scale: 1 };
      await resizeTo(412, { closedAtOnce: true });
      expect(mocks.setPosition).not.toHaveBeenCalled();
      expect(mocks.setSize).not.toHaveBeenCalled();
    });

    it("a window that refuses to move still takes the new height", async () => {
      mocks.frame = { x: 40, y: 900, height: 300, scale: 1 };
      mocks.setPosition.mockRejectedValueOnce(new Error("not allowed"));
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      await resizeTo(412);
      expect(warn).toHaveBeenCalledWith("widget: the window refused to move", expect.any(Error));
      warn.mockRestore();
      expect(mocks.setPosition).toHaveBeenCalled();
      expect(mocks.setSize).toHaveBeenCalledWith(expect.objectContaining({ width: 300, height: 412 }));
    });

    it("changes follow one another: the next waits until the window has taken the previous one", async () => {
      mocks.tauri = true;
      const observers: (() => void)[] = [];
      vi.stubGlobal(
        "ResizeObserver",
        class {
          constructor(callback: () => void) {
            observers.push(callback);
          }
          observe() {}
          disconnect() {}
        },
      );
      let height = 420;
      Object.defineProperty(HTMLElement.prototype, "offsetHeight", { configurable: true, get: () => height });
      let taken = () => {};
      mocks.setSize.mockImplementationOnce(() => new Promise<void>((resolve) => (taken = resolve)));
      mocks.frame = { x: 40, y: 700, height: 300, scale: 1 };
      await show();
      observers.at(-1)!();
      await flush();
      height = 480;
      observers.at(-1)!();
      await flush();
      expect(mocks.setSize).toHaveBeenCalledTimes(1);
      taken();
      await flush();
      expect(mocks.setSize).toHaveBeenLastCalledWith(expect.objectContaining({ height: 480 }));
      delete (HTMLElement.prototype as { offsetHeight?: number }).offsetHeight;
      vi.unstubAllGlobals();
    });

    it("a change the window refused does not stop the next one", async () => {
      mocks.tauri = true;
      const observers: (() => void)[] = [];
      vi.stubGlobal(
        "ResizeObserver",
        class {
          constructor(callback: () => void) {
            observers.push(callback);
          }
          observe() {}
          disconnect() {}
        },
      );
      mocks.setSize.mockRejectedValueOnce(new Error("refused"));
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      await show();
      observers.at(-1)!();
      await flush();
      observers.at(-1)!();
      await flush();
      expect(mocks.setSize).toHaveBeenCalledTimes(2);
      expect(warn).toHaveBeenCalledWith("widget: the window refused the new height", expect.any(Error));
      warn.mockRestore();
      vi.unstubAllGlobals();
    });

    it("on a screen the window manager does not know it only takes the height", async () => {
      mocks.frame = { x: 40, y: 900, height: 300, scale: 1 };
      mocks.monitor = null;
      const warn = vi.spyOn(console, "warn");
      await resizeTo(412);
      expect(warn).not.toHaveBeenCalled();
      warn.mockRestore();
      expect(mocks.setPosition).not.toHaveBeenCalled();
      expect(mocks.setSize).toHaveBeenCalledWith(expect.objectContaining({ width: 300, height: 412 }));
    });
  });

  it("a month already paged away isn't reset by a refresh", async () => {
    const { scope } = await show();
    await act(() => allSettled(monthShifted, { scope, params: 1 }));
    act(() => mocks.listeners.get("events-shared")?.(schedule()));
    await flush();
    expect(screen.getByRole("button", { name: "December 2026" })).toBeTruthy();
  });
});

describe("upcoming edges", () => {
  it("an event from midnight today keeps its time; one ending right now is gone", async () => {
    await show({
      upcoming: [
        timed("a", "Night shift", new Date(2026, 10, 11, 0, 0), new Date(2026, 10, 11, 23, 0)),
        timed("b", "Ended", new Date(2026, 10, 11, 11, 0), NOW),
      ],
    });
    const rows = within(screen.getByRole("list")).getAllByRole("listitem").map((li) => li.textContent);
    expect(rows).toEqual([`Today ${formatTime(new Date(2026, 10, 11, 0, 0))}Night shift`]);
  });

  it("at the same start the all-day event comes first", async () => {
    await show({
      upcoming: [
        timed("t", "Early", new Date(2026, 10, 12, 0, 0), new Date(2026, 10, 12, 1, 0)),
        timed("d", "Holiday", new Date(2026, 10, 12), new Date(2026, 10, 13), { allDay: true }),
      ],
    });
    const rows = within(screen.getByRole("list")).getAllByRole("listitem").map((li) => li.textContent);
    expect(rows[0]).toBe("TomorrowHoliday");
  });

  it("quick add uses a calendar shared for writing too", async () => {
    const writer = { ...CALENDARS[0], id: "writer-calendar", accessRole: "writer" as const };
    await show({ calendars: [CALENDARS.find((c) => c.id === SHARED) as Calendar, writer] });
    const line = screen.getByRole("textbox", { name: "Quick add an event" });
    fireEvent.change(line, { target: { value: "tomorrow 7pm gym" } });
    fireEvent.keyDown(line, { key: "Enter" });
    await flush();
    expect(mocks.saveEvent).toHaveBeenCalledWith(expect.objectContaining({ calendarId: "writer-calendar" }));
  });
});

const task = (title: string, due: string): Task => ({ key: `l\u0000${title}`, id: title, listId: "l", account: ME, title, due, completed: false, position: title });
const withTasks: AuthStatus = { clientSource: "build", accounts: [{ email: ME, signedIn: true, features: ["tasks"] }] };

describe("tasks in the widget", () => {
  const tasks = [task("Overdue", "2026-11-02"), task("Call the bank", "2026-11-11"), task("Pay rent", "2026-11-11"), task("Water plants", "2026-11-11"), task("Tomorrow's", "2026-11-12")];
  const rows = () => within(screen.getByRole("list", { name: "Tasks" })).getAllByRole("listitem").map((li) => li.textContent);

  it("show today's and overdue ones, three at most, the overdue with its day; the rest open the task panel", async () => {
    await show({ status: withTasks, tasks });
    expect(rows()).toEqual(["Mon, Nov 2Overdue", "Call the bank", "Pay rent", "1 more"]);
    fireEvent.click(screen.getByRole("button", { name: "1 more" }));
    expect(mocks.openMain).toHaveBeenCalledWith();
    expect(mocks.broadcast).toHaveBeenCalledWith("open-tasks", {});
  });

  it("the tick completes a task, the title opens it in the calendar", async () => {
    const { loads } = await show({ status: withTasks, tasks: tasks.slice(1, 3) });
    fireEvent.click(screen.getByRole("checkbox", { name: "Mark “Pay rent” as done" }));
    await flush();
    expect(loads.completed).toHaveBeenCalledWith("Pay rent");
    expect(rows()).toEqual(["Call the bank"]);
    fireEvent.click(screen.getByRole("button", { name: "Call the bank" }));
    expect(mocks.broadcast).toHaveBeenCalledWith("open-tasks", { key: tasks[1].key });
  });

  it("a tick Google refuses brings the task back and says why", async () => {
    await show({ status: withTasks, tasks: tasks.slice(1, 3), tickRefused: "offline" });
    fireEvent.click(screen.getByRole("checkbox", { name: "Mark “Pay rent” as done" }));
    await flush();
    expect(rows()).toEqual(["Call the bank", "Pay rent"]);
    expect(screen.getByRole("alert").textContent).toBe("Couldn't save the task: offline");
  });

  it("asks the calendar window for its tasks", async () => {
    await show({ status: withTasks });
    expect(mocks.broadcast).toHaveBeenCalledWith("tasks-asked");
  });

  it("a change of a task in the calendar window shows here, without reading the events again", async () => {
    const { loads } = await show({ status: withTasks, tasks: [task("Pay rent", "2026-11-11")] });
    const eventReads = loads.upcoming.mock.calls.length;
    await send([task("Pay rent", "2026-11-11"), task("Call the bank", "2026-11-11")]);
    expect(rows()).toEqual(["Call the bank", "Pay rent"]);
    expect(loads.upcoming.mock.calls.length).toBe(eventReads);
  });

  it("no tasks due, no task list", async () => {
    await show({ status: withTasks, tasks: [task("Tomorrow's", "2026-11-12")] });
    expect(screen.queryByRole("list", { name: "Tasks" })).toBeNull();
  });
});

describe("in Korean", () => {
  it("the part of the day stands before the clock, the weekday after the date, compact too", async () => {
    setLang("ko", "ko-KR");
    await show({ upcoming: [timed("f", "회의", new Date(2026, 10, 13, 15, 0), new Date(2026, 10, 13, 16, 0))] });
    const clock = screen.getByRole("button", { name: /12:00/ });
    expect(clock.textContent).toBe("오후12:00");
    expect(clock.querySelector("span")?.className).toMatch(/leading/);
    expect(screen.getByText("11월 11일 수요일")).toBeTruthy();
    expect(screen.getByText("13일 (금) 오후 3:00")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "접기" }));
    expect(screen.getByText("11월 11일 (수)")).toBeTruthy();
  });
});

describe("the compact view", () => {
  const COMPACT_KEY = "calm.widgetCompact";
  const corner = (name: "Collapse" | "Expand") => screen.getByRole("button", { name });
  const call = timed("m", "Standup", new Date(2026, 10, 11, 12, 10), new Date(2026, 10, 11, 12, 30), {
    meeting: { provider: "Google Meet", url: "https://meet.google.com/x" } as CalendarEvent["meeting"],
  });
  const due = [task("Overdue", "2026-11-02"), task("Call the bank", "2026-11-11"), task("Tomorrow's", "2026-11-12")];

  it("hides the line for a new event with what is typed there, and brings both back", async () => {
    await show();
    const line = screen.getByRole("textbox") as HTMLInputElement;
    fireEvent.change(line, { target: { value: "Dentist tomorrow 5pm" } });
    fireEvent.click(corner("Collapse"));
    expect(screen.queryByRole("textbox")).toBeNull();
    fireEvent.click(corner("Expand"));
    expect((screen.getByRole("textbox") as HTMLInputElement).value).toBe("Dentist tomorrow 5pm");
  });

  it("the corner button collapses the widget to the clock, the short date and the next meeting", async () => {
    await show({ status: withTasks, upcoming: [call], tasks: due });
    expect(corner("Collapse").title).toBe("Collapse");
    expect(corner("Collapse").parentElement!.className).not.toMatch(/compact/);
    fireEvent.click(corner("Collapse"));
    expect(corner("Expand").parentElement!.className).toMatch(/compact/);
    expect(screen.getByRole("button", { name: /12:00/ })).toBeTruthy();
    expect(screen.getByText("Wed, November 11")).toBeTruthy();
    expect(screen.queryByText("Wednesday, November 11")).toBeNull();
    expect((document.querySelector("[class*=countdownLine]") as HTMLElement).textContent).toBe("Standup in 10 min");
    fireEvent.click(screen.getByRole("button", { name: "Join" }));
    expect(mocks.openExternal).toHaveBeenCalledWith("https://meet.google.com/x");
    expect(screen.queryByRole("button", { name: "Next month" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Join with Google Meet" })).toBeNull();
    expect(screen.queryByRole("list", { name: "Tasks" })).toBeNull();
    expect(screen.queryByRole("textbox", { name: "Quick add an event" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Sign in to Google in the calendar window" })).toBeNull();
  });

  it("tells the other windows which view it switched to", async () => {
    await show();
    fireEvent.click(corner("Collapse"));
    expect(mocks.broadcast).toHaveBeenLastCalledWith("widget-view-changed", "compact");
    fireEvent.click(corner("Expand"));
    expect(mocks.broadcast).toHaveBeenLastCalledWith("widget-view-changed", "full");
  });

  it("a load error offers to retry", async () => {
    const { loads } = await show({ upcoming: null, failed: true });
    fireEvent.click(corner("Collapse"));
    const before = loads.upcoming.mock.calls.length;
    fireEvent.click(screen.getByRole("button", { name: "Couldn't load events. Retry" }));
    await flush();
    expect(loads.upcoming.mock.calls.length).toBe(before + 1);
  });

  it("the window keeps watching the card it shows after switching views", async () => {
    mocks.tauri = true;
    const watched: Element[] = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe(el: Element) {
          watched.push(el);
        }
        disconnect() {}
      },
    );
    await show();
    fireEvent.click(corner("Collapse"));
    await flush();
    expect(watched.at(-1)).toBe(corner("Expand").parentElement);
    fireEvent.click(corner("Expand"));
    await flush();
    expect(watched.at(-1)).toBe(corner("Collapse").parentElement);
    vi.unstubAllGlobals();
  });

  it("offline: says since when; online: says nothing", async () => {
    await show({ offlineSince: new Date(2026, 10, 11, 11).getTime() });
    fireEvent.click(corner("Collapse"));
    expect(document.querySelector("[class*=offline]")?.textContent).toMatch(/^Offline/);
    cleanup();
    await show();
    expect(document.querySelector("[class*=offline]")).toBeNull();
  });

  it("counts today's and overdue tasks; the count expands the widget", async () => {
    await show({ status: withTasks, tasks: due });
    fireEvent.click(corner("Collapse"));
    fireEvent.click(screen.getByRole("button", { name: "2 tasks for today" }));
    expect(screen.getByRole("list", { name: "Tasks" })).toBeTruthy();
    expect(corner("Collapse")).toBeTruthy();
  });

  it("no tasks due: no count", async () => {
    await show({ status: withTasks, tasks: [task("Tomorrow's", "2026-11-12")] });
    fireEvent.click(corner("Collapse"));
    expect(screen.queryByRole("button", { name: /for today/ })).toBeNull();
  });

  it("not signed in: the hint stays", async () => {
    await show({ status: { clientSource: "build", accounts: [] } });
    fireEvent.click(corner("Collapse"));
    expect(screen.getByRole("button", { name: "Sign in to Google in the calendar window" })).toBeTruthy();
  });

  it("the choice is remembered for the next start, both ways", async () => {
    await show();
    fireEvent.click(corner("Collapse"));
    expect(JSON.parse(localStorage.getItem(COMPACT_KEY)!)).toBe(true);
    cleanup();
    await show();
    expect(screen.queryByRole("button", { name: "Next month" })).toBeNull();
    fireEvent.click(corner("Expand"));
    expect(corner("Collapse").title).toBe("Collapse");
    expect(JSON.parse(localStorage.getItem(COMPACT_KEY)!)).toBe(false);
    cleanup();
    await show();
    expect(screen.getByRole("button", { name: "Next month" })).toBeTruthy();
  });

  it("a stored value that is not a choice opens the full widget", async () => {
    localStorage.setItem(COMPACT_KEY, '"yes"');
    await show();
    expect(screen.getByRole("button", { name: "Next month" })).toBeTruthy();
  });

  it("the corner button does not drag the window", async () => {
    mocks.tauri = true;
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        disconnect() {}
      },
    );
    await show();
    fireEvent.mouseDown(corner("Collapse"), { button: 0 });
    await flush();
    expect(mocks.startDragging).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});

it("a line typed in quick add waits for the new sign-in when the sign-in expires", async () => {
  const { scope } = await show({ calendars: [CALENDARS[0]] });
  const line = () => screen.queryByRole("textbox", { name: "Quick add an event" }) as HTMLInputElement | null;
  fireEvent.change(line()!, { target: { value: "Dentist tomorrow 10:00" } });
  const become = async (status: AuthStatus) => {
    await act(() => allSettled($status, { scope, params: status }));
    await act(() => allSettled(refreshRequested, { scope }));
  };
  await become({ ...signedIn, accounts: [{ email: ME, signedIn: false, features: [] }] });
  expect(line()).toBeNull();
  expect(screen.getByText("Sign in to Google in the calendar window")).toBeTruthy();
  await become(signedIn);
  expect(line()!.value).toBe("Dentist tomorrow 10:00");
});

describe("the preview", () => {
  const demo: AuthStatus = { clientSource: "build", accounts: [{ email: "demo", signedIn: true, features: [] }] };
  const label = () => screen.queryByRole("button", { name: /This is an example/ });

  it("is labeled, and the label opens the sign-in panel of the main window", async () => {
    await show({ status: demo });
    fireEvent.click(label()!);
    expect(mocks.openMain).toHaveBeenCalledWith();
    expect(mocks.broadcast).toHaveBeenCalledWith("open-sign-in");
  });

  it("has no label once signed in", async () => {
    await show();
    expect(label()).toBeNull();
  });
});

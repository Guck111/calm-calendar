// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { allSettled, fork, type Scope } from "effector";
import { Provider } from "effector-react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Task } from "@/shared/api/tasks";
import type { AuthStatus, CalendarEvent, Feature } from "@/shared/api/types";
import { setLang } from "@/shared/i18n";
import { formatTimeRange } from "@/shared/lib/date";
import { ME, event } from "@/ui/app-scope.test-utils";
import { broadcast } from "@/shared/api/bus";
import { connectionChanged, offlineText, savedDataText } from "@/model/connection";
import { $now, $today, askScheduleFx, completeTaskFx, fetchStatusFx, widgetStarted } from "@/widget/model";
import { schedule } from "@/widget/schedule.test-utils";
import type { SharedSchedule } from "@/shared/api/schedule";
import { AgendaWindow } from "./AgendaWindow";

const mocks = vi.hoisted(() => ({
  tauri: true,
  openMain: vi.fn((_date?: string) => {}),
  invoke: vi.fn(async (_cmd: string) => undefined),
  listeners: new Map<string, (payload?: unknown) => void>(),
  openExternal: vi.fn(async (_url: string) => {}),
}));
vi.mock("@/shared/api/bus", async (real) => ({
  ...(await real<object>()),
  get inTauri() {
    return mocks.tauri;
  },
  openMain: mocks.openMain,
  broadcast: vi.fn(),
  subscribe: (name: string, handler: () => void, listening?: () => void) => {
    mocks.listeners.set(name, handler);
    listening?.();
    return () => mocks.listeners.delete(name);
  },
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("@/shared/api/open", () => ({ openExternal: mocks.openExternal }));

// Wednesday, November 11, 2026, 12:00
const NOW = new Date(2026, 10, 11, 12, 0);
const at = (d: number, h: number, m = 0) => new Date(2026, 10, d, h, m);
const signedIn: AuthStatus = { clientSource: "build", accounts: [{ email: ME, signedIn: true, features: [] }] };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
  vi.setSystemTime(NOW);
  setLang("en");
  mocks.tauri = true;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
  mocks.listeners.clear();
  setLang("ru");
});

const flush = () => act(async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
});

const show = async ({ status = signedIn as AuthStatus | (() => AuthStatus), upcoming = [] as CalendarEvent[], pending = false, now = NOW, tasks = [] as Task[], tickRefused = "", sent = (): Partial<SharedSchedule> => ({}) } = {}) => {
  const loads = vi.fn();
  const scope: Scope = fork({
    values: [[$now, now], [$today, at(11, 0)]] as never,
    handlers: [
      [fetchStatusFx, async () => (typeof status === "function" ? status() : status)],
      [
        askScheduleFx,
        async (asked: { accounts: string[] }) => {
          loads(asked);
          return pending || !asked.accounts.length ? null : schedule({ accounts: asked.accounts, events: upcoming, ...sent() });
        },
      ],
      [
        completeTaskFx,
        async (t: Task) => {
          if (tickRefused) throw { kind: "network", message: tickRefused };
          return { ...t, completed: true };
        },
      ],
    ] as never,
  });
  if (!pending) await allSettled(widgetStarted, { scope });
  render(
    <Provider value={scope}>
      <AgendaWindow />
    </Provider>,
  );
  await flush();
  if (tasks.length) await send(tasks);
  return { scope, loads };
};

/** the main window sends its tasks */
const send = async (tasks: Task[]) => {
  await act(async () => mocks.listeners.get("tasks-shared")?.({ tasks }));
  await flush();
};

const headings = () => screen.queryAllByRole("heading").map((h) => h.textContent);

describe("tray agenda", () => {
  it("before the status is known: only the way to the calendar", async () => {
    const scope = fork({ handlers: [[fetchStatusFx, () => new Promise(() => {})]] as never });
    render(
      <Provider value={scope}>
        <AgendaWindow />
      </Provider>,
    );
    await flush();
    expect(headings()).toEqual([]);
    expect(screen.queryByText("Sign in to Google in the calendar window")).toBeNull();
    expect(screen.getByRole("button", { name: "Open calendar" })).toBeTruthy();
  });

  it("accounts that could not be read the first time: the window says so and reads them again at a click", async () => {
    let locked = true;
    await show({ status: () => {
      if (locked) throw { kind: "unavailable", message: "locked" };
      return signedIn;
    } });
    expect(headings()).toEqual([]);
    expect(screen.queryByText("Sign in to Google in the calendar window")).toBeNull();
    locked = false;
    fireEvent.click(screen.getByRole("button", { name: "Couldn't load events. Retry" }));
    await flush();
    expect(headings()).toHaveLength(2);
    expect(screen.queryByRole("button", { name: "Couldn't load events. Retry" })).toBeNull();
  });

  it("signed out: a hint", async () => {
    await show({ status: { clientSource: "build", accounts: [] } });
    expect(screen.getByText("Sign in to Google in the calendar window")).toBeTruthy();
    expect(headings()).toEqual([]);
  });

  it("today and tomorrow with their dates; an empty day says so", async () => {
    await show();
    expect(headings()).toEqual(["TodayWed, November 11", "TomorrowThu, November 12"]);
    expect(screen.getAllByText("Nothing planned")).toHaveLength(2);
  });

  it.each([[[] as Feature[]], [["tasks"] as Feature[]]])("calendars that did not load are not an empty day: the window says so and tries again at a click (features: %s)", async (features) => {
    let locked = true;
    const sent = () => (locked ? { calendars: null, events: null, failed: true } : {});
    await show({ status: { clientSource: "build", accounts: [{ email: ME, signedIn: true, features }] }, sent });
    const retry = () => screen.queryByRole("button", { name: "Couldn't load events. Retry" });
    expect(retry()).toBeTruthy();
    expect(headings()).toHaveLength(2);
    for (const text of ["Nothing planned", "Loading…"]) expect(screen.queryByText(text)).toBeNull();
    locked = false;
    fireEvent.click(retry()!);
    await flush();
    if (features.length) await send([]);
    expect(retry()).toBeNull();
    expect(screen.getAllByText("Nothing planned")).toHaveLength(2);
  });

  it("says how old the events are while saved ones are shown", async () => {
    const saved = at(11, 9).getTime();
    await show({ upcoming: [event({})], sent: () => ({ eventsSavedAt: saved }) });
    expect(screen.getByText(savedDataText(saved, new Date()))).toBeTruthy();
  });

  it("says nothing about the age of the events when they are fresh, or without a sign-in", async () => {
    await show({ upcoming: [event({})] });
    expect(document.querySelector("p:empty")).toBeNull();
    cleanup();
    const { scope } = await show({ status: { clientSource: "file", accounts: [] } });
    const saved = at(11, 9).getTime();
    await act(async () => void (await allSettled(connectionChanged, { scope, params: saved })));
    expect(screen.queryByText(offlineText(saved, new Date()))).toBeNull();
  });

  it("says that the calendar of another account did not load also beside events on both days", async () => {
    const both = [event({ start: at(11, 20), end: at(11, 21) }), event({ key: "k2", id: "e2", start: at(12, 9), end: at(12, 10) })];
    await show({ upcoming: both, sent: () => ({ failed: true }) });
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
    expect(screen.getByRole("button", { name: "Couldn't load events. Retry" })).toBeTruthy();
  });

  it("a day without events is not called empty while the calendar of another account did not load", async () => {
    let locked = true;
    const { scope } = await show({ upcoming: [event({ start: at(12, 9), end: at(12, 10) })], sent: () => ({ failed: locked }) });
    expect(screen.queryByText("Nothing planned")).toBeNull();
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
    locked = false;
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Couldn't load events. Retry" })));
    await allSettled(scope);
    expect(screen.getAllByText("Nothing planned")).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Couldn't load events. Retry" })).toBeNull();
  });

  it("an event without a title is named by the placeholder", async () => {
    await show({ upcoming: [event({ title: "", start: at(11, 13), end: at(11, 14) })] });
    expect(screen.getByText("(no title)")).toBeTruthy();
  });

  it("while loading the days say so", async () => {
    await show({ pending: true });
    expect(screen.getAllByText("Loading…")).toHaveLength(2);
  });

  it("each event with its time, all day for the whole day; ended ones dimmed, the current one marked", async () => {
    await show({
      upcoming: [
        event({ key: "a", id: "a", title: "Standup", start: at(11, 9), end: at(11, 9, 30) }),
        event({ key: "b", id: "b", title: "Lunch", start: at(11, 11, 30), end: at(11, 12, 30), colorId: "11" }),
        event({ key: "c", id: "c", title: "Trip", start: at(10, 18), end: at(12, 9) }),
        event({ key: "d", id: "d", title: "Holiday", allDay: true, start: at(12, 0), end: at(13, 0) }),
      ],
    });
    const rows = screen.getAllByRole("listitem");
    const text = rows.map((r) => r.textContent);
    expect(text).toContain(`${formatTimeRange(at(11, 9), at(11, 9, 30))}Standup`);
    expect(text).toContain("All dayHoliday");
    // a trip from yesterday evening to tomorrow morning: all of today, tomorrow until it ends
    expect(text.filter((t) => t === "All dayTrip")).toHaveLength(1);
    expect(text).toContain(`${formatTimeRange(at(10, 18), at(12, 9))}Trip`);
    const row = (title: string) => rows.find((r) => r.textContent?.endsWith(title)) as HTMLElement;
    expect(row("Standup").className).toContain("past");
    expect(row("Lunch").className).toContain("now");
    expect(row("Lunch").className).not.toContain("past");
    expect(row("Lunch").style.getPropertyValue("--c")).toMatch(/^#/);
    expect(row("Holiday").style.getPropertyValue("--c")).toBe("#4285f4");
  });

  it("an event opens its day in the calendar and hides the agenda; so does the footer", async () => {
    await show({ upcoming: [event({ key: "d", id: "d", title: "Holiday", allDay: true, start: at(12, 0), end: at(13, 0) })] });
    fireEvent.click(screen.getByRole("button", { name: /Holiday/ }));
    expect(mocks.openMain).toHaveBeenLastCalledWith("2026-11-12");
    expect(mocks.invoke).toHaveBeenCalledWith("hide_agenda");
    fireEvent.click(screen.getByRole("button", { name: "Open calendar" }));
    expect(mocks.openMain).toHaveBeenLastCalledWith(undefined);
    expect(mocks.invoke).toHaveBeenCalledTimes(2);
  });

  it("a call that starts soon has Join", async () => {
    const meeting = { provider: "Zoom", url: "https://zoom.us/j/1" } as CalendarEvent["meeting"];
    await show({
      upcoming: [
        event({ key: "a", id: "a", title: "Soon", start: at(11, 12, 10), end: at(11, 13), meeting }),
        event({ key: "b", id: "b", title: "Later", start: at(11, 16), end: at(11, 17), meeting }),
      ],
    });
    const join = screen.getByRole("button", { name: "Join" });
    expect(join.title).toBe("Join with Zoom");
    fireEvent.click(join);
    expect(mocks.openExternal).toHaveBeenCalledWith("https://zoom.us/j/1");
  });

  it("Esc hides it; in a browser there is nothing to hide", async () => {
    await show();
    fireEvent.keyDown(window, { key: "Enter" });
    expect(mocks.invoke).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(mocks.invoke).toHaveBeenCalledWith("hide_agenda");
    cleanup();
    vi.clearAllMocks();
    mocks.tauri = false;
    await show();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(mocks.invoke).not.toHaveBeenCalled();
  });

  it("shows what the main window sends, and asks for nothing more on a show", async () => {
    const { loads } = await show({ pending: true });
    await act(async () => mocks.listeners.get("events-shared")?.(JSON.parse(JSON.stringify(schedule({ events: [event({ title: "Standup", start: at(11, 13), end: at(11, 14) })] })))));
    expect(screen.getByRole("listitem").textContent).toBe(`${formatTimeRange(at(11, 13), at(11, 14))}Standup`);
    const before = loads.mock.calls.length;
    await act(async () => mocks.listeners.get("agenda-shown")?.());
    await flush();
    expect(loads.mock.calls.length).toBe(before);
    expect(broadcast).not.toHaveBeenCalledWith("refresh-asked");
  });

  it("asks for what the main window has as soon as it listens, before the accounts are read", async () => {
    const asked = vi.fn();
    const scope = fork({ handlers: [[fetchStatusFx, () => new Promise(() => {})], [askScheduleFx, asked]] as never });
    render(<Provider value={scope}><AgendaWindow /></Provider>);
    await flush();
    expect(asked).toHaveBeenCalledTimes(1);
  });

  it("a show reads the accounts again after a read that failed", async () => {
    let locked = true;
    await show({ status: () => {
      if (locked) throw { kind: "unavailable", message: "locked" };
      return signedIn;
    } });
    locked = false;
    await act(async () => mocks.listeners.get("agenda-shown")?.());
    await flush();
    expect(headings()).toHaveLength(2);
  });

  it("asks for no month: it shows no grid", async () => {
    const { loads } = await show();
    expect(loads.mock.calls.every(([asked]) => !("month" in asked))).toBe(true);
  });

  it("the clock moves every half minute, so a meeting turns current", async () => {
    vi.setSystemTime(at(11, 11, 59));
    await show({ now: at(11, 11, 59), upcoming: [event({ key: "b", id: "b", title: "Next", start: at(11, 12, 0), end: at(11, 13) })] });
    const row = () => screen.getAllByRole("listitem").find((r) => r.textContent?.endsWith("Next")) as HTMLElement;
    expect(row().className).not.toContain("now");
    act(() => void vi.advanceTimersByTime(29_000));
    expect(row().className).not.toContain("now");
    vi.setSystemTime(at(11, 12, 0));
    act(() => void vi.advanceTimersByTime(1_000));
    expect(row().className).toContain("now");
  });

  it("once closed it stops listening and ticking", async () => {
    await show();
    cleanup();
    expect(mocks.listeners.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(mocks.invoke).not.toHaveBeenCalled();
  });
});

describe("what counts as all day", () => {
  it("a timed event covering exactly the whole day, or more, is all day; a shorter one shows its time", async () => {
    await show({
      upcoming: [
        event({ key: "a", id: "a", title: "Exact", start: at(12, 0), end: at(13, 0) }),
        event({ key: "b", id: "b", title: "Short", start: at(12, 0), end: at(12, 23, 59) }),
        event({ key: "c", id: "c", title: "Late", start: at(12, 0, 1), end: at(13, 1) }),
      ],
    });
    const text = screen.getAllByRole("listitem").map((r) => r.textContent);
    expect(text).toContain("All dayExact");
    expect(text).toContain(`${formatTimeRange(at(12, 0), at(12, 23, 59))}Short`);
    expect(text).toContain(`${formatTimeRange(at(12, 0, 1), at(13, 1))}Late`);
  });

  it("each show moves the clock even without new events", async () => {
    await show({ upcoming: [event({ key: "a", id: "a", title: "Call", start: at(11, 12, 30), end: at(11, 13) })] });
    const row = () => screen.getAllByRole("listitem").find((r) => r.textContent?.endsWith("Call")) as HTMLElement;
    expect(row().className).not.toContain("now");
    vi.setSystemTime(at(11, 12, 40));
    await act(async () => mocks.listeners.get("agenda-shown")?.());
    expect(row().className).toContain("now");
  });
});

const task = (title: string, due: string): Task => ({ key: `l\u0000${title}`, id: title, listId: "l", account: ME, title, due, completed: false, position: title });
const withTasks: AuthStatus = { clientSource: "build", accounts: [{ email: ME, signedIn: true, features: ["tasks"] }] };

describe("tasks in the tray agenda", () => {
  it("today has its tasks and the overdue ones, tomorrow its own; a day with only tasks is not empty", async () => {
    await show({ status: withTasks, tasks: [task("Overdue", "2026-11-02"), task("Pay rent", "2026-11-11"), task("Call mum", "2026-11-12")] });
    const [today, tomorrow] = screen.getAllByRole("list", { name: "Tasks" });
    expect(within(today).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["Mon, Nov 2Overdue", "Pay rent"]);
    expect(within(tomorrow).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["Call mum"]);
    expect(screen.queryByText("Nothing planned")).toBeNull();
  });

  it("asks the calendar window for its tasks and says it is loading a day without events until they come", async () => {
    await show({ status: withTasks });
    expect(broadcast).toHaveBeenCalledWith("tasks-asked");
    expect(screen.getAllByText("Loading…")).toHaveLength(2);
    await send([]);
    expect(screen.getAllByText("Nothing planned")).toHaveLength(2);
  });

  it("still without its tasks when it is opened again, it asks for them at once", async () => {
    await show({ status: withTasks });
    vi.mocked(broadcast).mockClear();
    await act(async () => mocks.listeners.get("agenda-shown")?.());
    expect(broadcast).toHaveBeenCalledWith("tasks-asked");
  });

  it("a change of a task in the calendar window shows here, without reading the events again", async () => {
    const { loads } = await show({ status: withTasks, tasks: [task("Pay rent", "2026-11-11")] });
    const eventReads = loads.mock.calls.length;
    await send([task("Pay rent", "2026-11-11"), task("Call mum", "2026-11-12")]);
    const [today, tomorrow] = screen.getAllByRole("list", { name: "Tasks" });
    expect(within(today).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["Pay rent"]);
    expect(within(tomorrow).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["Call mum"]);
    expect(loads.mock.calls.length).toBe(eventReads);
  });

  it("a tick Google refuses brings the task back and says why", async () => {
    await show({ status: withTasks, tasks: [task("Pay rent", "2026-11-11")], tickRefused: "offline" });
    fireEvent.click(screen.getByRole("checkbox", { name: "Mark “Pay rent” as done" }));
    await flush();
    expect(screen.getByRole("button", { name: "Pay rent" })).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toBe("Couldn't save the task: offline");
  });

  it("a click on a task opens it in the calendar and hides the agenda", async () => {
    await show({ status: withTasks, tasks: [task("Pay rent", "2026-11-11")] });
    fireEvent.click(screen.getByRole("button", { name: "Pay rent" }));
    expect(mocks.openMain).toHaveBeenCalledWith();
    expect(mocks.invoke).toHaveBeenCalledWith("hide_agenda");
  });

  it("a sign-out in the calendar window takes the tasks of that account away", async () => {
    const work = { email: "work@example.com", signedIn: true, features: [] };
    let status: AuthStatus = { clientSource: "build", accounts: [...withTasks.accounts, work] };
    await show({ status: () => status, tasks: [task("Pay rent", "2026-11-11")] });
    expect(screen.getByRole("button", { name: "Pay rent" })).toBeTruthy();

    status = { clientSource: "build", accounts: [work] };
    await act(async () => mocks.listeners.get("auth-changed")?.());
    await flush();
    expect(screen.queryByRole("button", { name: "Pay rent" })).toBeNull();
  });

  it("tasks allowed in the calendar window come here", async () => {
    let status = signedIn;
    await show({ status: () => status });
    expect(screen.queryByRole("list", { name: "Tasks" })).toBeNull();

    status = withTasks;
    await act(async () => mocks.listeners.get("auth-changed")?.());
    await flush();
    await send([task("Pay rent", "2026-11-11")]);
    expect(screen.getByRole("button", { name: "Pay rent" })).toBeTruthy();
  });
});

it("the tray agenda labels the examples of the preview only", async () => {
  await show({ status: { clientSource: "build", accounts: [{ email: "demo", signedIn: true, features: [] }] } });
  expect(screen.getByText("This is an example")).toBeTruthy();
  cleanup();
  await show();
  expect(screen.queryByText("This is an example")).toBeNull();
});

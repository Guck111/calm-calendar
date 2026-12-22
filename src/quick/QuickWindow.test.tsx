// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { fork, type Scope } from "effector";
import { Provider } from "effector-react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthStatus, Calendar } from "../shared/api/types";
import { setLang } from "../shared/i18n";
import { CALENDARS, ME, MINE, SHARED } from "../ui/app-scope.test-utils";
import { askTasksFx, fetchCalendarsFx, fetchMonthFx, fetchStatusFx, fetchUpcomingFx } from "../widget/model";
import { QuickWindow } from "./QuickWindow";

const mocks = vi.hoisted(() => ({
  tauri: true,
  openMain: vi.fn((_date?: string) => {}),
  broadcast: vi.fn((_name: string, _payload?: unknown) => {}),
  invoke: vi.fn(async (_cmd: string) => undefined),
  track: vi.fn((_name: string, _props?: object) => {}),
  saveEvent: vi.fn(async (_draft: object) => {}),
  listeners: new Map<string, () => void>(),
}));
vi.mock("../shared/api/bus", async (real) => ({
  ...(await real<object>()),
  get inTauri() {
    return mocks.tauri;
  },
  openMain: mocks.openMain,
  broadcast: mocks.broadcast,
  subscribe: (name: string, handler: () => void) => {
    mocks.listeners.set(name, handler);
    return () => mocks.listeners.delete(name);
  },
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("../shared/telemetry", async (real) => ({ ...(await real<object>()), track: mocks.track }));
vi.mock("../shared/api/calendar", async (real) => ({ ...(await real<object>()), saveEvent: mocks.saveEvent }));

const signedIn: AuthStatus = { clientSource: "build", accounts: [{ email: ME, signedIn: true, features: [] }] };
const withTasks: AuthStatus = { clientSource: "build", accounts: [{ email: ME, signedIn: true, features: ["tasks"] }] };

// Wednesday, November 11, 2026, 12:00
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 10, 11, 12));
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

const show = async ({
  status = signedIn as AuthStatus | "pending" | (() => AuthStatus),
  calendars = CALENDARS as Calendar[] | "pending" | "failed",
} = {}) => {
  const loads = vi.fn();
  const taskReads = vi.fn();
  const eventReads = vi.fn();
  const scope: Scope = fork({
    handlers: [
      [
        fetchStatusFx,
        async () => (status === "pending" ? new Promise(() => {}) : typeof status === "function" ? status() : status),
      ],
      [
        fetchCalendarsFx,
        () => {
          loads();
          if (calendars === "pending") return new Promise(() => {});
          if (calendars === "failed") return Promise.reject({ kind: "network", message: "offline" });
          return Promise.resolve(calendars);
        },
      ],
      [fetchUpcomingFx, async () => (eventReads(), { events: [] })],
      [fetchMonthFx, async ({ month }: { month: Date }) => (eventReads(), { month, events: [] })],
      [askTasksFx, async () => taskReads()],
    ] as never,
  });
  render(
    <Provider value={scope}>
      <QuickWindow />
    </Provider>,
  );
  await flush();
  return { scope, loads, taskReads, eventReads };
};

const line = () => screen.getByRole("textbox", { name: "Quick add an event" }) as HTMLInputElement;

describe("quick add window", () => {
  it("before the status is known: nothing", async () => {
    const view = await show({ status: "pending" });
    expect(view).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByText(/Sign in|Loading/)).toBeNull();
  });

  it("accounts that could not be read the first time: the window says so and reads them again at a click", async () => {
    let locked = true;
    await show({ status: () => {
      if (locked) throw { kind: "unavailable", message: "locked" };
      return signedIn;
    } });
    expect(screen.queryByRole("textbox")).toBeNull();
    locked = false;
    fireEvent.click(screen.getByRole("button", { name: "Couldn't load the calendars. Retry" }));
    await flush();
    expect(line()).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Retry/ })).toBeNull();
  });

  it("signed out: a hint", async () => {
    await show({ status: { clientSource: "build", accounts: [] } });
    expect(screen.getByText("Sign in to Google in the calendar window")).toBeTruthy();
  });

  it("while the calendars load it waits instead of saying there is no calendar", async () => {
    await show({ calendars: "pending" });
    expect(screen.getByText("Loading…")).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("calendars that failed to load still let the line open: it will name the problem itself", async () => {
    await show({ calendars: "failed" });
    expect(line()).toBeTruthy();
  });

  it("the line is ready with the cursor in it", async () => {
    await show();
    expect(document.activeElement).toBe(line());
    expect(line().placeholder).toBe("e.g. tomorrow 7pm English class 50 min");
    expect(line().closest("div")?.className).toContain("popup");
  });

  it("Enter creates in a writable calendar, tells the calendar window and hides", async () => {
    await show({ calendars: [CALENDARS.find((c) => c.id === SHARED) as Calendar, ...CALENDARS] });
    fireEvent.change(line(), { target: { value: "tomorrow 7pm gym" } });
    fireEvent.keyDown(line(), { key: "Enter" });
    await flush();
    expect(mocks.saveEvent).toHaveBeenCalledWith(expect.objectContaining({ calendarId: MINE, title: "Gym" }));
    expect(mocks.broadcast).toHaveBeenCalledWith("events-changed", { from: "quick", calendarId: MINE });
    expect(mocks.track).toHaveBeenCalledWith("event_created", { via: "quick_add" });
    expect(mocks.invoke).toHaveBeenCalledWith("hide_quick");
  });

  it.each([
    ["was refused", {}, 0],
    ["may be in Google", { draft: {} }, 1],
  ])("an event that %s keeps the window open; the calendar hears of it when it may be there", async (_, left, times) => {
    mocks.saveEvent.mockRejectedValueOnce({ kind: "network", message: "offline", ...left });
    await show();
    fireEvent.change(line(), { target: { value: "tomorrow 7pm gym" } });
    fireEvent.keyDown(line(), { key: "Enter" });
    await flush();
    expect(mocks.broadcast.mock.calls.filter(([name]) => name === "events-changed")).toHaveLength(times);
    expect(mocks.track).not.toHaveBeenCalled();
    expect(mocks.invoke).not.toHaveBeenCalledWith("hide_quick");
  });

  it("Ctrl+Enter opens the calendar on that day with the form and hides", async () => {
    await show();
    fireEvent.change(line(), { target: { value: "tomorrow 7pm gym" } });
    fireEvent.keyDown(line(), { key: "Enter", ctrlKey: true });
    expect(mocks.openMain).toHaveBeenCalledWith("2026-11-12");
    expect(mocks.broadcast).toHaveBeenCalledWith("open-draft", expect.objectContaining({ title: "Gym" }));
    expect(mocks.invoke).toHaveBeenCalledWith("hide_quick");
  });

  it("each show reloads the calendars and puts the cursor back", async () => {
    const { loads } = await show();
    const n = loads.mock.calls.length;
    line().blur();
    await act(async () => mocks.listeners.get("quick-shown")?.());
    await flush();
    expect(loads.mock.calls.length).toBe(n + 1);
    expect(document.activeElement).toBe(line());
  });

  it("a sign-in in the calendar window opens the line", async () => {
    let status: AuthStatus = { clientSource: "build", accounts: [] };
    await show({ status: () => status });
    expect(screen.getByText("Sign in to Google in the calendar window")).toBeTruthy();

    status = signedIn;
    await act(async () => mocks.listeners.get("auth-changed")?.());
    await flush();
    expect(line()).toBeTruthy();
  });

  it("a sign-out in the calendar window closes the line", async () => {
    let status = signedIn;
    await show({ status: () => status });
    expect(line()).toBeTruthy();

    status = { clientSource: "build", accounts: [] };
    await act(async () => mocks.listeners.get("auth-changed")?.());
    await flush();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.getByText("Sign in to Google in the calendar window")).toBeTruthy();
  });

  it("an event or a task changed, a calendar or a task list hidden elsewhere do not make it read: it reads on every show", async () => {
    const { loads } = await show();
    expect([...mocks.listeners.keys()].sort()).toEqual(["auth-changed", "quick-shown"]);
    const reads = () => loads.mock.calls.length;
    const before = reads();
    await act(async () => {
      mocks.listeners.get("events-changed")?.();
      mocks.listeners.get("tasks-changed")?.();
      window.dispatchEvent(new StorageEvent("storage", { key: "calm.calendarVisibility" }));
      window.dispatchEvent(new StorageEvent("storage", { key: "calm.taskListVisibility" }));
    });
    await flush();
    expect(reads()).toEqual(before);
  });

  it("asks for no tasks, which it does not show: neither when it opens, nor on a show, nor after a sign-in", async () => {
    const { taskReads } = await show({ status: withTasks });
    await act(async () => {
      mocks.listeners.get("quick-shown")?.();
      mocks.listeners.get("auth-changed")?.();
    });
    await flush();
    expect(taskReads).not.toHaveBeenCalled();
    expect(mocks.listeners.has("tasks-shared")).toBe(false);
  });

  it("reads no events, which it does not show: neither when it opens, nor on a show, nor after a sign-in", async () => {
    const { loads, eventReads } = await show();
    await act(async () => {
      mocks.listeners.get("quick-shown")?.();
      mocks.listeners.get("auth-changed")?.();
    });
    await flush();
    expect(loads.mock.calls.length).toBeGreaterThan(1);
    expect(eventReads).not.toHaveBeenCalled();
  });

  it("Esc hides the window; in a browser there is nothing to hide", async () => {
    await show();
    fireEvent.keyDown(window, { key: "Enter" });
    expect(mocks.invoke).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(mocks.invoke).toHaveBeenCalledWith("hide_quick");
    cleanup();
    vi.clearAllMocks();
    mocks.tauri = false;
    await show();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(mocks.invoke).not.toHaveBeenCalled();
  });

  it("once closed it stops listening", async () => {
    await show();
    cleanup();
    expect(mocks.listeners.size).toBe(0);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(mocks.invoke).not.toHaveBeenCalled();
  });

  it("starts loading the calendars by itself when it opens", async () => {
    const { loads } = await show();
    expect(loads).toHaveBeenCalledTimes(1);
  });
});

describe("an expired sign-in", () => {
  const expired: AuthStatus = { ...signedIn, accounts: [{ email: ME, signedIn: false, features: [] }] };
  const raw = ({ clientSource, accounts }: AuthStatus) => ({
    client_source: clientSource, accounts: accounts.map((a) => ({ email: a.email, signed_in: a.signedIn, features: a.features })),
  });

  it("asks to sign in: nothing typed can land in the examples", async () => {
    mocks.invoke.mockResolvedValue(raw(expired) as never);
    const { getAuthStatus } = await import("../shared/api/bridge");
    await show({ status: await getAuthStatus() });
    expect(screen.getByText("Sign in to Google in the calendar window")).toBeTruthy();
    expect(screen.queryByText("This is an example")).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("keeps the typed line until the new sign-in, and takes it off once the event is created", async () => {
    let status = signedIn;
    await show({ status: () => status });
    fireEvent.change(line(), { target: { value: "Dentist tomorrow 10:00" } });
    const recheck = async (next: AuthStatus) => {
      status = next;
      act(() => mocks.listeners.get("auth-changed")?.());
      await flush();
    };
    await recheck(expired);
    expect(screen.queryByRole("textbox")).toBeNull();
    await recheck(signedIn);
    expect(line().value).toBe("Dentist tomorrow 10:00");
    fireEvent.keyDown(line(), { key: "Enter" });
    await flush();
    expect(mocks.saveEvent).toHaveBeenCalledWith(expect.objectContaining({ title: "Dentist", calendarId: MINE }));
    expect(line().value).toBe("");
  });
});

describe("calendars of the window", () => {
  it("a calendar shared for writing can take the event", async () => {
    const writer = { ...CALENDARS[0], id: "writer-calendar", accessRole: "writer" as const };
    await show({ calendars: [CALENDARS.find((c) => c.id === SHARED) as Calendar, writer] });
    fireEvent.change(line(), { target: { value: "tomorrow 7pm gym" } });
    fireEvent.keyDown(line(), { key: "Enter" });
    await flush();
    expect(mocks.saveEvent).toHaveBeenCalledWith(expect.objectContaining({ calendarId: "writer-calendar" }));
  });
});

it("the quick add window labels the examples of the preview only", async () => {
  await show({ status: { clientSource: "build", accounts: [{ email: "demo", signedIn: true, features: [] }] } });
  expect(screen.getByText("This is an example")).toBeTruthy();
  cleanup();
  await show();
  expect(screen.queryByText("This is an example")).toBeNull();
});

// @vitest-environment jsdom
// Ctrl+Enter in the widget or quick add while a form is open in the main window: nothing typed is replaced.
// Replaced are Rust and the messages between windows
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { allSettled, type EventCallable } from "effector";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { fetchStatusFx, signOutFx } from "@/model/auth";
import { createClicked, deleteRequested, eventMoved, eventOpened, moveFx, saveFx } from "@/model/editor";
import { dateSelected } from "@/model/view";
import { setCurrent } from "@/shared/api/active-account";
import type { EventDraft } from "@/shared/api/types";
import { setLang } from "@/shared/i18n";
import { appScope, event, ME, MINE, renderIn, SHARED, WORK, WORK_CAL } from "@/ui/app-scope.test-utils";
import { keepFocus } from "@/ui/focus";
import { App } from "./App";

const mocks = vi.hoisted(() => {
  window.matchMedia ??= ((media: string) => ({ matches: false, media, addEventListener() {}, removeEventListener() {} })) as never;
  return { listeners: new Map<string, (payload: unknown) => void>() };
});
vi.mock("@tauri-apps/api/core", () => ({ invoke: async () => undefined }));
vi.mock("@/shared/api/bus", async (real) => ({
  ...(await real<object>()),
  subscribe: (name: string, handler: (payload: unknown) => void) => {
    mocks.listeners.set(name, handler);
    return () => mocks.listeners.delete(name);
  },
}));

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  Object.defineProperty(document, "fonts", { value: new EventTarget(), configurable: true });
  setLang("en");
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  setCurrent(null);
  mocks.listeners.clear();
  vi.unstubAllGlobals();
});

type Answer = () => Promise<undefined>;
const started = async (save: Answer = async () => undefined) => {
  let accounts = [ME, WORK].map((email) => ({ email, signedIn: true, features: [] }));
  let status = async () => ({ clientSource: "build", accounts });
  const scope = await appScope({
    accounts: [ME, WORK],
    handlers: [[saveFx, () => save()], [fetchStatusFx, async () => status()], [signOutFx, async () => undefined], [moveFx, async () => undefined]],
  });
  renderIn(scope, <App />);
  const run = <T,>(unit: EventCallable<T>, ...[params]: T extends void ? [] : [T]) =>
    act(() => allSettled(unit as EventCallable<unknown>, { scope, params }));
  const accountsNow = async (next: typeof accounts) => {
    accounts = next;
    await act(() => allSettled(fetchStatusFx, { scope }));
  };
  /** without waiting for what it leads to, like the 8 seconds of "Undo" */
  const start = <T,>(unit: EventCallable<T>, params: NoInfer<T>) => act(async () => void allSettled(unit as EventCallable<unknown>, { scope, params }));
  const signOut = (account: string) => act(async () => void allSettled(signOutFx, { scope, params: account }));
  const statusFails = () => void (status = () => Promise.reject(new Error("no answer")));
  return { run, start, signOut, statusFails, accountsNow, accounts: () => accounts };
};

const sent = (title: string, over: Partial<EventDraft> = {}) =>
  act(async () => mocks.listeners.get("open-draft")!({
    calendarId: MINE, title, allDay: false, startDate: "2026-11-19", endDate: "2026-11-19",
    startTime: "18:00", endTime: "19:00", location: "", description: "", recurrence: [], guests: [], ...over,
  }));
const form = () => within(screen.getByRole("dialog"));
const title = () => form().getByPlaceholderText<HTMLInputElement>("Title").value;
const focused = () => document.activeElement === form().getByPlaceholderText("Title");
const type = (text: string) => fireEvent.change(form().getByPlaceholderText("Title"), { target: { value: text } });
const press = (name: string) => act(async () => void fireEvent.click(form().getByRole("button", { name })));
const waits = (...titles: string[]) => 
  // on screen, and for a screen reader
  expect(form().queryAllByText(/^Opens after/).map((line) => line.textContent)).toEqual(titles.length ? Array(2).fill(`Opens after this form: ${titles.join(", ")}`) : []);
const typed = async (app: Awaited<ReturnType<typeof started>>) => {
  await app.run(createClicked);
  type("Dinner with Anna");
};

it("opens at once when nothing is open, and over the card of an event", async () => {
  const app = await started();
  await sent("Gym");
  expect(title()).toBe("Gym");
  waits();
  await press("Close");
  await app.run(eventOpened, event());
  await sent("Dentist");
  expect(title()).toBe("Dentist");
});

it.each([["saved", "Save"], ["closed", "Close"]])("leaves the open form as it is, and opens once that is %s", async (_, button) => {
  await typed(await started());
  await sent("Gym");
  expect(title()).toBe("Dinner with Anna");
  waits("Gym");
  await press(button);
  expect(title()).toBe("Gym");
  expect(focused()).toBe(true);
  waits();
  await press("Close");
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("opening after a form, leaves the calendar where it is, and the message of the save above it", async () => {
  const failed = [{ account: WORK, error: { kind: "network", message: "No connection" } }];
  const app = await started(async () => ({ notMarked: failed }) as never);
  await typed(app);
  await sent("Gym");
  await app.run(dateSelected, new Date(2026, 11, 1));
  await press("Save");
  expect(title()).toBe("Gym");
  expect(screen.getAllByRole("status")[0].textContent).toContain("No connection");
  expect(screen.getByRole("main").textContent).toContain("December 1");
});

it("waits behind a form where nothing was changed, with what is typed in its guests field", async () => {
  const app = await started();
  await app.run(createClicked);
  const guests = () => form().getByPlaceholderText<HTMLInputElement>(/mail/i);
  fireEvent.change(guests(), { target: { value: "anna@exam" } });
  await sent("Gym");
  expect(guests().value).toBe("anna@exam");
  waits("Gym");
  await press("Close");
  expect(title()).toBe("Gym");
  expect(guests().value).toBe("");
});

it("several open one by one in their order, also one sent over a form that waited itself", async () => {
  await typed(await started());
  await sent("Gym");
  await sent("");
  waits("Gym", "(no title)");
  await press("Close");
  expect(title()).toBe("Gym");
  await sent("Dentist");
  waits("(no title)", "Dentist");
  await press("Save");
  expect(title()).toBe("");
  await press("Close");
  expect(title()).toBe("Dentist");
});

it("a save that failed keeps the form, and the draft waits on; one on its way too", async () => {
  let refuse = (_: unknown) => {};
  const answers: Answer[] = [() => new Promise((_, no) => (refuse = no)), async () => undefined];
  await typed(await started(() => answers.shift()!()));
  await press("Save");
  await sent("Gym");
  expect(title()).toBe("Dinner with Anna");
  await act(async () => refuse({ kind: "network", message: "No connection" }));
  expect(form().getByRole("alert").textContent).toBe("No connection");
  expect(title()).toBe("Dinner with Anna");
  waits("Gym");
  await press("Save");
  expect(title()).toBe("Gym");
});

it("opens when the change of an event is cancelled", async () => {
  const app = await started();
  await app.run(eventOpened, event());
  await press("Edit");
  await sent("Gym");
  expect(title()).toBe("Dentist");
  await press("Cancel");
  expect(title()).toBe("Gym");
});

it("goes with the sign-out of its account; an expired sign-in keeps it", async () => {
  const app = await started();
  await typed(app);
  await sent("Work party", { calendarId: WORK_CAL });
  await sent("Gym");
  const [me, work] = app.accounts();
  await app.accountsNow([{ ...me, signedIn: false }, work]);
  waits("Work party", "Gym");
  await app.accountsNow([me]);
  waits("Gym");
  await app.accountsNow([me, work]);
  waits("Gym");
  await press("Close");
  expect(title()).toBe("Gym");
});

it.each([
  ["Save", (detail: number) => fireEvent.click(form().getByRole("button", { name: "Save" }), { detail })],
  ["Close", (detail: number) => fireEvent.click(form().getByRole("button", { name: "Close" }), { detail })],
  ["the page beside the form", (detail: number) => fireEvent.mouseDown(screen.getByRole("dialog").parentElement!, { detail })],
])("the second click of a double one on %s does nothing to the form that opened under it, a single one does", async (_, click) => {
  await started();
  await sent("Gym");
  await act(async () => void click(2));
  expect(title()).toBe("Gym");
  await act(async () => void click(1));
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("a click beside the form leaves the focus in the title of the next one", async () => {
  await typed(await started());
  await sent("Gym");
  let goesOn = true;
  await act(async () => void (goesOn = fireEvent.mouseDown(screen.getByRole("dialog").parentElement!, { detail: 1 })));
  expect(title()).toBe("Gym");
  expect(document.activeElement).toBe(form().getByPlaceholderText("Title"));
  // or the browser would move the focus to the page
  expect(goesOn).toBe(false);
});

describe("after the event of the open form is deleted", () => {
  const deleted = async () => {
    const app = await started();
    await app.run(eventOpened, event());
    await press("Edit");
    await sent("Gym");
    vi.useFakeTimers();
    await press("Delete");
    expect(screen.queryByRole("dialog")).toBeNull();
    return app;
  };
  afterEach(() => void vi.useRealTimers());

  it("opens when it can be undone no more, and leaves the focus where something is typed", async () => {
    const app = await deleted();
    onTestFinished(keepFocus());
    const line = screen.getByRole("textbox", { name: "Quick add an event" });
    line.focus();
    fireEvent.keyDown(line, { key: "L" });
    await act(() => vi.advanceTimersByTimeAsync(7000));
    expect(screen.queryByRole("dialog")).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(1001));
    expect(title()).toBe("Gym");
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(document.activeElement).toBe(line);
    // one the person opens takes it
    await press("Close");
    line.focus();
    fireEvent.keyDown(line, { key: "Enter" });
    await app.start(eventOpened, event({ calendarId: SHARED }));
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(screen.getByRole("dialog").contains(document.activeElement)).toBe(true);
  });

  it("opens once it is undone", async () => {
    await deleted();
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Undo" })));
    expect(title()).toBe("Gym");
  });

  it("opens at once with another one sent after it, and takes the focus", async () => {
    await deleted();
    await sent("Dentist");
    expect(title()).toBe("Gym");
    expect(focused()).toBe(true);
    waits("Dentist");
  });

  it("opens at once when the app could not delete it: there is nothing to undo", async () => {
    const app = await started();
    const day = event({ recurringEventId: "series" });
    await app.start(eventOpened, day);
    await press("Edit");
    await sent("Gym");
    await app.start(deleteRequested, { event: day, scope: "following" });
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
    expect(title()).toBe("Gym");
  });
});

it("takes the focus after a form during which an \"Undo\" bar came and went", async () => {
  const app = await started();
  vi.useFakeTimers();
  onTestFinished(() => void vi.useRealTimers());
  await app.start(createClicked, undefined);
  await sent("Gym");
  const moved = event();
  await app.start(eventMoved, { event: moved, start: moved.end, end: new Date(+moved.end + 60_000) });
  expect(screen.getByRole("button", { name: "Undo" })).toBeTruthy();
  await act(() => vi.advanceTimersByTimeAsync(8001));
  expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  await press("Close");
  expect(title()).toBe("Gym");
  expect(focused()).toBe(true);
});

it("goes with the sign-out at once, also when the accounts are not read after it", async () => {
  const app = await started();
  await typed(app);
  await sent("Work party", { calendarId: WORK_CAL });
  await sent("Gym");
  app.statusFails();
  await app.signOut(WORK);
  waits("Gym");
});

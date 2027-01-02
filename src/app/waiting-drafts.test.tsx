// @vitest-environment jsdom
// Ctrl+Enter in the widget or quick add while a form is open in the main window: nothing typed is replaced.
// Replaced are Rust and the messages between windows
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { allSettled, type EventCallable } from "effector";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchStatusFx, signOutFx } from "@/model/auth";
import { createClicked, editorClosed, eventOpened, saveFx } from "@/model/editor";
import { dateSelected } from "@/model/view";
import { setCurrent } from "@/shared/api/active-account";
import type { EventDraft } from "@/shared/api/types";
import { setLang } from "@/shared/i18n";
import { appScope, event, ME, MINE, renderIn, WORK, WORK_CAL } from "@/ui/app-scope.test-utils";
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
    handlers: [[saveFx, () => save()], [fetchStatusFx, async () => status()], [signOutFx, async () => undefined]],
  });
  renderIn(scope, <App />);
  const run = <T,>(unit: EventCallable<T>, ...[params]: T extends void ? [] : [T]) =>
    act(() => allSettled(unit as EventCallable<unknown>, { scope, params }));
  const accountsNow = async (next: typeof accounts) => {
    accounts = next;
    await act(() => allSettled(fetchStatusFx, { scope }));
  };
  const signOut = (account: string) => act(async () => void allSettled(signOutFx, { scope, params: account }));
  const statusFails = () => void (status = () => Promise.reject(new Error("no answer")));
  return { run, signOut, statusFails, accountsNow, accounts: () => accounts };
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

it("the same line sent twice opens twice", async () => {
  await started();
  await sent("Gym");
  await sent("Gym");
  waits("Gym");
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
  // or the browser would move the focus to the page
  expect(goesOn).toBe(false);
  expect(title()).toBe("Gym");
  expect(document.activeElement).toBe(form().getByPlaceholderText("Title"));
  // the second press of a double click: the browser would move the focus to the button
  for (const name of ["Save", "Close"]) {
    const button = form().getByRole("button", { name });
    expect([name, fireEvent.mouseDown(button, { detail: 2 }), fireEvent.mouseDown(button, { detail: 1 })]).toEqual([name, false, true]);
  }
});

it.each([
  ["a click on Undo", () => fireEvent.click(screen.getByRole("button", { name: "Undo" }))],
  ["Ctrl+Z on a button of the form", () => fireEvent.keyDown(form().getByRole("button", { name: "Close" }), { code: "KeyZ", ctrlKey: true })],
])("opens at once after the event of the open form is deleted; %s brings the event back and leaves the form", async (_, undoIt) => {
  const app = await started();
  await app.run(eventOpened, event());
  await press("Edit");
  await sent("Gym");
  await press("Delete");
  expect(title()).toBe("Gym");
  expect(focused()).toBe(true);
  type("Gym with Kate");
  // in a text field it undoes what is typed
  fireEvent.keyDown(form().getByPlaceholderText("Title"), { code: "KeyZ", ctrlKey: true });
  expect(screen.getByRole("button", { name: "Undo" })).toBeTruthy();
  await act(async () => void undoIt());
  expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  expect(title()).toBe("Gym with Kate");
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

describe("a form that opened by itself", () => {
  const key = (name: string, init: KeyboardEventInit = {}) =>
    act(async () => void fireEvent.keyDown(document.activeElement ?? document.body, { key: name, code: name.length === 1 ? `Key${name.toUpperCase()}` : name, ...init }));
  const beside = () => act(async () => void fireEvent.mouseDown(screen.getByRole("dialog").parentElement!, { detail: 1 }));
  const closed = () => expect(screen.queryByRole("dialog")).toBeNull();
  const openedByItself = async () => {
    const app = await started();
    await app.run(eventOpened, event());
    await press("Edit");
    await sent("Gym");
    return app;
  };

  it("stays when Esc is pressed twice to leave the edit of an event, and × closes it", async () => {
    await openedByItself();
    for (let times = 0; times < 4; times++) await key("Escape");
    expect(title()).toBe("Gym");
    // the key has done nothing: the focus shows what closes it
    expect(document.activeElement).toBe(form().getByRole("button", { name: "Close" }));
    await beside();
    expect(title()).toBe("Gym");
    await press("Close");
    closed();
  });

  it.each([["Esc", () => key("Escape")], ["a press beside it", beside]])("is a form like any other once it is changed: %s closes it", async (_, close) => {
    await openedByItself();
    await key("Escape");
    type("Gym with Kate");
    await close();
    closed();
  });

  it.each([["Esc", () => key("Escape")], ["a press beside it", beside]])("one sent while no form was open closes with %s at once", async (_, close) => {
    await started();
    await sent("Gym");
    await close();
    closed();
  });

  it("waits until the windows over the calendar are closed, also when one opens another; the focus stays in them", async () => {
    const app = await started();
    await typed(app);
    await sent("Gym");
    await key("k", { ctrlKey: true });
    const menu = () => screen.getByRole("dialog", { name: "Commands" });
    await app.run(editorClosed);
    expect(screen.queryByPlaceholderText("Title")).toBeNull();
    expect(menu().contains(document.activeElement)).toBe(true);
    fireEvent.change(within(menu()).getByRole("combobox"), { target: { value: "keyboard shortcuts" } });
    await act(async () => void fireEvent.click(within(menu()).getByRole("option", { name: /^Keyboard shortcuts/ })));
    expect(screen.getByRole("dialog", { name: "Keyboard shortcuts" })).toBeTruthy();
    expect(screen.queryByPlaceholderText("Title")).toBeNull();
    await key("Escape");
    await vi.waitFor(() => expect(title()).toBe("Gym"));
    expect(focused()).toBe(true);
  });

  it("opens after a new sign-in when the window it waited for went with an expired one", async () => {
    const app = await started();
    await typed(app);
    await sent("Gym");
    await key("k", { ctrlKey: true });
    await app.run(editorClosed);
    const accounts = app.accounts();
    await app.accountsNow(accounts.map((account) => ({ ...account, signedIn: false })));
    expect(screen.queryByRole("dialog", { name: "Commands" })).toBeNull();
    expect(screen.queryByPlaceholderText("Title")).toBeNull();
    await app.accountsNow(accounts);
    await vi.waitFor(() => expect(title()).toBe("Gym"));
  });

  it("a line sent while no form is open opens at once, over another window too, after those that waited for it", async () => {
    const app = await started();
    await key("k", { ctrlKey: true });
    await sent("Yoga");
    expect(screen.getByPlaceholderText<HTMLInputElement>("Title").value).toBe("Yoga");
    await sent("Gym");
    await app.run(editorClosed);
    expect(screen.queryByPlaceholderText("Title")).toBeNull();
    await sent("Dentist");
    expect(screen.getByPlaceholderText<HTMLInputElement>("Title").value).toBe("Gym");
  });

  it.each([["Ctrl", { ctrlKey: true }], ["Cmd", { metaKey: true }]])("%s+Z in its title brings a deleted event back, until something is typed; in another field it does not", async (_, held) => {
    const app = await openedByItself();
    await press("Delete");
    const undo = () => screen.queryByRole("button", { name: "Undo" });
    form().getByPlaceholderText("Add a guest by email").focus();
    await key("z", held);
    expect(undo()).not.toBeNull();
    form().getByPlaceholderText("Title").focus();
    await key("z");
    // redo in most programs
    await key("Z", { ...held, shiftKey: true });
    // a letter in some layouts: AltGr comes as Ctrl and Alt
    await key("z", { ...held, altKey: true });
    await key("v", held);
    expect(undo()).not.toBeNull();
    await key("z", held);
    expect(undo()).toBeNull();
    expect(title()).toBe("Gym");
    await press("Close");

    await app.run(eventOpened, event());
    await press("Edit");
    await sent("Gym");
    await press("Delete");
    type("Gym with Kate");
    form().getByPlaceholderText("Title").focus();
    await key("z", held);
    expect(undo()).not.toBeNull();
  });

  it("a held Enter does not save it", async () => {
    await openedByItself();
    await key("Escape");
    const line = form().getByPlaceholderText("Title");
    // false: the browser is told not to send the form
    expect([fireEvent.keyDown(line, { key: "Enter", repeat: true }), fireEvent.keyDown(line, { key: "Enter" })]).toEqual([false, true]);
    // a held letter is typed
    expect(fireEvent.keyDown(line, { key: "a", repeat: true })).toBe(true);
  });
});

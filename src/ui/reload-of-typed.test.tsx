// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { allSettled, type Scope } from "effector";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { editorClosed, slotClicked } from "../model/editor";
import { $taskLists, $tasks, subtaskStarted } from "../model/tasks";
import type { Task, TaskList } from "../shared/api/tasks";
import { setLang } from "../shared/i18n";
import { requestReload } from "../shared/lib/reload";
import { EventEditor } from "./EventEditor";
import { FreeSlotsButton } from "./FreeSlots";
import { QuickAdd } from "./QuickAdd";
import { TaskPanel } from "./TaskPanel";
import { ME, appScope, renderIn } from "./app-scope.test-utils";
import { useTextOverReload } from "./useTextOverReload";

const reload = vi.fn();
let opened: Scope | undefined;

beforeEach(() => {
  setLang("en");
  localStorage.clear();
  sessionStorage.clear();
  reload.mockReset();
  vi.stubGlobal("location", { ...window.location, reload });
});
afterEach(async () => {
  cleanup();
  if (opened) await allSettled(editorClosed, { scope: opened });
  opened = undefined;
  vi.unstubAllGlobals();
  setLang("ru");
});

const list: TaskList = { id: "mine", googleId: "mine", account: ME, title: "My Tasks" };
const bank: Task = { key: "mine\u0000bank", id: "bank", listId: "mine", account: ME, title: "Call the bank", completed: false, position: "1" };

const quickAdd = (onCreate = async () => {}) => (
  <QuickAdd calendars={[{ id: "c", name: "Personal" }]} onCreate={onCreate} onExpand={() => {}} />
);

const show = async (ui: ReactNode, lists = [list]) => {
  const scope = await appScope({ features: { [ME]: ["tasks"] }, values: [[$taskLists, lists], [$tasks, [bank]]] });
  await allSettled(slotClicked, { scope, params: { start: new Date(2026, 10, 11, 9) } });
  renderIn(scope, ui);
  opened = scope;
  return scope;
};
const click = (name: string | RegExp) => act(async () => void fireEvent.click(screen.getByRole("button", { name })));
const field = (name: string) => screen.getByLabelText(name) as HTMLInputElement;
const hours = () => document.querySelectorAll<HTMLInputElement>("[data-time-field]");

type Place = [name: string, ui: ReactNode, open: () => Promise<unknown>, target: () => HTMLElement, text: string];

const places: Place[] = [
  ["a wrong date of an event", <EventEditor />, async () => {}, () => field("Start date"), "11/31/2026"],
  ["a wrong time of an event", <EventEditor />, async () => {}, () => field("Start time"), "25:00"],
  ["a guest that is not added yet", <EventEditor />, async () => {}, () => screen.getByPlaceholderText(/email/i), "anna@exa"],
  ["a wrong date of a task", <TaskPanel />, () => click("Call the bank"), () => field("Date"), "11/31/2026"],
  ["a wrong hour of free time", <FreeSlotsButton />, () => click("Free time"), () => hours()[0], "25:00"],
];

describe("a reload the settings ask for", () => {
  it.each(places)("waits for %s", async (_, ui, open, target, text) => {
    await show(ui);
    await open();
    requestReload();
    expect(reload).toHaveBeenCalledTimes(1);
    fireEvent.input(target(), { target: { value: text } });
    requestReload();
    expect(reload).toHaveBeenCalledTimes(1);
    expect((target() as HTMLInputElement).value).toBe(text);
  });

  it.each([
    ["a task", <TaskPanel />, () => click("Call the bank"), () => field("Date")],
    ["free time", <FreeSlotsButton />, () => click("Free time"), () => hours()[0]],
  ] as [string, ReactNode, () => Promise<unknown>, () => HTMLElement][])("does not come while a wrong value of %s is corrected in its list, and comes once it is closed", async (_, ui, open, target) => {
    await show(ui);
    await open();
    fireEvent.input(target(), { target: { value: "x" } });
    requestReload();
    fireEvent.keyDown(target(), { key: "F4" });
    expect(reload).not.toHaveBeenCalled();
    cleanup();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["quick add", quickAdd(), () => field("Quick add an event")],
    ["a new task", <TaskPanel />, () => field("New task")],
  ] as [string, ReactNode, () => HTMLInputElement][])("does not wait for the line of %s: its text comes back after the reload, once", async (_, ui, line) => {
    await show(ui);
    fireEvent.change(line(), { target: { value: "Dentist" } });
    fireEvent.change(line(), { target: { value: "Dentist tomorrow" } });
    requestReload();
    expect(reload).toHaveBeenCalledTimes(1);
    cleanup();
    await show(ui);
    expect(line().value).toBe("Dentist tomorrow");
    cleanup();
    await show(ui);
    expect(line().value).toBe("");
  });

  it("a line closed before the reload leaves nothing behind", async () => {
    await show(quickAdd());
    fireEvent.change(field("Quick add an event"), { target: { value: "Dentist" } });
    cleanup();
    requestReload();
    await show(quickAdd());
    expect(field("Quick add an event").value).toBe("");
  });

  it("the text of a new task comes back to its own list", async () => {
    const home: TaskList = { ...list, id: "home", googleId: "home", title: "Home" };
    const lines = () => screen.getAllByLabelText("New task") as HTMLInputElement[];
    await show(<TaskPanel />, [list, home]);
    fireEvent.change(lines()[1], { target: { value: "Buy milk" } });
    requestReload();
    cleanup();
    await show(<TaskPanel />, [list, home]);
    expect(lines().map((l) => l.value)).toEqual(["", "Buy milk"]);
  });

  it("a line that changes its name is kept under the new one", () => {
    const Line = ({ name }: { name: string }) => {
      const [text, setText] = useTextOverReload(name);
      return <input aria-label="line" value={text} onChange={(e) => setText(e.target.value)} />;
    };
    const { rerender } = render(<Line name="a" />);
    rerender(<Line name="b" />);
    fireEvent.change(field("line"), { target: { value: "Milk" } });
    requestReload();
    cleanup();
    render(<Line name="b" />);
    expect(field("line").value).toBe("Milk");
    cleanup();
    render(<Line name="a" />);
    expect(field("line").value).toBe("");
  });

  it("waits while quick add creates the event, and the line does not come back after it", async () => {
    let answer = () => {};
    await show(quickAdd(() => new Promise<void>((resolve) => (answer = resolve))));
    const line = field("Quick add an event");
    fireEvent.change(line, { target: { value: "Dentist tomorrow 5pm" } });
    fireEvent.keyDown(line, { key: "Enter" });
    requestReload();
    expect(reload).not.toHaveBeenCalled();
    await act(async () => answer());
    expect(reload).toHaveBeenCalledTimes(1);
    cleanup();
    await show(quickAdd());
    expect(field("Quick add an event").value).toBe("");
  });

  it("waits for a new subtask, and comes once its line is empty", async () => {
    const scope = await show(<TaskPanel />);
    await act(() => allSettled(subtaskStarted, { scope, params: bank.key }));
    const line = field("New subtask");
    fireEvent.input(line, { target: { value: "Ask about fees" } });
    requestReload();
    expect(reload).not.toHaveBeenCalled();
    fireEvent.input(line, { target: { value: "" } });
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

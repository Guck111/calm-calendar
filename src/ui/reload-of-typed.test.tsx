// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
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

const reload = vi.fn();
let opened: Scope;

beforeEach(() => {
  setLang("en");
  localStorage.clear();
  reload.mockReset();
  vi.stubGlobal("location", { ...window.location, reload });
});
afterEach(async () => {
  cleanup();
  await allSettled(editorClosed, { scope: opened });
  vi.unstubAllGlobals();
  setLang("ru");
});

const list: TaskList = { id: "mine", googleId: "mine", account: ME, title: "My Tasks" };
const bank: Task = { key: "mine\u0000bank", id: "bank", listId: "mine", account: ME, title: "Call the bank", completed: false, position: "1" };

const show = async (ui: ReactNode) => {
  const scope = await appScope({ features: { [ME]: ["tasks"] }, values: [[$taskLists, [list]], [$tasks, [bank]]] });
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
  ["a new task", <TaskPanel />, async () => {}, () => field("New task"), "Buy milk"],
  ["a wrong hour of free time", <FreeSlotsButton />, () => click("Free time"), () => hours()[0], "25:00"],
  ["a line of quick add", <QuickAdd calendars={[]} onCreate={async () => {}} onExpand={() => {}} />, async () => {}, () => screen.getByRole("textbox"), "Dentist"],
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

// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { allSettled, type Scope } from "effector";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { $openTask, $taskListVisibility, $taskLists, $tasks, $tasksError, openTaskRequested, taskOpened } from "@/model/tasks";
import { clearCompletedFx, createTaskFx, deleteTaskFx, moveTaskFx, patchTaskFx } from "@/model/tasks-changes";
import { fetchTasksFx } from "@/model/tasks-requests";
import { $taskDrag } from "@/model/task-drag";
import { signInFx } from "@/model/auth";
import { $today } from "@/model/view";
import type { Task, TaskList } from "@/shared/api/tasks";
import { setLang, t } from "@/shared/i18n";
import { formatShortDate } from "@/shared/lib/date";
import { ME, WORK, appScope, renderIn } from "./app-scope.test-utils";
import { TaskPanel, dueText } from "./TaskPanel";
import "@/model/tasks-reading";
import "@/model/tasks-shared";

// Wednesday, November 11, 2026
const TODAY = new Date(2026, 10, 11);

beforeEach(() => {
  setLang("en");
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  setLang("ru");
});

const mine: TaskList = { id: "mine", googleId: "mine", account: ME, title: "My Tasks" };
const home: TaskList = { id: "home", googleId: "home", account: ME, title: "Home" };

const task = (id: string, over: Partial<Task> = {}): Task => ({
  key: `${over.listId ?? "mine"}\u0000${id}`,
  id,
  listId: "mine",
  account: ME,
  title: id,
  completed: false,
  position: id,
  ...over,
});

const bank = task("bank", { title: "Call the bank", position: "1", due: "2026-11-09", notes: "Ask about the card" });
const papers = task("papers", { title: "Find the papers", position: "2", parent: "bank", due: "2026-11-11" });
const tap = task("tap", { title: "Fix the tap", position: "3", due: "2026-11-12" });
const gift = task("gift", { title: "Buy a gift", position: "4", due: "2026-11-20" });
const rent = task("rent", { title: "Pay the rent", position: "5", completed: true, due: "2026-11-01" });

type Options = { tasks?: Task[]; error?: string; accounts?: string[]; handlers?: [unknown, unknown][] };

const show = async ({ tasks = [gift, tap, papers, bank, rent], error, accounts = [ME], handlers = [] }: Options = {}) => {
  const sent = {
    patches: [] as unknown[],
    created: [] as unknown[],
    moved: [] as unknown[],
    deleted: [] as string[],
    cleared: [] as string[][],
    signIns: [] as unknown[],
  };
  const scope: Scope = await appScope({
    accounts,
    features: { [ME]: ["tasks"] },
    values: [
      [$today, TODAY],
      [$taskLists, [mine, home]],
      [$tasks, tasks],
      ...(error ? ([[$tasksError, error]] as [unknown, unknown][]) : []),
    ],
    handlers: [
      // a list read again after a deletion stays on its way
      [fetchTasksFx, () => new Promise(() => {})],
      [patchTaskFx, async ({ task: t, changes }: { task: Task; changes: object }) => (sent.patches.push(changes), { ...t, ...changes })],
      [
        createTaskFx,
        async ({ list, title, notes, due, parent }: { list: TaskList; title: string; notes?: string; due?: string; parent?: string }) => (
          sent.created.push(parent ? [list.id, title, parent] : [list.id, title, notes, due]), task("new", { title, parent })
        ),
      ],
      [moveTaskFx, async ({ task: t, place }: { task: Task; place: { parent?: string } }) => (sent.moved.push([t.id, place]), { ...t, parent: place.parent })],
      [deleteTaskFx, async (t: Task) => void sent.deleted.push(t.id)],
      [clearCompletedFx, async (list: Task[]) => void sent.cleared.push(list.map((t) => t.id))],
      [signInFx, async (hint: unknown) => (sent.signIns.push(hint), ME)],
      ...handlers,
    ],
  });
  const view = renderIn(scope, <TaskPanel />);
  return { scope, sent, view };
};

const settle = () => act(async () => {});
const click = async (element: HTMLElement) => {
  fireEvent.click(element);
  await settle();
};
const type = (element: HTMLElement, value: string) => fireEvent.change(element, { target: { value } });
const button = (name: string) => screen.getByRole("button", { name });
const check = (name: string) => screen.getByRole("checkbox", { name });
const list = (title: string) => screen.getByText(title).closest("[data-task-list]") as HTMLElement;
const openRows = (title: string) => [...list(title).querySelectorAll<HTMLElement>("[data-open-tasks] > li")];

describe("lists", () => {
  it("open tasks in Google's order, subtasks under their task", async () => {
    await show();
    const rows = openRows("My Tasks");
    expect(rows.map((r) => r.querySelector("[data-task-title]")?.textContent)).toEqual([
      "Call the bank",
      "Find the papers",
      "Fix the tap",
      "Buy a gift",
    ]);
    expect(rows.map((r) => r.getAttribute("data-depth"))).toEqual(["0", "1", "0", "0"]);
    expect(openRows("Home")).toEqual([]);
  });

  it("a day is named, a passed one is marked", async () => {
    await show();
    const due = openRows("My Tasks").map((r) => r.querySelector("[data-task-due]") as HTMLElement);
    expect(due.map((d) => d.textContent)).toEqual([
      formatShortDate(new Date(2026, 10, 9), TODAY),
      "Today",
      "Tomorrow",
      formatShortDate(new Date(2026, 10, 20), TODAY),
    ]);
    expect(due.map((d) => d.getAttribute("data-overdue"))).toEqual(["true", "false", "false", "false"]);
  });

  it("a task without a title or a day", async () => {
    await show({ tasks: [task("blank", { title: "" })] });
    expect(button("(no title)").title).toBe("(no title)");
    expect(openRows("My Tasks")[0].querySelector("[data-task-due]")).toBeNull();
  });

  it("an account without the permission is asked for it; its tasks are not listed", async () => {
    const { sent } = await show({ accounts: [ME, WORK] });
    const work = screen.getByRole("group", { name: WORK });
    expect(work.querySelector("[data-task-list]")).toBeNull();
    await click(within(work).getByRole("button", { name: "Give access" }));
    expect(sent.signIns).toEqual([WORK]);
    expect(within(screen.getByRole("group", { name: ME })).queryByRole("button", { name: "Give access" })).toBeNull();
  });

  it("says why the tasks could not be read", async () => {
    await show({ error: "Couldn't load tasks: offline" });
    expect(screen.getByText("Couldn't load tasks: offline")).toBeTruthy();
  });

  it("the box of a list hides its tasks from the calendar and shows them again", async () => {
    const { scope } = await show();
    const box = check("Show the tasks of “Home” in the calendar") as HTMLInputElement;
    expect(box.checked).toBe(true);
    await click(box);
    expect(box.checked).toBe(false);
    expect(scope.getState($taskListVisibility)).toEqual({ home: false });
    await click(box);
    expect(box.checked).toBe(true);
  });
});

describe("ticking and adding", () => {
  it("the tick completes a task", async () => {
    const { sent } = await show();
    const tick = check("Mark “Fix the tap” as done");
    expect(tick.getAttribute("aria-checked")).toBe("false");
    await click(tick);
    expect(sent.patches).toEqual([{ completed: true }]);
    expect(check("Mark “Fix the tap” as not done").getAttribute("aria-checked")).toBe("true");
  });

  it("the form adds a task to its list", async () => {
    const { sent } = await show();
    await click(within(list("Home")).getByRole("button", { name: "New task" }));
    const field = screen.getByRole("textbox", { name: "Title" }) as HTMLInputElement;
    fireEvent.change(field, { target: { value: "Water the plants" } });
    await click(button("Save"));
    expect(sent.created).toEqual([["home", "Water the plants", undefined, undefined]]);
  });

  it("the card completes, deletes and closes with Escape", async () => {
    const { sent } = await show();
    await click(button("Call the bank"));
    expect(screen.getByRole("dialog")).toBeTruthy();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    await click(button("Call the bank"));
    await click(button("Mark \u201cCall the bank\u201d as done"));
    expect(sent.patches).toEqual([{ completed: true }]);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("the form carries notes and due, trimmed", async () => {
    const { sent } = await show();
    await click(within(list("Home")).getByRole("button", { name: "New task" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Title" }), { target: { value: "Water" } });
    fireEvent.change(screen.getByRole("textbox", { name: "Notes" }), { target: { value: "  twice  " } });
    await click(button("Save"));
    expect(sent.created).toEqual([["home", "Water", "twice", undefined]]);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("the card shows due, list and notes, takes focus, and Delete asks twice", async () => {
    const { sent } = await show();
    const opener = button("Call the bank");
    opener.focus();
    await click(opener);
    const dialog = screen.getByRole("dialog");
    expect(dialog.textContent).toContain("Ask about the card");
    expect(dialog.textContent).toContain("My Tasks");
    expect(document.activeElement).toBe(dialog);
    await click(button("Delete"));
    expect(screen.getByRole("dialog")).toBeTruthy();
    await click(button("Delete?"));
    expect(sent.deleted).toEqual(["bank"]);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("the card closes by its button and by clicking outside, a task without extras shows none", async () => {
    await show({ tasks: [task("plain", { title: "Plain task" })] });
    await click(button("Plain task"));
    expect(screen.getByRole("dialog").textContent).toContain("My Tasks");
    await click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    await click(button("Plain task"));
    fireEvent.click(screen.getByRole("dialog").previousElementSibling as HTMLElement); // the backdrop button
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("the card is modal and Tab wraps inside it", async () => {
    await show();
    await click(button("Call the bank"));
    const dialog = screen.getByRole("dialog");
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    const stops = [...dialog.querySelectorAll<HTMLElement>("button")];
    const first = stops[0];
    const last = stops[stops.length - 1];
    last.focus();
    fireEvent.keyDown(last, { key: "Tab" });
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(first, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(last);
    const middle = stops[1];
    middle.focus();
    fireEvent.keyDown(middle, { key: "Tab" });
    expect(document.activeElement).toBe(middle);
  });

  it("Tab alone wraps: other keys and the middle stops are left to the browser", async () => {
    await show();
    await click(button("Call the bank"));
    const dialog = screen.getByRole("dialog");
    const stops = [...dialog.querySelectorAll<HTMLElement>("button")];
    const first = stops[0];
    const last = stops[stops.length - 1];
    last.focus();
    expect(fireEvent.keyDown(last, { key: "a" })).toBe(true);
    expect(document.activeElement).toBe(last);
    expect(fireEvent.keyDown(last, { key: "Tab" })).toBe(false);
    expect(document.activeElement).toBe(first);
    expect(fireEvent.keyDown(first, { key: "Tab" })).toBe(true);
    expect(document.activeElement).toBe(first);
    const middle = stops[1];
    middle.focus();
    expect(fireEvent.keyDown(middle, { key: "Tab", shiftKey: true })).toBe(true);
    expect(document.activeElement).toBe(middle);
    dialog.focus();
    expect(fireEvent.keyDown(dialog, { key: "Tab", shiftKey: true })).toBe(false);
    expect(document.activeElement).toBe(last);
  });

  it("the card takes focus, gives it back, and shows only what the task has", async () => {
    await show({ tasks: [task("plain", { title: "Plain task" })] });
    const opener = button("Plain task");
    opener.focus();
    await click(opener);
    const dialog = screen.getByRole("dialog");
    expect(dialog.getAttribute("tabindex")).toBe("-1");
    expect(document.activeElement).toBe(dialog);
    expect(dialog.textContent).toContain("My Tasks");
    expect(dialog.querySelectorAll("p")).toHaveLength(1);
    await click(screen.getByRole("button", { name: "Close" }));
    expect(document.activeElement).toBe(opener);
  });

  it("rows and days carry their marks: subtask, overdue, editing", async () => {
    const { scope } = await show();
    const rows = openRows("My Tasks");
    expect(rows[0].className).not.toContain("sub");
    expect(rows[1].className).toContain("sub");
    const due = rows.map((r) => r.querySelector("[data-task-due]") as HTMLElement);
    expect(due[0].className).toContain("overdue");
    expect(due[1].className).not.toContain("overdue");
    expect(rows[0].className).not.toContain("editing");
    await act(async () => { await allSettled(taskOpened, { scope, params: bank.key }); });
    expect(openRows("My Tasks")[0].className).toContain("editing");
  });

  it("the new-task form starts empty and focused, and a blank name saves nothing", async () => {
    const { sent } = await show();
    await click(within(list("Home")).getByRole("button", { name: "New task" }));
    const title = screen.getByRole("textbox", { name: "Title" }) as HTMLInputElement;
    const notes = screen.getByRole("textbox", { name: "Notes" }) as HTMLTextAreaElement;
    expect(title.value).toBe("");
    expect(notes.value).toBe("");
    expect(document.activeElement).toBe(title);
    fireEvent.change(title, { target: { value: "   " } });
    fireEvent.submit(screen.getByRole("dialog"));
    expect(sent.created).toEqual([]);
    expect(screen.getByRole("dialog")).toBeTruthy();
    fireEvent.change(title, { target: { value: "Real" } });
    fireEvent.submit(screen.getByRole("dialog"));
    expect(sent.created).toEqual([["home", "Real", undefined, undefined]]);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("Tab skips disabled and hidden stops, and stays put when there are none", async () => {
    await show();
    await click(button("Call the bank"));
    const dialog = screen.getByRole("dialog");
    const stops = [...dialog.querySelectorAll<HTMLButtonElement>("button")];
    const [first, second] = stops;
    const last = stops[stops.length - 1];
    last.disabled = true;
    const beforeLast = stops[stops.length - 2];
    beforeLast.focus();
    fireEvent.keyDown(beforeLast, { key: "Tab" });
    expect(document.activeElement).toBe(first);
    first.style.display = "none";
    beforeLast.focus();
    fireEvent.keyDown(beforeLast, { key: "Tab" });
    expect(document.activeElement).toBe(second);
    for (const stop of stops) stop.disabled = true;
    dialog.focus();
    expect(fireEvent.keyDown(dialog, { key: "Tab" })).toBe(true);
    expect(fireEvent.keyDown(dialog, { key: "Tab", shiftKey: true })).toBe(true);
    expect(document.activeElement).toBe(dialog);
  });

  it("the card names its own list and the due day", async () => {
    await show({ tasks: [task("home-task", { title: "Water plants", listId: "home", due: "2026-11-12" })] });
    await click(button("Water plants"));
    const dialog = screen.getByRole("dialog");
    expect(dialog.textContent).toContain("Home");
    expect(dialog.textContent).not.toContain("My Tasks");
    expect(dialog.textContent).toContain("Tomorrow");
  });

  it("Escape in the card and the form does not reach the app behind", async () => {
    const heard = vi.fn();
    window.addEventListener("keydown", heard);
    try {
      await show();
      await click(button("Call the bank"));
      fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
      expect(screen.queryByRole("dialog")).toBeNull();
      await click(within(list("Home")).getByRole("button", { name: "New task" }));
      fireEvent.keyDown(screen.getByRole("dialog"), { key: "a" });
      expect(screen.getByRole("dialog")).toBeTruthy();
      fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(heard.mock.calls.filter(([e]) => (e as KeyboardEvent).key === "Escape")).toEqual([]);
    } finally {
      window.removeEventListener("keydown", heard);
    }
  });

  it("the form keeps clicks inside, Tab wraps in it, and submit is the app's own", async () => {
    const { sent } = await show();
    await click(within(list("Home")).getByRole("button", { name: "New task" }));
    const dialog = screen.getByRole("dialog");
    fireEvent.click(dialog);
    expect(screen.getByRole("dialog")).toBeTruthy();
    const stops = [...dialog.querySelectorAll<HTMLElement>("button, input, textarea")];
    const last = stops[stops.length - 1];
    last.focus();
    fireEvent.keyDown(last, { key: "Tab" });
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).not.toBe(last);
    expect(fireEvent.submit(dialog)).toBe(false);
    expect(sent.created).toEqual([]);
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("Tab wraps in the edit overlay too", async () => {
    await show();
    await click(button("Call the bank"));
    await click(button("Edit"));
    const dialog = screen.getByRole("dialog");
    const stops = [...dialog.querySelectorAll<HTMLElement>("button, input, textarea")].filter(
      (el) => !(el as HTMLButtonElement).disabled,
    );
    const last = stops[stops.length - 1];
    last.focus();
    fireEvent.keyDown(last, { key: "Tab" });
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).not.toBe(last);
  });

  it("the inline editor saves and closes without a card around it", async () => {
    const { scope, sent } = await show();
    await act(async () => { await allSettled(taskOpened, { scope, params: bank.key }); });
    const editor = document.querySelector("[data-task-editor]") as HTMLFormElement;
    expect(editor).toBeTruthy();
    fireEvent.change(within(editor).getByRole("textbox", { name: "Title" }), { target: { value: "Call the bank today" } });
    fireEvent.submit(editor);
    await settle();
    expect(sent.patches.length).toBeGreaterThan(0);
    await act(async () => { await allSettled(taskOpened, { scope, params: bank.key }); });
    const again = document.querySelector("[data-task-editor]") as HTMLFormElement;
    fireEvent.keyDown(again, { key: "Escape" });
    await settle();
    expect(document.querySelector("[data-task-editor]")).toBeNull();
  });

  it("the form closes with Escape, its button and outside, and carries the due day", async () => {
    const { sent } = await show();
    const openForm = async () => {
      await click(within(list("Home")).getByRole("button", { name: "New task" }));
      return screen.getByRole("dialog");
    };
    fireEvent.keyDown(await openForm(), { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    await openForm();
    await click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    const dialog = await openForm();
    expect((dialog.previousElementSibling as HTMLElement).tabIndex).toBe(-1); // the backdrop is mouse-only, Tab never lands on it
    fireEvent.click(dialog.previousElementSibling as HTMLElement); // the backdrop button around the card
    expect(screen.queryByRole("dialog")).toBeNull();
    await openForm();
    fireEvent.change(screen.getByRole("textbox", { name: "Title" }), { target: { value: "Dated" } });
    fireEvent.change(screen.getByLabelText("Date"), { target: { value: "2026-11-20" } });
    await click(button("Save"));
    expect(sent.created).toEqual([["home", "Dated", undefined, "2026-11-20"]]);
  });

  it("clicking outside the edit overlay saves through the editor", async () => {
    const { sent } = await show();
    await click(button("Call the bank"));
    await click(button("Edit"));
    fireEvent.change(screen.getByRole("textbox", { name: "Title" }), { target: { value: "Call the bank again" } });
    fireEvent.click(screen.getByRole("dialog").previousElementSibling as HTMLElement); // the backdrop button
    expect(sent.patches).toEqual([{ title: "Call the bank again" }]);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("clicking outside with a date that cannot be read keeps the editor and the typed date", async () => {
    const { sent } = await show();
    await click(button("Call the bank"));
    await click(button("Edit"));
    fireEvent.change(screen.getByLabelText("Date"), { target: { value: "1/5/x" } });
    fireEvent.click(screen.getByRole("dialog").previousElementSibling as HTMLElement); // the backdrop button
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect((screen.getByLabelText("Date") as HTMLInputElement).value).toBe("1/5/x");
    expect(sent.patches).toEqual([]);
  });

  it("a blank title adds nothing", async () => {
    const { sent } = await show();
    await click(within(list("Home")).getByRole("button", { name: "New task" }));
    const field = screen.getByRole("textbox", { name: "Title" }) as HTMLInputElement;
    fireEvent.change(field, { target: { value: "   " } });
    await click(button("Save"));
    expect(sent.created).toEqual([]);
  });
});

describe("editing a task", () => {
  const open = async (name = "Call the bank") => {
    const shown = await show();
    await click(button(name));
    await click(button("Edit"));
    const title = screen.getByRole("textbox", { name: "Title" }) as HTMLInputElement;
    const notes = screen.getByRole("textbox", { name: "Notes" }) as HTMLTextAreaElement;
    const date = screen.getByLabelText("Date") as HTMLInputElement;
    const form = title.closest("form") as HTMLFormElement;
    return { ...shown, title, notes, date, form };
  };
  const editor = () => screen.queryByRole("textbox", { name: "Title" });

  it("opens in a card with what the task has, the cursor in the title", async () => {
    const { scope, title, notes, date } = await open();
    expect([title.value, notes.value, date.value]).toEqual(["Call the bank", "Ask about the card", "11/09/2026"]);
    expect(document.activeElement).toBe(title);
    expect(scope.getState($openTask)).toBe(bank.key);
  });

  it("Save sends only what changed and closes", async () => {
    const { sent, title, date } = await open();
    type(title, "Call the bank again");
    type(date, "2026-11-13");
    await click(button("Save"));
    expect(sent.patches).toEqual([{ title: "Call the bank again", due: "2026-11-13" }]);
    expect(editor()).toBeNull();
  });

  it("the date's calendar keeps the task open: a day chosen there goes into the task, and leaving the editor saves it", async () => {
    const { sent, date, title } = await open();
    date.focus();
    fireEvent.click(button("Choose a date"));
    const calendar = screen.getByRole("application", { name: "Choose a date" });
    // the focus goes to the chosen day in the calendar, outside the form in the page
    fireEvent.blur(date, { relatedTarget: document.activeElement });
    fireEvent.keyDown(calendar, { key: "ArrowRight" });
    expect(editor()).not.toBeNull();
    await click(within(calendar).getByRole("gridcell", { name: /November 13, 2026/ }));
    expect(editor()).not.toBeNull();
    expect(screen.queryByRole("application", { name: "Choose a date" })).toBeNull();
    expect(date.value).toBe("11/13/2026");
    expect(document.activeElement).toBe(date);
    title.focus();
    await click(button("Save"));
    expect(sent.patches).toEqual([{ due: "2026-11-13" }]);
  });

  it("Enter saves", async () => {
    const { sent, notes, form } = await open();
    type(notes, "Card number");
    fireEvent.submit(form);
    await settle();
    expect(sent.patches).toEqual([{ notes: "Card number" }]);
    expect(editor()).toBeNull();
  });

  it("No date takes the day away", async () => {
    const { sent, date } = await open();
    await click(button("No date"));
    expect(date.value).toBe("");
    expect(screen.queryByRole("button", { name: "No date" })).toBeNull();
    await click(button("Save"));
    expect(sent.patches).toEqual([{ due: null }]);
  });

  it("Esc leaves the task as it was and goes no further", async () => {
    const { sent, title } = await open();
    const outside = vi.fn();
    window.addEventListener("keydown", outside);
    type(title, "Something else");
    fireEvent.keyDown(title, { key: "a" });
    expect(editor()).not.toBeNull();
    fireEvent.keyDown(title, { key: "Escape" });
    await settle();
    window.removeEventListener("keydown", outside);
    expect(editor()).toBeNull();
    expect(sent.patches).toEqual([]);
    expect(outside.mock.calls.map(([e]) => (e as KeyboardEvent).key)).toEqual(["a"]);
  });

  it("leaving the editor saves; moving inside it or to another window does not", async () => {
    const { sent, title, notes } = await open();
    type(title, "Call the bank today");
    fireEvent.blur(title, { relatedTarget: notes });
    fireEvent.blur(title, { relatedTarget: null });
    await settle();
    expect(sent.patches).toEqual([]);
    expect(editor()).not.toBeNull();
    fireEvent.blur(title, { relatedTarget: document.body });
    await settle();
    expect(sent.patches).toEqual([{ title: "Call the bank today" }]);
    expect(editor()).toBeNull();
  });

  it("a wrong date is not saved: Save and the other buttons leave the task open and say why", async () => {
    const { sent, title, date } = await open("Fix the tap");
    type(title, "Fix both taps");
    type(date, "11/31/2026");
    for (const name of ["Save", "Add a subtask"]) {
      await click(button(name));
      expect([date.value, date.validationMessage]).toEqual(["11/31/2026", "Check the date and time"]);
    }
    expect(sent.patches).toEqual([]);
  });

  it("a click on another task does not take away a wrong date: the first task stays open and says why", async () => {
    const { scope, date } = await open("Fix the tap");
    type(date, "11/31/2026");
    const report = vi.spyOn(HTMLFormElement.prototype, "reportValidity");
    await click(button("Buy a gift"));
    expect(scope.getState($openTask)).toBe(tap.key);
    expect(date.value).toBe("11/31/2026");
    await waitFor(() => expect(report.mock.results.map((r) => r.value)).toEqual([false]));
    type(date, "11/30/2026");
    await click(button("Buy a gift"));
    expect(screen.getByRole("dialog", { name: "Buy a gift" })).toBeTruthy();
  });

  it("a task closed before its wrong date could be shown asks for nothing", async () => {
    const { date, view } = await open("Fix the tap");
    type(date, "11/31/2026");
    const report = vi.spyOn(HTMLFormElement.prototype, "reportValidity");
    const errors = vi.fn();
    window.addEventListener("error", errors);
    act(() => openTaskRequested());
    view.unmount();
    act(() => openTaskRequested());
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    window.removeEventListener("error", errors);
    expect([report.mock.calls.length, errors.mock.calls.length]).toEqual([0, 0]);
  });

  it("leaving the editor with a wrong date keeps it open with that date and saves the rest", async () => {
    const { sent, title, date } = await open();
    type(title, "Call the bank today");
    type(date, "11/31/2026");
    fireEvent.blur(date, { relatedTarget: document.body });
    await settle();
    expect(sent.patches).toEqual([{ title: "Call the bank today" }]);
    expect(date.value).toBe("11/31/2026");
    await click(button("No date"));
    expect([date.value, date.checkValidity()]).toEqual(["", true]);
  });

  it("Delete asks once more; Esc takes the question back without closing the task", async () => {
    const { sent } = await open("Fix the tap");
    const remove = button("Delete");
    await click(remove);
    expect(remove.textContent).toBe("Delete?");
    fireEvent.keyDown(remove, { key: "Escape" });
    expect(remove.textContent).toBe("Delete");
    expect(editor()).not.toBeNull();
    await click(remove);
    await click(remove);
    expect(sent.deleted).toEqual(["tap"]);
    expect(screen.queryByText("Fix the tap")).toBeNull();
    expect(editor()).toBeNull();
  });
});

describe("subtasks", () => {
  const edit = async (name: string) => {
    const shown = await show();
    await click(button(name));
    await click(button("Edit"));
    return shown;
  };
  const titles = () => openRows("My Tasks").map((r) => r.querySelector("[data-task-title]")?.textContent ?? r.querySelector("input")?.getAttribute("aria-label"));

  it("Add a subtask opens a line right under the task; Enter adds it there and the line stays for the next one", async () => {
    const { sent } = await edit("Fix the tap");
    await click(button("Add a subtask"));
    expect(titles()).toEqual(["Call the bank", "Find the papers", "Fix the tap", "New subtask", "Buy a gift"]);
    const line = screen.getByRole("textbox", { name: "New subtask" });
    expect(document.activeElement).toBe(line);
    fireEvent.change(line, { target: { value: "Buy a washer" } });
    fireEvent.keyDown(line, { key: "Enter" });
    await settle();
    expect(sent.created).toEqual([["mine", "Buy a washer", "tap"]]);
    expect((screen.getByRole("textbox", { name: "New subtask" }) as HTMLInputElement).value).toBe("");
    fireEvent.keyDown(screen.getByRole("textbox", { name: "New subtask" }), { key: "Escape" });
    await settle();
    expect(screen.queryByRole("textbox", { name: "New subtask" })).toBeNull();
  });

  const subtaskLine = () => screen.queryByRole("textbox", { name: "New subtask" }) as HTMLInputElement | null;

  it("leaving the line adds what is typed and closes it; going to another window keeps the line as it is", async () => {
    const { sent } = await edit("Fix the tap");
    await click(button("Add a subtask"));
    fireEvent.change(subtaskLine()!, { target: { value: "Buy wa" } });
    const windowLeft = vi.spyOn(document, "hasFocus").mockReturnValue(false);
    fireEvent.blur(subtaskLine()!, { relatedTarget: null });
    windowLeft.mockRestore();
    await settle();
    expect(sent.created).toEqual([]);
    expect(subtaskLine()!.value).toBe("Buy wa");
    fireEvent.blur(subtaskLine()!, { relatedTarget: button("Buy a gift") });
    await settle();
    expect(sent.created).toEqual([["mine", "Buy wa", "tap"]]);
    expect(subtaskLine()).toBeNull();
  });

  it("a click on an empty spot of the window adds what is typed and closes the line", async () => {
    const { sent } = await edit("Fix the tap");
    await click(button("Add a subtask"));
    fireEvent.change(subtaskLine()!, { target: { value: "Buy a washer" } });
    fireEvent.blur(subtaskLine()!, { relatedTarget: null });
    await settle();
    expect(sent.created).toEqual([["mine", "Buy a washer", "tap"]]);
    expect(subtaskLine()).toBeNull();
  });

  it("leaving an empty line closes it and adds nothing", async () => {
    const { sent } = await edit("Fix the tap");
    await click(button("Add a subtask"));
    fireEvent.blur(subtaskLine()!, { relatedTarget: button("Buy a gift") });
    await settle();
    expect(sent.created).toEqual([]);
    expect(subtaskLine()).toBeNull();
  });

  it("a task goes under the task above it, after its subtasks, so the order stays", async () => {
    const { sent } = await edit("Fix the tap");
    await click(button("Make a subtask of “Call the bank”"));
    expect(sent.moved).toEqual([["tap", { parent: "bank", previous: "papers" }]]);
    expect(titles()).toEqual(["Call the bank", "Find the papers", "Fix the tap", "Buy a gift"]);
    expect(openRows("My Tasks").map((r) => r.getAttribute("data-depth"))).toEqual(["0", "1", "1", "0"]);
  });

  it("until Google answers a move, the task can be neither ticked nor opened; the others can", async () => {
    let answer!: (t: Task) => void;
    await show({ handlers: [[moveTaskFx, () => new Promise<Task>((ok) => (answer = ok))]] });
    await click(button("Fix the tap"));
    await click(button("Edit"));
    await click(button("Make a subtask of “Call the bank”"));
    expect(check("Mark “Fix the tap” as done")).toHaveProperty("disabled", true);
    expect(button("Fix the tap")).toHaveProperty("disabled", true);
    expect(check("Mark “Buy a gift” as done")).toHaveProperty("disabled", false);
    await act(async () => answer({ ...tap, parent: "bank" }));
    expect(check("Mark “Fix the tap” as done")).toHaveProperty("disabled", false);
    expect(button("Fix the tap")).toHaveProperty("disabled", false);
  });

  it("a task being moved, opened from the widget or its day, shows its editor only once Google has answered; it is not dragged", async () => {
    let answer!: (t: Task) => void;
    const { scope } = await show({ handlers: [[moveTaskFx, () => new Promise<Task>((ok) => (answer = ok))]] });
    await click(button("Fix the tap"));
    await click(button("Edit"));
    await click(button("Make a subtask of “Call the bank”"));
    act(() => void allSettled(taskOpened, { scope, params: tap.key }));
    expect(screen.queryByRole("textbox", { name: "Title" })).toBeNull();
    fireEvent.pointerDown(button("Fix the tap"), { button: 0, clientX: 100, clientY: 100 });
    act(() => void fireEvent.pointerMove(document.body, { clientX: 200, clientY: 200 }));
    expect(scope.getState($taskDrag)).toBeNull();
    fireEvent.pointerUp(document.body);
    await act(async () => answer({ ...tap, parent: "bank" }));
    expect(screen.getByRole("textbox", { name: "Title" })).toBeTruthy();
  });

  it("a subtask goes out after its task and gets no subtasks; a task with subtasks stays on top", async () => {
    const { sent } = await edit("Find the papers");
    expect(screen.queryByRole("button", { name: "Add a subtask" })).toBeNull();
    await click(button("Take out of “Call the bank”"));
    expect(sent.moved).toEqual([["papers", { previous: "bank" }]]);
    await click(button("Call the bank"));
    await click(button("Edit"));
    expect(screen.queryByRole("button", { name: /^Make a subtask of/ })).toBeNull();
    expect(button("Add a subtask")).toBeTruthy();
  });

  const titleField = () => screen.getByRole("textbox", { name: "Title" });

  it("Add a subtask keeps what was changed in the task", async () => {
    const { sent } = await edit("Fix the tap");
    type(titleField(), "Fix the kitchen tap");
    await click(button("Add a subtask"));
    expect(sent.patches).toEqual([{ title: "Fix the kitchen tap" }]);
    expect(subtaskLine()).toBeTruthy();
  });

  it("Make a subtask of keeps what was changed in the task and then moves it", async () => {
    const { sent } = await edit("Fix the tap");
    type(titleField(), "Fix the kitchen tap");
    await click(button("Make a subtask of “Call the bank”"));
    expect(sent.patches).toEqual([{ title: "Fix the kitchen tap" }]);
    expect(sent.moved).toEqual([["tap", { parent: "bank", previous: "papers" }]]);
  });

  it("Take out keeps what was changed in the subtask and then moves it", async () => {
    const { sent } = await edit("Find the papers");
    type(screen.getByRole("textbox", { name: "Notes" }), "Passport too");
    await click(button("Take out of “Call the bank”"));
    expect(sent.patches).toEqual([{ notes: "Passport too" }]);
    expect(sent.moved).toEqual([["papers", { previous: "bank" }]]);
    expect(screen.queryByRole("textbox", { name: "Title" })).toBeNull();
  });
});

describe("completed tasks", () => {
  const done = () => list("My Tasks").querySelector("details") as HTMLDetailsElement;

  it("are folded under their count behind an arrow that follows the reading direction; a list without them has no section", async () => {
    await show();
    expect(done().querySelector("summary")?.textContent).toBe("Completed (1)");
    expect(done().querySelector("summary > svg")?.hasAttribute("data-rtl-flip")).toBe(true);
    expect(done().open).toBe(false);
    expect(list("Home").querySelector("details")).toBeNull();
  });

  it("a tick opens a task again", async () => {
    const { sent } = await show();
    await click(check("Mark “Pay the rent” as not done"));
    expect(sent.patches).toEqual([{ completed: false }]);
    expect(done()).toBeNull();
  });

  it("the cross deletes one", async () => {
    const { sent } = await show();
    await click(button("Delete “Pay the rent”"));
    expect(sent.deleted).toEqual(["rent"]);
  });

  it("Clear completed asks once more, then removes them all", async () => {
    const { sent, scope } = await show();
    const clear = button("Clear completed");
    await click(clear);
    expect(clear.textContent).toBe("Clear?");
    expect(sent.cleared).toEqual([]);
    await click(clear);
    expect(sent.cleared).toEqual([["rent"]]);
    expect(scope.getState($tasks).map((t) => t.id)).not.toContain("rent");
  });
});

describe("the name of a day", () => {
  it("today, tomorrow, otherwise a short date", () => {
    expect(dueText("2026-11-11", TODAY)).toBe("Today");
    expect(dueText("2026-11-12", TODAY)).toBe("Tomorrow");
    expect(dueText("2026-11-10", TODAY)).toBe(formatShortDate(new Date(2026, 10, 10), TODAY));
    expect(dueText("2027-01-05", TODAY)).toBe(formatShortDate(new Date(2027, 0, 5), TODAY));
  });
});

it("names the list of the preview as an example, not by its inner account", async () => {
  const scope = await appScope({ accounts: ["demo"], calendars: [] });
  renderIn(scope, <TaskPanel />);
  expect(screen.getByRole("group", { name: t.demo.label }).textContent).toContain(t.demo.label);
  expect(screen.queryByText("demo")).toBeNull();
});

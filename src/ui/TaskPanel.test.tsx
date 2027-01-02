// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { allSettled, type EventCallable, type Scope } from "effector";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { $openTask, $taskListVisibility, $taskLists, $tasks, $tasksError, openTaskRequested, subtaskResumed, subtaskStarted, taskOpened, taskResumed, taskSet } from "@/model/tasks";
import { clearCompletedFx, createTaskFx, deleteTaskFx, moveTaskFx, patchTaskFx, taskChanged, taskScheduled } from "@/model/tasks-changes";
import { fetchTasksFx, syncTasksFx } from "@/model/tasks-requests";
import { $taskDrafts, $typedLines, lineTyped, taskTyped } from "@/model/task-drafts";
import { $taskDrag } from "@/model/task-drag";
import { $accounts, fetchStatusFx, signInFx, signOutFx } from "@/model/auth";
import { $actionError, actionErrorClosed, actionFailed } from "@/model/events";
import { $today } from "@/model/view";
import type { Task, TaskList } from "@/shared/api/tasks";
import { setLang, t } from "@/shared/i18n";
import { formatShortDate } from "@/shared/lib/date";
import { ME, WORK, appScope, renderIn } from "./app-scope.test-utils";
import { TaskChip } from "./TaskChip";
import { TaskPanel, dueText } from "./TaskPanel";
import s from "./TaskPanel.module.css";
import { tasksRequested } from "@/model/tasks-reading";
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
        async ({ list, title, parent }: { list: TaskList; title: string; parent?: string }) => (
          sent.created.push(parent ? [list.id, title, parent] : [list.id, title]), task("new", { title, parent })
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
    // the first line of the title leaves room for this text
    const room = openRows("My Tasks").map((r) => r.querySelector("[data-task-title]")?.getAttribute("data-day"));
    expect(room).toEqual(due.map((d) => d.textContent));
  });

  it("a task without a title or a day", async () => {
    await show({ tasks: [task("blank", { title: "" })] });
    expect(button("(no title)").title).toBe("(no title)");
    expect(openRows("My Tasks")[0].querySelector("[data-task-due]")).toBeNull();
    expect(button("(no title)").hasAttribute("data-day")).toBe(false);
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
    expect(screen.getByRole("alert").textContent).toBe("Couldn't load tasks: offline");
    cleanup();
    await show();
    expect(screen.queryByRole("alert")).toBeNull();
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

  it("Enter adds a task to its list and empties the field", async () => {
    const { sent } = await show();
    const field = within(list("Home")).getByRole("textbox", { name: "New task" }) as HTMLInputElement;
    expect(field.value).toBe("");
    fireEvent.change(field, { target: { value: "Water the plants" } });
    fireEvent.keyDown(field, { key: "a" });
    expect(field.value).toBe("Water the plants");
    fireEvent.keyDown(field, { key: "Enter" });
    await settle();
    expect(sent.created).toEqual([["home", "Water the plants"]]);
    expect(field.value).toBe("");
  });

  it("a blank line adds nothing", async () => {
    const { sent } = await show();
    const field = within(list("Home")).getByRole("textbox", { name: "New task" }) as HTMLInputElement;
    fireEvent.change(field, { target: { value: "   " } });
    fireEvent.keyDown(field, { key: "Enter" });
    await settle();
    expect(sent.created).toEqual([]);
    expect(field.value).toBe("   ");
  });
});

describe("editing a task", () => {
  const open = async (name = "Call the bank") => {
    const shown = await show();
    await click(button(name));
    const title = screen.getByRole("textbox", { name: "Title" }) as HTMLInputElement;
    const notes = screen.getByRole("textbox", { name: "Notes" }) as HTMLTextAreaElement;
    const date = screen.getByLabelText("Date") as HTMLInputElement;
    const form = title.closest("form") as HTMLFormElement;
    return { ...shown, title, notes, date, form };
  };
  const editor = () => screen.queryByRole("textbox", { name: "Title" });

  it("opens in place of its line with what the task has, the cursor in the title", async () => {
    const { scope, title, notes, date } = await open();
    expect([title.value, notes.value, date.value]).toEqual(["Call the bank", "Ask about the card", "11/09/2026"]);
    expect(document.activeElement).toBe(title);
    expect(scope.getState($openTask)).toBe(bank.key);
    expect(screen.queryByRole("button", { name: "Call the bank" })).toBeNull();
  });

  it("Enter in the title saves, other keys do not", async () => {
    const { sent, title } = await open();
    expect([title.selectionStart, title.selectionEnd]).toEqual([title.value.length, title.value.length]);
    type(title, "銀行に電話");
    expect(fireEvent.keyDown(title, { key: "a" })).toBe(true);
    await settle();
    expect([sent.patches, editor()]).toEqual([[], title]);
    expect(fireEvent.keyDown(title, { key: "Enter" })).toBe(false);
    await settle();
    expect(sent.patches).toEqual([{ title: "銀行に電話" }]);
    expect(editor()).toBeNull();
  });

  it("a paste with line breaks goes in as one line by the browser's own command, a paste of one line is left to it", async () => {
    const { title } = await open();
    const inserted: unknown[][] = [];
    // jsdom has no execCommand
    Object.assign(document, { execCommand: (...args: unknown[]) => void inserted.push(args) });
    const paste = (text: string) => fireEvent.paste(title, { clipboardData: { getData: (type: string) => (type === "text/plain" ? text : "") } });
    expect(paste("one line")).toBe(true);
    expect(paste("a\r\nb\rc\nd")).toBe(false);
    expect(inserted).toEqual([["insertText", false, "a b c d"]]);
    Reflect.deleteProperty(document, "execCommand");
  });

  it("line breaks of a text dragged into the title become spaces, the cursor stays after it", async () => {
    const { sent, title } = await open();
    const put = (text: string, from: number, to: number) => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(title, text);
      title.setSelectionRange(from, to);
      fireEvent.input(title);
    };
    put("Call the bank", 2, 5);
    put("Call the bank n", 2, 5);
    expect([title.selectionStart, title.selectionEnd]).toEqual([2, 5]);
    put("Call\nthe\nbank now", 8, 8);
    expect([title.value, title.selectionStart, title.selectionEnd]).toEqual(["Call the bank now", 8, 8]);
    await click(button("Save"));
    expect(sent.patches).toEqual([{ title: "Call the bank now" }]);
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
    expect(scope.getState($openTask)).toBe(gift.key);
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

  it("leaving an empty line closes it and adds nothing, and an error on screen stays", async () => {
    const { sent, scope } = await edit("Fix the tap");
    await click(button("Add a subtask"));
    act(() => void allSettled(actionFailed, { scope, params: "Google said no" }));
    type(subtaskLine()!, "  ");
    fireEvent.blur(subtaskLine()!, { relatedTarget: button("Buy a gift") });
    await settle();
    expect(sent.created).toEqual([]);
    expect(scope.getState($actionError)).toBe("Google said no");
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

describe("typed text", () => {
  const status = (...accounts: { email: string; signedIn: boolean }[]) => ({
    clientSource: "build",
    accounts: accounts.map((a) => ({ ...a, features: ["tasks"] })),
  });
  /** the panel with accounts that sign in and out, and what Google holds */
  const signing = async (tasks: Task[] = [bank, tap], lists: TaskList[] = [mine, home], handlers: [unknown, unknown][] = []) => {
    const now = { accounts: [{ email: ME, signedIn: true }, { email: WORK, signedIn: true }], tasks, failed: [] as string[] };
    const shown = await show({
      tasks,
      accounts: [ME, WORK],
      handlers: [
        [fetchStatusFx, async () => status(...now.accounts)],
        [fetchTasksFx, async ({ accounts, id }: { accounts: string[]; id: number }) => {
          const read = <T extends { account: string }>(all: T[]) => all.filter((x) => accounts.includes(x.account) && !now.failed.includes(x.account));
          return { lists: read(lists), tasks: read(now.tasks), failed: now.failed, id };
        }],
        [syncTasksFx, async ({ accounts, id }: { accounts: string[]; id: number }) => ({
          synced: accounts.filter((account) => !now.failed.includes(account)).map((account) => ({
            account, lists: lists.filter((l) => l.account === account), tasks: now.tasks.filter((x) => x.account === account),
          })), failed: now.failed, id,
        })],
        ...handlers,
      ],
    });
    const accountsAre = async (...accounts: { email: string; signedIn: boolean }[]) => {
      now.accounts = accounts;
      await act(async () => { await allSettled(fetchStatusFx, { scope: shown.scope }); });
    };
    return { ...shown, now, accountsAre };
  };
  const mail = (signedIn: boolean) => [{ email: ME, signedIn }, { email: WORK, signedIn: true }] as const;
  const field = (name: string) => screen.getByRole("textbox", { name }) as HTMLInputElement;

  it("of an open task outlives an expired sign-in; what changed in Google meanwhile stays", async () => {
    const { sent, now, accountsAre } = await signing();
    await click(button("Call the bank"));
    type(field("Title"), "Call the bank today");
    type(field("Title"), "Call the bank now");
    type(screen.getByLabelText("Date"), "2026-11-13");
    await accountsAre(...mail(false));
    expect(screen.queryByRole("textbox", { name: "Title" })).toBeNull();
    now.tasks = [{ ...bank, notes: "Changed on the phone" }, tap];
    await accountsAre(...mail(true));
    expect([field("Title").value, field("Notes").value]).toEqual(["Call the bank now", "Changed on the phone"]);
    await click(button("Save"));
    expect(sent.patches).toEqual([{ title: "Call the bank now", due: "2026-11-13" }]);
  });

  it("a day typed before the sign-in expired gives way to a newer day the task was dragged to; the rest of the text stays", async () => {
    const { sent, scope, accountsAre } = await signing();
    await click(button("Call the bank"));
    type(field("Title"), "Call the bank now");
    type(screen.getByLabelText("Date"), "2026-11-13");
    await accountsAre(...mail(false));
    await accountsAre(...mail(true));
    await act(async () => { await allSettled(taskChanged, { scope, params: { key: bank.key, changes: { due: "2026-11-25" } } }); });
    expect((screen.getByLabelText("Date") as HTMLInputElement).value).toBe("11/25/2026");
    await act(async () => { await allSettled(taskOpened, { scope, params: tap.key }); });
    expect(sent.patches).toEqual([{ due: "2026-11-25" }, { title: "Call the bank now" }]);
  });

  it("stays in the editor that a wrong date keeps open, when Google refuses the rest", async () => {
    await show({ tasks: [bank, tap], handlers: [[patchTaskFx, async () => { throw { kind: "network", message: "No network" }; }]] });
    await click(button("Call the bank"));
    type(field("Title"), "Call the bank now");
    type(screen.getByLabelText("Date"), "11/31/2026");
    fireEvent.blur(field("Title"), { relatedTarget: button("Fix the tap") });
    await settle();
    expect(field("Title").value).toBe("Call the bank now");
  });

  it("a day typed gives way when an event is made of the task on its own day", async () => {
    const { sent, scope } = await signing();
    await click(button("Call the bank"));
    type(screen.getByLabelText("Date"), "2026-11-13");
    await act(async () => { await allSettled(taskScheduled, { scope, params: { key: bank.key, changes: { due: bank.due } } }); });
    await act(async () => { await allSettled(taskOpened, { scope, params: tap.key }); });
    expect(sent.patches).toEqual([]);
  });

  it("a day a refused save gave back gives way at once to a day the task is dragged to, before Google answers", async () => {
    const answers = [async () => { throw { kind: "not_signed_in", message: "Sign in again" }; }, () => new Promise(() => {})];
    const { now, scope, accountsAre } = await signing([bank, tap], [mine, home], [[patchTaskFx, () => answers.shift()!()]]);
    now.accounts = [...mail(false)];
    await click(button("Call the bank"));
    type(screen.getByLabelText("Date"), "2026-11-13");
    await click(button("Save"));
    await accountsAre(...mail(true));
    act(() => { void allSettled(taskChanged, { scope, params: { key: bank.key, changes: { due: "2026-11-25" } } }); });
    await settle();
    expect((screen.getByLabelText("Date") as HTMLInputElement).value).toBe("11/25/2026");
    expect(scope.getState($taskDrafts)).toEqual({});
  });

  it("typed while a save of the same field is on its way stays", async () => {
    let answer!: (task: Task) => void;
    const { scope } = await signing([bank, tap], [mine, home], [[patchTaskFx, () => new Promise((yes) => (answer = yes as never))]]);
    await click(button("Call the bank"));
    type(field("Title"), "Call the bank now");
    await click(button("Save"));
    await click(button("Call the bank now"));
    type(field("Title"), "Call the bank tomorrow");
    await act(async () => answer({ ...bank, title: "Call the bank now" }));
    expect(field("Title").value).toBe("Call the bank tomorrow");
    expect(scope.getState($taskDrafts)).toMatchObject({ [bank.key]: { typed: { title: "Call the bank tomorrow" } } });
  });

  it("of an open task comes back also when the first read after the sign-in fails", async () => {
    const { now, accountsAre, scope } = await signing();
    await click(button("Call the bank"));
    type(field("Title"), "Call the bank now");
    await accountsAre(...mail(false));
    now.failed = [ME];
    await accountsAre(...mail(true));
    expect(screen.queryByRole("textbox", { name: "Title" })).toBeNull();
    now.failed = [];
    await act(async () => { await allSettled(tasksRequested, { scope }); });
    expect(field("Title").value).toBe("Call the bank now");
  });

  it("of an open task comes back without taking the focus from where it is", async () => {
    const { accountsAre } = await signing();
    await click(button("Call the bank"));
    type(field("Notes"), "Ask Anna");
    await accountsAre(...mail(false));
    const other = document.body.appendChild(document.createElement("input"));
    other.focus();
    await accountsAre(...mail(true));
    expect(field("Notes").value).toBe("Ask Anna");
    expect(document.activeElement).toBe(other);
    other.remove();
    await accountsAre(...mail(false));
    await accountsAre(...mail(true));
    expect(document.activeElement).toBe(field("Title"));
  });

  it("does not come back once it was saved or given up, nor over another open task", async () => {
    const { scope, accountsAre } = await signing();
    await click(button("Call the bank"));
    type(field("Title"), "Something else");
    fireEvent.keyDown(field("Title"), { key: "Escape" });
    await accountsAre(...mail(false));
    await accountsAre(...mail(true));
    expect(screen.queryByRole("textbox", { name: "Title" })).toBeNull();
    await click(button("Call the bank"));
    expect(field("Title").value).toBe("Call the bank");
    type(field("Title"), "Call the bank now");
    await accountsAre(...mail(false));
    await act(async () => { await allSettled(taskOpened, { scope, params: tap.key }); });
    await accountsAre(...mail(true));
    expect(field("Title").value).toBe("Fix the tap");
    // it waits until its task is opened: a later read opens nothing by itself
    fireEvent.keyDown(field("Title"), { key: "Escape" });
    await settle();
    await act(async () => { await allSettled(tasksRequested, { scope }); });
    expect(screen.queryByRole("textbox", { name: "Title" })).toBeNull();
    // the accounts are looked up again at every refresh
    await accountsAre(...mail(true));
    await act(async () => { await allSettled(tasksRequested, { scope }); });
    expect(screen.queryByRole("textbox", { name: "Title" })).toBeNull();
    await click(button("Call the bank"));
    expect(field("Title").value).toBe("Call the bank now");
  });

  it("is empty where the task has nothing, and a read with nothing typed brings no error", async () => {
    const { accountsAre } = await signing([task("plain", { title: "Plain task" })]);
    const error = vi.spyOn(console, "error");
    await accountsAre(...mail(false));
    await accountsAre(...mail(true));
    expect(error).not.toHaveBeenCalled();
    await click(button("Plain task"));
    expect([field("Notes").value, (screen.getByLabelText("Date") as HTMLInputElement).value]).toEqual(["", ""]);
  });

  it("goes with its account and with a deleted task", async () => {
    const { accountsAre } = await signing();
    await click(button("Call the bank"));
    type(field("Title"), "Call the bank now");
    type(within(list("Home")).getByRole("textbox", { name: "New task" }), "Water the plants");
    await accountsAre({ email: WORK, signedIn: true });
    await accountsAre(...mail(true));
    expect(screen.queryByRole("textbox", { name: "Title" })).toBeNull();
    expect((within(list("Home")).getByRole("textbox", { name: "New task" }) as HTMLInputElement).value).toBe("");
    await click(button("Fix the tap"));
    type(field("Title"), "Fix both taps");
    await click(button("Delete"));
    await click(button("Delete?"));
    await accountsAre(...mail(false));
    await accountsAre(...mail(true));
    expect(screen.queryByRole("textbox", { name: "Title" })).toBeNull();
  });

  it("of an open task stays on screen when the tasks of its account alone could not be read, and so do the tasks", async () => {
    const { now, scope, sent } = await signing();
    await click(button("Call the bank"));
    type(field("Title"), "Call the bank now");
    now.failed = [ME];
    await act(async () => { await allSettled(tasksRequested, { scope }); });
    expect(field("Title").value).toBe("Call the bank now");
    expect(document.activeElement).toBe(field("Title"));
    expect(button("Fix the tap")).toBeTruthy();
    expect(screen.getAllByRole("checkbox", { name: /in the calendar$/ }).map((x) => x.getAttribute("aria-label"))).toEqual([
      "Show the tasks of “My Tasks” in the calendar", "Show the tasks of “Home” in the calendar",
    ]);
    await click(button("Save"));
    expect(sent.patches).toEqual([{ title: "Call the bank now" }]);
    // read again, Google's word holds
    now.failed = [];
    now.tasks = [bank];
    await act(async () => { await allSettled(tasksRequested, { scope }); });
    expect(screen.queryByRole("button", { name: "Fix the tap" })).toBeNull();
  });

  it("of a new subtask is seen at once after the next sign-in, and does not take the focus from where it is", async () => {
    const { accountsAre, sent, scope } = await signing();
    const typing = async () => {
      await click(button("Fix the tap"));
      await click(button("Add a subtask"));
      type(field("New subtask"), "Buy a washer");
    };
    await typing();
    await accountsAre(...mail(false));
    expect(screen.queryByRole("textbox", { name: "New subtask" })).toBeNull();
    await accountsAre(...mail(true));
    expect(field("New subtask").value).toBe("Buy a washer");
    expect(document.activeElement).toBe(field("New subtask"));
    await accountsAre(...mail(false));
    const other = document.body.appendChild(document.createElement("input"));
    other.focus();
    await accountsAre(...mail(true));
    expect(field("New subtask").value).toBe("Buy a washer");
    expect(document.activeElement).toBe(other);
    other.remove();
    field("New subtask").focus();
    fireEvent.keyDown(field("New subtask"), { key: "Enter" });
    await settle();
    expect(sent.created).toEqual([["mine", "Buy a washer", "tap"]]);
    fireEvent.keyDown(field("New subtask"), { key: "Escape" });
    await settle();
    // a later read opens nothing by itself
    await act(async () => { await allSettled(tasksRequested, { scope }); });
    expect(screen.queryByRole("textbox", { name: "New subtask" })).toBeNull();
    // what a person opens after that takes the focus as ever
    const chip = document.body.appendChild(document.createElement("button"));
    for (const [open, name] of [[subtaskStarted, "New subtask"], [taskOpened, "Title"]] as const) {
      chip.focus();
      await act(async () => { await allSettled(open, { scope, params: tap.key }); });
      expect(document.activeElement).toBe(field(name));
    }
    chip.remove();
  });

  it("that waits takes the focus when a person opens its place, from a button that stays too", async () => {
    const { scope } = await show();
    const chip = document.body.appendChild(document.createElement("button"));
    await click(button("Fix the tap"));
    await click(button("Add a subtask"));
    type(field("New subtask"), "Buy a washer");
    chip.focus();
    await act(async () => { await allSettled(taskOpened, { scope, params: gift.key }); });
    act(() => void allSettled(lineTyped, { scope, params: { id: tap.key, account: ME, text: "Buy a washer" } }));
    chip.focus();
    await act(async () => { await allSettled(subtaskStarted, { scope, params: tap.key }); });
    expect([field("New subtask").value, document.activeElement]).toEqual(["Buy a washer", field("New subtask")]);
    act(() => void allSettled(taskTyped, { scope, params: { task: bank, typed: { title: "Call the bank now" } } }));
    chip.focus();
    await act(async () => { await allSettled(taskOpened, { scope, params: bank.key }); });
    expect([field("Title").value, document.activeElement]).toEqual(["Call the bank now", field("Title")]);
    chip.remove();
  });

  it("of a new subtask waits when a line for another subtask is open after the sign-in", async () => {
    const office: TaskList = { id: "office", googleId: "office", account: WORK, title: "Office" };
    const report = task("report", { title: "Send the report", listId: "office", account: WORK });
    const { accountsAre } = await signing([tap, report], [mine, home, office]);
    const line = async (name: string, text: string) => {
      await click(button(name));
      await click(button("Add a subtask"));
      type(field("New subtask"), text);
    };
    await line("Fix the tap", "Buy a washer");
    await accountsAre(...mail(false));
    await line("Send the report", "Ask Anna");
    await accountsAre(...mail(true));
    expect(screen.getAllByRole("textbox", { name: "New subtask" }).map((x) => (x as HTMLInputElement).value)).toEqual(["Ask Anna"]);
  });

  it("of a new task and a new subtask outlives an expired sign-in", async () => {
    const { accountsAre } = await signing();
    const line = () => within(list("Home")).getByRole("textbox", { name: "New task" }) as HTMLInputElement;
    type(line(), "Water the plants");
    await click(button("Fix the tap"));
    await click(button("Add a subtask"));
    type(field("New subtask"), "Buy a washer");
    await accountsAre(...mail(false));
    await accountsAre(...mail(true));
    expect(line().value).toBe("Water the plants");
    expect(field("New subtask").value).toBe("Buy a washer");
    fireEvent.keyDown(field("New subtask"), { key: "Escape" });
    await settle();
    await click(button("Fix the tap"));
    await click(button("Add a subtask"));
    expect(field("New subtask").value).toBe("");
  });

  describe("when the save itself finds the sign-in expired", () => {
    /** Google refuses every change until the next sign-in; the app learns it from the refusal alone */
    const expired = async () => {
      const refuse = vi.fn(async () => { throw { kind: "not_signed_in", message: "Sign in again" }; });
      const shown = await signing([bank, tap], [mine, home], [[patchTaskFx, refuse], [createTaskFx, refuse], [deleteTaskFx, refuse], [moveTaskFx, refuse], [clearCompletedFx, refuse]]);
      shown.now.accounts = [...mail(false)];
      return { ...shown, refuse };
    };
    const newTask = () => within(list("Home")).getByRole("textbox", { name: "New task" }) as HTMLInputElement;
    const enter = async (element: HTMLElement) => {
      fireEvent.keyDown(element, { key: "Enter" });
      await settle();
    };

    it("the text of a task is back in its fields after the next sign-in, and the app asks to sign in", async () => {
      const { accountsAre, scope } = await expired();
      await click(button("Call the bank"));
      type(field("Title"), "Call the bank now");
      type(field("Notes"), "Ask Anna");
      type(screen.getByLabelText("Date"), "2026-11-13");
      await click(button("Save"));
      expect(scope.getState($accounts)).toMatchObject(mail(false));
      expect(screen.queryByText("Call the bank")).toBeNull();
      await accountsAre(...mail(true));
      expect([field("Title").value, field("Notes").value, (screen.getByLabelText("Date") as HTMLInputElement).value]).toEqual([
        "Call the bank now", "Ask Anna", "11/13/2026",
      ]);
    });

    it("a field that was not changed stays as Google has it", async () => {
      const { accountsAre } = await expired();
      await click(button("Call the bank"));
      type(field("Notes"), "Ask Anna");
      await click(button("Save"));
      await accountsAre(...mail(true));
      expect([field("Title").value, field("Notes").value]).toEqual(["Call the bank", "Ask Anna"]);
    });

    it("a day taken away is back as no day", async () => {
      const { accountsAre } = await expired();
      await click(button("Call the bank"));
      await click(button("No date"));
      await click(button("Save"));
      await accountsAre(...mail(true));
      expect((screen.getByLabelText("Date") as HTMLInputElement).value).toBe("");
    });

    it("what was typed after the save is newer than what the refusal brings back", async () => {
      let refuse!: (error: unknown) => void;
      const { now, accountsAre } = await signing([bank, tap], [mine, home], [[patchTaskFx, () => new Promise((_, no) => (refuse = no))]]);
      now.accounts = [...mail(false)];
      await click(button("Call the bank"));
      type(field("Title"), "Call the bank now");
      type(field("Notes"), "Ask Anna");
      await click(button("Save"));
      await click(button("Call the bank now"));
      type(field("Title"), "Call the bank tomorrow");
      await act(async () => refuse({ kind: "not_signed_in", message: "Sign in again" }));
      await accountsAre(...mail(true));
      expect([field("Title").value, field("Notes").value]).toEqual(["Call the bank tomorrow", "Ask Anna"]);
      // given up with Esc, neither comes back
      fireEvent.keyDown(field("Title"), { key: "Escape" });
      await settle();
      await click(button("Call the bank"));
      expect([field("Title").value, field("Notes").value]).toEqual(["Call the bank", "Ask about the card"]);
    });

    it("a tick brings no editor back", async () => {
      const { accountsAre } = await expired();
      await click(check("Mark “Fix the tap” as done"));
      await accountsAre(...mail(true));
      expect(button("Fix the tap")).toBeTruthy();
      expect(screen.queryByRole("textbox", { name: "Title" })).toBeNull();
    });

    it("every new task is back in its line, one after another, before what is being typed is lost", async () => {
      const { accountsAre, refuse } = await expired();
      for (const title of ["Water the plants", "Feed the cat"]) {
        type(newTask(), title);
        fireEvent.keyDown(newTask(), { key: "Enter" });
      }
      type(newTask(), "Buy mil");
      await settle();
      await accountsAre(...mail(true));
      const seen = [newTask().value];
      for (let i = 0; i < 2; i++) {
        refuse.mockImplementationOnce((async ({ title }: { title: string }) => task(title, { listId: "home" })) as never);
        await enter(newTask());
        seen.push(newTask().value);
      }
      expect(seen).toEqual(["Buy mil", "Water the plants", "Feed the cat"]);
      type(newTask(), "");
      expect(newTask().value).toBe("");
    });

    it("a new task that comes back expands its collapsed list", async () => {
      let refuse!: (error: unknown) => void;
      const { now, accountsAre } = await signing([bank, tap], [mine, home], [[createTaskFx, () => new Promise((_, no) => (refuse = no))]]);
      now.accounts = [...mail(false)];
      type(newTask(), "Water the plants");
      await enter(newTask());
      await click(screen.getByRole("button", { name: "Home" }));
      await act(async () => refuse({ kind: "not_signed_in", message: "Sign in again" }));
      await accountsAre(...mail(true));
      expect(screen.getByRole("button", { name: /^Home/ }).getAttribute("aria-expanded")).toBe("true");
      expect(newTask().value).toBe("Water the plants");
    });

    it("a new subtask is back in its line under its task", async () => {
      const { accountsAre } = await expired();
      await click(button("Fix the tap"));
      await click(button("Add a subtask"));
      type(field("New subtask"), "Buy a washer");
      await enter(field("New subtask"));
      await accountsAre(...mail(true));
      expect(field("New subtask").value).toBe("Buy a washer");
    });

    it("a day a task was dragged to does not come back, nor does a text that Google took later", async () => {
      const { accountsAre, scope, refuse } = await expired();
      await act(async () => { await allSettled(taskChanged, { scope, params: { key: tap.key, changes: { due: "2026-11-18" } } }); });
      await accountsAre(...mail(true));
      expect(screen.queryByRole("textbox", { name: "Title" })).toBeNull();
      await click(button("Fix the tap"));
      expect((screen.getByLabelText("Date") as HTMLInputElement).value).toBe("11/12/2026");
      type(field("Title"), "Fix both taps");
      type(field("Notes"), "In the kitchen");
      await click(button("Save"));
      // the text waits, and a newer title of the same task reaches Google
      refuse.mockImplementationOnce((async ({ task: t, changes }: { task: Task; changes: object }) => ({ ...t, ...changes })) as never);
      await act(async () => { await allSettled(taskChanged, { scope, params: { key: tap.key, changes: { title: "Call a plumber" } } }); });
      await click(button("Call a plumber"));
      expect([field("Title").value, field("Notes").value]).toEqual(["Call a plumber", "In the kitchen"]);
    });

    /** Google answers each change when the test says so */
    const answered = async () => {
      const answers: { yes: (task: Task) => void; no: (error: unknown) => void }[] = [];
      const shown = await signing([bank, tap], [mine, home], [[patchTaskFx, () => new Promise<Task>((yes, no) => answers.push({ yes, no }))]]);
      shown.now.accounts = [...mail(false)];
      const change = (changes: object, typed?: boolean) =>
        act(async () => { void allSettled(taskChanged, { scope: shown.scope, params: { key: bank.key, changes, typed } }); });
      const refuse = (i: number) => act(async () => answers[i].no({ kind: "not_signed_in", message: "Sign in again" }));
      return { ...shown, answers, change, refuse };
    };

    it("a day whose save is refused does not come back over a later day the task was dragged to; the notes saved with it do", async () => {
      const { scope, accountsAre, change, refuse } = await answered();
      await change({ due: "2026-11-13", notes: "Ask Anna" }, true);
      await change({ due: "2026-11-25" });
      await refuse(0);
      await refuse(1);
      await accountsAre(...mail(true));
      expect([field("Notes").value, (screen.getByLabelText("Date") as HTMLInputElement).value]).toEqual(["Ask Anna", "11/09/2026"]);
      expect(scope.getState($taskDrafts)).toMatchObject({ [bank.key]: { back: { notes: "Ask Anna" } } });
    });

    it("a refused day alone, with a later day the task was dragged to, opens nothing after the sign-in", async () => {
      const { accountsAre, change, refuse } = await answered();
      await change({ due: "2026-11-13" }, true);
      await change({ due: "2026-11-25" });
      await refuse(0);
      await refuse(1);
      await accountsAre(...mail(true));
      expect(button("Call the bank")).toBeTruthy();
      expect(screen.queryByRole("textbox", { name: "Title" })).toBeNull();
    });

    it("a day given back is gone once a later save of the day reaches Google", async () => {
      const { scope, change, refuse, answers, accountsAre } = await answered();
      await change({ due: "2026-11-13" }, true);
      await refuse(0);
      await accountsAre(...mail(true));
      await change({ due: "2026-11-14" }, true);
      await act(async () => answers[1].yes({ ...bank, due: "2026-11-14" }));
      expect(scope.getState($taskDrafts)).toEqual({});
    });

    it("nothing opens by itself once Google took all that waited", async () => {
      const { accountsAre, now, scope, refuse } = await expired();
      now.accounts = [...mail(true)];
      await click(button("Fix the tap"));
      type(field("Title"), "Fix both taps");
      await click(button("Save"));
      refuse.mockImplementationOnce((async ({ task: t, changes }: { task: Task; changes: object }) => ({ ...t, ...changes })) as never);
      await act(async () => { await allSettled(taskChanged, { scope, params: { key: tap.key, changes: { title: "Call a plumber" } } }); });
      await accountsAre(...mail(false));
      await accountsAre(...mail(true));
      expect(screen.queryByRole("textbox", { name: "Title" })).toBeNull();
    });

    it("closing the editor leaves a subtask being typed as it is", async () => {
      const { scope, sent } = await show();
      await click(button("Fix the tap"));
      await click(button("Add a subtask"));
      type(field("New subtask"), "Buy a wash");
      await act(async () => { await allSettled(taskResumed, { scope, params: bank.key }); });
      fireEvent.keyDown(field("Title"), { key: "Escape" });
      await settle();
      expect(sent.created).toEqual([]);
      expect(field("New subtask").value).toBe("Buy a wash");
    });

    it("the line of a subtask stays open while more of them wait; another task opened adds them all", async () => {
      const { accountsAre, refuse, scope } = await expired();
      const add = async (title: string) => {
        type(field("New subtask"), title);
        await enter(field("New subtask"));
      };
      await click(button("Fix the tap"));
      await click(button("Add a subtask"));
      for (const title of ["A", "B", "C", "D", "E"]) {
        type(field("New subtask"), title);
        fireEvent.keyDown(field("New subtask"), { key: "Enter" });
      }
      await settle();
      await accountsAre(...mail(true));
      const created: string[] = [];
      refuse.mockImplementation((async ({ title, parent }: { title: string; parent: string }) => (created.push(title), task(title, { title, parent }))) as never);
      expect(field("New subtask").value).toBe("A");
      vi.spyOn(document, "hasFocus").mockReturnValue(true);
      fireEvent.blur(field("New subtask"));
      await settle();
      expect([created, field("New subtask").value]).toEqual([["A"], "B"]);
      fireEvent.keyDown(field("New subtask"), { key: "Escape" });
      await settle();
      expect(field("New subtask").value).toBe("C");
      await add("C and more");
      await act(async () => { await allSettled(taskOpened, { scope, params: bank.key }); });
      expect(created).toEqual(["A", "C and more", "D", "E"]);
      expect(screen.queryByRole("textbox", { name: "New subtask" })).toBeNull();
    });

    it("a move, a deletion and a clearing ask to sign in too", async () => {
      for (const act of [
        async () => { await click(button("Fix the tap")); await click(button("Make a subtask of “Call the bank”")); },
        async () => { await click(button("Fix the tap")); await click(button("Delete")); await click(button("Delete?")); },
      ]) {
        const { scope } = await expired();
        await act();
        expect(scope.getState($accounts)).toMatchObject(mail(false));
        cleanup();
      }
      const shown = await signing([rent], [mine, home], [[clearCompletedFx, async () => { throw { kind: "not_signed_in", message: "Sign in again" }; }]]);
      shown.now.accounts = [...mail(false)];
      await click(button("Clear completed"));
      await click(button("Clear?"));
      expect(shown.scope.getState($accounts)).toMatchObject(mail(false));
    });

    it("a refusal that comes after the account signed out leaves nothing of it in memory", async () => {
      const no: ((error: unknown) => void)[] = [];
      const waits = () => new Promise((_, refuse) => no.push(refuse));
      // after the sign-out the accounts are not read again
      const answers = [status({ email: WORK, signedIn: true })];
      const read = async () => answers.shift() ?? new Promise(() => {});
      const { scope } = await signing([bank, tap], [mine, home], [[patchTaskFx, waits], [createTaskFx, waits], [fetchStatusFx, read]]);
      type(newTask(), "Water the plants");
      await enter(newTask());
      await click(button("Fix the tap"));
      type(field("Title"), "Fix both taps");
      await click(button("Save"));
      // the scope settles only with the answers still to come
      await act(async () => void allSettled(fetchStatusFx, { scope }));
      expect(scope.getState($accounts).map((a) => a.email)).toEqual([WORK]);
      expect(no).toHaveLength(2);
      await act(async () => no.forEach((refuse) => refuse({ kind: "not_signed_in", message: "Sign in again" })));
      expect([scope.getState($taskDrafts), scope.getState($typedLines)]).toEqual([{}, {}]);
    });
  });

  describe("when Google cannot be reached or refuses", () => {
    const offline = { kind: "network", message: "No connection" };
    const limited = { kind: "google", status: 429, message: "Wait a little" };
    const forbidden = { kind: "google", status: 403, message: "Google said no" };
    const busy = { kind: "google", status: 503, message: "Google is busy" };
    /** every change fails with the error until the test takes it away */
    const failing = async (error: object, handlers: [unknown, unknown][] = []) => {
      const google = { error: error as object | null, created: [] as string[] };
      const answer = <T,>(value: () => T) => { if (google.error) throw google.error; return value(); };
      const shown = await signing([bank, tap, rent], [mine, home], [
        [patchTaskFx, async ({ task: t, changes }: { task: Task; changes: object }) => answer(() => ({ ...t, ...changes }))],
        [createTaskFx, async ({ list: { id }, title, parent }: { list: TaskList; title: string; parent?: string }) =>
          answer(() => (google.created.push(title), task(title, { listId: id, title, parent })))],
        ...handlers,
      ]);
      return { ...shown, google, said: () => shown.scope.getState($actionError) };
    };
    const newTask = () => within(list("Home")).getByRole("textbox", { name: "New task" }) as HTMLInputElement;
    const enter = async (element: HTMLElement) => {
      fireEvent.keyDown(element, { key: "Enter" });
      await settle();
    };
    const day = () => (screen.getByLabelText("Date") as HTMLInputElement).value;

    it.each([["no network", offline], ["too many requests", limited], ["a refusal", forbidden], ["Google busy", busy]])(
      "%s: what was typed in a task is in its open fields, and is saved by the next try", async (_, error) => {
        const { google, said } = await failing(error);
        await click(button("Call the bank"));
        type(field("Title"), "Call the bank now");
        type(field("Notes"), "Ask Anna");
        type(screen.getByLabelText("Date"), "2026-11-13");
        await click(button("Save"));
        expect([field("Title").value, field("Notes").value, day()]).toEqual(["Call the bank now", "Ask Anna", "11/13/2026"]);
        expect(said()).toBe(`Couldn't save “Call the bank”: ${error.message}. What you typed is kept in the task`);
        google.error = null;
        await click(button("Save"));
        expect(screen.queryByRole("textbox", { name: "Title" })).toBeNull();
        await click(button("Call the bank now"));
        expect([field("Notes").value, day()]).toEqual(["Ask Anna", "11/13/2026"]);
      });

    it("Esc gives up the text that came back", async () => {
      await failing(offline);
      await click(button("Call the bank"));
      type(field("Notes"), "Ask Anna");
      await click(button("Save"));
      fireEvent.keyDown(field("Notes"), { key: "Escape" });
      await settle();
      await click(button("Call the bank"));
      expect(field("Notes").value).toBe("Ask about the card");
    });

    it.each([
      ["a note", "Call the bank", async () => { await click(button("Call the bank")); type(field("Notes"), "Ask Anna"); }, () => field("Notes").value, "Ask Anna"],
      ["a subtask", "Call the bank", async () => { await click(button("Call the bank")); await click(button("Add a subtask")); type(field("New subtask"), "Find the card"); }, () => field("New subtask").value, "Find the card"],
    ])("%s refused as its list is collapsed: the list stays so, a message tells of it, and the text is in its place", async (what, title, typeIt, typed, text) => {
      const { said } = await failing(limited);
      const arrow = () => screen.getByRole("button", { name: /^My Tasks/ });
      await typeIt();
      await click(arrow());
      expect(arrow().getAttribute("aria-expanded")).toBe("false");
      expect(said()).toMatch(/^Couldn't save/);
      await click(arrow());
      await click(arrow());
      expect(arrow().getAttribute("aria-expanded")).toBe("false");
      await click(arrow());
      await click(button(title));
      if (what === "a subtask") await click(button("Add a subtask"));
      expect(typed()).toBe(text);
    });

    it("another task opened meanwhile stays open; the text waits in its own task", async () => {
      const { scope } = await failing(offline);
      await click(button("Call the bank"));
      type(field("Notes"), "Ask Anna");
      await act(async () => { await allSettled(taskOpened, { scope, params: tap.key }); });
      expect(field("Title").value).toBe("Fix the tap");
      await click(button("Call the bank"));
      expect(field("Notes").value).toBe("Ask Anna");
    });

    it("a refused day is saved again also while the title changed after it is on its way", async () => {
      const answers: { yes: (task: Task) => void; no: (error: unknown) => void }[] = [];
      const sent: object[] = [];
      await failing(offline, [[patchTaskFx, ({ changes }: { changes: object }) => new Promise<Task>((yes, no) => { sent.push(changes); answers.push({ yes, no }); })]]);
      await click(button("Call the bank"));
      type(screen.getByLabelText("Date"), "2026-11-13");
      await click(button("Save"));
      await click(button("Call the bank"));
      type(field("Title"), "Call the bank now");
      await click(button("Save"));
      await act(async () => answers[0].no(offline));
      expect(day()).toBe("11/13/2026");
      await click(button("Save"));
      expect(sent).toEqual([{ due: "2026-11-13" }, { title: "Call the bank now" }, { due: "2026-11-13" }]);
    });

    it("refused notes given up with Esc are off the task, also while the title changed after them is on its way", async () => {
      const answers: ((error: unknown) => void)[] = [];
      await failing(offline, [[patchTaskFx, () => new Promise<Task>((_, no) => void answers.push(no))]]);
      await click(button("Fix the tap"));
      type(field("Notes"), "In the kitchen");
      await click(button("Save"));
      await click(button("Fix the tap"));
      type(field("Title"), "Fix both taps");
      await click(button("Save"));
      await act(async () => answers[0](offline));
      expect([field("Title").value, field("Notes").value]).toEqual(["Fix both taps", "In the kitchen"]);
      fireEvent.keyDown(field("Notes"), { key: "Escape" });
      await settle();
      await click(button("Fix both taps"));
      expect(field("Notes").value).toBe("");
      expect(button("Call the bank")).toBeTruthy();
    });

    it("a task completed meanwhile is not opened; its text is there once it is open again", async () => {
      let refuse!: (error: unknown) => void;
      const answers = [() => new Promise((_, no) => (refuse = no))];
      await failing(offline, [[patchTaskFx, async ({ task: t, changes }: { task: Task; changes: object }) => answers.shift()?.() ?? { ...t, ...changes }]]);
      await click(button("Call the bank"));
      type(field("Notes"), "Ask Anna");
      await click(button("Save"));
      await click(check("Mark “Call the bank” as done"));
      await act(async () => refuse(offline));
      expect(screen.queryByRole("textbox", { name: "Title" })).toBeNull();
      await click(check("Mark “Call the bank” as not done"));
      await click(button("Call the bank"));
      expect(field("Notes").value).toBe("Ask Anna");
    });

    it("a tick and a day the task was dragged to open nothing and do not speak of a text", async () => {
      const { scope, said } = await failing(offline);
      await click(check("Mark “Fix the tap” as done"));
      await act(async () => { await allSettled(taskChanged, { scope, params: { key: bank.key, changes: { due: "2026-11-18" } } }); });
      expect(screen.queryByRole("textbox", { name: "Title" })).toBeNull();
      expect(said()).toBe("Couldn't save the task: No connection");
    });

    it("new tasks are back in their line one by one, and the next Enter adds them", async () => {
      const { google } = await failing(forbidden);
      for (const title of ["Water the plants", "Feed the cat"]) {
        type(newTask(), title);
        fireEvent.keyDown(newTask(), { key: "Enter" });
      }
      await settle();
      expect(newTask().value).toBe("Water the plants");
      google.error = null;
      await enter(newTask());
      expect(newTask().value).toBe("Feed the cat");
      await enter(newTask());
      expect([google.created, newTask().value]).toEqual([["Water the plants", "Feed the cat"], ""]);
    });

    it("a new subtask is back in its line, also when leaving the line had closed it", async () => {
      const { google } = await failing(forbidden);
      await click(button("Fix the tap"));
      await click(button("Add a subtask"));
      type(field("New subtask"), "Buy a washer");
      vi.spyOn(document, "hasFocus").mockReturnValue(true);
      fireEvent.blur(field("New subtask"));
      await settle();
      expect(field("New subtask").value).toBe("Buy a washer");
      google.error = null;
      await enter(field("New subtask"));
      expect(google.created).toEqual(["Buy a washer"]);
    });

    it("a subtask refused while another task is open waits in its line; a third task opened does not send it", async () => {
      const asked: string[] = [];
      let refuse!: (error: unknown) => void;
      const { scope } = await failing(offline, [[createTaskFx, ({ title }: { title: string }) => { asked.push(title); return new Promise((_, no) => (refuse = no)); }]]);
      const open = (key: string) => act(async () => { void allSettled(taskOpened, { scope, params: key }); });
      await click(button("Fix the tap"));
      await click(button("Add a subtask"));
      type(field("New subtask"), "Buy a washer");
      await open(bank.key);
      await act(async () => refuse(forbidden));
      expect(field("Title").value).toBe("Call the bank");
      expect(screen.queryByRole("textbox", { name: "New subtask" })).toBeNull();
      await open(tap.key);
      expect(asked).toEqual(["Buy a washer"]);
      await click(button("Add a subtask"));
      expect(field("New subtask").value).toBe("Buy a washer");
    });

    it("an empty line of a subtask, opened and closed, says nothing and raises no error", async () => {
      const { said } = await failing(offline);
      const errors = vi.spyOn(console, "error");
      await click(button("Fix the tap"));
      await click(button("Add a subtask"));
      fireEvent.keyDown(field("New subtask"), { key: "Escape" });
      await settle();
      expect([said(), errors.mock.calls]).toEqual([null, []]);
    });

    it("two refused subtasks: leaving the line sends the first, and the line stays open with the second", async () => {
      const { google } = await failing(forbidden);
      await click(button("Fix the tap"));
      await click(button("Add a subtask"));
      for (const title of ["Buy a washer", "Find a wrench"]) {
        type(field("New subtask"), title);
        fireEvent.keyDown(field("New subtask"), { key: "Enter" });
      }
      await settle();
      google.error = null;
      vi.spyOn(document, "hasFocus").mockReturnValue(true);
      fireEvent.blur(field("New subtask"));
      await settle();
      expect([google.created, field("New subtask").value]).toEqual([["Buy a washer"], "Find a wrench"]);
    });

    it("the line of another task stays open; the subtask waits in the line of its own", async () => {
      let refuse!: (error: unknown) => void;
      await failing(offline, [[createTaskFx, () => new Promise((_, no) => (refuse = no))]]);
      const startSubtask = async (title: string) => {
        await click(button(title));
        await click(button("Add a subtask"));
      };
      await startSubtask("Fix the tap");
      type(field("New subtask"), "Buy a washer");
      await enter(field("New subtask"));
      await startSubtask("Call the bank");
      type(field("New subtask"), "Find the num");
      await act(async () => refuse(forbidden));
      expect(field("New subtask").value).toBe("Find the num");
      await startSubtask("Fix the tap");
      expect(field("New subtask").value).toBe("Buy a washer");
    });

    it.each([["no network", offline], ["Google busy", busy], ["an answer that did not come in time", { kind: "timeout", message: "Too long" }]])(
      "%s: a new task may be in Google, and the app does not say that it is not", async (_, error) => {
        const { said } = await failing(error);
        type(newTask(), "Water the plants");
        await enter(newTask());
        expect(newTask().value).toBe("Water the plants");
        expect(said()).toBe(`${error.message}. The task may have been added: look in the list before you try again`);
      });

    it.each([["too many requests", limited], ["a refusal", forbidden], ["a sign-in the computer did not give out", { kind: "unavailable", message: "Locked" }]])(
      "%s: a new task was not added, and the app says so", async (_, error) => {
        const { said } = await failing(error);
        type(newTask(), "Water the plants");
        await enter(newTask());
        expect(said()).toBe(`Couldn't save the task: ${error.message}`);
      });

    describe("a new subtask that may be in Google already goes again only by Enter", () => {
      /** Enter in the line, and the answer is lost */
      const unanswered = async (...before: string[]) => {
        const asked: string[] = [];
        const shown = await failing(busy, [[createTaskFx, async ({ title }: { title: string }) => { asked.push(title); throw asked.length > before.length ? busy : forbidden; }]]);
        vi.spyOn(document, "hasFocus").mockReturnValue(true);
        await click(button("Fix the tap"));
        await click(button("Add a subtask"));
        for (const title of [...before, "Buy a washer"]) {
          type(field("New subtask"), title);
          fireEvent.keyDown(field("New subtask"), { key: "Enter" });
        }
        await settle();
        asked.length = 0;
        return { ...shown, asked };
      };
      const startSubtask = async () => {
        await click(button("Fix the tap"));
        await click(button("Add a subtask"));
      };
      const LEAVING: [string, (scope: Scope) => Promise<unknown>][] = [
        ["leaving the line", async () => { fireEvent.blur(field("New subtask")); await settle(); }],
        ["another task opened", (scope) => act(async () => { await allSettled(taskOpened, { scope, params: bank.key }); })],
        ["the list collapsed", () => click(screen.getByRole("button", { name: "Home" }))],
      ];

      it.each(LEAVING)("%s does not send it; it waits in its line", async (_, leave) => {
        const { scope, asked } = await unanswered();
        expect(field("New subtask").value).toBe("Buy a washer");
        await leave(scope);
        expect(asked).toEqual([]);
        expect(screen.queryByRole("textbox", { name: "New subtask" })).toBeNull();
        await act(async () => { await allSettled(taskOpened, { scope, params: null }); });
        await startSubtask();
        expect(field("New subtask").value).toBe("Buy a washer");
        await enter(field("New subtask"));
        expect(asked).toEqual(["Buy a washer"]);
      });

      it("nor after Enter was pressed again and Google refused that try: the first one may be there still", async () => {
        const errors = [busy, limited];
        const asked: string[] = [];
        const { said } = await failing(busy, [[createTaskFx, async ({ title }: { title: string }) => { asked.push(title); throw errors.shift() ?? limited; }]]);
        vi.spyOn(document, "hasFocus").mockReturnValue(true);
        await startSubtask();
        type(field("New subtask"), "Buy a washer");
        await enter(field("New subtask"));
        await enter(field("New subtask"));
        expect(said()).toBe("Wait a little. The task may have been added: look in the list before you try again");
        fireEvent.blur(field("New subtask"));
        await settle();
        expect(asked).toEqual(["Buy a washer", "Buy a washer"]);
      });

      it("nor after it was corrected; another one typed once it was given up goes as ever", async () => {
        const { asked } = await unanswered();
        type(field("New subtask"), "Buy two washers");
        fireEvent.blur(field("New subtask"));
        await settle();
        expect(asked).toEqual([]);
        await startSubtask();
        expect(field("New subtask").value).toBe("Buy two washers");
        fireEvent.keyDown(field("New subtask"), { key: "Escape" });
        await settle();
        await startSubtask();
        type(field("New subtask"), "Call a plumber");
        fireEvent.blur(field("New subtask"));
        await settle();
        expect(asked).toEqual(["Call a plumber"]);
      });

      it("one that Google refused goes when another task opens, the one beside it that may be there waits", async () => {
        const { scope, asked } = await unanswered("Find a wrench");
        expect(field("New subtask").value).toBe("Find a wrench");
        await act(async () => { await allSettled(taskOpened, { scope, params: bank.key }); });
        expect(asked).toEqual(["Find a wrench"]);
      });
    });

    it("a new task tried again after a lost answer and refused then: the app still says that it may be there", async () => {
      const { google, said } = await failing(busy);
      type(newTask(), "Water the plants");
      await enter(newTask());
      google.error = forbidden;
      await enter(newTask());
      expect([newTask().value, said()]).toEqual(["Water the plants", "Google said no. The task may have been added: look in the list before you try again"]);
    });

    it("the task was deleted meanwhile: the app does not say that the text is kept in it", async () => {
      let refuse!: (error: unknown) => void;
      const { said } = await failing(offline, [[patchTaskFx, () => new Promise((_, no) => (refuse = no))], [deleteTaskFx, async () => undefined]]);
      await click(button("Call the bank"));
      type(field("Notes"), "Ask Anna");
      await click(button("Save"));
      await click(button("Call the bank"));
      await click(button("Delete"));
      await click(button("Delete?"));
      await act(async () => refuse(offline));
      expect(said()).toBe("Couldn't save the task: No connection");
    });

    it("the task is no more in Google: the app does not say that the text is kept in it, and the text is still there to copy", async () => {
      const { said } = await failing({ kind: "google", status: 404, message: "Not found" });
      await click(button("Call the bank"));
      type(field("Notes"), "Ask Anna");
      await click(button("Save"));
      expect(said()).toBe("Couldn't save the task: Not found");
      expect(field("Notes").value).toBe("Ask Anna");
    });

    it("a reason that ends with a full stop gets no second one", async () => {
      const { google, said } = await failing({ ...forbidden, message: "Google Tasks v1.2 said no." });
      await click(button("Call the bank"));
      type(field("Notes"), "Ask Anna");
      await click(button("Save"));
      expect(said()).toBe("Couldn't save “Call the bank”: Google Tasks v1.2 said no. What you typed is kept in the task");
      google.error = { ...busy, message: "Google is busy." };
      type(newTask(), "Water the plants");
      await enter(newTask());
      expect(said()).toBe("Google is busy. The task may have been added: look in the list before you try again");
    });

    /** every change waits until the test answers it */
    const waiting = async () => {
      const answers: { yes: (task: Task) => void; no: (error: unknown) => void }[] = [];
      const wait = () => new Promise<Task>((yes, no) => void answers.push({ yes, no }));
      return { ...(await failing(offline, [[patchTaskFx, wait], [createTaskFx, wait], [signOutFx, async () => undefined], [fetchStatusFx, () => new Promise(() => {})]])), answers };
    };

    it("a title saved over the refused one before the answer: nothing is said of the older text", async () => {
      const { answers, said } = await waiting();
      for (const [was, title] of [["Call the bank", "Call the bank now"], ["Call the bank now", "Call the bank today"]]) {
        await click(button(was));
        type(field("Title"), title);
        await click(button("Save"));
      }
      await act(async () => answers[0].no(forbidden));
      await act(async () => answers[1].yes({ ...bank, title: "Call the bank today" }));
      expect(said()).toBeNull();
      expect(button("Call the bank today")).toBeTruthy();
    });

    it("a title that may be in Google comes into the line after another one was added: the app says it again", async () => {
      const { answers, said, scope } = await waiting();
      type(newTask(), "Water the plants");
      await enter(newTask());
      type(newTask(), "Feed the cat");
      await act(async () => answers[0].no(busy));
      expect(newTask().value).toBe("Feed the cat");
      await enter(newTask());
      await act(async () => answers[1].yes(task("cat", { listId: "home", title: "Feed the cat" })));
      expect(newTask().value).toBe("Water the plants");
      expect(said()).toBe("Google is busy. The task may have been added: look in the list before you try again");
      // closed, it does not come back with every letter
      act(() => void allSettled(actionErrorClosed, { scope }));
      type(newTask(), "Water the plants today");
      expect(said()).toBeNull();
    });

    it("a subtask that may be in Google: its line opened again says it again", async () => {
      const { scope, said } = await failing(busy);
      vi.spyOn(document, "hasFocus").mockReturnValue(true);
      await click(button("Fix the tap"));
      await click(button("Add a subtask"));
      type(field("New subtask"), "Buy a washer");
      await enter(field("New subtask"));
      fireEvent.blur(field("New subtask"));
      await settle();
      act(() => void allSettled(actionErrorClosed, { scope }));
      expect(said()).toBeNull();
      await click(button("Fix the tap"));
      await click(button("Add a subtask"));
      expect(said()).toBe("Google is busy. The task may have been added: look in the list before you try again");
    });

    it("refused after the account signed out, before the accounts are read again: nothing of it stays in memory", async () => {
      const { answers, scope } = await waiting();
      type(newTask(), "Water the plants");
      await enter(newTask());
      await click(button("Fix the tap"));
      type(field("Title"), "Fix both taps");
      await click(button("Save"));
      await act(async () => {
        void allSettled(signOutFx, { scope, params: ME });
        await Promise.resolve();
      });
      expect(answers).toHaveLength(2);
      const errors = vi.spyOn(console, "error");
      await act(async () => answers.forEach(({ no }) => no(offline)));
      expect([scope.getState($taskDrafts), scope.getState($typedLines), errors.mock.calls]).toEqual([{}, {}, []]);
    });

    it("a task Google added without an answer is in the list at once", async () => {
      const { now } = await failing(busy);
      const added = task("plants", { listId: "home", title: "Water the plants" });
      now.tasks = [...now.tasks, added];
      type(newTask(), "Water the plants");
      await enter(newTask());
      await settle();
      expect(button("Water the plants")).toBeTruthy();
      expect(newTask().value).toBe("Water the plants");
    });
  });

  it("of a new subtask is added before another task opens from the widget", async () => {
    const { scope, sent } = await show();
    await click(button("Fix the tap"));
    await click(button("Add a subtask"));
    type(field("New subtask"), "Buy a washer");
    await act(async () => { await allSettled(taskOpened, { scope, params: bank.key }); });
    expect(sent.created).toEqual([["mine", "Buy a washer", "tap"]]);
    expect(field("Title").value).toBe("Call the bank");
    fireEvent.keyDown(field("Title"), { key: "Escape" });
    await click(button("Fix the tap"));
    await click(button("Add a subtask"));
    expect(field("New subtask").value).toBe("");
  });

  it("is not sent by Enter still held from the button before, nor twice", async () => {
    const { scope, sent } = await show();
    act(() => void allSettled(lineTyped, { scope, params: { id: tap.key, account: ME, text: "Buy a wash" } }));
    await click(button("Fix the tap"));
    await click(button("Add a subtask"));
    fireEvent.keyDown(field("New subtask"), { key: "Enter", repeat: true });
    const line = within(list("Home")).getByRole("textbox", { name: "New task" }) as HTMLInputElement;
    type(line, "Water the pla");
    fireEvent.keyDown(line, { key: "Enter", repeat: true });
    await settle();
    expect(sent.created).toEqual([]);
    expect([field("New subtask").value, line.value]).toEqual(["Buy a wash", "Water the pla"]);
  });

  it("a paste longer than Google keeps says that its end was cut off, in every field", async () => {
    const { scope } = await show();
    const paste = (element: HTMLElement, text: string) => {
      fireEvent.paste(element, { clipboardData: { getData: (type: string) => (type === "text/plain" ? text : "") } });
      return scope.getState($actionError);
    };
    const said = (max: number) => `Google keeps ${max} characters here: the end of the pasted text was cut off`;
    Object.assign(document, { execCommand: () => true });
    await click(button("Call the bank"));
    const title = field("Title");
    // 13 characters are there; a chosen part gives its room, and a line break counts as one character
    expect(paste(title, "a".repeat(1011))).toBeNull();
    title.setSelectionRange(0, 13);
    expect(paste(title, `${"a".repeat(1022)}\r\nb`)).toBeNull();
    for (const [from, text] of [[0, `${"a".repeat(1023)}\r\nb`], [5, "a".repeat(1020)]] as const) {
      title.setSelectionRange(from, 13);
      expect(paste(title, text)).toBe(said(1024));
      act(() => void allSettled(actionErrorClosed, { scope }));
    }
    for (const [name, max] of [["Notes", 8192], ["New subtask", 1024], ["New task", 1024]] as const) {
      act(() => void allSettled(actionErrorClosed, { scope }));
      if (name === "New subtask") await click(button("Add a subtask"));
      const at = name === "New task" ? within(list("Home")).getByRole("textbox", { name }) : field(name);
      expect(paste(at, "a".repeat(max + 1))).toBe(said(max));
    }
  });

  it("of an open task is saved before another one opens from the widget; the same task asked for again saves nothing yet", async () => {
    const { scope, sent } = await show();
    await click(button("Call the bank"));
    type(field("Title"), "Call the bank today");
    await act(async () => { await allSettled(taskOpened, { scope, params: bank.key }); });
    expect(sent.patches).toEqual([]);
    expect(field("Title").value).toBe("Call the bank today");
    await act(async () => { await allSettled(taskOpened, { scope, params: tap.key }); });
    expect(sent.patches).toEqual([{ title: "Call the bank today" }]);
    expect(field("Title").value).toBe("Fix the tap");
    // saved is saved: the task opens with what Google has by then
    act(() => void allSettled(taskSet, { scope, params: { ...bank, title: "Call another bank" } }));
    const other = document.body.appendChild(document.createElement("input"));
    other.focus();
    await act(async () => { await allSettled(taskOpened, { scope, params: bank.key }); });
    expect(field("Title").value).toBe("Call another bank");
    expect(document.activeElement).toBe(field("Title"));
    other.remove();
  });

  it("is no longer than Google keeps", async () => {
    await show();
    await click(button("Call the bank"));
    const limits = () => [field("Title").maxLength, field("Notes").maxLength];
    expect(limits()).toEqual([1024, 8192]);
    await click(button("Add a subtask"));
    expect(field("New subtask").maxLength).toBe(1024);
    expect((within(list("Home")).getByRole("textbox", { name: "New task" }) as HTMLInputElement).maxLength).toBe(1024);
  });

  it("cannot be typed into a task just added until Google has answered, in the panel and on its day", async () => {
    let answer!: (t: Task) => void;
    const { scope } = await show({ handlers: [[createTaskFx, () => new Promise<Task>((ok) => (answer = ok))]] });
    const line = within(list("Home")).getByRole("textbox", { name: "New task" });
    type(line, "Water the plants");
    fireEvent.keyDown(line, { key: "Enter" });
    await settle();
    expect(button("Water the plants")).toHaveProperty("disabled", true);
    const added = scope.getState($tasks).find((x) => x.title === "Water the plants") as Task;
    const chip = renderIn(scope, <TaskChip task={added} />);
    expect([...chip.container.querySelectorAll("button")].map((b) => b.disabled)).toEqual([true, true]);
    chip.unmount();
    await act(async () => answer(task("real", { title: "Water the plants", listId: "home" })));
    expect(button("Water the plants")).toHaveProperty("disabled", false);
  });
});

describe("the focus after the editor", () => {
  it("Enter held down saves once and does not open the task again; held on the task it opens it and saves nothing", async () => {
    const { sent } = await show();
    await click(button("Fix the tap"));
    const title = screen.getByRole("textbox", { name: "Title" });
    type(title, "Fix both taps");
    expect(fireEvent.keyDown(title, { key: "Enter", repeat: true })).toBe(false);
    await settle();
    expect(sent.patches).toEqual([]);
    fireEvent.keyDown(title, { key: "Enter" });
    await settle();
    expect(sent.patches).toEqual([{ title: "Fix both taps" }]);
    // the browser makes a click of a key a button did not refuse
    expect(fireEvent.keyDown(button("Fix both taps"), { key: "Enter", repeat: true })).toBe(false);
    expect(fireEvent.keyDown(button("Fix both taps"), { key: "Enter" })).toBe(true);
    expect(fireEvent.keyDown(button("Fix both taps"), { key: "ArrowDown", repeat: true })).toBe(true);
  });

  it("goes back to the task: after Save, Esc, and a move once Google has answered", async () => {
    let answer!: (t: Task) => void;
    await show({ handlers: [[moveTaskFx, () => new Promise<Task>((ok) => (answer = ok))]] });
    expect(document.activeElement).toBe(document.body);
    await click(button("Fix the tap"));
    await click(button("Save"));
    expect(document.activeElement).toBe(button("Fix the tap"));
    await click(button("Fix the tap"));
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Title" }), { key: "Escape" });
    await settle();
    expect(document.activeElement).toBe(button("Fix the tap"));
    await click(button("Fix the tap"));
    await click(button("Make a subtask of “Call the bank”"));
    await act(async () => answer({ ...tap, parent: "bank" }));
    expect(document.activeElement).toBe(button("Fix the tap"));
  });

  it("stays where it went", async () => {
    await show();
    await click(button("Fix the tap"));
    await click(button("Add a subtask"));
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "New subtask" }));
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

it("fills the square of a list only while its tasks are in the calendar", async () => {
  await show();
  const box = check("Show the tasks of “My Tasks” in the calendar");
  const filled = () => box.nextElementSibling!.classList.contains(s.on);
  expect(filled()).toBe(true);
  await click(box);
  expect(filled()).toBe(false);
});

describe("a collapsed list", () => {
  const arrow = (name: RegExp | string = /^My Tasks/) => screen.getByRole("button", { name });
  const fold = () => click(arrow());

  it("shows its name and the number of open tasks, subtasks too, and hides the rest", async () => {
    await show();
    expect(arrow("My Tasks").getAttribute("aria-expanded")).toBe("true");
    expect(within(list("My Tasks")).queryByText("4")).toBeNull();
    await fold();
    expect(arrow("My Tasks 4").getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(arrow("My Tasks 4"));
    const block = within(list("My Tasks"));
    expect(block.getByText("4")).toBeTruthy();
    expect(block.queryByRole("button", { name: "Fix the tap" })).toBeNull();
    expect(block.queryByRole("textbox", { name: "New task" })).toBeNull();
    expect(block.getByText("Completed (1)").closest("[hidden]")).toBeTruthy();
    // the other list stays as it was
    expect(within(list("Home")).getByRole("textbox", { name: "New task" })).toBeTruthy();
    await fold();
    expect(block.getByRole("button", { name: "Fix the tap" })).toBeTruthy();
    expect(block.queryByText("4")).toBeNull();
  });

  it("keeps its tasks in the calendar, and its box still switches them", async () => {
    const { scope } = await show();
    await fold();
    expect(scope.getState($taskListVisibility)).toEqual({});
    await click(check("Show the tasks of “My Tasks” in the calendar"));
    expect(scope.getState($taskListVisibility)).toEqual({ mine: false });
    expect(arrow().getAttribute("aria-expanded")).toBe("false");
  });

  it("keeps what is typed for a new task", async () => {
    await show();
    const field = () => within(list("My Tasks")).getByRole("textbox", { name: "New task" }) as HTMLInputElement;
    type(field(), "Water the plants");
    await fold();
    await fold();
    expect(field().value).toBe("Water the plants");
  });

  it("a click on the number leaves its tasks in the calendar", async () => {
    await show();
    await fold();
    await click(within(list("My Tasks")).getByText("4"));
    expect((check("Show the tasks of “My Tasks” in the calendar") as HTMLInputElement).checked).toBe(true);
  });

  it("saves an open task that had lost the focus before", async () => {
    const { sent } = await show();
    await click(button("Fix the tap"));
    type(screen.getByRole("textbox", { name: "Notes" }), "The one in the kitchen");
    // a click on an empty place leaves the editor open
    act(() => (document.activeElement as HTMLElement).blur());
    expect(sent.patches).toEqual([]);
    await fold();
    expect(sent.patches).toEqual([expect.objectContaining({ notes: "The one in the kitchen" })]);
    await fold();
    expect(screen.queryByRole("textbox", { name: "Notes" })).toBeNull();
  });

  // a sign-in resumed it while the focus was elsewhere: leaving it cannot add what is typed
  it("adds a typed subtask of a line that never had the focus", async () => {
    const { scope } = await show();
    await act(() => allSettled(lineTyped, { scope, params: { id: tap.key, account: ME, text: "Buy a washer" } }));
    arrow().focus();
    await act(() => allSettled(subtaskResumed, { scope, params: tap.key }));
    expect(document.activeElement).toBe(arrow());
    const focused = vi.spyOn(within(list("My Tasks")).getByRole("textbox", { name: "New subtask" }), "focus");
    await fold();
    // the line is about to be hidden: the panel must not scroll to it
    expect(focused).toHaveBeenCalledWith({ preventScroll: true });
    expect(scope.getState($typedLines)).toEqual({});
    expect(within(list("My Tasks")).queryByRole("textbox", { name: "New subtask", hidden: true })).toBeNull();
    await fold();
    expect(screen.getByRole("button", { name: "Buy a washer" })).toBeTruthy();
  });

  it("a held Enter does not press its arrow again", async () => {
    await show();
    // false: the browser is told not to click
    expect(fireEvent.keyDown(arrow(), { key: "Enter", repeat: true })).toBe(false);
    expect(fireEvent.keyDown(arrow(), { key: "Enter" })).toBe(true);
    expect(fireEvent.keyDown(arrow(), { key: "a", repeat: true })).toBe(true);
  });

  it("stays collapsed when a completed task is opened from its day", async () => {
    const { scope } = await show();
    await fold();
    renderIn(scope, <TaskChip task={rent} />);
    await click(button("Pay the rent"));
    expect(arrow().getAttribute("aria-expanded")).toBe("false");
  });

  it("is expanded when one of its tasks is opened from its day", async () => {
    const { scope } = await show();
    await fold();
    await click(arrow(/^Home/));
    renderIn(scope, <TaskChip task={tap} />);
    await click(button("Fix the tap"));
    // the other list stays collapsed
    expect(arrow(/^Home/).getAttribute("aria-expanded")).toBe("false");
    expect(arrow().getAttribute("aria-expanded")).toBe("true");
    expect(within(list("My Tasks")).getByRole("textbox", { name: "Title" })).toBeTruthy();
  });

  it.each([
    ["the open task is asked for again", openTaskRequested, undefined],
    ["a task comes back after a sign-in", taskResumed, tap.key],
    ["a subtask line comes back after a sign-in", subtaskResumed, tap.key],
  ])("is expanded when %s", async (_, event, params) => {
    const { scope } = await show();
    if (event === openTaskRequested) {
      // only a task with a wrong date stays open in a collapsed list
      await click(button("Fix the tap"));
      type(screen.getByRole("textbox", { name: "Date" }), "no such day");
    }
    await fold();
    await act(() => allSettled(event as EventCallable<string | undefined>, { scope, params: params as string | undefined }));
    expect(arrow().getAttribute("aria-expanded")).toBe("true");
  });
});

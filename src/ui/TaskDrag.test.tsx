// @vitest-environment jsdom
// A task as a chip in the calendar, and dragging it by its title
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { allSettled, type Scope } from "effector";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { $taskDrag, scheduleTaskFx } from "../model/task-drag";
import { $openTask, $tasks, fetchTasksFx, moveTaskFx, patchTaskFx, taskMoved } from "../model/tasks";
import type { Task } from "../shared/api/tasks";
import type { EventDraft } from "../shared/api/types";
import { setLang } from "../shared/i18n";
import { ME, appScope, renderIn } from "./app-scope.test-utils";
import { TaskChip, byDone } from "./TaskChip";
import { TaskDragLayer } from "./TaskDragLayer";

const tap: Task = { key: "mine\u0000tap", id: "tap", listId: "mine", account: ME, title: "Fix the tap", completed: false, position: "1" };

beforeEach(() => setLang("en"));
afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
  delete (document as { elementFromPoint?: unknown }).elementFromPoint;
  setLang("ru");
});

const show = async (task: Task = tap, line = false) => {
  const sent = { patches: [] as unknown[], drafts: [] as EventDraft[] };
  const scope: Scope = await appScope({
    values: [[$tasks, [task]]],
    handlers: [
      [fetchTasksFx, () => new Promise(() => {})],
      [patchTaskFx, async ({ task: t, changes }: { task: Task; changes: object }) => (sent.patches.push(changes), { ...t, ...changes })],
      [scheduleTaskFx, async ({ draft }: { draft: EventDraft }) => void sent.drafts.push(draft)],
    ],
  });
  const view = renderIn(
    scope,
    <>
      <TaskChip task={task} line={line} />
      <TaskDragLayer />
    </>,
  );
  return { scope, sent, view };
};

const settle = () => act(async () => {});
/** the click that ends a drag is swallowed until the next turn of the event loop */
const nextTurn = () => act(() => new Promise<void>((done) => setTimeout(done, 0)));
const title = () => screen.getByRole("button", { name: "Fix the tap" });
const layer = () => document.querySelector<HTMLElement>("[data-task-drag]");

/** what is under the pointer anywhere on the page */
const under = (html: string) => {
  const target = document.createElement("div");
  target.innerHTML = html;
  document.body.append(target);
  const element = target.querySelector("span") as HTMLElement;
  document.elementFromPoint = () => element;
  return target.firstElementChild as HTMLElement;
};
const press = (element = title(), over: PointerEventInit = {}) =>
  fireEvent.pointerDown(element, { button: 0, clientX: 100, clientY: 100, ...over });
const moveTo = (clientX: number, clientY: number) => act(() => void fireEvent.pointerMove(document.body, { clientX, clientY }));
const release = async () => {
  fireEvent.pointerUp(document.body);
  await settle();
};
/** the button going up and the click that comes with it, before anything else happens */
const releaseAndClick = async () => {
  fireEvent.pointerUp(document.body);
  fireEvent.click(title());
  await settle();
};

describe("task chip", () => {
  it("shows the title, opens the task by it and completes it by the tick", async () => {
    const { scope, sent, view } = await show();
    const chip = view.container.querySelector("[data-task-key]") as HTMLElement;
    expect(chip.getAttribute("data-done")).toBe("false");
    expect(chip.className).not.toContain("done");
    expect(chip.className).not.toContain("line");
    expect(screen.queryByText("task")).toBeNull();
    expect(title().title).toBe("Fix the tap");
    fireEvent.click(title());
    expect(scope.getState($openTask)).toBe(tap.key);
    fireEvent.click(screen.getByRole("checkbox", { name: "Mark “Fix the tap” as done" }));
    await settle();
    expect(sent.patches).toEqual([{ completed: true }]);
  });

  it("in Schedule it is a line that says it is a task; a completed one is struck out", async () => {
    const { view } = await show({ ...tap, completed: true }, true);
    const chip = view.container.querySelector("[data-task-key]") as HTMLElement;
    expect(chip.className).toContain("line");
    expect(chip.className).toContain("done");
    expect(screen.getByText("task")).toBeTruthy();
  });

  it("without a title says so", async () => {
    await show({ ...tap, title: "" });
    expect(screen.getByRole("button", { name: "(no title)" })).toBeTruthy();
  });

  it("a task being moved can be neither ticked, opened nor dragged until Google answers the move", async () => {
    let answer!: (t: Task) => void;
    const bank: Task = { ...tap, key: "mine\u0000bank", id: "bank", title: "Call the bank", position: "0" };
    const scope = await appScope({
      values: [[$tasks, [bank, tap]]],
      handlers: [
        [fetchTasksFx, () => new Promise(() => {})],
        [moveTaskFx, () => new Promise<Task>((ok) => (answer = ok))],
      ],
    });
    renderIn(scope, <TaskChip task={tap} />);
    await act(() => void allSettled(taskMoved, { scope, params: { key: tap.key, to: "in" } }));
    const tick = screen.getByRole("checkbox", { name: "Mark “Fix the tap” as done" });
    expect(tick).toHaveProperty("disabled", true);
    expect(title()).toHaveProperty("disabled", true);
    press();
    await moveTo(200, 200);
    expect(scope.getState($taskDrag)).toBeNull();
    await release();
    await act(async () => answer({ ...tap, parent: "bank" }));
    expect(tick).toHaveProperty("disabled", false);
    expect(title()).toHaveProperty("disabled", false);
  });

  it("open tasks go before completed ones", () => {
    const done = { ...tap, completed: true };
    expect([done, tap].sort(byDone)).toEqual([tap, done]);
  });
});

describe("dragging", () => {
  it("starts only after the pointer has moved more than 4 pixels", async () => {
    const { scope } = await show();
    under("<span></span>");
    press();
    await moveTo(104, 100);
    expect(scope.getState($taskDrag)).toBeNull();
    expect(layer()).toBeNull();
    await moveTo(105, 100);
    expect(scope.getState($taskDrag)).toMatchObject({ task: tap, x: 105, y: 100, drop: null });
    await release();
  });

  it("the dragged task follows the pointer, and the page text is not selected meanwhile", async () => {
    await show();
    under("<span></span>");
    press();
    await moveTo(200, 300);
    expect(layer()?.textContent).toBe("Fix the tap");
    expect(layer()?.style.translate).toBe("212px 310px");
    expect(document.body.className).toContain("draggingTask");
    await release();
    expect(layer()).toBeNull();
    expect(document.body.className).not.toContain("draggingTask");
  });

  it("onto a day gives the task that day", async () => {
    const { scope, sent } = await show();
    under('<div data-drop-day="2026-11-13"><span></span></div>');
    press();
    await moveTo(200, 300);
    expect(scope.getState($taskDrag)?.drop).toEqual({ kind: "day", day: "2026-11-13" });
    await release();
    expect(sent.patches).toEqual([{ due: "2026-11-13" }]);
    expect(sent.drafts).toEqual([]);
  });

  it("onto a time of a day column makes an event at that time", async () => {
    const { scope, sent } = await show();
    const column = under('<div data-drop-time="2026-11-13"><span></span></div>');
    column.getBoundingClientRect = () => ({ top: 100, height: 1440 }) as DOMRect;
    press();
    await moveTo(200, 700);
    expect(scope.getState($taskDrag)?.drop).toEqual({ kind: "time", day: "2026-11-13", minutes: 600 });
    await release();
    expect(sent.drafts).toHaveLength(1);
    expect(sent.drafts[0]).toMatchObject({ startDate: "2026-11-13", startTime: "10:00", endTime: "11:00" });
  });

  it("over nothing that takes tasks drops nowhere", async () => {
    const { scope, sent } = await show();
    document.elementFromPoint = () => null;
    press();
    await moveTo(200, 300);
    expect(scope.getState($taskDrag)?.drop).toBeNull();
    await release();
    expect(scope.getState($taskDrag)).toBeNull();
    expect(sent.patches).toEqual([]);
  });

  it("stops following the pointer once dropped", async () => {
    const { scope } = await show();
    under("<span></span>");
    press();
    await moveTo(200, 300);
    await release();
    await moveTo(300, 400);
    expect(scope.getState($taskDrag)).toBeNull();
  });

  it("the click that ends it opens nothing; the next one does", async () => {
    const { scope } = await show();
    under("<span></span>");
    press();
    await moveTo(200, 300);
    await releaseAndClick();
    expect(scope.getState($openTask)).toBeNull();
    fireEvent.click(title());
    expect(scope.getState($openTask)).toBe(tap.key);
  });

  it("without that click the next real one still works", async () => {
    const { scope } = await show();
    under("<span></span>");
    press();
    await moveTo(200, 300);
    await release();
    await nextTurn();
    fireEvent.click(title());
    expect(scope.getState($openTask)).toBe(tap.key);
  });

  it("a press without movement stays a click", async () => {
    const { scope } = await show();
    press();
    await release();
    fireEvent.click(title());
    expect(scope.getState($openTask)).toBe(tap.key);
  });

  it("Esc cancels it and goes no further; the button going up then drops nothing", async () => {
    const { scope, sent } = await show();
    under('<div data-drop-day="2026-11-13"><span></span></div>');
    const outside = vi.fn();
    window.addEventListener("keydown", outside);
    press();
    await moveTo(200, 300);
    fireEvent.keyDown(document.body, { key: "a" });
    expect(scope.getState($taskDrag)).not.toBeNull();
    await act(() => void fireEvent.keyDown(document.body, { key: "Escape" }));
    expect(scope.getState($taskDrag)).toBeNull();
    await moveTo(300, 400);
    expect(scope.getState($taskDrag)).toBeNull();
    await releaseAndClick();
    window.removeEventListener("keydown", outside);
    expect(outside.mock.calls.map(([e]) => (e as KeyboardEvent).key)).toEqual(["a"]);
    expect(sent.patches).toEqual([]);
    expect(scope.getState($openTask)).toBeNull();
  });

  it("Esc before the pointer has moved is not taken", async () => {
    await show();
    const outside = vi.fn();
    window.addEventListener("keydown", outside);
    press();
    fireEvent.keyDown(document.body, { key: "Escape" });
    window.removeEventListener("keydown", outside);
    expect(outside).toHaveBeenCalledTimes(1);
    await release();
  });

  const losses: [string, () => void][] = [
    ["a lost pointer", () => fireEvent.pointerCancel(document.body)],
    ["the focus going to another window", () => fireEvent.blur(window)],
  ];
  it.each(losses)("%s cancels it, the release drops and opens nothing", async (_, lose) => {
    const { scope, sent } = await show();
    under('<div data-drop-day="2026-11-13"><span></span></div>');
    press();
    await moveTo(200, 300);
    await act(() => void lose());
    expect(scope.getState($taskDrag)).toBeNull();
    await moveTo(300, 400);
    expect(scope.getState($taskDrag)).toBeNull();
    await releaseAndClick();
    expect(sent.patches).toEqual([]);
    expect(scope.getState($openTask)).toBeNull();
  });

  it.each(losses)("%s after Esc leaves the release harmless too", async (_, lose) => {
    const { scope } = await show();
    under("<span></span>");
    press();
    await moveTo(200, 300);
    await act(() => void fireEvent.keyDown(document.body, { key: "Escape" }));
    await act(() => void lose());
    await releaseAndClick();
    expect(scope.getState($openTask)).toBeNull();
  });

  it.each(losses)("%s before any movement ends the press: nothing is dragged and a click still opens the task", async (_, lose) => {
    const { scope } = await show();
    under("<span></span>");
    press();
    await act(() => void lose());
    await moveTo(200, 300);
    expect(scope.getState($taskDrag)).toBeNull();
    await releaseAndClick();
    expect(scope.getState($openTask)).toBe(tap.key);
  });

  it.each(losses)("%s after the drop does not take the next click", async (_, lose) => {
    const { scope } = await show();
    under("<span></span>");
    press();
    await moveTo(200, 300);
    await release();
    await nextTurn();
    await act(() => void lose());
    await releaseAndClick();
    expect(scope.getState($openTask)).toBe(tap.key);
  });

  it.each([
    ["with the right button", tap, { button: 2 }],
    ["of a completed task", { ...tap, completed: true }, {}],
    ["of a task Google has not saved yet", { ...tap, id: "tmp-1" }, {}],
  ])("does not start %s", async (_, task, over) => {
    const { scope } = await show(task);
    under("<span></span>");
    press(title(), over);
    await moveTo(200, 300);
    expect(scope.getState($taskDrag)).toBeNull();
    await release();
  });
});

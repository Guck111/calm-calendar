// @vitest-environment jsdom
// Tasks on their days in Week, Month and Schedule, and where a dragged task may land
import { act, cleanup, screen, within } from "@testing-library/react";
import { allSettled, type Scope } from "effector";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { taskDragCancelled, taskDragMoved, taskDragStarted } from "@/model/task-drag";
import { $openTask, openTaskRequested, $taskListVisibility, $tasks } from "@/model/tasks";
import { $now, $today, dateSelected, viewChanged } from "@/model/view";
import type { Task } from "@/shared/api/tasks";
import type { CalendarEvent } from "@/shared/api/types";
import { setLang } from "@/shared/i18n";
import { formatTime, type ViewMode } from "@/shared/lib/date";
import type { Drop } from "@/shared/lib/task-drop";
import { ME, appScope, event, renderIn } from "./app-scope.test-utils";
import { stubMonthCells } from "./month-cells.test-utils";
import { MonthView } from "./MonthView";
import { ScheduleView } from "./ScheduleView";
import { TimeGrid } from "./TimeGrid";
import "@/model/tasks-reading";
import "@/model/tasks-shared";

// Wednesday, November 11, 2026, 12:00; in English the week is Sunday 8 – Saturday 14
const NOW = new Date(2026, 10, 11, 12, 0);

let cells: ReturnType<typeof stubMonthCells>;

beforeEach(() => {
  setLang("en");
  cells = stubMonthCells();
});
afterEach(() => {
  cleanup();
  cells.unstub();
  setLang("ru");
});

const task = (id: string, day: number, over: Partial<Task> = {}): Task => ({
  key: `mine\u0000${id}`,
  id,
  listId: "mine",
  account: ME,
  title: id,
  completed: false,
  position: id,
  due: `2026-11-${String(day).padStart(2, "0")}`,
  ...over,
});

type Options = { tasks?: Task[]; events?: CalendarEvent[]; view?: ViewMode; hidden?: boolean };

const show = async (ui: ReactNode, { tasks = [], events = [], view = "week", hidden = false }: Options = {}) => {
  const scope: Scope = await appScope({
    events,
    values: [
      [$now, NOW],
      [$today, new Date(2026, 10, 11)],
      [$tasks, tasks],
      [$taskListVisibility, hidden ? { mine: false } : {}],
    ],
  });
  await allSettled(viewChanged, { scope, params: view });
  await allSettled(dateSelected, { scope, params: new Date(2026, 10, 11) });
  const rendered = renderIn(scope, ui);
  return { scope, container: rendered.container };
};

const drag = (scope: Scope, drop: Drop | null) =>
  act(async () => {
    await allSettled(taskDragStarted, { scope, params: task("dragged", 1) });
    await allSettled(taskDragMoved, { scope, params: { x: 0, y: 0, drop } });
  });

const chips = (within_: Element) => [...within_.querySelectorAll("[data-task-key] button:not([role])")].map((b) => b.textContent);
const dayCells = (container: Element) => [...container.querySelectorAll<HTMLElement>("[data-drop-day]")];

describe("week grid", () => {
  it("a task stands in the all-day cell of its day, open ones first", async () => {
    const { container } = await show(<TimeGrid />, { tasks: [task("paid", 12, { completed: true }), task("tap", 12)] });
    const cells = dayCells(container);
    expect(cells.map((c) => c.getAttribute("data-drop-day"))).toEqual([8, 9, 10, 11, 12, 13, 14].map((d) => `2026-11-${String(d).padStart(2, "0")}`));
    expect(chips(cells[4])).toEqual(["tap", "paid"]);
    expect(chips(cells[3])).toEqual([]);
  });

  it("the tasks of a hidden list leave no row", async () => {
    const { container } = await show(<TimeGrid />, { tasks: [task("tap", 12)], hidden: true });
    expect(dayCells(container)).toEqual([]);
  });

  it("while a task is dragged an empty week has a row to drop it on", async () => {
    const { scope, container } = await show(<TimeGrid />);
    expect(dayCells(container)).toEqual([]);
    await drag(scope, null);
    expect(dayCells(container)).toHaveLength(7);
    await act(() => allSettled(taskDragCancelled, { scope }));
    expect(dayCells(container)).toEqual([]);
  });

  it("marks the day under the dragged task", async () => {
    const { scope, container } = await show(<TimeGrid />);
    await drag(scope, { kind: "day", day: "2026-11-13" });
    const marked = dayCells(container).filter((c) => c.getAttribute("data-drop-over") === "true");
    expect(marked.map((c) => c.getAttribute("data-drop-day"))).toEqual(["2026-11-13"]);
    expect(marked[0].className).toContain("dropOver");
    expect(container.querySelector("[data-task-ghost]")).toBeNull();
  });

  it("over a time shows where the event would be", async () => {
    const { scope, container } = await show(<TimeGrid />);
    await drag(scope, { kind: "time", day: "2026-11-13", minutes: 600 });
    const ghosts = container.querySelectorAll<HTMLElement>("[data-task-ghost]");
    expect(ghosts).toHaveLength(1);
    expect(ghosts[0].parentElement?.getAttribute("data-drop-time")).toBe("2026-11-13");
    expect(ghosts[0].textContent).toBe(`${formatTime(new Date(2026, 10, 13, 10))}–${formatTime(new Date(2026, 10, 13, 11))}`);
    expect(parseFloat(ghosts[0].style.top)).toBeCloseTo((600 / 1440) * 100, 3);
    expect(parseFloat(ghosts[0].style.height)).toBeCloseTo((60 / 1440) * 100, 3);
    expect(dayCells(container).some((c) => c.getAttribute("data-drop-over") === "true")).toBe(false);
  });
});

describe("month", () => {
  const cell = (container: Element, day: number) => container.querySelector(`[data-drop-day="2026-11-${day}"]`) as HTMLElement;

  it("tasks follow the events of the day and share its lines with them", async () => {
    const at = (h: number) => new Date(2026, 10, 20, h);
    const { container } = await show(<MonthView />, {
      view: "month",
      events: [
        event({ key: "a", id: "a", title: "Breakfast", start: at(8), end: at(9) }),
        event({ key: "b", id: "b", title: "Gym", start: at(10), end: at(11) }),
      ],
      tasks: [task("paid", 20, { completed: true }), task("tap", 20), task("gift", 20)],
    });
    expect(chips(cell(container, 20))).toEqual(["tap"]);
    expect(within(cell(container, 20)).getByRole("button", { name: /more/ }).textContent).toContain("2");
    expect(within(cell(container, 20)).getByText("Gym")).toBeTruthy();
  });

  it("tasks count among the lines of a day: a bar that still shows goes on the next day without its title", async () => {
    const allDay = (id: string, from: number, to: number) =>
      event({ key: id, id, title: id, allDay: true, start: new Date(2026, 10, from), end: new Date(2026, 10, to + 1) });
    // the 20th: A and B from the 19th, Trip on the third line, a meeting and two tasks: three lines and "3 more"
    const { container } = await show(<MonthView />, {
      view: "month",
      events: [
        allDay("A", 19, 20),
        allDay("B", 19, 20),
        allDay("Trip", 20, 21),
        event({ key: "m", id: "m", title: "Meeting", start: new Date(2026, 10, 20, 10), end: new Date(2026, 10, 20, 11) }),
      ],
      tasks: [task("tap", 20), task("gift", 20)],
    });
    expect(within(cell(container, 20)).getByRole("button", { name: "Trip" }).textContent).toBe("Trip");
    expect(within(cell(container, 21)).getByRole("button", { name: "Trip" }).textContent).toBe("");
  });

  it("a day with room shows all its tasks, open ones first", async () => {
    const { container } = await show(<MonthView />, { view: "month", tasks: [task("paid", 20, { completed: true }), task("tap", 20)] });
    expect(chips(cell(container, 20))).toEqual(["tap", "paid"]);
    expect(within(cell(container, 20)).queryByRole("button", { name: /more/ })).toBeNull();
  });

  it("marks the day under the dragged task, whatever it is over", async () => {
    const { scope, container } = await show(<MonthView />, { view: "month" });
    await drag(scope, { kind: "day", day: "2026-11-18" });
    expect(cell(container, 18).getAttribute("data-drop-over")).toBe("true");
    expect(cell(container, 18).className).toContain("dropOver");
    expect(cell(container, 19).getAttribute("data-drop-over")).toBe("false");
  });
});

describe("schedule", () => {
  it("a day with only tasks is listed, with its tasks above the events", async () => {
    const { container } = await show(<ScheduleView />, {
      view: "agenda",
      events: [event({ title: "Dentist" })],
      tasks: [task("paid", 11, { completed: true }), task("rent", 11), task("tap", 13)],
    });
    expect(screen.queryByText("No events on these days")).toBeNull();
    const days = [...container.querySelectorAll("section")];
    expect(days).toHaveLength(2);
    expect(chips(days[0])).toEqual(["rent", "paid"]);
    expect(days[0].querySelector("li")?.querySelector("[data-task-key]")).not.toBeNull();
    expect(within(days[0]).getByRole("button", { name: /Dentist/ })).toBeTruthy();
    expect(chips(days[1])).toEqual(["tap"]);
    expect(within(days[1]).getByText("task")).toBeTruthy();
  });
});

describe("a task opened while another one has a wrong date", () => {
  it.each([
    [true, null],
    [false, "milk"],
  ])("wrong: %s", async (wrong, opened) => {
    const editor = document.createElement("form");
    editor.dataset.taskEditor = "";
    const date = editor.appendChild(document.createElement("input"));
    date.setCustomValidity(wrong ? "wrong" : "");
    document.body.append(editor);
    const milk = task("milk", 11);
    const { scope } = await show(<TimeGrid />, { tasks: [milk] });
    const asked = vi.fn();
    const off = openTaskRequested.watch(asked);
    await act(async () => screen.getByRole("button", { name: milk.title }).click());
    expect(scope.getState($openTask)).toBe(opened && milk.key);
    expect(asked).toHaveBeenCalledTimes(wrong ? 1 : 0);
    off();
    editor.remove();
  });
});

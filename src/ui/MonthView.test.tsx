// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { allSettled, type Scope } from "effector";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { $weekNumbers } from "@/model/display";
import { $draft, $opened } from "@/model/editor";
import { $cursor, $now, $today, $view, dateSelected } from "@/model/view";
import type { CalendarEvent } from "@/shared/api/types";
import { setLang } from "@/shared/i18n";
import { formatTime } from "@/shared/lib/date";
import { appScope, event, invited, heardDeclined, renderIn, struckOut } from "./app-scope.test-utils";
import { FOUR_LINES, stubMonthCells } from "./month-cells.test-utils";
import { MonthView } from "./MonthView";
import "@/model/tasks-reading";
import "@/model/tasks-shared";

let cells: ReturnType<typeof stubMonthCells>;

beforeEach(() => {
  setLang("en");
  cells = stubMonthCells();
});
afterEach(() => {
  cleanup();
  cells.unstub();
  delete document.documentElement.dataset.style;
  setLang("ru");
});

// November 2026; now is Wednesday the 11th, 12:00. In English the week starts on Sunday
const NOW = new Date(2026, 10, 11, 12, 0);

const show = async (events: CalendarEvent[] = [], weekNumbers = false) => {
  const scope: Scope = await appScope({
    events,
    values: [
      [$now, NOW],
      [$today, new Date(2026, 10, 11)],
      [$weekNumbers, weekNumbers],
    ],
  });
  await allSettled(dateSelected, { scope, params: new Date(2026, 10, 11) });
  const view = renderIn(scope, <MonthView />);
  return { scope, view };
};

const cell = (n: number, month = "") =>
  [...document.querySelectorAll<HTMLElement>("[data-drop-day] > button[class*=dayNumber]")].filter((b) => b.textContent === `${n} ${month}`.trim()).map((b) => b.parentElement as HTMLElement);
const dayCell = (n: number) => cell(n).find((c) => !c.className.includes("outside")) as HTMLElement;
const timed = (day: number, i: number, over: Partial<CalendarEvent> = {}) =>
  event({ key: `t${day}-${i}`, id: `t${day}-${i}`, title: `Meeting ${i}`, start: new Date(2026, 10, day, 9 + i), end: new Date(2026, 10, day, 10 + i), ...over });

describe("month view", () => {
  it("six weeks, the weekday names, days of other months set apart", async () => {
    const { view } = await show();
    const grid = view.container.querySelector("[class*=grid]") as HTMLElement;
    expect(grid.children).toHaveLength(42);
    expect(view.container.querySelector("[class*=weekdays]")?.children).toHaveLength(7);
    // November 2026 starts on Sunday, the grid ends on Saturday, December 12
    expect(grid.children[0].textContent).toBe("1 Nov");
    expect(grid.children[0].className).not.toContain("outside");
    expect(grid.children[41].textContent).toBe("12");
    expect(grid.children[41].className).toContain("outside");
  });

  it("the first day of a month names the month; today is marked", async () => {
    await show();
    expect(cell(1, "Nov")).toHaveLength(1);
    expect(cell(1, "Dec")).toHaveLength(1);
    const today = within(dayCell(11)).getByRole("button", { name: /^\w+, November 11, 2026$/ });
    expect(today.className).toContain("today");
    expect(within(dayCell(12)).getByRole("button", { name: /^\w+, November 12, 2026$/ }).className).not.toContain("today");
    expect(today.title).toBe("Open day");
  });

  it("a day number opens the day", async () => {
    const { scope } = await show();
    fireEvent.click(within(dayCell(18)).getByRole("button", { name: /^\w+, November 18, 2026$/ }));
    expect(scope.getState($view)).toBe("day");
    expect(scope.getState($cursor)).toEqual(new Date(2026, 10, 18));
  });

  it("a click on an empty spot of a day creates an event at 9:00 that day", async () => {
    const { scope } = await show();
    fireEvent.click(dayCell(20));
    expect(scope.getState($draft)).toMatchObject({ startDate: "2026-11-20", startTime: "09:00" });
  });

  it("a click on a day number or an event doesn't create one", async () => {
    const { scope } = await show([timed(20, 0)]);
    fireEvent.click(within(dayCell(20)).getByRole("button", { name: /Meeting 0/ }));
    expect(scope.getState($opened)?.key).toBe("t20-0");
    expect(scope.getState($draft)?.id).toBe("t20-0");
    fireEvent.click(within(dayCell(20)).getByRole("button", { name: /^\w+, November 20, 2026$/ }));
    expect(scope.getState($draft)?.id).toBe("t20-0");
  });

  it("a timed event shows its time and a dot, an all-day one is a plain block", async () => {
    const allDay = event({ key: "a", id: "a", title: "Holiday", allDay: true, start: new Date(2026, 10, 18), end: new Date(2026, 10, 19) });
    await show([timed(18, 0), allDay]);
    const meeting = screen.getByRole("button", { name: `${formatTime(new Date(2026, 10, 18, 9))}Meeting 0` });
    expect(meeting.textContent).toBe(`${formatTime(new Date(2026, 10, 18, 9))}Meeting 0`);
    expect(meeting.title).toBe("Meeting 0");
    expect(meeting.querySelector("[class*=dot]")).not.toBeNull();
    expect(meeting.className).not.toContain("block");
    const holiday = screen.getByRole("button", { name: "Holiday" });
    expect(holiday.textContent).toBe("Holiday");
    expect(holiday.className).toContain("block");
    expect(holiday.getAttribute("data-event-key")).toBe("a");
  });

  it("an event over several days is one bar: the title at its start and at each week row's start, joined in between", async () => {
    // Saturday the 14th to Tuesday the 17th
    const trip = event({ key: "trip", id: "trip", title: "Trip", allDay: true, start: new Date(2026, 10, 14), end: new Date(2026, 10, 18) });
    await show([trip]);
    const piece = (day: number) => {
      const bar = within(dayCell(day)).getByRole("button", { name: "Trip" });
      const joins = ["joinsBefore", "joinsAfter"].filter((c) => bar.className.includes(c));
      return [bar.textContent, ...joins].join(" ");
    };
    // Saturday the 14th ends an English week row, Sunday the 15th starts the next one
    expect([14, 15, 16, 17].map(piece)).toEqual(["Trip", "Trip joinsAfter", " joinsBefore joinsAfter", " joinsBefore"]);
    cleanup();
    // a Russian week row ends on Sunday the 15th
    setLang("ru");
    await show([trip]);
    expect([14, 15, 16, 17].map(piece)).toEqual(["Trip joinsAfter", " joinsBefore", "Trip joinsAfter", " joinsBefore"]);
  });

  it("in Arabic a week row starts on Saturday: a bar from Friday starts again there; Friday and Saturday are the weekend", async () => {
    setLang("ar");
    // Friday the 13th to Sunday the 15th
    const trip = event({ key: "trip", id: "trip", title: "Trip", allDay: true, start: new Date(2026, 10, 13), end: new Date(2026, 10, 16) });
    const { view } = await show([trip]);
    const piece = (day: number) => {
      const bar = within(view.container.querySelector(`[data-drop-day="2026-11-${day}"]`) as HTMLElement).getByRole("button", { name: "Trip" });
      return [bar.textContent, ...["joinsBefore", "joinsAfter"].filter((c) => bar.className.includes(c))].join(" ");
    };
    expect([13, 14, 15].map(piece)).toEqual(["Trip", "Trip joinsAfter", " joinsBefore"]);
    const names = [...(view.container.querySelector("[class*=weekdays]")?.children ?? [])];
    expect(names.map((n) => n.className.includes("weekend"))).toEqual([true, false, false, false, false, false, true]);
    expect(names[6].textContent).toBe(new Intl.DateTimeFormat("ar", { weekday: "short" }).format(new Date(2026, 10, 13)));
  });

  it("a bar stays on its line over its days: a day without it above keeps the line empty", async () => {
    // Tuesday the 17th to Thursday the 19th; a one-day event on the 18th; another from the 19th to the 20th
    const allDay = (id: string, from: number, to: number) =>
      event({ key: id, id, title: id, allDay: true, start: new Date(2026, 10, from), end: new Date(2026, 10, to + 1) });
    await show([allDay("Long", 17, 19), allDay("One", 18, 18), allDay("Next", 19, 20)]);
    const lines = (day: number) =>
      [...dayCell(day).children].slice(1).map((l) => (l.className.includes("gap") ? "_" : l.getAttribute("aria-label") ?? l.textContent));
    expect(lines(18)).toEqual(["Long", "One"]);
    expect(lines(19)).toEqual(["Long", "Next"]);
    expect(lines(20)).toEqual(["_", "Next"]);
  });

  it("a bar hidden under 'N more' starts again, title and round corners, on the next day it shows", async () => {
    const allDay = (id: string, from: number, to: number) =>
      event({ key: id, id, title: id, allDay: true, start: new Date(2026, 10, from), end: new Date(2026, 10, to + 1) });
    const warnings = vi.spyOn(console, "error").mockImplementation(() => {});
    // Monday the 16th: A, B and C from Sunday, D on the fourth line and a meeting: three lines show
    await show([allDay("A", 15, 16), allDay("B", 15, 16), allDay("C", 15, 16), allDay("D", 16, 17), timed(16, 1)]);
    expect(within(dayCell(16)).getByRole("button", { name: "2 more" })).toBeTruthy();
    const d = within(dayCell(17)).getByRole("button", { name: "D" });
    expect(d.textContent).toBe("D");
    expect(d.className).not.toContain("joinsBefore");
    // the empty lines above D are told apart, React has nothing to warn about
    expect(warnings).not.toHaveBeenCalled();
    warnings.mockRestore();
  });

  it("a day that overflows shows its events, not the empty lines under the bars of other days", async () => {
    const allDay = (id: string, from: number, to: number) =>
      event({ key: id, id, title: id, allDay: true, start: new Date(2026, 10, from), end: new Date(2026, 10, to + 1) });
    // on the 18th: A on the first line, three empty ones under B, C and D of the 17th, E on the fifth
    await show([allDay("A", 16, 18), allDay("B", 16, 17), allDay("C", 16, 17), allDay("D", 16, 17), allDay("E", 17, 18)]);
    const shown = (day: number) => [...dayCell(day).children].slice(1).map((line) => line.getAttribute("aria-label") ?? line.textContent);
    expect(shown(18)).toEqual(["A", "E"]);
    expect(within(dayCell(17)).getByRole("button", { name: "2 more" })).toBeTruthy();
  });

  it("the opened event is marked in the month", async () => {
    const { scope } = await show([timed(20, 0), timed(20, 1)]);
    fireEvent.click(screen.getByRole("button", { name: /Meeting 0/ }));
    expect(scope.getState($opened)?.key).toBe("t20-0");
    expect(screen.getByRole("button", { name: /Meeting 0/ }).className).toContain("selected");
    expect(screen.getByRole("button", { name: /Meeting 1/ }).className).not.toContain("selected");
  });

  it("the weekend names in the weekday row are set apart", async () => {
    const { view } = await show();
    const names = [...(view.container.querySelector("[class*=weekdays]")?.children ?? [])];
    // in English the row starts on Sunday
    expect(names.map((n) => n.className.includes("weekend"))).toEqual([true, false, false, false, false, false, true]);
  });

  it("events that ended are dimmed", async () => {
    // Meeting 2 ends right now, at 12:00
    await show([timed(11, 0), timed(11, 2), timed(11, 5)]);
    expect(screen.getByRole("button", { name: /Meeting 0/ }).className).toContain("past");
    expect(screen.getByRole("button", { name: /Meeting 2/ }).className).toContain("past");
    expect(screen.getByRole("button", { name: /Meeting 5/ }).className).not.toContain("past");
  });

  it("a meeting I declined is struck out, all-day ones too; other answers are not", async () => {
    const { view } = await show([
      timed(18, 0, { title: "Retro", ...invited("declined") }),
      timed(18, 1, { title: "Maybe", ...invited("tentative") }),
      timed(18, 2, { title: "Unanswered", ...invited() }),
      event({ key: "off", id: "off", title: "Offsite", allDay: true, start: new Date(2026, 10, 19), end: new Date(2026, 10, 20), ...invited("declined") }),
    ]);
    expect(struckOut(view.container)).toEqual(["Retro", "Offsite"]);
    expect(heardDeclined(view.container)).toEqual(["t18-0", "off"]);
  });

  it("a declined event over several days is heard as declined on every day of its bar", async () => {
    const { view } = await show([
      event({ key: "trip", id: "trip", title: "Trip", allDay: true, start: new Date(2026, 10, 17), end: new Date(2026, 10, 19), ...invited("declined") }),
    ]);
    expect(within(view.container).getAllByRole("button", { name: "Declined Trip" })).toHaveLength(2);
  });

  it("up to four events fit; with more, three and 'N more' that opens the day", async () => {
    const { scope } = await show([...[0, 1, 2, 3].map((i) => timed(18, i)), ...[0, 1, 2, 3, 4].map((i) => timed(19, i))]);
    expect(within(dayCell(18)).getAllByRole("button", { name: /Meeting/ })).toHaveLength(4);
    expect(within(dayCell(18)).queryByRole("button", { name: /more/ })).toBeNull();
    expect(within(dayCell(19)).getAllByRole("button", { name: /Meeting/ })).toHaveLength(3);
    fireEvent.click(within(dayCell(19)).getByRole("button", { name: "2 more" }));
    expect(scope.getState($view)).toBe("day");
    expect(scope.getState($cursor)).toEqual(new Date(2026, 10, 19));
  });

  it("the lines of a day follow the height of its cell and the sizes of the style", async () => {
    const { view } = await show([0, 1, 2, 3].map((i) => timed(18, i)));
    const shown = () => dayCell(18).querySelectorAll("[data-event-key]").length;
    const more = () => within(dayCell(18)).queryByRole("button", { name: /more/ })?.textContent;
    expect([shown(), more()]).toEqual([4, undefined]);
    cells.resize(FOUR_LINES - 1);
    expect([shown(), more()]).toEqual([3, "1 more"]);
    cells.resize(FOUR_LINES - 5);
    expect([shown(), more()]).toEqual([2, "2 more"]);
    cells.resize(40);
    expect([shown(), more()]).toEqual([0, "4 more"]);
    cells.resize(FOUR_LINES);
    expect([shown(), more()]).toEqual([4, undefined]);
    await act(async () => {
      document.documentElement.dataset.style = "tall";
    });
    expect([shown(), more()]).toEqual([1, "3 more"]);
    expect(cells.watched()).toBe(1);
    const restyled = vi.spyOn(MutationObserver.prototype, "disconnect");
    view.unmount();
    expect(cells.watched()).toBe(0);
    expect(restyled).toHaveBeenCalled();
    restyled.mockRestore();
  });

  it("week numbers on the first day of each row, when turned on", async () => {
    const { view } = await show([], true);
    const numbers = [...view.container.querySelectorAll("[class*=weekNo]")];
    expect(numbers.map((n) => n.textContent)).toEqual(["45", "46", "47", "48", "49", "50"]);
    expect((numbers[0] as HTMLElement).title).toBe("Week 45");
    cleanup();
    const off = await show();
    expect(off.view.container.querySelector("[class*=weekNo]")).toBeNull();
  });
});

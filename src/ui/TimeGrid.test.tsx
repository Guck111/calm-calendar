// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { allSettled, createWatch, type Scope } from "effector";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { $draft, $opened, eventMoved } from "@/model/editor";
import { $cursor, $now, $today, $view, dateSelected, viewChanged } from "@/model/view";
import { soundPlayed } from "@/model/ui-sound";
import { $secondZoneSetting } from "@/model/zones";
import type { CalendarEvent } from "@/shared/api/types";
import { setFormat, setLang } from "@/shared/i18n";
import { formatHour, formatTime } from "@/shared/lib/date";
import { zoneHours } from "@/shared/lib/tz";
import { ME, SHARED, WORK, WORK_CAL, appScope, event, invited, heardDeclined, renderIn, struckOut } from "./app-scope.test-utils";
import { TimeGrid } from "./TimeGrid";
import "@/model/tasks-reading";
import "@/model/tasks-shared";

// Wednesday, November 11, 2026, 12:00; in English the week is Sunday 8 – Saturday 14
const NOW = new Date(2026, 10, 11, 12, 0);
/** the day body is 1440 px high and 7 × 100 px wide after the hours column: a pixel is a minute */
const BODY = { top: 0, left: 0, width: 56 + 700, height: 1440 };

beforeEach(() => {
  setLang("en");
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ ...BODY, x: 0, y: 0, right: BODY.width, bottom: BODY.height, toJSON: () => ({}) } as DOMRect);
});
afterEach(async () => {
  cleanup();
  vi.useRealTimers();
  // a drag waits a moment for the click that ends it
  await new Promise((done) => setTimeout(done));
  vi.restoreAllMocks();
  setLang("ru");
});

const wholeHours = new Date().getTimezoneOffset() % 60 === 0;
const onTheHour = wholeHours ? "Asia/Tokyo" : "Asia/Kolkata";
const offTheHour = wholeHours ? "Asia/Kolkata" : "UTC";

const show = async ({
  events = [],
  view = "week",
  secondZone,
  accounts,
}: { events?: CalendarEvent[]; view?: "week" | "day"; secondZone?: string; accounts?: string[] } = {}) => {
  const scope: Scope = await appScope({
    accounts,
    events,
    values: [
      [$now, NOW],
      [$today, new Date(2026, 10, 11)],
      [$secondZoneSetting, { enabled: Boolean(secondZone), zone: secondZone ?? "UTC" }],
    ],
  });
  await allSettled(viewChanged, { scope, params: view });
  await allSettled(dateSelected, { scope, params: new Date(2026, 10, 11) });
  const moves = vi.fn();
  createWatch({ unit: eventMoved, scope, fn: moves });
  const sounds = vi.fn();
  createWatch({ unit: soundPlayed, scope, fn: sounds });
  const rendered = renderIn(scope, <TimeGrid />);
  return { scope, moves, sounds: () => sounds.mock.calls.map(([sound]) => sound), container: rendered.container };
};

const block = (title: string) => screen.getByRole("button", { name: new RegExp(title) });
const byKey = (key: string) => document.querySelector<HTMLElement>(`button[data-event-key="${key}"]`) as HTMLElement;
/** a position in the day as the style has it (six significant digits, as jsdom keeps it) */
const pct = (minutes: number) => `${+((minutes * 100) / 1440).toPrecision(6)}%`;
const columns = (container: HTMLElement) => [...container.querySelectorAll<HTMLElement>("[class*=column]")];
const pointer = (type: "pointermove" | "pointerup", x: number, y: number) =>
  act(() => void window.dispatchEvent(Object.assign(new Event(type), { clientX: x, clientY: y })));

describe("week grid", () => {
  it("seven day heads from Sunday, today marked; a head opens its day", async () => {
    const { scope } = await show();
    const heads = screen.getAllByRole("button").filter((b) => b.className.includes("dayHead"));
    expect(heads.map((h) => h.textContent)).toEqual(["Sun8", "Mon9", "Tue10", "Wed · Today11", "Thu12", "Fri13", "Sat14"]);
    expect(heads.filter((h) => h.className.includes("today")).map((h) => h.textContent)).toEqual(["Wed · Today11"]);
    fireEvent.click(heads[5]);
    expect(scope.getState($view)).toBe("day");
    expect(scope.getState($cursor)).toEqual(new Date(2026, 10, 13));
  });

  it("the day view has one column and its head opens nothing", async () => {
    const { container } = await show({ view: "day" });
    expect(columns(container)).toHaveLength(1);
    expect(container.firstElementChild?.className).toContain("single");
    const head = screen.getAllByRole("button").find((b) => b.className.includes("dayHead")) as HTMLButtonElement;
    expect(head.disabled).toBe(true);
  });

  it("the hours column labels every hour but midnight", async () => {
    const { container } = await show();
    const hours = [...(container.querySelector("[class*=hours]") as HTMLElement).children]
      .filter((h) => !h.className.includes("nowBadge"))
      .map((h) => h.textContent);
    expect(hours).toHaveLength(24);
    expect(hours[0]).toBe("");
    expect(hours[1]).not.toBe("");
  });

  it("an hour label knows how far the now line is from it, only in a week with today", async () => {
    const { container, scope } = await show();
    const fromNow = () =>
      [...container.querySelectorAll<HTMLElement>("[class*=_hour_]")].map((h) => h.style.getPropertyValue("--from-now"));
    expect(fromNow()).toEqual(Array.from({ length: 24 }, (_, h) => String(12 * 60 - h * 60)));
    await act(() => allSettled(dateSelected, { scope, params: new Date(2026, 10, 18) }));
    expect(fromNow()).toEqual(Array(24).fill(""));
  });

  it("the now line is in today's column at the current minute", async () => {
    const { container } = await show();
    const now = container.querySelectorAll<HTMLElement>("[class*=nowSegment]");
    expect(now).toHaveLength(1);
    expect(now[0].parentElement?.className).toContain("todayColumn");
    expect(now[0].style.top).toBe(pct(12 * 60));
  });

  it("the second time zone adds a labelled hours column and both zone names", async () => {
    const { container } = await show({ secondZone: "Asia/Tokyo" });
    expect(container.querySelectorAll("[class*=zoneHead]")).toHaveLength(2);
    expect(container.querySelector("[class*=secondHours]")?.getAttribute("aria-label")).toMatch(/Tokyo/);
    expect(container.querySelectorAll("[class*=secondHours] [class*=hour]")).toHaveLength(24);
    cleanup();
    const plain = await show();
    expect(plain.container.querySelector("[class*=zoneHead]")).toBeNull();
  });

  it("an event shows its title and time, sits at its time and is dimmed once over", async () => {
    const { container } = await show({
      events: [event({ title: "Dentist" }), event({ key: "k0", id: "k0", title: "Breakfast", start: new Date(2026, 10, 11, 8), end: new Date(2026, 10, 11, 9) })],
    });
    const dentist = block("Dentist");
    expect(dentist.title).toBe(`${formatTime(event().start)}–${formatTime(event().end)} Dentist`);
    expect(dentist.style.top).toBe(pct(16 * 60));
    expect(dentist.style.bottom).toBe(pct(24 * 60 - 16 * 60 - 45));
    expect(dentist.className).not.toContain("past");
    expect(block("Breakfast").className).toContain("past");
    // 45 minutes is not short, less is
    expect(dentist.className).not.toContain("short");
    expect(columns(container)[3].contains(dentist)).toBe(true);
  });

  it("a short event, a recurring one, and two at once side by side", async () => {
    await show({
      events: [
        event({ key: "a", id: "a", title: "Quick", start: new Date(2026, 10, 12, 9), end: new Date(2026, 10, 12, 9, 30), recurring: true }),
        event({ key: "b", id: "b", title: "Other", start: new Date(2026, 10, 12, 9), end: new Date(2026, 10, 12, 10) }),
      ],
    });
    expect(block("Quick").className).toContain("short");
    expect(block("Quick").querySelector("svg")).not.toBeNull();
    const sides = (el: HTMLElement) => [el.style.insetInlineStart, el.style.insetInlineEnd];
    expect([sides(block("Quick")), sides(block("Other"))].sort()).toEqual([
      ["0%", "50%"],
      ["50%", "0%"],
    ]);
  });

  it("an event marked to remind in Do not disturb carries a named bell", async () => {
    await show({ events: [event({ remindInQuiet: true })] });
    expect(within(byKey("k1")).getByRole("img", { name: "Remind even in Do not disturb" })).toBeTruthy();
  });

  it("a marked timed event a day long or longer shows its bell in the all-day row; an all-day event shows none", async () => {
    await show({
      events: [
        event({ key: "long", id: "long", remindInQuiet: true, start: new Date(2026, 10, 11, 10), end: new Date(2026, 10, 12, 12) }),
        event({ key: "day", id: "day", remindInQuiet: true, allDay: true, start: new Date(2026, 10, 12), end: new Date(2026, 10, 13) }),
      ],
    });
    expect(within(byKey("long")).getByRole("img", { name: "Remind even in Do not disturb" })).toBeTruthy();
    expect(within(byKey("day")).queryByRole("img")).toBeNull();
  });

  it("an overlap with another account is marked and named", async () => {
    await show({
      accounts: [ME, WORK],
      events: [event(), event({ key: "w", id: "w", calendarId: WORK_CAL, account: WORK, title: "Call" })],
    });
    const mark = within(byKey("k1")).getByRole("img");
    expect(mark.getAttribute("aria-label")).toBe("Overlaps with: Call");
    expect(byKey("k1").title).toContain("\nOverlaps with: Call");
    expect(byKey("k1").className).toContain("conflict");
  });

  it("an overlap with two events of another account names both", async () => {
    await show({
      accounts: [ME, WORK],
      events: [
        event(),
        event({ key: "w", id: "w", calendarId: WORK_CAL, account: WORK, title: "Call" }),
        event({ key: "v", id: "v", calendarId: WORK_CAL, account: WORK, title: "Review" }),
      ],
    });
    expect(within(byKey("k1")).getByRole("img").getAttribute("aria-label")).toBe("Overlaps with: Call, Review");
  });

  it("travel time is a stripe above the event, named when it is long enough", async () => {
    const { container } = await show({
      events: [
        event({ travelMinutes: 30 }),
        event({ key: "s", id: "s", title: "Gym", start: new Date(2026, 10, 12, 18), end: new Date(2026, 10, 12, 19), travelMinutes: 10 }),
      ],
    });
    const stripes = [...container.querySelectorAll<HTMLElement>("[class*=travel]")];
    expect(stripes.map((s) => s.title)).toEqual(["Travel: 30 min", "Travel: 10 min"]);
    expect(stripes[0].textContent).toBe("Travel");
    expect(stripes[1].textContent).toBe("");
    expect(stripes[0].style.top).toBe(pct(15 * 60 + 30));
    expect(stripes[0].style.height).toBe(pct(30));
  });

  it("all-day events get their own row with a label; the row is gone without them", async () => {
    const holiday = event({ key: "h", id: "h", title: "Holiday", allDay: true, start: new Date(2026, 10, 11), end: new Date(2026, 10, 12) });
    const { scope, container } = await show({ events: [holiday] });
    expect(screen.getByText("all day")).toBeTruthy();
    expect(block("Holiday").className).not.toContain("past");
    fireEvent.click(block("Holiday"));
    expect(scope.getState($opened)?.key).toBe("h");
    cleanup();
    await show();
    expect(screen.queryByText("all day")).toBeNull();
    expect(container).toBeTruthy();
  });

  it("an all-day event of yesterday is dimmed", async () => {
    await show({ events: [event({ key: "y", id: "y", title: "Old", allDay: true, start: new Date(2026, 10, 10), end: new Date(2026, 10, 11) })] });
    expect(block("Old").className).toContain("past");
  });
});

describe("clicks on the grid", () => {
  it("a click on an empty spot creates an event at that half hour", async () => {
    const { scope, container } = await show();
    fireEvent.click(columns(container)[4], { clientY: 10 * 60 + 50 });
    expect(scope.getState($draft)).toMatchObject({ startDate: "2026-11-12", startTime: "10:30" });
  });

  it("a click at the very bottom starts at 23:30 at the latest", async () => {
    const { scope, container } = await show();
    fireEvent.click(columns(container)[4], { clientY: 1440 });
    expect(scope.getState($draft)).toMatchObject({ startDate: "2026-11-12", startTime: "23:30" });
  });

  it("the keyboard opens my event; a mouse click goes through dragging instead", async () => {
    const { scope } = await show({ events: [event()] });
    fireEvent.click(block("Dentist"), { detail: 1 });
    expect(scope.getState($opened)).toBeNull();
    fireEvent.click(block("Dentist"), { detail: 0 });
    expect(scope.getState($opened)?.key).toBe("k1");
  });

  it("someone else's event opens by a click and can't be dragged", async () => {
    const { scope, moves } = await show({ events: [event({ calendarId: SHARED, title: "Board" })] });
    expect(block("Board").className).not.toContain("draggable");
    expect(block("Board").querySelector("[class*=resize]")).toBeNull();
    fireEvent.pointerDown(block("Board"), { button: 0, clientX: 400, clientY: 960 });
    pointer("pointermove", 400, 1020);
    pointer("pointerup", 400, 1020);
    expect(moves).not.toHaveBeenCalled();
    fireEvent.click(block("Board"), { detail: 1 });
    expect(scope.getState($opened)?.key).toBe("k1");
  });
});

describe("dragging", () => {
  const start = event().start;
  const at = (h: number, m = 0, d = 11) => new Date(2026, 10, d, h, m);

  it("a press and release without moving opens the event", async () => {
    const { scope, moves } = await show({ events: [event()] });
    fireEvent.pointerDown(block("Dentist"), { button: 0, clientX: 400, clientY: 960 });
    pointer("pointermove", 402, 962);
    pointer("pointerup", 402, 962);
    expect(moves).not.toHaveBeenCalled();
    expect(scope.getState($opened)?.key).toBe("k1");
  });

  it("dragging down moves the event later, sideways to another day", async () => {
    const { moves } = await show({ events: [event()] });
    expect(block("Dentist").className).toContain("draggable");
    fireEvent.pointerDown(block("Dentist"), { button: 0, clientX: 400, clientY: 960 });
    pointer("pointermove", 400, 1020);
    expect(block("Dentist").className).toContain("dragged");
    pointer("pointermove", 500, 1020);
    pointer("pointerup", 500, 1020);
    expect(moves).toHaveBeenCalledWith(expect.objectContaining({ start: at(17, 0, 12), end: at(17, 45, 12) }));
    expect(block("Dentist").className).not.toContain("dragged");
    expect(start).toEqual(at(16));
  });

  it("hours with minutes and AM or PM have a wider column, and a drag counts the days without it", async () => {
    const { container, moves } = await show({ events: [event()], secondZone: offTheHour });
    const body = container.querySelector<HTMLElement>("[class*=body]") as HTMLElement;
    expect(body.style.gridTemplateColumns).toBe("88px 56px repeat(7, minmax(0px, 1fr))");
    fireEvent.pointerDown(block("Dentist"), { button: 0, clientX: 400, clientY: 960 });
    pointer("pointermove", 445, 960);
    pointer("pointerup", 445, 960);
    expect(moves).toHaveBeenCalledWith(expect.objectContaining({ start: at(16, 0, 12) }));
  });

  it("a second zone shows the hours of today, or of the first day in a week without it", async () => {
    const zone = "America/New_York";
    const labels = (container: HTMLElement) => [...container.querySelectorAll("[class*=secondHours] [class*=hour]")].map((h) => h.textContent).slice(1);
    const hoursOf = (day: Date) => zoneHours(day, zone).map(({ hour, minute }) => (minute ? formatTime(new Date(2000, 0, 1, hour, minute)) : formatHour(hour))).slice(1);
    const { scope, container } = await show({ secondZone: zone });
    await allSettled($today, { scope, params: new Date(2026, 10, 4) });
    await allSettled(dateSelected, { scope, params: new Date(2026, 10, 4) });
    expect(labels(container)).toEqual(hoursOf(new Date(2026, 10, 4)));
    await allSettled($today, { scope, params: new Date(2026, 10, 11) });
    expect(labels(container)).toEqual(hoursOf(new Date(2026, 10, 1)));
  });

  it("the column is wide on a day when the second zone leaves the half hour", async () => {
    const zone = "Australia/Lord_Howe";
    const { scope, container } = await show({ secondZone: zone, view: "day" });
    for (const day of [2, 3, 4]) {
      const date = new Date(2026, 9, day);
      await allSettled(dateSelected, { scope, params: date });
      const offTheHour = zoneHours(date, zone).some(({ minute }) => minute);
      const body = container.querySelector<HTMLElement>("[class*=body]") as HTMLElement;
      expect(body.style.gridTemplateColumns).toBe(`${offTheHour ? 88 : 56}px 56px repeat(1, minmax(0px, 1fr))`);
    }
  });

  it("in 24 hours a second zone off the hour keeps the usual column", async () => {
    setFormat({ timeFormat: "24h" });
    const { container } = await show({ secondZone: offTheHour });
    setFormat({ timeFormat: "system" });
    expect((container.querySelector("[class*=body]") as HTMLElement).style.gridTemplateColumns).toBe("56px 56px repeat(7, minmax(0px, 1fr))");
  });

  it("in right-to-left the days go the other way", async () => {
    setLang("ar");
    const { moves } = await show({ events: [event()] });
    fireEvent.pointerDown(screen.getAllByRole("button").find((b) => b.getAttribute("data-event-key") === "k1") as HTMLElement, {
      button: 0,
      clientX: 400,
      clientY: 960,
    });
    pointer("pointermove", 500, 960);
    pointer("pointerup", 500, 960);
    expect(moves).toHaveBeenCalledWith(expect.objectContaining({ start: at(16, 0, 10) }));
  });

  it("the bottom edge changes the length only", async () => {
    const { moves } = await show({ events: [event()] });
    const handle = block("Dentist").querySelector("[class*=resize]") as HTMLElement;
    fireEvent.pointerDown(handle, { button: 0, clientX: 400, clientY: 1005 });
    pointer("pointermove", 520, 1035);
    pointer("pointerup", 520, 1035);
    expect(moves).toHaveBeenCalledWith(expect.objectContaining({ start: at(16), end: at(17, 15) }));
  });

  it("moved and brought back: nothing to save, the event doesn't open", async () => {
    const { scope, moves } = await show({ events: [event()] });
    fireEvent.pointerDown(block("Dentist"), { button: 0, clientX: 400, clientY: 960 });
    pointer("pointermove", 400, 1020);
    pointer("pointermove", 400, 961);
    pointer("pointerup", 400, 961);
    expect(moves).not.toHaveBeenCalled();
    expect(scope.getState($opened)).toBeNull();
  });

  it("Esc cancels the drag", async () => {
    const { moves } = await show({ events: [event()] });
    fireEvent.pointerDown(block("Dentist"), { button: 0, clientX: 400, clientY: 960 });
    pointer("pointermove", 400, 1020);
    act(() => void fireEvent.keyDown(window, { key: "Enter" }));
    expect(block("Dentist").className).toContain("dragged");
    act(() => void fireEvent.keyDown(window, { key: "Escape" }));
    pointer("pointerup", 400, 1020);
    expect(moves).not.toHaveBeenCalled();
    expect(block("Dentist").style.top).toBe(pct(16 * 60));
  });

  it.each([
    ["the system takes the pointer", "pointercancel"],
    ["the window loses the focus", "blur"],
  ])("%s: the event carried or stretched is back, the release and its click do nothing", async (_, lost) => {
    const { scope, moves, container } = await show({ events: [event()] });
    for (const at of [() => block("Dentist"), () => block("Dentist").querySelector("[class*=resize]") as HTMLElement]) {
      fireEvent.pointerDown(at(), { button: 0, clientX: 400, clientY: 960 });
      pointer("pointermove", 400, 1020);
      expect(block("Dentist").className).toContain("dragged");
      act(() => void window.dispatchEvent(new Event(lost)));
      expect(block("Dentist").className).not.toContain("dragged");
      pointer("pointermove", 400, 600);
      pointer("pointerup", 400, 600);
      expect(fireEvent.click(columns(container)[3], { clientX: 400, clientY: 600 })).toBe(false);
      await act(() => new Promise((done) => setTimeout(done)));
    }
    expect(moves).not.toHaveBeenCalled();
    expect(scope.getState($draft)).toBeNull();
  });

  it("a press that has not moved yet is over too when the window loses the focus", async () => {
    const { scope, moves } = await show({ events: [event()] });
    fireEvent.pointerDown(block("Dentist"), { button: 0, clientX: 400, clientY: 960 });
    act(() => void window.dispatchEvent(new Event("blur")));
    pointer("pointermove", 400, 600);
    pointer("pointerup", 400, 600);
    expect(moves).not.toHaveBeenCalled();
    expect(scope.getState($opened)).toBeNull();
  });

  it("the click that ends a drag, a stretch or a cancelled drag creates nothing; the next one does", async () => {
    const { scope, container } = await show({ events: [event()] });
    const column = columns(container)[3];
    const ends: [string, () => void][] = [
      ["a drag", () => pointer("pointerup", 400, 1020)],
      ["a cancelled drag", () => {
        act(() => void fireEvent.keyDown(window, { key: "Escape" }));
        pointer("pointerup", 400, 1020);
      }],
    ];
    const handles = () => [block("Dentist"), block("Dentist").querySelector("[class*=resize]") as HTMLElement];
    for (const [name, end] of ends) {
      for (const i of [0, 1]) {
        fireEvent.pointerDown(handles()[i], { button: 0, clientX: 400, clientY: 960 });
        pointer("pointermove", 400, 1020);
        end();
        expect(fireEvent.click(column, { clientX: 400, clientY: 1020 }), name).toBe(false);
        expect(scope.getState($draft), name).toBeNull();
        await act(() => new Promise((done) => setTimeout(done)));
      }
    }
    pointer("pointerup", 400, 480);
    fireEvent.click(column, { clientX: 400, clientY: 480 });
    expect(scope.getState($draft)).toMatchObject({ startTime: "08:00" });
  });

  it("only one click is taken after a drag, a second one right after it works", async () => {
    const { scope, container } = await show({ events: [event()] });
    fireEvent.pointerDown(block("Dentist"), { button: 0, clientX: 400, clientY: 960 });
    pointer("pointermove", 400, 1020);
    pointer("pointerup", 400, 1020);
    fireEvent.click(columns(container)[3], { clientX: 400, clientY: 1020 });
    expect(scope.getState($draft)).toBeNull();
    fireEvent.click(columns(container)[3], { clientX: 400, clientY: 480 });
    expect(scope.getState($draft)).toMatchObject({ startTime: "08:00" });
  });

  it.each([
    ["Esc", () => new KeyboardEvent("keydown", { key: "Escape" })],
    ["the focus going to another window", () => new Event("blur")],
    ["a gesture taken by the system", () => new Event("pointercancel")],
  ])("%s after a drag is over does not take the next click", async (_, late) => {
    const { scope, container } = await show({ events: [event()] });
    fireEvent.pointerDown(block("Dentist"), { button: 0, clientX: 400, clientY: 960 });
    pointer("pointermove", 400, 1020);
    pointer("pointerup", 400, 1020);
    await act(() => new Promise((done) => setTimeout(done)));
    act(() => void window.dispatchEvent(late()));
    pointer("pointerup", 400, 480);
    fireEvent.click(columns(container)[3], { clientX: 400, clientY: 480 });
    expect(scope.getState($draft)).toMatchObject({ startTime: "08:00" });
  });

  it("a cancelled drag whose release never comes does not take a later click", async () => {
    const { scope, container } = await show({ events: [event()] });
    fireEvent.pointerDown(block("Dentist"), { button: 0, clientX: 400, clientY: 960 });
    pointer("pointermove", 400, 1020);
    act(() => void fireEvent.keyDown(window, { key: "Escape" }));
    act(() => void window.dispatchEvent(new Event("pointercancel")));
    pointer("pointerup", 400, 480);
    fireEvent.click(columns(container)[3], { clientX: 400, clientY: 480 });
    expect(scope.getState($draft)).toMatchObject({ startTime: "08:00" });
  });

  it("a release lost after Esc does not take the click of the next press", async () => {
    const { scope, container } = await show({ events: [event()] });
    fireEvent.pointerDown(block("Dentist"), { button: 0, clientX: 400, clientY: 960 });
    pointer("pointermove", 400, 1020);
    act(() => void fireEvent.keyDown(window, { key: "Escape" }));
    fireEvent.pointerDown(columns(container)[3], { button: 0, clientX: 400, clientY: 480 });
    pointer("pointerup", 400, 480);
    fireEvent.click(columns(container)[3], { clientX: 400, clientY: 480 });
    expect(scope.getState($draft)).toMatchObject({ startTime: "08:00" });
  });

  it("the right button doesn't drag", async () => {
    const { moves } = await show({ events: [event()] });
    fireEvent.pointerDown(block("Dentist"), { button: 2, clientX: 400, clientY: 960 });
    pointer("pointermove", 400, 1020);
    pointer("pointerup", 400, 1020);
    expect(moves).not.toHaveBeenCalled();
  });

  it("after the release the window stops following the mouse", async () => {
    const { moves } = await show({ events: [event()] });
    fireEvent.pointerDown(block("Dentist"), { button: 0, clientX: 400, clientY: 960 });
    pointer("pointermove", 400, 1020);
    pointer("pointerup", 400, 1020);
    pointer("pointermove", 400, 1200);
    pointer("pointerup", 400, 1200);
    expect(moves).toHaveBeenCalledTimes(1);
  });
});

describe("drag sounds", () => {
  it("a press and release without moving is silent", async () => {
    const { sounds } = await show({ events: [event()] });
    fireEvent.pointerDown(block("Dentist"), { button: 0, clientX: 400, clientY: 960 });
    pointer("pointermove", 402, 962);
    pointer("pointerup", 402, 962);
    expect(sounds()).toEqual([]);
  });

  it("picked up, a tick for each new slot and none within one, then the drop", async () => {
    const { sounds } = await show({ events: [event()] });
    fireEvent.pointerDown(block("Dentist"), { button: 0, clientX: 400, clientY: 960 });
    pointer("pointermove", 400, 1020);
    expect(sounds()).toEqual(["pick"]);
    pointer("pointermove", 400, 1022);
    expect(sounds()).toEqual(["pick"]);
    pointer("pointermove", 400, 1050);
    pointer("pointermove", 500, 1050);
    expect(sounds()).toEqual(["pick", "tick", "tick"]);
    pointer("pointerup", 500, 1050);
    expect(sounds()).toEqual(["pick", "tick", "tick", "drop"]);
  });

  it("moved a little within its own slot: picked up and dropped, not opened", async () => {
    const { scope, sounds } = await show({ events: [event()] });
    fireEvent.pointerDown(block("Dentist"), { button: 0, clientX: 400, clientY: 960 });
    pointer("pointermove", 420, 963);
    pointer("pointermove", 425, 964);
    pointer("pointerup", 425, 964);
    expect(sounds()).toEqual(["pick", "drop"]);
    expect(scope.getState($opened)).toBeNull();
  });

  it("brought back to its own place it still lands with a drop", async () => {
    const { sounds } = await show({ events: [event()] });
    fireEvent.pointerDown(block("Dentist"), { button: 0, clientX: 400, clientY: 960 });
    pointer("pointermove", 400, 1020);
    pointer("pointermove", 400, 961);
    pointer("pointerup", 400, 961);
    expect(sounds()).toEqual(["pick", "tick", "drop"]);
  });

  it("the bottom edge sounds the same as it stretches", async () => {
    const { sounds } = await show({ events: [event()] });
    const handle = block("Dentist").querySelector("[class*=resize]") as HTMLElement;
    fireEvent.pointerDown(handle, { button: 0, clientX: 400, clientY: 1005 });
    pointer("pointermove", 400, 1035);
    pointer("pointermove", 400, 1065);
    // sideways the length stays: no new slot
    pointer("pointermove", 520, 1065);
    pointer("pointerup", 520, 1065);
    expect(sounds()).toEqual(["pick", "tick", "drop"]);
  });

  it("the bottom edge pushed past the shortest length stays in its slot: no more ticks", async () => {
    const { sounds } = await show({ events: [event()] });
    const handle = block("Dentist").querySelector("[class*=resize]") as HTMLElement;
    fireEvent.pointerDown(handle, { button: 0, clientX: 400, clientY: 1005 });
    for (const y of [990, 975, 960, 945, 930]) pointer("pointermove", 400, y);
    pointer("pointerup", 400, 930);
    expect(sounds()).toEqual(["pick", "tick", "drop"]);
  });

  it("the bottom edge moved only sideways changes nothing and saves nothing", async () => {
    const { moves, sounds } = await show({ events: [event()] });
    const handle = block("Dentist").querySelector("[class*=resize]") as HTMLElement;
    fireEvent.pointerDown(handle, { button: 0, clientX: 400, clientY: 1005 });
    pointer("pointermove", 520, 1005);
    pointer("pointerup", 520, 1005);
    expect(sounds()).toEqual(["pick", "drop"]);
    expect(moves).not.toHaveBeenCalled();
  });

  it("two drags in a row: each lands once", async () => {
    const { moves, sounds } = await show({ events: [event()] });
    for (const y of [1020, 1080]) {
      fireEvent.pointerDown(block("Dentist"), { button: 0, clientX: 400, clientY: 960 });
      pointer("pointermove", 400, y);
      pointer("pointerup", 400, y);
    }
    expect(sounds()).toEqual(["pick", "drop", "pick", "drop"]);
    expect(moves).toHaveBeenCalledTimes(2);
  });

  it("Esc puts the event back without a drop", async () => {
    const { sounds } = await show({ events: [event()] });
    fireEvent.pointerDown(block("Dentist"), { button: 0, clientX: 400, clientY: 960 });
    pointer("pointermove", 400, 1020);
    act(() => void fireEvent.keyDown(window, { key: "Escape" }));
    pointer("pointerup", 400, 1020);
    expect(sounds()).toEqual(["pick"]);
  });
});

describe("lift and spring", () => {
  let frames: FrameRequestCallback[] = [];
  let clock = 0;
  const frame = () =>
    act(() => {
      clock += 16;
      const due = frames;
      frames = [];
      for (const f of due) f(clock);
    });
  const settleAll = () => {
    for (let i = 0; i < 200 && frames.length; i++) frame();
  };
  beforeEach(() => {
    frames = [];
    clock = 0;
    vi.spyOn(performance, "now").mockImplementation(() => clock);
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((fn) => (frames.push(fn), frames.length));
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
  });
  afterEach(() => Reflect.deleteProperty(window, "matchMedia"));

  const bodyOf = (container: HTMLElement) => container.querySelector<HTMLElement>("[class*=body]") as HTMLElement;
  const lift = (container: HTMLElement) => ({
    x: bodyOf(container).style.getPropertyValue("--drag-x"),
    y: bodyOf(container).style.getPropertyValue("--drag-y"),
  });
  const offset = (el: HTMLElement) => ({ x: el.style.getPropertyValue("--drag-x"), y: el.style.getPropertyValue("--drag-y") });
  const slot = (container: HTMLElement) => container.querySelector<HTMLElement>("[data-drag-slot]");
  const reduceMotion = () => {
    window.matchMedia = ((media: string) => ({ matches: media === "(prefers-reduced-motion: reduce)", addEventListener() {}, removeEventListener() {} })) as never;
  };
  /** where the lifted tile (104 × 47 px, scaled up) and the slot (100 × 45 px) stand on screen at the release,
      by their top-left corners; the spring starts from the tile's centre to the slot's */
  const onScreen = (tile: { x: number; y: number }, place: { x: number; y: number }) => {
    const rect = ({ x, y }: { x: number; y: number }, width: number, height: number) =>
      ({ x, y, left: x, top: y, width, height, right: x + width, bottom: y + height, toJSON: () => ({}) }) as DOMRect;
    const whole = { ...BODY, x: 0, y: 0, right: BODY.width, bottom: BODY.height, toJSON: () => ({}) } as DOMRect;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      if (this.matches("[data-drag-slot]")) return rect(place, 100, 45);
      if (this.matches('button[data-motion="lifted"]')) return rect(tile, 104, 47);
      return whole;
    });
  };

  it("the event lifts and follows the mouse as it moves, keeping its own place and width", async () => {
    const { container } = await show({ events: [event()] });
    fireEvent.pointerDown(block("Dentist"), { button: 0, clientX: 400, clientY: 960 });
    pointer("pointermove", 430, 1027);
    expect(block("Dentist").dataset.motion).toBe("lifted");
    expect(block("Dentist").style.top).toBe(pct(16 * 60));
    expect(columns(container)[3].contains(block("Dentist"))).toBe(true);
    expect(lift(container)).toEqual({ x: "30px", y: "67px" });
    pointer("pointermove", 480, 1020);
    expect(lift(container)).toEqual({ x: "80px", y: "60px" });
  });

  it("over a busy time only the slot makes room: the lifted event and its new neighbour keep their width", async () => {
    const lunch = event({ key: "k2", id: "e2", title: "Lunch", start: new Date(2026, 10, 12, 17, 0), end: new Date(2026, 10, 12, 18, 0) });
    const { container } = await show({ events: [event(), lunch] });
    fireEvent.pointerDown(block("Dentist"), { button: 0, clientX: 400, clientY: 960 });
    pointer("pointermove", 500, 1020);
    for (const tile of [block("Dentist"), block("Lunch")]) {
      expect(tile.style.insetInlineStart).toBe("0%");
      expect(tile.style.insetInlineEnd).toBe("0%");
    }
    const place = slot(container) as HTMLElement;
    expect(columns(container)[4].contains(place)).toBe(true);
    expect([place.style.insetInlineStart, place.style.insetInlineEnd]).toEqual(["50%", "0%"]);
  });

  it("the slot between two events stands in the middle third, down to the event's end", async () => {
    const at = (h: number, m: number) => new Date(2026, 10, 12, h, m);
    const long = event({ key: "k2", id: "e2", title: "Planning", start: at(17, 0), end: at(18, 0) });
    const quick = event({ key: "k3", id: "e3", title: "Call", start: at(17, 0), end: at(17, 30) });
    const { container } = await show({ events: [event(), long, quick] });
    fireEvent.pointerDown(block("Dentist"), { button: 0, clientX: 400, clientY: 960 });
    pointer("pointermove", 500, 1020);
    const place = slot(container) as HTMLElement;
    expect([place.style.insetInlineStart, place.style.insetInlineEnd]).toEqual(["33.3333%", "33.3333%"]);
    expect(place.style.bottom).toBe(pct(1440 - (17 * 60 + 45)));
  });

  it("the slot is where the event will land, in its color", async () => {
    const breakfast = event({ key: "k2", id: "e2", title: "Breakfast", start: new Date(2026, 10, 12, 8, 0), end: new Date(2026, 10, 12, 9, 0) });
    const { container } = await show({ events: [event(), breakfast] });
    fireEvent.pointerDown(block("Dentist"), { button: 0, clientX: 400, clientY: 960 });
    expect(slot(container)).toBeNull();
    pointer("pointermove", 500, 1027);
    const place = slot(container) as HTMLElement;
    expect(place.style.top).toBe(pct(17 * 60));
    expect(place.style.getPropertyValue("--c")).toBe(block("Dentist").style.getPropertyValue("--c"));
    expect(columns(container)[4].contains(place)).toBe(true);
    expect(container.querySelectorAll("[data-drag-slot]")).toHaveLength(1);
    // 45 minutes is a two-line tile, and so is its slot
    expect(place.className).not.toContain("short");
    pointer("pointerup", 500, 1027);
    expect(slot(container)).toBeNull();
  });

  it("the slot of a short event has the short tile's shape", async () => {
    const quick = event({ end: new Date(2026, 10, 11, 16, 15) });
    const { container } = await show({ events: [quick] });
    fireEvent.pointerDown(block("Dentist"), { button: 0, clientX: 400, clientY: 960 });
    pointer("pointermove", 400, 1020);
    expect(slot(container)?.className).toContain("short");
  });

  it("in right-to-left the event follows the mouse as it moves too", async () => {
    setLang("ar");
    const { container } = await show({ events: [event()] });
    fireEvent.pointerDown(byKey("k1"), { button: 0, clientX: 400, clientY: 960 });
    pointer("pointermove", 520, 960);
    expect(lift(container).x).toBe("120px");
  });

  it("on release the event takes its slot at once and springs in from where the lifted event was", async () => {
    const { moves } = await show({ events: [event()] });
    fireEvent.pointerDown(block("Dentist"), { button: 0, clientX: 400, clientY: 960 });
    pointer("pointermove", 430, 1027);
    onScreen({ x: 328, y: 1026 }, { x: 300, y: 1020 });
    pointer("pointerup", 430, 1027);
    expect(moves).toHaveBeenCalledWith(expect.objectContaining({ start: new Date(2026, 10, 11, 17, 0) }));
    const tile = block("Dentist");
    expect(tile.style.top).toBe(pct(17 * 60));
    expect(tile.dataset.motion).not.toBe("lifted");
    expect(tile.dataset.motion).toBe("settling");
    expect(offset(tile)).toEqual({ x: "30px", y: "7px" });
    frame();
    expect(parseFloat(offset(block("Dentist")).x)).toBeLessThan(30);
    settleAll();
    expect(block("Dentist").dataset.motion).not.toBe("settling");
  });

  it("let go where it was picked up: it springs back to its own place and nothing is saved", async () => {
    const { moves } = await show({ events: [event()] });
    fireEvent.pointerDown(block("Dentist"), { button: 0, clientX: 400, clientY: 960 });
    pointer("pointermove", 400, 1020);
    pointer("pointermove", 410, 965);
    onScreen({ x: 308, y: 964 }, { x: 300, y: 960 });
    pointer("pointerup", 410, 965);
    expect(moves).not.toHaveBeenCalled();
    expect(block("Dentist").style.top).toBe(pct(16 * 60));
    expect(offset(block("Dentist"))).toEqual({ x: "10px", y: "5px" });
  });

  it("travel time moves along with its event", async () => {
    const { container } = await show({ events: [event({ travelMinutes: 30 })] });
    fireEvent.pointerDown(block("Dentist"), { button: 0, clientX: 400, clientY: 960 });
    pointer("pointermove", 430, 1027);
    const travel = () => container.querySelector<HTMLElement>("[class*=travel]") as HTMLElement;
    expect(travel().dataset.motion).toBe("lifted");
    onScreen({ x: 328, y: 1026 }, { x: 300, y: 1020 });
    pointer("pointerup", 430, 1027);
    expect(travel().dataset.motion).toBe("settling");
    expect(offset(travel())).toEqual({ x: "30px", y: "7px" });
    frame();
    expect(offset(travel())).toEqual(offset(block("Dentist")));
  });

  it("an event picked up while it springs stops springing", async () => {
    await show({ events: [event()] });
    fireEvent.pointerDown(block("Dentist"), { button: 0, clientX: 400, clientY: 960 });
    pointer("pointermove", 430, 1027);
    onScreen({ x: 328, y: 1026 }, { x: 300, y: 1020 });
    pointer("pointerup", 430, 1027);
    fireEvent.pointerDown(block("Dentist"), { button: 0, clientX: 400, clientY: 1020 });
    pointer("pointermove", 400, 1080);
    expect(block("Dentist").dataset.motion).not.toBe("settling");
    expect(block("Dentist").dataset.motion).toBe("lifted");
    frame();
    expect(offset(block("Dentist"))).toEqual({ x: "", y: "" });
  });

  it("dropped on another day it springs in from the first frame", async () => {
    await show({ events: [event()] });
    fireEvent.pointerDown(block("Dentist"), { button: 0, clientX: 400, clientY: 960 });
    pointer("pointermove", 530, 1027);
    onScreen({ x: 428, y: 1026 }, { x: 400, y: 1020 });
    pointer("pointerup", 530, 1027);
    expect(offset(block("Dentist"))).toEqual({ x: "30px", y: "7px" });
  });

  it("two events dropped one after another each spring from their own place", async () => {
    const lunch = event({ key: "k2", id: "e2", title: "Lunch", start: new Date(2026, 10, 11, 12, 0), end: new Date(2026, 10, 11, 13, 0) });
    await show({ events: [lunch, event()] });
    fireEvent.pointerDown(block("Dentist"), { button: 0, clientX: 400, clientY: 960 });
    pointer("pointermove", 430, 1027);
    onScreen({ x: 328, y: 1026 }, { x: 300, y: 1020 });
    pointer("pointerup", 430, 1027);
    fireEvent.pointerDown(block("Lunch"), { button: 0, clientX: 400, clientY: 720 });
    pointer("pointermove", 410, 785);
    onScreen({ x: 308, y: 784 }, { x: 300, y: 780 });
    pointer("pointerup", 410, 785);
    expect(offset(block("Lunch"))).toEqual({ x: "10px", y: "5px" });
    expect(offset(block("Dentist"))).toEqual({ x: "30px", y: "7px" });
  });

  it("a click on a springing event lets it spring on, without lifting it", async () => {
    await show({ events: [event()] });
    fireEvent.pointerDown(block("Dentist"), { button: 0, clientX: 400, clientY: 960 });
    pointer("pointermove", 430, 1027);
    onScreen({ x: 328, y: 1026 }, { x: 300, y: 1020 });
    pointer("pointerup", 430, 1027);
    fireEvent.pointerDown(block("Dentist"), { button: 0, clientX: 400, clientY: 1020 });
    pointer("pointermove", 402, 1022);
    expect(block("Dentist").dataset.motion).toBe("settling");
    pointer("pointerup", 402, 1022);
    expect(block("Dentist").dataset.motion).toBe("settling");
  });

  it("dropped past the last day on screen it moves without a spring", async () => {
    const { moves } = await show({ events: [event()] });
    fireEvent.pointerDown(block("Dentist"), { button: 0, clientX: 400, clientY: 960 });
    pointer("pointermove", 800, 960);
    pointer("pointerup", 800, 960);
    expect(moves).toHaveBeenCalledWith(expect.objectContaining({ start: new Date(2026, 10, 15, 16, 0) }));
    expect(frames).toHaveLength(0);
  });

  it("Esc puts the event back without a spring", async () => {
    await show({ events: [event()] });
    fireEvent.pointerDown(block("Dentist"), { button: 0, clientX: 400, clientY: 960 });
    pointer("pointermove", 430, 1027);
    act(() => void fireEvent.keyDown(window, { key: "Escape" }));
    expect(block("Dentist").dataset.motion).not.toBe("settling");
    expect(block("Dentist").dataset.motion).not.toBe("lifted");
  });

  it("the bottom edge stretches the event without lifting it", async () => {
    const { container } = await show({ events: [event()] });
    const handle = block("Dentist").querySelector("[class*=resize]") as HTMLElement;
    fireEvent.pointerDown(handle, { button: 0, clientX: 400, clientY: 1005 });
    pointer("pointermove", 400, 1040);
    expect(block("Dentist").className).toContain("dragged");
    expect(block("Dentist").dataset.motion).not.toBe("lifted");
    expect(slot(container)).toBeNull();
    pointer("pointerup", 400, 1040);
    expect(block("Dentist").dataset.motion).not.toBe("settling");
  });

  const told = (title: string) => block(title).querySelector("[class*=eventTime]")?.textContent;
  const range = (from: [number, number], to: [number, number], day = 11) =>
    [from, to].map(([h, m]) => formatTime(new Date(2026, 10, day, h, m))).join("–");

  it.each(["week", "day"] as const)("%s: a lifted event tells the time it will land at, and its own again after Esc", async (view) => {
    await show({ view, events: [event()] });
    fireEvent.pointerDown(block("Dentist"), { button: 0, clientX: 400, clientY: 960 });
    expect(told("Dentist")).toBe(range([16, 0], [16, 45]));
    pointer("pointermove", 430, 1035);
    expect(block("Dentist").dataset.motion).toBe("lifted");
    expect(told("Dentist")).toBe(range([17, 15], [18, 0]));
    expect(block("Dentist").className).not.toContain("stretched");
    act(() => void fireEvent.keyDown(window, { key: "Escape" }));
    expect(told("Dentist")).toBe(range([16, 0], [16, 45]));
  });

  it("only the lifted event tells another time, and a short one its new start", async () => {
    const at = (h: number, m: number) => new Date(2026, 10, 11, h, m);
    const quick = event({ key: "k2", id: "e2", title: "Call", start: at(9, 0), end: at(9, 30) });
    await show({ events: [event(), quick] });
    fireEvent.pointerDown(block("Call"), { button: 0, clientX: 400, clientY: 545 });
    pointer("pointermove", 400, 485);
    expect(told("Call")).toBe(formatTime(at(8, 0)));
    expect(told("Dentist")).toBe(range([16, 0], [16, 45]));
  });

  it.each(["week", "day"] as const)("%s: an event stretched by its edge tells its new end, a short one too", async (view) => {
    const quick = event({ key: "k2", id: "e2", title: "Call", start: new Date(2026, 10, 11, 9, 0), end: new Date(2026, 10, 11, 9, 30) });
    await show({ view, events: [event(), quick] });
    const stretch = (title: string, from: number, to: number) => {
      fireEvent.pointerDown(block(title).querySelector("[class*=resize]") as HTMLElement, { button: 0, clientX: 400, clientY: from });
      pointer("pointermove", 400, to);
    };
    stretch("Dentist", 1005, 1035);
    expect(told("Dentist")).toBe(range([16, 0], [17, 15]));
    expect(block("Dentist").className).toContain("stretched");
    expect(block("Call").className).not.toContain("stretched");
    act(() => void fireEvent.keyDown(window, { key: "Escape" }));
    pointer("pointerup", 400, 1035);
    stretch("Call", 570, 555);
    expect(told("Call")).toBe(range([9, 0], [9, 15]));
  });

  it("with reduce motion the event steps from slot to slot: no lift, no slot, no spring", async () => {
    reduceMotion();
    const lunch = event({ key: "k2", id: "e2", title: "Lunch", start: new Date(2026, 10, 11, 12, 0), end: new Date(2026, 10, 11, 13, 0) });
    const { container, moves } = await show({ events: [event(), lunch] });
    fireEvent.pointerDown(block("Dentist"), { button: 0, clientX: 400, clientY: 960 });
    pointer("pointermove", 430, 1027);
    expect(block("Dentist").className).toContain("dragged");
    expect(block("Dentist").dataset.motion).not.toBe("lifted");
    expect(block("Dentist").style.top).toBe(pct(17 * 60));
    expect(block("Lunch").style.top).toBe(pct(12 * 60));
    expect(slot(container)).toBeNull();
    pointer("pointerup", 430, 1027);
    expect(moves).toHaveBeenCalledTimes(1);
    expect(block("Dentist").dataset.motion).not.toBe("settling");
    expect(frames).toHaveLength(0);
  });
});

describe("grid details", () => {
  it.each(["week", "day"] as const)("%s: a meeting I declined is struck out, all-day ones too; other answers are not", async (view) => {
    const { container } = await show({
      view,
      events: [
        event({ key: "off", id: "off", title: "Offsite", allDay: true, start: new Date(2026, 10, 11), end: new Date(2026, 10, 12), ...invited("declined") }),
        event({ key: "d", id: "d", title: "Retro", ...invited("declined") }),
        event({ key: "m", id: "m", title: "Maybe", ...invited("tentative") }),
        event({ key: "u", id: "u", title: "Unanswered", ...invited() }),
      ],
    });
    expect(struckOut(container)).toEqual(["Offsite", "Retro"]);
    expect(heardDeclined(container)).toEqual(["off", "d"]);
  });

  const cls = (el: Element | null | undefined) => el?.className ?? "";

  it("the layout has one hours column, or two with a second zone", async () => {
    const holiday = event({ key: "h", id: "h", title: "Holiday", allDay: true, start: new Date(2026, 10, 11), end: new Date(2026, 10, 12) });
    const { container } = await show({ secondZone: onTheHour, events: [holiday] });
    const body = container.querySelector<HTMLElement>("[class*=body]") as HTMLElement;
    expect(body.style.gridTemplateColumns).toBe("56px 56px repeat(7, minmax(0px, 1fr))");
    expect(container.querySelector<HTMLElement>("[class*=allDayLabel]")?.style.gridColumn).toBe("span 2");
    expect(cls(container.firstElementChild)).not.toContain("single");
    cleanup();
    const one = await show();
    expect((one.container.querySelector("[class*=body]") as HTMLElement).style.gridTemplateColumns).toBe("56px repeat(7, minmax(0px, 1fr))");
  });

  it("a second zone with a half-hour offset labels its hours with minutes, midnight row empty", async () => {
    // half an hour off the system zone: India, or UTC when the system itself is off the hour
    const { container } = await show({ secondZone: new Date().getTimezoneOffset() % 60 === 0 ? "Asia/Kolkata" : "UTC" });
    const hours = [...container.querySelectorAll("[class*=secondHours] [class*=hour]")].map((h) => h.textContent);
    expect(hours[0]).toBe("");
    expect(hours.slice(1).every((h) => /:30/.test(h ?? ""))).toBe(true);
  });

  it("an event that ends right now counts as over", async () => {
    await show({
      events: [
        event({ title: "Standup", start: new Date(2026, 10, 11, 11, 30), end: NOW }),
        event({ key: "d", id: "d", title: "Day off", allDay: true, start: new Date(2026, 10, 10), end: new Date(2026, 10, 11) }),
      ],
    });
    expect(cls(block("Standup"))).toContain("past");
    expect(cls(block("Day off"))).toContain("past");
  });

  it("travel of a meeting in two accounts: as long as it keeps the time busy, not the one set where I declined", async () => {
    const alsoIn = [{ calendarId: WORK_CAL, id: "w", own: true as const, attendance: "possible" as const, travelMinutes: 30 }];
    const { container } = await show({ events: [event({ alsoIn })] });
    expect(container.querySelector<HTMLElement>("[class*=travel]")?.title).toContain("30 min");
    cleanup();
    const declinedHere = await show({ events: [event({ ...invited("declined"), travelMinutes: 45, alsoIn: [{ ...alsoIn[0], travelMinutes: undefined }] })] });
    expect(declinedHere.container.querySelector("[class*=travel]")).toBeNull();
  });

  it("travel of an event marked free is still shown", async () => {
    const { container } = await show({ events: [event({ free: true, travelMinutes: 30 })] });
    expect(container.querySelector("[class*=travel]")).not.toBeNull();
  });

  it("travel: none for an all-day event or one at midnight; twenty minutes is named", async () => {
    const { container } = await show({
      events: [
        event({ key: "a", id: "a", title: "Trip", allDay: true, start: new Date(2026, 10, 12), end: new Date(2026, 10, 13), travelMinutes: 30 }),
        event({ key: "m", id: "m", title: "Night", start: new Date(2026, 10, 13, 0), end: new Date(2026, 10, 13, 1), travelMinutes: 30 }),
        event({ key: "t", id: "t", title: "Gym", start: new Date(2026, 10, 14, 18), end: new Date(2026, 10, 14, 19), travelMinutes: 20 }),
      ],
    });
    const stripes = [...container.querySelectorAll<HTMLElement>("[class*=travel]")];
    expect(stripes).toHaveLength(1);
    expect(stripes[0].textContent).toBe("Travel");
  });

  it("several overlaps are named together", async () => {
    const other = (key: string, title: string) => event({ key, id: key, calendarId: WORK_CAL, account: WORK, title });
    await show({ accounts: [ME, WORK], events: [event(), other("a", "Call"), other("b", "Lunch")] });
    expect(within(byKey("k1")).getByRole("img").getAttribute("aria-label")).toBe("Overlaps with: Call, Lunch");
  });

  it("while dragging the event follows the mouse, others stay; the grid is marked", async () => {
    const { container } = await show({ events: [event(), event({ key: "o", id: "o", title: "Other", start: new Date(2026, 10, 12, 9), end: new Date(2026, 10, 12, 10) })] });
    fireEvent.pointerDown(block("Dentist"), { button: 0, clientX: 400, clientY: 960 });
    expect(cls(container.querySelector("[class*=body]"))).not.toContain("dragging");
    pointer("pointermove", 400, 1020);
    expect(cls(container.querySelector("[class*=body]"))).toContain("dragging");
    expect(block("Dentist").style.top).toBe(pct(16 * 60));
    expect(container.querySelector<HTMLElement>("[data-drag-slot]")?.style.top).toBe(pct(17 * 60));
    expect(cls(block("Other"))).not.toContain("dragged");
    expect(block("Other").dataset.motion).toBeUndefined();
    expect(block("Other").style.top).toBe(pct(9 * 60));
    pointer("pointerup", 400, 1020);
  });

  it("four pixels is still a click, five starts a drag", async () => {
    const { scope, moves } = await show({ events: [event()] });
    fireEvent.pointerDown(block("Dentist"), { button: 0, clientX: 400, clientY: 960 });
    pointer("pointermove", 404, 960);
    pointer("pointerup", 404, 960);
    expect(scope.getState($opened)?.key).toBe("k1");
    expect(moves).not.toHaveBeenCalled();
  });

  it("with a second zone the day width leaves out both hours columns", async () => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ ...BODY, width: 112 + 700, x: 0, y: 0, right: 812, bottom: 1440, toJSON: () => ({}) } as DOMRect);
    const { moves } = await show({ events: [event()], secondZone: "Asia/Tokyo" });
    fireEvent.pointerDown(block("Dentist"), { button: 0, clientX: 400, clientY: 960 });
    pointer("pointermove", 451, 960);
    pointer("pointerup", 451, 960);
    expect(moves).toHaveBeenCalledWith(expect.objectContaining({ start: new Date(2026, 10, 12, 16) }));
  });

  it("a click on an empty spot counts from the top of the column", async () => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ ...BODY, top: 200, y: 200, x: 0, right: BODY.width, bottom: 1640, toJSON: () => ({}) } as DOMRect);
    const { scope, container } = await show();
    fireEvent.click(columns(container)[4], { clientY: 200 + 8 * 60 });
    expect(scope.getState($draft)).toMatchObject({ startTime: "08:00" });
  });

  it("opens scrolled to 7 a.m., or near the current hour later in the day", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date(2026, 10, 11, 20, 0));
      const evening = await show();
      expect((evening.container.querySelector("[class*=scroll]") as HTMLElement).scrollTop).toBe(52 * 16 - 8);
      cleanup();
      vi.setSystemTime(new Date(2026, 10, 11, 12, 0));
      const noon = await show();
      expect((noon.container.querySelector("[class*=scroll]") as HTMLElement).scrollTop).toBe(52 * 10 - 8);
      cleanup();
      vi.setSystemTime(new Date(2026, 10, 11, 6, 0));
      const morning = await show();
      expect((morning.container.querySelector("[class*=scroll]") as HTMLElement).scrollTop).toBe(52 * 7 - 8);
    } finally {
      vi.useRealTimers();
    }
  });

  it("another week opens at 7 a.m. whatever the time", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date(2026, 10, 11, 20, 0));
      const scope: Scope = await appScope({ values: [[$now, NOW], [$today, new Date(2026, 10, 11)]] });
      await allSettled(viewChanged, { scope, params: "week" });
      await allSettled(dateSelected, { scope, params: new Date(2026, 10, 25) });
      const { container } = renderIn(scope, <TimeGrid />);
      expect((container.querySelector("[class*=scroll]") as HTMLElement).scrollTop).toBe(52 * 7 - 8);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("tiles, the dimmed past and the lamp", () => {
  const at = (key: string, title: string, day: number, from: [number, number], to: [number, number]) =>
    event({ key, id: key, title, start: new Date(2026, 10, day, ...from), end: new Date(2026, 10, day, ...to) });
  const veilOf = (column: HTMLElement) => column.querySelector<HTMLElement>("[class*=pastVeil]");

  it("under 45 minutes a tile is one row with the start time; 45 to 59 minutes is medium; an hour is neither", async () => {
    await show({
      events: [
        at("q", "Quick", 12, [9, 0], [9, 44]),
        at("m", "Mid", 12, [10, 0], [10, 45]),
        at("l", "Late", 12, [11, 0], [11, 59]),
        at("h", "Hour", 12, [13, 0], [14, 0]),
      ],
    });
    const time = (title: string) => block(title).querySelector("[class*=eventTime]")?.textContent;
    expect(block("Quick").className).toContain("short");
    expect(block("Quick").className).not.toContain("medium");
    expect(time("Quick")).toBe(formatTime(new Date(2026, 10, 12, 9)));
    for (const title of ["Mid", "Late"]) {
      expect(block(title).className).toContain("medium");
      expect(block(title).className).not.toContain("short");
    }
    expect(time("Mid")).toBe(`${formatTime(new Date(2026, 10, 12, 10))}–${formatTime(new Date(2026, 10, 12, 10, 45))}`);
    expect(block("Hour").className).not.toMatch(/short|medium/);
  });

  it("a short piece of an event that began the day before shows the whole range, not the start of yesterday", async () => {
    const night = event({ key: "n", id: "n", title: "Night", start: new Date(2026, 10, 12, 23, 30), end: new Date(2026, 10, 13, 0, 30) });
    const { container } = await show({ events: [night] });
    const times = columns(container).map((c) => c.querySelector("[class*=eventTime]")?.textContent ?? null);
    expect(times[4]).toBe(formatTime(night.start));
    expect(times[5]).toBe(`${formatTime(night.start)}–${formatTime(night.end)}`);
  });

  it("a short event that starts right at midnight shows only its start, like any other short one", async () => {
    await show({ events: [event({ key: "m", id: "m", title: "Midnight", start: new Date(2026, 10, 13), end: new Date(2026, 10, 13, 0, 15) })] });
    expect(block("Midnight").querySelector("[class*=eventTime]")?.textContent).toBe(formatTime(new Date(2026, 10, 13)));
  });

  it("the opened event is selected, the others are not", async () => {
    await show({ events: [event(), at("o", "Other", 12, [9, 0], [10, 0])] });
    expect(block("Dentist").className).not.toContain("selected");
    fireEvent.click(block("Dentist"), { detail: 0 });
    expect(block("Dentist").className).toContain("selected");
    expect(block("Other").className).not.toContain("selected");
  });

  it("past days are veiled whole, today up to now, later days not at all", async () => {
    const { container } = await show();
    const veils = columns(container).map((c) => veilOf(c)?.style.height ?? null);
    expect(veils).toEqual(["100%", "100%", "100%", pct(12 * 60), null, null, null]);
    // only today's veil fades toward now
    expect(columns(container).map((c) => veilOf(c)?.className.includes("veilToNow") ?? null)).toEqual([false, false, false, true, null, null, null]);
  });

  it("a week ahead has no veil, a week behind is veiled whole", async () => {
    const { scope, container } = await show();
    await allSettled(dateSelected, { scope, params: new Date(2026, 10, 18) });
    expect(columns(container).map(veilOf)).toEqual(Array(7).fill(null));
    await allSettled(dateSelected, { scope, params: new Date(2026, 10, 4) });
    expect(columns(container).map((c) => veilOf(c)?.style.height)).toEqual(Array(7).fill("100%"));
  });

  it("the heads of past days are dimmed, today's and later ones are not", async () => {
    await show();
    const heads = screen.getAllByRole("button").filter((b) => b.className.includes("dayHead"));
    expect(heads.filter((h) => h.className.includes("pastDay")).map((h) => h.textContent)).toEqual(["Sun8", "Mon9", "Tue10"]);
  });

  it("weekend days are marked by the language's weekend", async () => {
    const weekendHeads = () =>
      screen.getAllByRole("button").filter((b) => b.className.includes("dayHead")).map((h) => h.className.includes("weekend"));
    await show();
    expect(weekendHeads()).toEqual([true, false, false, false, false, false, true]);
    cleanup();
    setLang("ar");
    await show();
    // Saturday to Friday: the weekend is the first and the last day, not Saturday and Sunday
    expect(weekendHeads()).toEqual([true, false, false, false, false, false, true]);
  });

  it("the now line crosses the week at the current minute, bright over today; the hours column shows the time", async () => {
    const { container } = await show();
    // the faint line lies under the events, the halo over them: two layers
    const [under, over] = container.querySelectorAll<HTMLElement>("[class*=lamp]");
    expect([under.querySelector("[class*=nowLine]"), under.querySelector("[class*=nowHalo]")]).toEqual([expect.anything(), null]);
    expect([over.querySelector("[class*=nowLine]"), over.querySelector("[class*=nowHalo]")]).toEqual([null, expect.anything()]);
    expect(over.className).toContain("lampGlow");
    for (const lamp of [under, over]) {
      expect(lamp.getAttribute("aria-hidden")).toBe("true");
      expect(lamp.style.getPropertyValue("--now-top")).toBe(pct(12 * 60));
      expect(lamp.style.getPropertyValue("--today-from")).toBe(`${(3 / 7) * 100}%`);
      expect(lamp.style.getPropertyValue("--today-to")).toBe(`${(4 / 7) * 100}%`);
      expect(lamp.style.insetInlineStart).toBe("56px");
    }
    const badge = container.querySelector<HTMLElement>("[class*=nowBadge]") as HTMLElement;
    expect(badge.textContent).toBe("12:00");
    expect(badge.style.getPropertyValue("--now-top")).toBe(pct(12 * 60));
    expect(badge.parentElement?.className).toContain("hours");
    // the hours read out by a screen reader stay the hours
    expect(badge.getAttribute("aria-hidden")).toBe("true");
  });

  it("in the day view the bright part is the whole line; with a second zone the time stays by the system hours", async () => {
    const day = await show({ view: "day", secondZone: onTheHour });
    const lamp = day.container.querySelector<HTMLElement>("[class*=lamp]") as HTMLElement;
    expect([lamp.style.getPropertyValue("--today-from"), lamp.style.getPropertyValue("--today-to")]).toEqual(["0%", "100%"]);
    expect(lamp.style.insetInlineStart).toBe("112px");
    const badges = day.container.querySelectorAll("[class*=nowBadge]");
    expect(badges).toHaveLength(1);
    expect(badges[0].parentElement?.className).not.toContain("secondHours");
    cleanup();
    const wide = await show({ view: "day", secondZone: offTheHour });
    expect(wide.container.querySelector<HTMLElement>("[class*=lamp]")?.style.insetInlineStart).toBe("144px");
  });

  it("a week without today has no now line and no time in the hours column", async () => {
    const { scope, container } = await show();
    await allSettled(dateSelected, { scope, params: new Date(2026, 10, 18) });
    expect(container.querySelector("[class*=lamp]")).toBeNull();
    expect(container.querySelector("[class*=nowBadge]")).toBeNull();
    expect(container.querySelector("[class*=nowSegment]")).toBeNull();
  });
});

// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { allSettled, fork, type Scope } from "effector";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { $status, fetchStatusFx } from "@/model/auth";
import { fetchCalendarsFx } from "@/model/calendars";
import { actionFailed, fetchEventsFx } from "@/model/events";
import { freeSlotsRequested } from "@/model/free";
import { $cursor, $now, dateSelected, viewChanged } from "@/model/view";
import type { CalendarEvent } from "@/shared/api/types";
import { setLang } from "@/shared/i18n";
import { formatTime } from "@/shared/lib/date";
import { displayTime } from "@/shared/lib/time-input";
import { CALENDARS, ME, appScope, event, renderIn } from "./app-scope.test-utils";
import { FreeSlotsButton } from "./FreeSlots";
import popupCss from "./Popup.module.css";
import freeCss from "./FreeSlots.module.css";

vi.hoisted(() => {
  window.ResizeObserver ??= class {
    observe() {}
    disconnect() {}
  } as never;
});

const mocks = vi.hoisted(() => ({ copyText: vi.fn(async (_text: string) => true) }));
vi.mock("@/shared/lib/clipboard", () => ({ copyText: mocks.copyText }));

// Wed, November 11, 2026, 12:00; the English week on screen is Sunday 8 – Saturday 14
const NOW = new Date(2026, 10, 11, 12, 0);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  setLang("en");
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
  setLang("ru");
});

const at = (d: number, h: number, m = 0) => new Date(2026, 10, d, h, m);
const busy = (key: string, start: Date, end: Date) => event({ key, id: key, title: key, start, end });

const show = async (events: CalendarEvent[] = [], handlers: [unknown, unknown][] = []) => {
  const scope = await appScope({ events, values: [[$now, NOW]], handlers });
  await allSettled(viewChanged, { scope, params: "week" });
  await allSettled(dateSelected, { scope, params: at(11, 0) });
  renderIn(scope, <FreeSlotsButton />);
  return scope;
};

const open = () => fireEvent.click(screen.getByRole("button", { name: "Free time" }));
/** the hours fields, "from" and "to": text fields that show the time as the app does */
const hourFields = () => screen.getAllByRole("textbox").filter((el) => el instanceof HTMLInputElement) as HTMLInputElement[];
/** "HH:MM" as the hours fields show it: "9:00 AM" in the US region of these tests */
const shown = (...keys: string[]) => keys.map(displayTime);
const days = () => within(screen.getByRole("list", { name: "Free time" })).getAllByRole("listitem");
const lines = () => [screen.getByText(/^When I'm free \(/).textContent, ...days().map((day) => day.textContent)];
const copy = () => screen.getByRole("button", { name: /^Cop/ }) as HTMLButtonElement;
const range = (a: Date, b: Date) => `${formatTime(a)}–${formatTime(b)}`;

describe("free time", () => {
  it("a screen reader is told how many days have free time, and that they are copied", async () => {
    await show();
    open();
    const told = () => screen.getByRole("dialog").querySelector("span[aria-live]")?.textContent;
    expect(told()).toBe(`Results: ${days().length}`);
    await act(async () => void fireEvent.click(copy()));
    expect(told()).toBe("Copied");
    cleanup();
    await show([11, 12, 13].map((d) => busy(String(d), at(d, 7), at(d, 22))));
    open();
    expect(told()).toBe("");
    cleanup();
    await show();
    open();
    fireEvent.change(hourFields()[0], { target: { value: "wrong" } });
    expect(told()).toBe("");
    cleanup();
    let slow = false;
    const scope = await show([], [[fetchEventsFx, async ({ id }: { id: number }) => (slow ? new Promise(() => {}) : { events: [], failed: [], lost: false, id })]]);
    slow = true;
    void allSettled(dateSelected, { scope, params: new Date(2027, 2, 3) });
    await act(async () => {});
    open();
    expect(screen.getByText("Loading…")).toBeTruthy();
    expect(told()).toBe("");
  });

  it("each of the hours has a name of its own", async () => {
    await show();
    open();
    const hours = within(screen.getByRole("group", { name: "Hours" }));
    expect([hours.getByRole("textbox", { name: "Start time" }), hours.getByRole("textbox", { name: "End time" })]).toEqual(hourFields());
  });

  it("is counted while the bar shows that an action failed", async () => {
    const scope = await show();
    await act(() => allSettled(actionFailed, { scope, params: "Couldn't delete the event" }));
    open();
    expect(lines().length).toBeGreaterThan(0);
    expect(copy().disabled).toBe(false);
  });

  it("the clock button opens it; the cross, Esc and a click beside it close it", async () => {
    await show();
    const button = screen.getByRole("button", { name: "Free time" });
    expect(button.title).toBe("Free time");
    expect(screen.queryByRole("dialog")).toBeNull();
    for (const close of [
      () => fireEvent.click(screen.getByRole("button", { name: "Close" })),
      () => fireEvent.keyDown(window, { key: "Escape" }),
      () => fireEvent.mouseDown(screen.getByRole("dialog").parentElement as HTMLElement),
    ]) {
      open();
      fireEvent.keyDown(window, { key: "Enter" });
      fireEvent.mouseDown(screen.getByRole("dialog"));
      expect(screen.getByRole("dialog", { name: "Free time" }).getAttribute("aria-modal")).toBe("true");
      close();
      expect(screen.queryByRole("dialog")).toBeNull();
    }
  });

  it("the command menu's Free time opens it too; not after the button is gone", async () => {
    await show();
    act(() => freeSlotsRequested());
    expect(screen.getByRole("dialog")).toBeTruthy();
    cleanup();
    act(() => freeSlotsRequested());
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("from now to the end of the work day, the weekdays left on screen, around busy time", async () => {
    await show([busy("call", at(12, 10), at(12, 11))]);
    open();
    expect(lines()[0]).toMatch(/^When I'm free \(/);
    expect(lines().slice(1)).toEqual([
      `Wed, November 11: ${range(at(11, 12), at(11, 18))}`,
      `Thu, November 12: ${range(at(12, 9), at(12, 10))} and ${range(at(12, 11), at(12, 18))}`,
      `Fri, November 13: ${range(at(13, 9), at(13, 18))}`,
    ]);
  });

  it("shows each day as a row with its times in the free green", async () => {
    await show([busy("call", at(12, 10), at(12, 11))]);
    open();
    const times = days().map((day) => day.querySelector(`.${freeCss.times}`)?.textContent);
    expect(times).toEqual([
      range(at(11, 12), at(11, 18)),
      `${range(at(12, 9), at(12, 10))} and ${range(at(12, 11), at(12, 18))}`,
      range(at(13, 9), at(13, 18)),
    ]);
  });

  it("hours, the shortest gap and weekends change the list and are remembered", async () => {
    await show([busy("call", at(12, 10), at(12, 11))]);
    open();
    const [from, to] = hourFields();
    expect([from.value, to.value]).toEqual(shown("09:00", "18:00"));
    fireEvent.change(from, { target: { value: "10:00" } });
    fireEvent.change(to, { target: { value: "17:30" } });
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "120" } });
    expect(lines()).toContain(`Thu, November 12: ${range(at(12, 11), at(12, 17, 30))}`);
    fireEvent.click(screen.getByRole("checkbox", { name: "Include weekends" }));
    expect(lines().at(-1)).toBe(`Sat, November 14: ${range(at(14, 10), at(14, 17, 30))}`);
    expect(JSON.parse(localStorage.getItem("calm.freeSlots") ?? "{}")).toEqual({ from: 600, to: 1050, minLength: 120, weekends: true });
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    open();
    expect((screen.getByRole("combobox") as HTMLSelectElement).value).toBe("120");
    expect((screen.getByRole("checkbox", { name: "Include weekends" }) as HTMLInputElement).checked).toBe(true);
  });

  it("the shortest gap offers 15 minutes to 2 hours", async () => {
    await show();
    open();
    expect([...(screen.getByRole("combobox") as HTMLSelectElement).options].map((o) => o.text)).toEqual([
      "15 min",
      "30 min",
      "60 min",
      "90 min",
      "120 min",
    ]);
  });

  it.each([
    ["from", "25:00", "25:00"],
    ["to", "", ""],
    ["from", "19:00", "7:00 PM"],
    ["to", "09:00", "9:00 AM"],
  ])("a wrong hour %s %j stays in the field with an explanation in place of the list, and is not remembered", async (name, text, left) => {
    for (const events of [[], [busy("a", at(11, 9), at(11, 18)), busy("b", at(12, 9), at(12, 18)), busy("c", at(13, 9), at(13, 18))]]) {
      await show(events);
      open();
      const field = hourFields()[name === "from" ? 0 : 1];
      const before = field.value;
      fireEvent.change(field, { target: { value: text } });
      fireEvent.blur(field);
      expect(field.value.replace(/\s/g, " ")).toBe(left);
      expect(screen.getByRole("status").textContent).toBe("Check the date and time");
      expect(screen.queryByRole("textbox", { name: "Free time" })).toBeNull();
      expect(copy().disabled).toBe(true);
      expect(screen.queryByRole("button", { name: "Show the next days" })).toBeNull();
      expect(JSON.parse(localStorage.getItem("calm.freeSlots") ?? '{"from":540,"to":1080}')).toMatchObject({ from: 540, to: 1080 });
      fireEvent.change(field, { target: { value: before } });
      expect(screen.queryByText("Check the date and time")).toBeNull();
      cleanup();
      localStorage.clear();
    }
  });

  it("hours typed to a wrong end are not remembered in part; the hours before and the other choices are", async () => {
    await show();
    open();
    const [from, to] = hourFields();
    const typeIn = (field: HTMLInputElement, ...texts: string[]) => {
      act(() => field.focus());
      for (const text of texts) fireEvent.change(field, { target: { value: text } });
    };
    const remembered = () => JSON.parse(localStorage.getItem("calm.freeSlots") ?? "null");
    typeIn(from, "1", "10", "10:00");
    expect(remembered()).toMatchObject({ from: 600, to: 1080 });
    typeIn(to, "1", "17", "17:00");
    expect(remembered()).toMatchObject({ from: 600, to: 1020 });
    typeIn(from, "1", "19", "19:00");
    expect(remembered()).toMatchObject({ from: 600, to: 1020 });
    typeIn(to, "1", "18", "18:30");
    fireEvent.click(screen.getByRole("checkbox", { name: "Include weekends" }));
    expect(remembered()).toMatchObject({ from: 600, to: 1020, weekends: true });
    typeIn(to, "2", "20", "20:00");
    expect(remembered()).toMatchObject({ from: 1140, to: 1200 });
  });

  it.each([
    ["the start past the end, then a later end", [[0, "19:00"], [1, "21:00"]], "7:00 PM 9:00 PM", [1140, 1260]],
    ["the end before the start, then an earlier start", [[1, "08:00"], [0, "07:00"]], "7:00 AM 8:00 AM", [420, 480]],
    ["a wrong start, then an end", [[0, "25:00"], [1, "17:00"]], "25:00 5:00 PM", null],
    ["a wrong end, then a start", [[1, "25:00"], [0, "10:00"]], "10:00 AM 25:00", null],
    ["a wrong start, then an end, then a right start", [[0, "x"], [1, "17:00"], [0, "10:00"]], "10:00 AM 5:00 PM", [600, 1020]],
  ] as [string, [number, string][], string, [number, number] | null][])("%s: the list and what is remembered follow the hours on screen", async (_, typed, onScreen, remembered) => {
    await show();
    open();
    for (const [index, text] of typed) {
      const field = hourFields()[index];
      act(() => field.focus());
      fireEvent.input(field, { target: { value: text } });
      act(() => field.blur());
    }
    expect(hourFields().map((el) => el.value.replace(/\s/g, " ")).join(" ")).toBe(onScreen);
    expect(screen.queryByText("Check the date and time") === null).toBe(remembered !== null);
    if (!remembered) return;
    expect(JSON.parse(localStorage.getItem("calm.freeSlots") ?? "{}")).toMatchObject({ from: remembered[0], to: remembered[1] });
    expect(lines().at(-1)).toContain(range(new Date(2026, 10, 13, 0, remembered[0]), new Date(2026, 10, 13, 0, remembered[1])));
  });

  it("hours chosen in the list on the way to a wrong one are not remembered either", async () => {
    await show();
    open();
    fireEvent.click(screen.getAllByRole("button", { name: "Choose a time" })[0]);
    const chosen = () => (document.activeElement as HTMLElement).textContent;
    expect(chosen()).toBe("9");
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "ArrowUp" });
    expect(chosen()).toBe("8");
    fireEvent.click(screen.getByRole("option", { name: "PM" }));
    expect(screen.getByRole("status").textContent).toBe("Check the date and time");
    fireEvent.click(screen.getByRole("checkbox", { name: "Include weekends" }));
    expect(JSON.parse(localStorage.getItem("calm.freeSlots") ?? "{}")).toMatchObject({ from: 540, to: 1080, weekends: true });
  });

  it("broken saved choices fall back to the usual ones", async () => {
    localStorage.setItem("calm.freeSlots", JSON.stringify({ from: 1000, to: 500, minLength: 45, weekends: "yes" }));
    await show();
    open();
    const [from, to] = hourFields();
    expect([from.value, to.value]).toEqual(shown("09:00", "18:00"));
    expect((screen.getByRole("combobox") as HTMLSelectElement).value).toBe("30");
    expect((screen.getByRole("checkbox") as HTMLInputElement).checked).toBe(false);
    cleanup();
    localStorage.setItem("calm.freeSlots", JSON.stringify({ from: -5, to: 2000, minLength: 15, weekends: true }));
    await show();
    open();
    const [f2, t2] = hourFields();
    expect([f2.value, t2.value]).toEqual(shown("09:00", "18:00"));
    expect((screen.getByRole("combobox") as HTMLSelectElement).value).toBe("15");
    expect((screen.getByRole("checkbox") as HTMLInputElement).checked).toBe(true);
  });

  it("Copy copies the text and says so until the next change", async () => {
    await show();
    open();
    expect(copy().textContent).toBe("Copy");
    await act(async () => void fireEvent.click(copy()));
    expect(mocks.copyText).toHaveBeenCalledWith(lines().join("\n"));
    expect(copy().textContent).toBe("Copied");
    fireEvent.click(screen.getByRole("checkbox", { name: "Include weekends" }));
    expect(copy().textContent).toBe("Copy");
  });

  it("no free time: says why, offers the next days, nothing to copy", async () => {
    const scope = await show([busy("a", at(11, 12), at(11, 18)), busy("b", at(12, 9), at(12, 18)), busy("c", at(13, 9), at(13, 18))]);
    open();
    expect(screen.getByRole("status").textContent).toBe("No free time No free time left in these hours on the days on screen.");
    expect(screen.queryByRole("list")).toBeNull();
    expect(copy().disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Show the next days" }));
    expect(scope.getState($cursor)).toEqual(at(18, 0));
  });

  it("with free time there is no Show the next days", async () => {
    await show();
    open();
    expect(screen.queryByRole("button", { name: "Show the next days" })).toBeNull();
    expect(copy().disabled).toBe(false);
  });

  it("while the days load it waits instead of calling them free", async () => {
    const status = { clientSource: "build" as const, accounts: [{ email: ME, signedIn: true, features: [] }] };
    const scope: Scope = fork({
      values: [[$status, status], [$now, NOW]] as never,
      handlers: [
        [fetchStatusFx, async () => status],
        [fetchCalendarsFx, async () => ({ calendars: CALENDARS, failed: [], lost: [] })],
        [fetchEventsFx, () => new Promise(() => {})],
      ] as never,
    });
    void allSettled(fetchCalendarsFx, { scope, params: { accounts: [ME], id: 1 } });
    await act(async () => {});
    renderIn(scope, <FreeSlotsButton />);
    open();
    expect(screen.getByRole("status").textContent).toBe("Loading…");
    expect(copy().disabled).toBe(true);
    expect(screen.queryByRole("button", { name: "Show the next days" })).toBeNull();
  });

  it("days that failed to load are not called free", async () => {
    await show([], [[fetchEventsFx, async ({ id }: { id: number }) => ({ events: [], failed: ["Work"], lost: false, id })]]);
    open();
    expect(screen.getByRole("status").textContent).toBe("Couldn't load calendars: Work");
    expect(copy().disabled).toBe(true);
  });
});

describe("saved choices", () => {
  const saved = (o: object) => localStorage.setItem("calm.freeSlots", JSON.stringify(o));
  const times = () => hourFields().map((i) => i.value);

  it("valid hours are kept, from midnight to midnight included", async () => {
    saved({ from: 600, to: 1020, minLength: 60, weekends: false });
    await show();
    open();
    expect(times()).toEqual(shown("10:00", "17:00"));
    cleanup();
    saved({ from: 0, to: 1440, minLength: 60, weekends: false });
    await show();
    open();
    expect(times()).toEqual(shown("00:00", "00:00"));
    expect(lines()[1]).toMatch(/^Wed, November 11: 12:00 PM–12:00 AM/);
  });

  it("hours that are not numbers, or an empty day, fall back to the usual ones", async () => {
    saved({ from: "600", to: 1020 });
    await show();
    open();
    expect(times()).toEqual(shown("09:00", "17:00"));
    cleanup();
    saved({ from: 600, to: 600 });
    await show();
    open();
    expect(times()).toEqual(shown("09:00", "18:00"));
  });
});

describe("the free time popup", () => {
  const dialog = () => screen.getByRole("dialog", { name: "Free time" });

  const placeButton = (x: number, y: number) => {
    const button = screen.getByRole("button", { name: "Free time" });
    button.getBoundingClientRect = () => ({ x, y, width: 34, height: 34, top: y, left: x, right: x + 34, bottom: y + 34, toJSON: () => ({}) });
  };

  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(440);
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(500);
    Object.assign(window, { innerWidth: 1280, innerHeight: 800 });
  });
  afterEach(() => vi.restoreAllMocks());

  it("hangs under its button over a calendar that is not dimmed", async () => {
    await show();
    placeButton(900, 16);
    open();
    expect([dialog().style.left, dialog().style.top, dialog().style.maxHeight]).toEqual(["494px", "58px", "730px"]);
    expect([dialog().classList.contains(popupCss.beside), dialog().parentElement?.classList.contains(popupCss.clear)]).toEqual([true, true]);
  });

  it("stays in the middle over a dimmed calendar when there is no room under the button", async () => {
    await show();
    placeButton(900, 400);
    open();
    expect([dialog().style.top, dialog().style.maxHeight]).toEqual(["", ""]);
    expect([dialog().classList.contains(popupCss.beside), dialog().parentElement?.classList.contains(popupCss.clear)]).toEqual([false, false]);
  });

  it("opened from Ctrl+K hangs under its button too", async () => {
    const scope = await show();
    placeButton(900, 16);
    await act(() => allSettled(freeSlotsRequested, { scope }));
    expect(dialog().style.top).toBe("58px");
  });
});

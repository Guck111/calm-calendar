// @vitest-environment jsdom
// The time field: shows the app's format, takes a time typed in any of them, arrows step through the day
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { saveFormatSetting, setFormat, setLang } from "../shared/i18n";
import { TimeField } from "./TimeField";
import s from "./TimeField.module.css";
import { renderRedrawn } from "./redraw.test-utils";
import { inFieldPopup } from "./useFieldPopup";

const plain = (s: string) => s.replace(/\s/g, " ");

/** A form that keeps what the field gives it, as the event form does */
const Form = ({ start, step, onChange }: { start: string; step?: number; onChange: (v: string) => void }) => {
  const [value, setValue] = useState(start);
  return (
    <TimeField
      aria-label="Start time"
      value={value}
      step={step}
      onChange={(v) => {
        onChange(v);
        setValue(v);
      }}
    />
  );
};

const show = (start = "09:00", step?: number) => {
  const changes = vi.fn();
  renderRedrawn(() => <Form start={start} step={step} onChange={changes} />);
  const field = screen.getByRole("textbox", { name: "Start time" }) as HTMLInputElement;
  return { field, changes };
};
const type = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });

beforeEach(() => setLang("en", "en-US"));
afterEach(() => {
  cleanup();
  document.documentElement.dir = "ltr";
  vi.restoreAllMocks();
  setLang("ru");
  setFormat({ weekStart: "system", timeFormat: "system" });
});

describe("time field", () => {
  it("shows the time in the region's format or the chosen one", () => {
    expect(plain(show("21:05").field.value)).toBe("9:05 PM");
    cleanup();
    setFormat({ timeFormat: "24h" });
    expect(show("21:05").field.value).toBe("21:05");
  });

  it("Enter on typing that is not a time leaves it there, and the form keeps the time from before", () => {
    const { field, changes } = show();
    field.focus();
    type(field, "11");
    type(field, "11x");
    fireEvent.keyDown(field, { key: "Enter" });
    expect(changes).toHaveBeenLastCalledWith("09:00");
    expect([field.value, field.checkValidity()]).toEqual(["11x", false]);
  });

  it("each typed text that reads as a time goes to the form; the field keeps what was typed until it is left", () => {
    const { field, changes } = show();
    type(field, "2");
    expect(changes).toHaveBeenLastCalledWith("02:00");
    type(field, "21");
    type(field, "21:3");
    type(field, "21:30");
    expect(changes.mock.calls.map(([v]) => v)).toEqual(["02:00", "21:00", "21:03", "21:30"]);
    expect(field.value).toBe("21:30");
    fireEvent.blur(field);
    expect(plain(field.value)).toBe("9:30 PM");
  });

  it("AM and PM can be typed in a 24-hour format too", () => {
    setFormat({ timeFormat: "24h" });
    const { field, changes } = show();
    type(field, "9:15 pm");
    fireEvent.blur(field);
    expect(changes).toHaveBeenLastCalledWith("21:15");
    expect(field.value).toBe("21:15");
  });

  it("what is not a time goes nowhere and stays in the field, wrong", () => {
    const { field, changes } = show("10:00");
    type(field, "");
    type(field, "25:00");
    type(field, "noon");
    expect(changes).not.toHaveBeenCalled();
    fireEvent.blur(field);
    expect([field.value, field.validationMessage, field.getAttribute("aria-invalid")]).toEqual(["noon", "Check the date and time", "true"]);
    type(field, "noo");
    type(field, "11");
    expect([field.validationMessage, field.getAttribute("aria-invalid")]).toEqual(["", null]);
  });

  it("typing that ends in something that is not a time gives the form the time from before the typing", () => {
    const { field, changes } = show("10:00");
    fireEvent.focus(field);
    for (const text of ["1", "11", "117", "1170"]) type(field, text);
    expect(changes.mock.calls.map(([v]) => v)).toEqual(["01:00", "11:00", "01:17", "10:00"]);
    fireEvent.blur(field);
    expect(changes).toHaveBeenCalledTimes(4);
    expect(field.value).toBe("1170");
  });

  it("the same time as before is not a change", () => {
    const { field, changes } = show("10:00");
    type(field, "10");
    type(field, "10:00 am");
    expect(changes).not.toHaveBeenCalled();
  });

  it("the arrows move the time by the step, Shift by an hour, around midnight too", () => {
    const { field, changes } = show("23:52", 5);
    fireEvent.keyDown(field, { key: "ArrowUp" });
    expect(changes).toHaveBeenLastCalledWith("23:55");
    fireEvent.keyDown(field, { key: "ArrowUp" });
    expect(changes).toHaveBeenLastCalledWith("00:00");
    fireEvent.keyDown(field, { key: "ArrowDown" });
    expect(changes).toHaveBeenLastCalledWith("23:55");
    fireEvent.keyDown(field, { key: "ArrowUp", shiftKey: true });
    expect(changes).toHaveBeenLastCalledWith("00:55");
    fireEvent.keyDown(field, { key: "ArrowDown", shiftKey: true });
    fireEvent.keyDown(field, { key: "ArrowDown", shiftKey: true });
    expect(changes).toHaveBeenLastCalledWith("22:55");
    expect(plain(field.value)).toBe("10:55 PM");
  });

  it("the arrows start from what is typed, and other keys are left to the browser", () => {
    const { field, changes } = show("09:00", 5);
    type(field, "14:");
    fireEvent.keyDown(field, { key: "ArrowUp" });
    expect(changes).toHaveBeenLastCalledWith("14:05");
    expect(plain(field.value)).toBe("2:05 PM");
    const enter = fireEvent.keyDown(field, { key: "Enter" });
    expect(enter).toBe(true);
  });
});

describe("the clock and its list", () => {
  const clock = () => screen.getByRole("button", { name: "Choose a time" });
  const list = (name: string) => screen.getByRole("listbox", { name });
  const options = (name: string) => [...list(name).querySelectorAll('[role="option"]')].map((o) => plain(o.textContent ?? ""));
  const chosen = (name: string) => plain(list(name).querySelector('[aria-selected="true"]')?.textContent ?? "");
  const option = (name: string, text: string) =>
    [...list(name).querySelectorAll<HTMLElement>('[role="option"]')].find((o) => plain(o.textContent ?? "") === text)!;

  it("the clock opens hours, minutes by the step and AM and PM, with the time chosen in each", () => {
    show("21:05", 5);
    expect(screen.queryByRole("listbox")).toBeNull();
    fireEvent.click(clock());
    expect(clock().getAttribute("aria-expanded")).toBe("true");
    expect(options("Hours")).toEqual(["12", "1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11"]);
    expect(options("Minutes")).toEqual(["00", "05", "10", "15", "20", "25", "30", "35", "40", "45", "50", "55"]);
    expect(options("AM / PM")).toEqual(["AM", "PM"]);
    expect([chosen("Hours"), chosen("Minutes"), chosen("AM / PM")]).toEqual(["9", "05", "PM"]);
    fireEvent.click(clock());
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("24 hours: no AM and PM, a minute off the step is still in the list", () => {
    setFormat({ timeFormat: "24h" });
    show("21:07", 5);
    fireEvent.click(clock());
    expect(options("Hours")).toHaveLength(24);
    expect(options("Hours").slice(0, 3)).toEqual(["00", "01", "02"]);
    expect(options("Minutes").slice(0, 3)).toEqual(["00", "05", "07"]);
    expect(screen.queryByRole("listbox", { name: "AM / PM" })).toBeNull();
  });

  it("a click chooses that part at once and the list stays open; a press elsewhere closes it", () => {
    const { field, changes } = show("09:00", 5);
    fireEvent.click(clock());
    fireEvent.click(option("Hours", "2"));
    expect(changes).toHaveBeenLastCalledWith("02:00");
    fireEvent.click(option("AM / PM", "PM"));
    expect(changes).toHaveBeenLastCalledWith("14:00");
    fireEvent.click(option("Minutes", "45"));
    expect(changes).toHaveBeenLastCalledWith("14:45");
    expect(plain(field.value)).toBe("2:45 PM");
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("from the keyboard: Alt+Down opens, arrows choose and move between columns, Enter closes into the field", () => {
    const { field, changes } = show("09:00", 5);
    field.focus();
    fireEvent.keyDown(field, { key: "ArrowDown", altKey: true });
    expect(document.activeElement?.textContent).toBe("9");
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(changes).toHaveBeenLastCalledWith("10:00");
    fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
    expect(document.activeElement?.textContent).toBe("00");
    fireEvent.keyDown(document.activeElement!, { key: "End" });
    expect(changes).toHaveBeenLastCalledWith("10:55");
    fireEvent.keyDown(document.activeElement!, { key: "Enter" });
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(document.activeElement).toBe(field);
  });

  it("Esc brings back the time the list opened with and goes no further than the list", () => {
    const outside = vi.fn();
    window.addEventListener("keydown", outside);
    const { field, changes } = show("09:00", 5);
    fireEvent.keyDown(field, { key: "F4" });
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(changes.mock.calls.map(([v]) => v)).toEqual(["10:00", "09:00"]);
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(document.activeElement).toBe(field);
    expect(outside.mock.calls.filter(([e]) => (e as KeyboardEvent).key === "Escape")).toHaveLength(0);
    window.removeEventListener("keydown", outside);
  });

  it("in a language that writes AM and PM first, that column comes first", () => {
    setLang("ja", "ja-JP");
    setFormat({ timeFormat: "12h" });
    render(<TimeField aria-label="t" value="21:05" onChange={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "時刻を選択" }));
    expect(screen.getAllByRole("listbox").map((l) => l.getAttribute("aria-label"))).toEqual(["午前 / 午後", "時", "分"]);
  });

  it("after Esc the time it brought back is the one typing that is not a time returns to", () => {
    const { field, changes } = show("10:00", 5);
    field.focus();
    fireEvent.keyDown(field, { key: "ArrowDown", altKey: true });
    fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(document.activeElement).toBe(field);
    type(field, "zz");
    fireEvent.blur(field);
    expect(changes.mock.calls.map(([v]) => v)).toEqual(["10:05", "10:00"]);
  });

  it("opening the list after typing that is not a time brings back the time from before the typing", () => {
    const { field, changes } = show("10:00", 5);
    fireEvent.focus(field);
    for (const text of ["1", "11", "117", "1170"]) type(field, text);
    fireEvent.keyDown(field, { key: "F4" });
    expect(changes).toHaveBeenLastCalledWith("10:00");
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    fireEvent.blur(field);
    expect(changes).toHaveBeenLastCalledWith("10:00");
    expect(plain(field.value)).toBe("10:00 AM");
  });

  it("the focus leaving for another field closes the list", () => {
    render(<input aria-label="next" />);
    show("10:00", 5);
    fireEvent.click(clock());
    expect(screen.getAllByRole("listbox")).toHaveLength(3);
    act(() => screen.getByRole("textbox", { name: "next" }).focus());
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("the clock closes its open list and gives the focus back to the field", () => {
    const { field } = show("10:00", 5);
    fireEvent.click(clock());
    expect(document.activeElement?.getAttribute("role")).toBe("option");
    fireEvent.click(clock());
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(document.activeElement).toBe(field);
  });

  it("a disabled field has a disabled clock", () => {
    render(<TimeField aria-label="t" value="09:00" disabled onChange={() => {}} />);
    expect((clock() as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("typing in the time field", () => {
  const clock = () => screen.getByRole("button", { name: "Choose a time" });

  it("a time that was read stays when the list opens or Enter sends the form", () => {
    const { field, changes } = show("09:00", 5);
    type(field, "14:30");
    fireEvent.keyDown(field, { key: "Enter" });
    fireEvent.keyDown(field, { key: "F4" });
    expect(changes.mock.calls).toEqual([["14:30"]]);
    expect(plain(field.value)).toBe("2:30 PM");
    expect(clock().getAttribute("aria-expanded")).toBe("true");
  });

  it("what is not a time gives the form the time from before this typing, not from an earlier one", () => {
    const { field, changes } = show("09:00");
    field.focus();
    type(field, "14:30");
    act(() => field.blur());
    field.focus();
    type(field, "16:45");
    type(field, "x");
    act(() => field.blur());
    expect(changes).toHaveBeenLastCalledWith("14:30");
    expect(field.value).toBe("x");
  });

  it("a time the form changes itself takes the place of what was typed", () => {
    const time = (value: string) => <TimeField aria-label="Start time" value={value} onChange={() => {}} />;
    const { rerender } = render(time("09:00"));
    const field = screen.getByRole("textbox", { name: "Start time" }) as HTMLInputElement;
    type(field, "x");
    rerender(time("09:00"));
    expect(field.value).toBe("x");
    rerender(time("10:00"));
    expect([plain(field.value), field.checkValidity()]).toEqual(["10:00 AM", true]);
  });

  it("the arrows start from the typed time even in a form that has not taken it yet", () => {
    const changes = vi.fn();
    render(<TimeField aria-label="Start time" value="09:00" step={5} onChange={changes} />);
    const field = screen.getByRole("textbox", { name: "Start time" });
    type(field, "14:30");
    fireEvent.keyDown(field, { key: "ArrowUp" });
    expect(changes).toHaveBeenLastCalledWith("14:35");
  });

  it("the keys it answers do nothing else on the page; the others are left to the page and to the typing", () => {
    const { field, changes } = show("09:00", 5);
    for (const key of ["ArrowUp", "ArrowDown", "F4"]) expect([key, fireEvent.keyDown(field, { key })]).toEqual([key, false]);
    fireEvent.click(clock());
    changes.mockClear();
    type(field, "11x");
    for (const event of [{ key: "5" }, { key: "x", altKey: true }]) expect(fireEvent.keyDown(field, event)).toBe(true);
    expect(field.value).toBe("11x");
    expect(changes).not.toHaveBeenCalled();
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("a key the form has already answered is not for the field", () => {
    const changes = vi.fn();
    render(<TimeField aria-label="Start time" value="09:00" onChange={changes} onKeyDown={(e) => e.preventDefault()} />);
    const field = screen.getByRole("textbox", { name: "Start time" });
    fireEvent.keyDown(field, { key: "ArrowUp" });
    fireEvent.keyDown(field, { key: "F4" });
    expect(changes).not.toHaveBeenCalled();
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("has no spelling marks", () => {
    expect(show().field.getAttribute("spellcheck")).toBe("false");
  });
});

describe("the keys and the focus in the list of the time field", () => {
  const clock = () => screen.getByRole("button", { name: "Choose a time" });
  const focused = () => {
    const option = document.activeElement as HTMLElement;
    return [option.closest('[role="listbox"]')?.getAttribute("aria-label"), plain(option.textContent ?? "")];
  };
  const press = (key: string) => fireEvent.keyDown(document.activeElement as HTMLElement, { key });
  const popup = () => screen.getByRole("application", { name: "Choose a time" });

  it("the clock is not a Tab stop and takes no focus from the field", () => {
    show();
    expect(clock().getAttribute("aria-haspopup")).toBe("listbox");
    expect(clock().tabIndex).toBe(-1);
    expect(fireEvent.mouseDown(clock())).toBe(false);
  });

  it("up, down, Home and End choose within the column and stop at its ends", () => {
    const { changes } = show("09:00", 5);
    fireEvent.click(clock());
    for (const key of ["ArrowUp", "ArrowDown", "Home", "ArrowUp", "End", "ArrowDown"]) expect([key, press(key)]).toEqual([key, false]);
    expect(changes.mock.calls.map(([v]) => v)).toEqual(["08:00", "09:00", "00:00", "11:00"]);
    expect(focused()).toEqual(["Hours", "11"]);
  });

  it("left and right go through the columns and stop at the outer ones", () => {
    show("21:05", 5);
    fireEvent.click(clock());
    const walk = ["ArrowLeft", "ArrowRight", "ArrowRight", "ArrowRight", "ArrowLeft", "ArrowLeft"].map((key) => {
      press(key);
      return focused()[0];
    });
    expect(walk).toEqual(["Hours", "Minutes", "AM / PM", "AM / PM", "Minutes", "Hours"]);
  });

  it("in right-to-left the side arrows swap", () => {
    document.documentElement.dir = "rtl";
    show("21:05", 5);
    fireEvent.click(clock());
    expect(popup().getAttribute("dir")).toBe("rtl");
    press("ArrowLeft");
    expect(focused()).toEqual(["Minutes", "05"]);
    press("ArrowRight");
    expect(focused()).toEqual(["Hours", "9"]);
  });

  it("Tab closes it into the field and goes on from there", () => {
    const { field } = show();
    fireEvent.click(clock());
    expect(press("Tab")).toBe(true);
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(document.activeElement).toBe(field);
  });

  it("another key is left to the page", () => {
    const outer = vi.fn();
    window.addEventListener("keydown", outer);
    show();
    fireEvent.click(clock());
    expect(press("x")).toBe(true);
    expect(outer).toHaveBeenCalledTimes(1);
    window.removeEventListener("keydown", outer);
  });

  it("a click on an option takes the focus there, a press on the list's gaps does not move it", () => {
    show("09:00", 5);
    fireEvent.click(clock());
    fireEvent.click(popup().querySelectorAll('[role="listbox"]')[1].querySelector('[data-value="45"]') as HTMLElement);
    expect(focused()).toEqual(["Minutes", "45"]);
    expect(fireEvent.mouseDown(popup())).toBe(false);
  });

  it("the chosen option of each column stands out and is its only Tab stop", () => {
    show("21:05", 5);
    fireEvent.click(clock());
    const options = [...popup().querySelectorAll<HTMLElement>('[role="option"]')];
    const chosen = options.filter((o) => o.getAttribute("aria-selected") === "true");
    expect(chosen.map((o) => o.textContent)).toEqual(["9", "05", "PM"]);
    expect(options.filter((o) => o.classList.contains(s.selected))).toEqual(chosen);
    expect(options.filter((o) => o.tabIndex >= 0)).toEqual(chosen);
  });

  it("is marked as a part of its field", () => {
    show();
    fireEvent.click(clock());
    expect(inFieldPopup(popup())).toBe(true);
    expect(popup().getAttribute("dir")).toBeNull();
  });

  it("the focus that went to another field stays there", () => {
    render(<input aria-label="next" />);
    show();
    fireEvent.click(clock());
    const next = screen.getByRole("textbox", { name: "next" });
    act(() => next.focus());
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(document.activeElement).toBe(next);
  });

  it("takes the focus only once it stands in place, and no focus scrolls the page", () => {
    const hidden: boolean[] = [];
    const focus = vi.spyOn(HTMLElement.prototype, "focus").mockImplementation(function (this: HTMLElement) {
      hidden.push(this.closest<HTMLElement>('[role="application"]')?.style.visibility === "hidden");
    });
    show("09:00", 5);
    fireEvent.click(clock());
    fireEvent.keyDown(popup().querySelector('[aria-selected="true"]') as HTMLElement, { key: "ArrowDown" });
    fireEvent.click(clock());
    expect(hidden).toEqual([false, false, false]);
    expect(focus.mock.calls).toEqual(Array(3).fill([{ preventScroll: true }]));
  });

  it("each column shows its choice in the middle when the list opens, and the next choice wherever it is nearest", () => {
    const scrolled: [string | null, unknown][] = [];
    const scrollIntoView = function (this: Element, where: unknown) {
      scrolled.push([this.textContent, where]);
    };
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { value: scrollIntoView, configurable: true });
    try {
      show("21:05", 5);
      fireEvent.click(clock());
      expect(scrolled).toEqual([["9", { block: "center" }], ["05", { block: "center" }], ["PM", { block: "center" }]]);
      press("ArrowDown");
      expect(scrolled.at(-1)).toEqual(["10", { block: "nearest" }]);
    } finally {
      Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
    }
  });
});

describe("another time format chosen while a time is typed", () => {
  it("the time is written in it", () => {
    const { changes, field } = show("09:00");
    type(field, "9:05 PM");
    saveFormatSetting({ timeFormat: "24h" });
    expect(field.value).toBe("21:05");
    expect(changes.mock.calls).toEqual([["21:05"]]);
  });

  it("the open list keeps the focus when the part that had it is gone", () => {
    const { field } = show("21:05");
    field.focus();
    fireEvent.click(screen.getByRole("button", { name: "Choose a time" }));
    act(() => screen.getByRole("option", { name: "PM" }).focus());
    act(() => saveFormatSetting({ timeFormat: "24h" }));
    expect(document.activeElement).toBe(screen.getByRole("listbox", { name: "Hours" }).querySelector('[aria-selected="true"]'));
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Escape" });
    expect(screen.queryByRole("listbox", { name: "Hours" })).toBeNull();
    expect(document.activeElement).toBe(field);
    localStorage.clear();
  });

  it("the open list moves the focus to the same hour of the new format", () => {
    const { field } = show("21:00");
    field.focus();
    fireEvent.click(screen.getByRole("button", { name: "Choose a time" }));
    expect((document.activeElement as HTMLElement).textContent).toBe("9");
    act(() => saveFormatSetting({ timeFormat: "24h" }));
    expect(document.activeElement).toBe(screen.getByRole("option", { name: "21", selected: true }));
    localStorage.clear();
  });

  it("the open list leaves the focus on the part that has it", () => {
    const { field } = show("21:05");
    field.focus();
    fireEvent.click(screen.getByRole("button", { name: "Choose a time" }));
    const minute = screen.getByRole("listbox", { name: "Minutes" }).querySelector<HTMLElement>('[aria-selected="true"]') as HTMLElement;
    act(() => minute.focus());
    act(() => saveFormatSetting({ timeFormat: "24h" }));
    expect(document.activeElement).toBe(minute);
    localStorage.clear();
  });

  it("a text that is not a time gives way to the time of the form", () => {
    const { changes, field } = show("09:00");
    type(field, "24:30");
    expect(field.validationMessage).not.toBe("");
    saveFormatSetting({ timeFormat: "24h" });
    expect(field.value).toBe("09:00");
    expect(field.validationMessage).toBe("");
    expect(changes).not.toHaveBeenCalled();
    localStorage.clear();
  });
});

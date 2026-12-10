// @vitest-environment jsdom
// The time field: shows the app's format, takes a time typed in any of them, arrows step through the day
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setFormat, setLang } from "../shared/i18n";
import { TimeField } from "./TimeField";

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
  render(<Form start={start} step={step} onChange={changes} />);
  const field = screen.getByRole("textbox", { name: "Start time" }) as HTMLInputElement;
  return { field, changes };
};
const type = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });

beforeEach(() => setLang("en", "en-US"));
afterEach(() => {
  cleanup();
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

  it("Enter on typing that is not a time brings back the time from before", () => {
    const { field, changes } = show();
    field.focus();
    type(field, "11");
    type(field, "11x");
    fireEvent.keyDown(field, { key: "Enter" });
    expect(changes).toHaveBeenLastCalledWith("09:00");
    expect(plain(field.value)).toBe("9:00 AM");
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

  it("what is not a time goes nowhere and gives way to the last time once the field is left", () => {
    const { field, changes } = show("10:00");
    type(field, "");
    type(field, "25:00");
    type(field, "noon");
    expect(changes).not.toHaveBeenCalled();
    fireEvent.blur(field);
    expect(plain(field.value)).toBe("10:00 AM");
  });

  it("typing that ends in something that is not a time brings back the time from before the typing", () => {
    const { field, changes } = show("10:00");
    fireEvent.focus(field);
    for (const text of ["1", "11", "117", "1170"]) type(field, text);
    expect(changes.mock.calls.map(([v]) => v)).toEqual(["01:00", "11:00", "01:17"]);
    fireEvent.blur(field);
    expect(changes).toHaveBeenLastCalledWith("10:00");
    expect(plain(field.value)).toBe("10:00 AM");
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
    fireEvent.keyDown(field, { key: "ArrowDown", shiftKey: true });
    expect(changes).toHaveBeenLastCalledWith("23:00");
    expect(plain(field.value)).toBe("11:00 PM");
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


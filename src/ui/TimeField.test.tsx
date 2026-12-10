// @vitest-environment jsdom
// The time field: shows the app's format, takes a time typed in any of them, arrows step through the day
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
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

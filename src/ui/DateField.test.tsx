// @vitest-environment jsdom
// The date field: shows the region's numeric date, takes one typed in it, opens a calendar that starts the week
// on the chosen day
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { saveFormatSetting, saveLangSetting, setFormat, setLang } from "../shared/i18n";
import { DateField } from "./DateField";
import s from "./DateField.module.css";
import { renderRedrawn } from "./redraw.test-utils";
import { inFieldPopup } from "./useFieldPopup";

/** A form that keeps what the field gives it, as the event form does */
const Form = ({ start, min, optional, onChange }: { start: string; min?: string; optional?: boolean; onChange: (v: string) => void }) => {
  const [value, setValue] = useState(start);
  return (
    <DateField
      aria-label="Start date"
      value={value}
      min={min}
      optional={optional}
      onChange={(v) => {
        onChange(v);
        setValue(v);
      }}
    />
  );
};

const show = (start = "2026-12-10", props: { min?: string; optional?: boolean } = {}) => {
  const changes = vi.fn();
  renderRedrawn(() => <Form start={start} {...props} onChange={changes} />);
  const field = screen.getByRole("textbox", { name: "Start date" }) as HTMLInputElement;
  return { field, changes };
};
const type = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });
const calendar = () => screen.queryByRole("application", { name: "Choose a date" });
const day = (name: string) => within(calendar() as HTMLElement).getByRole("gridcell", { name });
const open = (field: HTMLElement) => {
  field.focus();
  fireEvent.click(screen.getByRole("button", { name: "Choose a date" }));
  return calendar() as HTMLElement;
};
const pressSpace = (el: HTMLElement) => {
  fireEvent.keyDown(el, { key: " " });
  fireEvent.keyUp(el, { key: " " });
};
const chosen = () =>
  within(calendar() as HTMLElement)
    .getAllByRole("gridcell", { selected: true })
    .map((b) => b.getAttribute("aria-label"));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 11, 10, 12));
  setLang("en", "en-US");
});
afterEach(() => {
  cleanup();
  document.documentElement.dir = "ltr";
  vi.restoreAllMocks();
  vi.useRealTimers();
  setLang("ru");
  setFormat({ weekStart: "system", timeFormat: "system" });
});

describe("date field", () => {
  it("shows the date as the region writes it", () => {
    expect(show().field.value).toBe("12/10/2026");
    cleanup();
    setLang("en", "en-GB");
    expect(show().field.value).toBe("10/12/2026");
  });

  it("each typed text that reads as a date goes to the form; the field keeps what was typed until it is left", () => {
    const { field, changes } = show();
    type(field, "1/5");
    type(field, "1/5/2");
    type(field, "1/5/2027");
    expect(changes.mock.calls.map(([v]) => v)).toEqual(["2026-01-05", "2026-12-10", "2027-01-05"]);
    expect(field.value).toBe("1/5/2027");
    fireEvent.blur(field);
    expect(field.value).toBe("01/05/2027");
  });

  it("typing that is not a date stays in the field, wrong, and the form gets back the date from before the typing", () => {
    const { field, changes } = show();
    field.focus();
    type(field, "1/5");
    type(field, "1/5/x");
    expect(changes).toHaveBeenLastCalledWith("2026-12-10");
    fireEvent.blur(field);
    expect([field.value, field.validationMessage, field.getAttribute("aria-invalid")]).toEqual(["1/5/x", "Check the date and time", "true"]);
    type(field, "1/6");
    expect([field.validationMessage, field.getAttribute("aria-invalid")]).toEqual(["", null]);
    fireEvent.blur(field);
    expect(field.value).toBe("01/06/2026");
  });

  it("Enter on typing that is not a date leaves it there, and the form keeps the date from before, not a step on the way", () => {
    const { field, changes } = show();
    field.focus();
    type(field, "11/13/20");
    expect(changes).toHaveBeenLastCalledWith("2020-11-13");
    type(field, "11/13/202");
    fireEvent.keyDown(field, { key: "Enter" });
    expect(changes).toHaveBeenLastCalledWith("2026-12-10");
    expect([field.value, field.checkValidity()]).toEqual(["11/13/202", false]);
  });

  it("a date before the earliest one is not taken", () => {
    const { field, changes } = show("2026-12-10", { min: "2026-12-10" });
    field.focus();
    type(field, "12/9/2026");
    expect(changes).not.toHaveBeenCalled();
    expect(field.checkValidity()).toBe(false);
    fireEvent.keyDown(field, { key: "ArrowDown" });
    expect(changes).not.toHaveBeenCalled();
    fireEvent.blur(field);
    expect(field.value).toBe("12/10/2026");
  });

  it("an optional field can be emptied; a required one cannot", () => {
    const optional = show("2026-12-10", { optional: true });
    type(optional.field, " ");
    expect(optional.changes).toHaveBeenLastCalledWith("");
    fireEvent.blur(optional.field);
    expect(optional.field.value).toBe("");
    cleanup();
    const required = show();
    required.field.focus();
    type(required.field, "");
    expect(required.changes).not.toHaveBeenCalled();
    fireEvent.blur(required.field);
    expect([required.field.value, required.field.checkValidity()]).toEqual(["", false]);
  });

  it("↑ and ↓ move the date by a day, with Shift by a week; an empty field starts from today", () => {
    const { field, changes } = show();
    fireEvent.keyDown(field, { key: "ArrowUp" });
    fireEvent.keyDown(field, { key: "ArrowDown", shiftKey: true });
    expect(changes.mock.calls.map(([v]) => v)).toEqual(["2026-12-11", "2026-12-04"]);
    cleanup();
    const empty = show("", { optional: true });
    fireEvent.keyDown(empty.field, { key: "ArrowUp" });
    expect(empty.changes).toHaveBeenLastCalledWith("2026-12-11");
  });

  it("the calendar shows the month of the date, the week from the chosen first day, today and the chosen day", () => {
    setFormat({ weekStart: "monday" });
    const { field } = show("2026-11-20");
    const popup = open(field);
    expect(popup.textContent).toContain("November 2026");
    expect([...popup.querySelectorAll("[aria-hidden] > span")].map((d) => d.textContent)).toEqual(["M", "T", "W", "T", "F", "S", "S"]);
    // November 2026 begins on a Sunday: the Monday before it opens the grid
    expect(popup.querySelector("[data-day]")?.getAttribute("data-day")).toBe("2026-10-26");
    expect(chosen()).toEqual(["Friday, November 20, 2026"]);
    expect(document.activeElement).toBe(day("Friday, November 20, 2026"));
    cleanup();
    setFormat({ weekStart: "sunday" });
    const popup2 = open(show("2026-11-20").field);
    expect(popup2.querySelector("[data-day]")?.getAttribute("data-day")).toBe("2026-11-01");
  });

  it("a click on a day chooses it, closes the calendar and gives the focus back to the field", () => {
    const { field, changes } = show();
    open(field);
    fireEvent.click(day("Tuesday, December 22, 2026"));
    expect(changes).toHaveBeenLastCalledWith("2026-12-22");
    expect(calendar()).toBeNull();
    expect(document.activeElement).toBe(field);
    expect(field.value).toBe("12/22/2026");
  });

  it("arrows choose at once, Page Up and Page Down go a month, Enter closes", () => {
    const { field, changes } = show();
    const popup = open(field);
    fireEvent.keyDown(popup, { key: "ArrowRight" });
    fireEvent.keyDown(popup, { key: "ArrowDown" });
    fireEvent.keyDown(popup, { key: "PageDown" });
    expect(changes.mock.calls.map(([v]) => v)).toEqual(["2026-12-11", "2026-12-18", "2027-01-18"]);
    expect(popup.textContent).toContain("January 2027");
    expect(document.activeElement).toBe(day("Monday, January 18, 2027"));
    fireEvent.keyDown(popup, { key: "Enter" });
    expect(calendar()).toBeNull();
    expect(document.activeElement).toBe(field);
  });

  it("in right-to-left the side arrows swap", () => {
    document.documentElement.dir = "rtl";
    try {
      const { field, changes } = show();
      fireEvent.keyDown(open(field), { key: "ArrowRight" });
      expect(changes).toHaveBeenLastCalledWith("2026-12-09");
    } finally {
      document.documentElement.dir = "";
    }
  });

  it("Esc closes with the date it opened with and does not reach the form under it", () => {
    const outer = vi.fn();
    window.addEventListener("keydown", outer);
    try {
      const { field, changes } = show();
      const popup = open(field);
      fireEvent.keyDown(popup, { key: "ArrowRight" });
      fireEvent.keyDown(popup, { key: "Escape" });
      expect(changes).toHaveBeenLastCalledWith("2026-12-10");
      expect(calendar()).toBeNull();
      expect(field.value).toBe("12/10/2026");
      expect(outer.mock.calls.filter(([e]) => (e as KeyboardEvent).key === "Escape")).toEqual([]);
    } finally {
      window.removeEventListener("keydown", outer);
    }
  });

  it("Alt+↓ and F4 open the calendar; opening it after typing that is not a date brings back the date first", () => {
    const { field, changes } = show();
    field.focus();
    fireEvent.keyDown(field, { key: "ArrowDown", altKey: true });
    expect(calendar()).not.toBeNull();
    fireEvent.keyDown(calendar() as HTMLElement, { key: "Enter" });
    type(field, "1/5");
    type(field, "nonsense");
    fireEvent.keyDown(field, { key: "F4" });
    expect(changes).toHaveBeenLastCalledWith("2026-12-10");
    expect(chosen()).toEqual(["Thursday, December 10, 2026"]);
  });

  it("days before the earliest one cannot be chosen; the month buttons and Today work", () => {
    const { field, changes } = show("2026-12-10", { min: "2026-12-10" });
    const popup = open(field);
    expect(within(popup).getAllByRole("gridcell").filter((d) => d.getAttribute("aria-disabled") === "true").at(-1)).toBe(day("Wednesday, December 9, 2026"));
    fireEvent.click(day("Wednesday, December 9, 2026"));
    expect(calendar()).not.toBeNull();
    fireEvent.keyDown(popup, { key: "ArrowLeft" });
    expect(changes).not.toHaveBeenCalled();
    expect((screen.getByRole("button", { name: "Previous month" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Next month" }));
    expect(popup.textContent).toContain("January 2027");
    fireEvent.click(within(popup).getByRole("button", { name: "Today" }));
    expect(calendar()).toBeNull();
    // today is the date the field has: nothing new for the form
    expect(changes).not.toHaveBeenCalled();
  });

  it("a date before the earliest one, left there by a moved start: the calendar and the arrows go to the earliest", () => {
    const { field, changes } = show("2026-12-01", { min: "2026-12-10" });
    const popup = open(field);
    expect(document.activeElement).toBe(day("Thursday, December 10, 2026"));
    fireEvent.keyDown(popup, { key: "ArrowRight" });
    expect(changes).toHaveBeenLastCalledWith("2026-12-11");
    fireEvent.keyDown(popup, { key: "Escape" });
    expect(changes).toHaveBeenLastCalledWith("2026-12-01");
    cleanup();
    const again = show("2026-12-01", { min: "2026-12-10" });
    fireEvent.keyDown(again.field, { key: "ArrowUp" });
    expect(again.changes).toHaveBeenLastCalledWith("2026-12-10");
  });

  it("‹ and › turn the month and take the focused day with them, without choosing it; no month before the earliest", () => {
    const { field, changes } = show("2026-12-10", { min: "2026-12-01" });
    const popup = open(field);
    fireEvent.click(screen.getByRole("button", { name: "Next month" }));
    expect(popup.textContent).toContain("January 2027");
    expect(document.activeElement).toBe(day("Sunday, January 10, 2027"));
    expect(changes).not.toHaveBeenCalled();
    fireEvent.keyDown(popup, { key: "ArrowRight" });
    expect(changes).toHaveBeenLastCalledWith("2027-01-11");
    expect(popup.textContent).toContain("January 2027");
    fireEvent.click(screen.getByRole("button", { name: "Previous month" }));
    expect(popup.textContent).toContain("December 2026");
    expect((screen.getByRole("button", { name: "Previous month" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("a press outside while a day has the focus gives the focus back to the field", () => {
    const { field } = show();
    open(field);
    expect(field).not.toBe(document.activeElement);
    fireEvent.pointerDown(document.body);
    expect(calendar()).toBeNull();
    expect(document.activeElement).toBe(field);
  });

  it("a press on a part of the calendar that takes no focus keeps the focus on its day", () => {
    const { field } = show("2026-12-10", { min: "2026-12-10" });
    const popup = open(field);
    const focused = document.activeElement;
    // fireEvent returns false when the default, which would move the focus to the page, was prevented
    expect(fireEvent.mouseDown(within(popup).getByText("December 2026"))).toBe(false);
    expect(fireEvent.mouseDown(day("Wednesday, December 9, 2026"))).toBe(false);
    expect(document.activeElement).toBe(focused);
  });

  it("an empty field shows the order of the parts with a day past 12, and no screen reader takes it for a date", () => {
    const { field } = show("", { optional: true });
    expect(screen.getByText("12/31/2026").getAttribute("aria-hidden")).toBe("true");
    expect(field.getAttribute("placeholder")).toBeNull();
    type(field, "1");
    expect(screen.queryByText("12/31/2026")).toBeNull();
    type(field, "");
    expect(screen.getByText("12/31/2026")).toBeTruthy();
    cleanup();
    setLang("en", "en-GB");
    show("", { optional: true });
    expect(screen.getByText("31/12/2026")).toBeTruthy();
    cleanup();
    show();
    expect(screen.queryByText("31/12/2026")).toBeNull();
  });

  it("a press in the field's text closes the calendar, as the browser's does", () => {
    const { field } = show();
    open(field);
    fireEvent.pointerDown(field);
    expect(calendar()).toBeNull();
  });

  it("in a modal window the calendar stands inside it, where a screen reader still reads it", () => {
    const changes = vi.fn();
    render(
      <div role="dialog" aria-modal="true" aria-label="Event">
        <Form start="2026-12-10" onChange={changes} />
      </div>,
    );
    const popup = open(screen.getByRole("textbox", { name: "Start date" }));
    expect(popup.parentElement).toBe(screen.getByRole("dialog", { name: "Event" }));
  });

  it("a press or the focus outside closes the calendar", () => {
    const { field } = show();
    open(field);
    fireEvent.pointerDown(document.body);
    expect(calendar()).toBeNull();
    open(field);
    const other = document.createElement("button");
    document.body.append(other);
    act(() => other.focus());
    expect(calendar()).toBeNull();
    other.remove();
  });

  it("a second press on the button closes the calendar and keeps the focus in the field", () => {
    const { field } = show();
    open(field);
    fireEvent.click(screen.getByRole("button", { name: "Choose a date" }));
    expect(calendar()).toBeNull();
    expect(document.activeElement).toBe(field);
  });
});

describe("typing in the date field", () => {
  it("a date that was read stays when the calendar opens or Enter sends the form", () => {
    const { field, changes } = show();
    type(field, "1/5/2027");
    fireEvent.keyDown(field, { key: "Enter" });
    fireEvent.keyDown(field, { key: "F4" });
    expect(changes.mock.calls).toEqual([["2027-01-05"]]);
    expect(chosen()).toEqual(["Tuesday, January 5, 2027"]);
    expect(field.value).toBe("01/05/2027");
  });

  it("what is not a date gives the form the date from before this typing, not from an earlier one", () => {
    const { field, changes } = show();
    field.focus();
    type(field, "1/5/2027");
    act(() => field.blur());
    field.focus();
    type(field, "2/6/2028");
    type(field, "x");
    act(() => field.blur());
    expect(changes).toHaveBeenLastCalledWith("2027-01-05");
    expect(field.value).toBe("x");
  });

  it.each([
    ["erased to the end and typed anew", ["12/10/202", "12/10/20", "12/10/2", "12/10/", "12/10", "12/1", "12/", "12", "1", "", "1", "11", "11/", "11/1", "11/14"], "2026-11-14"],
    ["with only the year erased", ["12/10/202", "12/10/20", "12/10/2", "12/10/", "12/10"], "2026-12-10"],
    ["with the year selected and deleted at once", ["12/14/20", "12/14"], "2026-12-14"],
  ])("a date %s keeps the year from before the typing", (_, texts, date) => {
    for (const optional of [false, true]) {
      const { field, changes } = show("2026-12-10", { optional });
      for (const text of texts) type(field, text);
      fireEvent.blur(field);
      expect(changes).toHaveBeenLastCalledWith(date);
      cleanup();
    }
  });

  it("a date without a year takes the one the arrows brought", () => {
    const { field, changes } = show("2026-12-30");
    fireEvent.keyDown(field, { key: "ArrowUp", shiftKey: true });
    type(field, "3/4");
    expect(changes).toHaveBeenLastCalledWith("2027-03-04");
  });

  it("a date the form changes itself takes the place of what was typed", () => {
    const date = (value: string) => <DateField aria-label="Start date" value={value} onChange={() => {}} />;
    const { rerender } = render(date("2026-12-10"));
    const field = screen.getByRole("textbox", { name: "Start date" }) as HTMLInputElement;
    type(field, "x");
    rerender(date("2026-12-10"));
    expect(field.value).toBe("x");
    rerender(date("2026-12-11"));
    expect([field.value, field.checkValidity()]).toEqual(["12/11/2026", true]);
  });

  it("a date that was before the earliest one goes to the form once the earliest one moves before it", () => {
    const changes = vi.fn();
    const date = (value: string, min: string) => <DateField aria-label="Start date" value={value} min={min} onChange={changes} />;
    const { rerender } = render(date("2026-12-20", "2026-12-10"));
    const field = screen.getByRole("textbox", { name: "Start date" }) as HTMLInputElement;
    type(field, "12/5");
    expect(changes).not.toHaveBeenCalled();
    rerender(date("2026-12-20", "2026-12-06"));
    expect([field.value, field.checkValidity()]).toEqual(["12/5", false]);
    rerender(date("2026-12-20", "2026-12-05"));
    expect(changes.mock.calls).toEqual([["2026-12-05"]]);
    rerender(date("2026-12-05", "2026-12-05"));
    expect([field.value, field.checkValidity()]).toEqual(["12/05/2026", true]);
  });

  it.each([
    ["an empty field: today", "", [], "2026-12-10"],
    ["after the next month is shown", "2026-12-22", ["Next month"], "2027-01-22"],
  ])("Enter in the calendar chooses the day under the cursor: %s", (_, start, buttons, chosen) => {
    const { field, changes } = show(start, { optional: true });
    open(field);
    for (const name of buttons) fireEvent.click(screen.getByRole("button", { name }));
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Enter" });
    expect(changes.mock.calls).toEqual([[chosen]]);
    expect(calendar()).toBeNull();
    expect(document.activeElement).toBe(field);
  });

  it("Enter in the calendar of a date before the earliest one chooses the earliest", () => {
    const { field, changes } = show("2026-12-01", { min: "2026-12-10" });
    fireEvent.keyDown(open(field), { key: "Enter" });
    expect(changes.mock.calls).toEqual([["2026-12-10"]]);
  });

  it("opening the calendar ends typing that is not a date", () => {
    const { field } = show();
    type(field, "x");
    open(field);
    expect([field.value, field.checkValidity()]).toEqual(["12/10/2026", true]);
  });

  it("Esc in the calendar takes back through the form when the form asks for it, as it was when the calendar opened", () => {
    const [first, second, changes] = [vi.fn(), vi.fn(), vi.fn()];
    const date = (value: string, onRevert: () => void) => <DateField aria-label="Start date" value={value} onChange={changes} onRevert={onRevert} />;
    const { rerender } = render(date("2026-12-10", first));
    fireEvent.keyDown(open(screen.getByRole("textbox", { name: "Start date" })), { key: "ArrowRight" });
    rerender(date("2026-12-11", second));
    fireEvent.keyDown(calendar() as HTMLElement, { key: "Escape" });
    expect([first.mock.calls.length, second.mock.calls.length]).toEqual([1, 0]);
    expect(changes.mock.calls).toEqual([["2026-12-11"]]);
  });

  it("the earliest date itself can be typed", () => {
    const { field, changes } = show("2026-12-20", { min: "2026-12-10" });
    type(field, "12/10/2026");
    expect(changes).toHaveBeenLastCalledWith("2026-12-10");
  });

  it("the arrows start from the typed date even in a form that has not taken it yet, and the field shows the date of the form", () => {
    const changes = vi.fn();
    render(<DateField aria-label="Start date" value="2026-12-10" onChange={changes} />);
    const field = screen.getByRole("textbox", { name: "Start date" }) as HTMLInputElement;
    type(field, "1/5/2027");
    fireEvent.keyDown(field, { key: "ArrowUp" });
    expect(changes).toHaveBeenLastCalledWith("2027-01-06");
    expect(field.value).toBe("12/10/2026");
  });

  it("the keys it answers do nothing else on the page; the others are left to the page", () => {
    const { field, changes } = show();
    for (const key of ["ArrowUp", "ArrowDown", "F4"]) expect([key, fireEvent.keyDown(field, { key })]).toEqual([key, false]);
    fireEvent.keyDown(calendar() as HTMLElement, { key: "Enter" });
    changes.mockClear();
    for (const event of [{ key: "5" }, { key: "Enter" }, { key: "x", altKey: true }]) expect(fireEvent.keyDown(field, event)).toBe(true);
    expect(changes).not.toHaveBeenCalled();
    expect(calendar()).toBeNull();
  });

  it("a key the form has already answered is not for the field", () => {
    const changes = vi.fn();
    render(<DateField aria-label="Start date" value="2026-12-10" onChange={changes} onKeyDown={(e) => e.preventDefault()} />);
    const field = screen.getByRole("textbox", { name: "Start date" });
    fireEvent.keyDown(field, { key: "ArrowUp" });
    fireEvent.keyDown(field, { key: "F4" });
    expect(changes).not.toHaveBeenCalled();
    expect(calendar()).toBeNull();
  });

  it("has no spelling marks", () => {
    expect(show().field.getAttribute("spellcheck")).toBe("false");
  });
});

describe("the button and the calendar of the date field", () => {
  const button = () => screen.getByRole("button", { name: "Choose a date" });

  it("the button tells whether the calendar is open, is not a Tab stop and takes no focus from the field", () => {
    const { field } = show();
    expect(button().getAttribute("aria-haspopup")).toBe("grid");
    expect(button().getAttribute("aria-expanded")).toBe("false");
    expect(button().tabIndex).toBe(-1);
    expect(fireEvent.mouseDown(button())).toBe(false);
    open(field);
    expect(button().getAttribute("aria-expanded")).toBe("true");
  });

  it.each([
    ["ArrowLeft", "2026-12-09"],
    ["ArrowRight", "2026-12-11"],
    ["ArrowUp", "2026-12-03"],
    ["ArrowDown", "2026-12-17"],
    ["Home", "2026-12-06"],
    ["End", "2026-12-12"],
    ["PageUp", "2026-11-10"],
    ["PageDown", "2027-01-10"],
  ])("%s chooses %s and does nothing else on the page", (key, date) => {
    const { field, changes } = show();
    expect(fireEvent.keyDown(open(field), { key })).toBe(false);
    expect(changes.mock.calls).toEqual([[date]]);
  });

  it.each(["Tab", "Escape", "Enter"])("%s closes it and gives the focus back to the field", (key) => {
    const { field, changes } = show();
    // Tab goes on to move the focus from the field to the next one
    expect(fireEvent.keyDown(open(field), { key })).toBe(key === "Tab");
    expect(calendar()).toBeNull();
    expect(document.activeElement).toBe(field);
    expect(changes).not.toHaveBeenCalled();
  });

  it("another key is left to the page", () => {
    const outer = vi.fn();
    window.addEventListener("keydown", outer);
    const { field } = show();
    open(field);
    expect(fireEvent.keyDown(document.activeElement as HTMLElement, { key: "x" })).toBe(true);
    expect(outer).toHaveBeenCalledTimes(1);
    expect(calendar()).not.toBeNull();
    window.removeEventListener("keydown", outer);
  });

  it("Today chooses today, closes it and gives the focus back to the field", () => {
    const { field, changes } = show("2027-03-04");
    fireEvent.click(within(open(field)).getByRole("button", { name: "Today" }));
    expect(changes.mock.calls).toEqual([["2026-12-10"]]);
    expect(calendar()).toBeNull();
    expect(document.activeElement).toBe(field);
  });

  it("without a date it opens on today with no day chosen", () => {
    open(show("", { optional: true }).field);
    expect((calendar() as HTMLElement).querySelectorAll("[aria-selected]")).toHaveLength(0);
    expect(document.activeElement).toBe(day("Thursday, December 10, 2026"));
  });

  it("only the focused day is a Tab stop", () => {
    const popup = open(show("2026-12-22").field);
    const stops = [...popup.querySelectorAll<HTMLElement>("button, [tabindex]")].filter((b) => b.tabIndex >= 0);
    expect(stops).toEqual([day("Tuesday, December 22, 2026")]);
  });

  it("is a grid named by its month, with a row for each week and only the chosen day selected", () => {
    open(show("2026-12-22").field);
    const grid = screen.getByRole("grid", { name: "December 2026" });
    const weeks = within(grid).getAllByRole("row");
    const days = weeks.map((week) => within(week).getAllByRole("gridcell"));
    expect(days.map((week) => week.length)).toEqual([7, 7, 7, 7, 7, 7]);
    expect(days.map((week) => week[0].getAttribute("data-day"))).toEqual(["2026-11-29", "2026-12-06", "2026-12-13", "2026-12-20", "2026-12-27", "2027-01-03"]);
    expect([...grid.querySelectorAll("[aria-selected]")]).toEqual([day("Tuesday, December 22, 2026")]);
    expect(grid.querySelectorAll("[aria-disabled]")).toHaveLength(0);
  });

  it("the space bar chooses the day under the cursor once released, as a button does, and presses a button that has the focus", () => {
    const { field, changes } = show("2026-12-22");
    open(field);
    const next = screen.getByRole("button", { name: "Next month" });
    fireEvent.click(next);
    expect(fireEvent.keyDown(next, { key: " " })).toBe(true);
    fireEvent.keyUp(next, { key: " " });
    expect(fireEvent.keyDown(document.activeElement as HTMLElement, { key: " " })).toBe(false);
    fireEvent.keyUp(document.activeElement as HTMLElement, { key: "Enter" });
    expect(changes).not.toHaveBeenCalled();
    expect(calendar()).not.toBeNull();
    fireEvent.keyUp(document.activeElement as HTMLElement, { key: " " });
    expect(changes.mock.calls).toEqual([["2027-01-22"]]);
    expect(calendar()).toBeNull();
    expect(document.activeElement).toBe(field);
  });

  it.each<[string, (cell: HTMLElement, next: HTMLElement) => void]>([
    ["was not pressed here, as after Win+Space", () => {}],
    ["was pressed with Ctrl", (cell) => fireEvent.keyDown(cell, { key: " ", ctrlKey: true })],
    ["was pressed with Alt", (cell) => fireEvent.keyDown(cell, { key: " ", altKey: true })],
    ["was pressed with Win", (cell) => fireEvent.keyDown(cell, { key: " ", metaKey: true })],
    ["was pressed on a button and is still held", (cell, next) => {
      fireEvent.keyDown(next, { key: " " });
      fireEvent.keyDown(cell, { key: " ", repeat: true });
    }],
    ["was pressed before the window lost the focus", (cell) => {
      fireEvent.keyDown(cell, { key: " " });
      fireEvent.blur(cell);
    }],
  ])("a released space bar chooses nothing when it %s", (_, before) => {
    const { field, changes } = show("2026-12-22");
    open(field);
    const cell = day("Tuesday, December 22, 2026");
    before(cell, screen.getByRole("button", { name: "Next month" }));
    fireEvent.keyUp(cell, { key: " " });
    expect(changes).not.toHaveBeenCalled();
    expect(calendar()).not.toBeNull();
  });

  it.each([
    ["Space", (el: HTMLElement) => pressSpace(el), "2026-12-24"],
    ["Enter", (el: HTMLElement) => fireEvent.keyDown(el, { key: "Enter" }), "2026-12-24"],
    ["→", (el: HTMLElement) => fireEvent.keyDown(el, { key: "ArrowRight" }), "2026-12-25"],
  ])("%s counts from the day a screen reader gave the focus to", (_, press, chosenDay) => {
    const { field, changes } = show("2026-12-22");
    open(field);
    const other = day("Thursday, December 24, 2026");
    act(() => other.focus());
    press(other);
    expect(changes.mock.calls).toEqual([[chosenDay]]);
  });

  it.each([
    ["Space", (el: HTMLElement) => pressSpace(el)],
    ["Enter", (el: HTMLElement) => fireEvent.keyDown(el, { key: "Enter" })],
  ])("%s on a day that cannot be chosen chooses nothing and leaves the calendar open", (_, press) => {
    const { field, changes } = show("2026-12-22", { min: "2026-12-20" });
    open(field);
    const blocked = day("Friday, December 18, 2026");
    act(() => blocked.focus());
    press(blocked);
    expect(changes).not.toHaveBeenCalled();
    expect(calendar()).not.toBeNull();
  });

  it("T goes to today on any keyboard layout and leaves the calendar open, but not with Ctrl, Alt or Win, nor before the earliest date", () => {
    const { field, changes } = show("2027-03-04");
    const popup = open(field);
    for (const held of ["ctrlKey", "altKey", "metaKey"]) expect(fireEvent.keyDown(popup, { key: "t", code: "KeyT", [held]: true })).toBe(true);
    expect(changes).not.toHaveBeenCalled();
    expect(fireEvent.keyDown(popup, { key: "е", code: "KeyT" })).toBe(false);
    expect(changes.mock.calls).toEqual([["2026-12-10"]]);
    expect(document.activeElement).toBe(day("Thursday, December 10, 2026"));
    cleanup();
    const later = show("2027-03-04", { min: "2027-01-01" });
    fireEvent.keyDown(open(later.field), { key: "t", code: "KeyT" });
    expect(later.changes).not.toHaveBeenCalled();
    expect(calendar()).not.toBeNull();
  });

  it("today, the chosen day and the days of other months stand out", () => {
    const popup = open(show("2026-12-22").field);
    const with_ = (name: string) => [...popup.querySelectorAll("[data-day]")].filter((d) => d.classList.contains(name)).map((d) => d.getAttribute("data-day"));
    expect(with_(s.today)).toEqual(["2026-12-10"]);
    expect(with_(s.chosen)).toEqual(["2026-12-22"]);
    expect(with_(s.outside).filter((d) => d?.startsWith("2026-12"))).toEqual([]);
    expect(with_(s.outside).slice(0, 2)).toEqual(["2026-11-29", "2026-11-30"]);
    expect([...popup.querySelectorAll('[aria-current="date"]')]).toEqual([day("Thursday, December 10, 2026")]);
  });

  it("‹ to the month of the earliest date stops at that date", () => {
    open(show("2027-01-10", { min: "2026-12-20" }).field);
    fireEvent.click(screen.getByRole("button", { name: "Previous month" }));
    expect(document.activeElement).toBe(day("Sunday, December 20, 2026"));
  });

  it("takes the focus only once it stands in place, and no focus scrolls the page", () => {
    const focus = vi.spyOn(HTMLElement.prototype, "focus");
    const hidden: boolean[] = [];
    focus.mockImplementation(function (this: HTMLElement) {
      hidden.push(this.closest<HTMLElement>('[role="application"]')?.style.visibility === "hidden");
    });
    show();
    fireEvent.click(button());
    fireEvent.click(button());
    expect(hidden).toEqual([false, false]);
    expect(focus.mock.calls).toEqual([[{ preventScroll: true }], [{ preventScroll: true }]]);
  });

  it("the focus that went to another field stays there", () => {
    render(<input aria-label="next" />);
    open(show().field);
    const next = screen.getByRole("textbox", { name: "next" });
    act(() => next.focus());
    expect(calendar()).toBeNull();
    expect(document.activeElement).toBe(next);
  });

  it("is marked as a part of its field and follows the direction of the language", () => {
    const popup = open(show().field);
    expect(inFieldPopup(popup)).toBe(true);
    expect(popup.getAttribute("dir")).toBeNull();
    cleanup();
    document.documentElement.dir = "rtl";
    const rtl = open(show().field);
    expect(rtl.getAttribute("dir")).toBe("rtl");
  });
});

describe("another first day of the week chosen while the calendar is open", () => {
  it("the day keeps the focus: the arrows go on, and Esc closes the calendar, not the form", () => {
    const { field, changes } = show("2026-12-10");
    const outside = vi.fn();
    window.addEventListener("keydown", outside);
    open(field);
    act(() => saveFormatSetting({ weekStart: "monday" }));
    expect((document.activeElement as HTMLElement).dataset.day).toBe("2026-12-10");
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "ArrowRight" });
    expect(changes).toHaveBeenLastCalledWith("2026-12-11");
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Escape" });
    expect(calendar()).toBeNull();
    expect(document.activeElement).toBe(field);
    expect(outside).not.toHaveBeenCalledWith(expect.objectContaining({ key: "Escape" }));
    window.removeEventListener("keydown", outside);
    localStorage.clear();
  });
});

describe("another language chosen while a date is typed", () => {
  it("the typed day and month are not read the other way round: the form keeps its date, written anew", () => {
    setLang("de", "de-DE");
    const { changes, field } = show("2026-12-10");
    type(field, "03.04.2026");
    expect(changes).toHaveBeenLastCalledWith("2026-04-03");
    saveLangSetting("en");
    expect(changes).toHaveBeenCalledTimes(1);
    expect(field.value).toBe("04/03/2026");
  });

  it("a text that is not a date gives way to the date of the form", () => {
    setLang("de", "de-DE");
    const { changes, field } = show("2026-12-10");
    type(field, "31.11.2026");
    expect(field.validationMessage).not.toBe("");
    saveLangSetting("en");
    expect(field.value).toBe("12/10/2026");
    expect(field.validationMessage).toBe("");
    expect(changes).not.toHaveBeenCalled();
    localStorage.clear();
  });
});

// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EventDraft } from "../shared/api/types";
import { useState } from "react";
import { setFormat, setLang } from "../shared/i18n";
import { RepeatField } from "./RepeatField";

/** RRULE UNTIL of the end of this local day: "20261230T225959Z" in Warsaw */
const untilOf = (y: number, m: number, d: number) => new Date(y, m, d, 23, 59, 59).toISOString().replace(/[-:]|\.\d+/g, "");

beforeEach(() => setLang("en"));
afterEach(() => {
  cleanup();
  setLang("ru");
  setFormat({ weekStart: "system" });
});

// Wednesday, November 4, 2026, 10:00
const draft = (recurrence: string[] = [], over: Partial<EventDraft> = {}): EventDraft => ({
  calendarId: "c",
  title: "Standup",
  allDay: false,
  startDate: "2026-11-04",
  startTime: "10:00",
  endDate: "2026-11-04",
  endTime: "10:30",
  location: "",
  description: "",
  recurrence,
  ...over,
});

const show = (d: EventDraft, loading = false) => {
  const onChange = vi.fn();
  const view = render(<RepeatField draft={d} loading={loading} onChange={onChange} />);
  return { onChange, select: screen.getByRole("combobox", { name: "Repeat" }) as HTMLSelectElement, ...view };
};

describe("repeat field", () => {
  it("a one-off event shows 'Does not repeat' and offers presets from its start", () => {
    const { select } = show(draft());
    expect(select.value).toBe("none");
    const options = [...select.options].map((o) => o.text);
    expect(options).toEqual([
      "Does not repeat",
      "Daily",
      "Every weekday",
      "Weekly, on Wed",
      "Monthly, on day 4",
      "Monthly, on the first Wednesday",
      "Annually, on November 4",
      "Custom…",
    ]);
  });

  it("picking a preset writes its rule, picking 'Does not repeat' clears it", () => {
    const { select, onChange } = show(draft());
    fireEvent.change(select, { target: { value: "weekly" } });
    expect(onChange).toHaveBeenLastCalledWith(["RRULE:FREQ=WEEKLY;BYDAY=WE"]);
    fireEvent.change(select, { target: { value: "none" } });
    expect(onChange).toHaveBeenLastCalledWith([]);
  });

  it("keeps exception dates when the rule changes", () => {
    const { select, onChange } = show(draft(["RRULE:FREQ=WEEKLY;BYDAY=WE", "EXDATE:20261111T090000Z"]));
    expect(select.value).toBe("weekly");
    fireEvent.change(select, { target: { value: "daily" } });
    expect(onChange).toHaveBeenLastCalledWith(["RRULE:FREQ=DAILY", "EXDATE:20261111T090000Z"]);
  });

  it("a rule the app can't edit is shown as set in Google and left alone", () => {
    const { select, onChange } = show(draft(["RRULE:FREQ=WEEKLY;BYSETPOS=2;BYDAY=MO,TU"]));
    expect(select.value).toBe("special");
    expect(screen.getByRole("option", { name: "Custom repeat set in Google" })).toBeTruthy();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("while the series rule loads the field waits", () => {
    const { select } = show(draft(), true);
    expect(select.disabled).toBe(true);
    expect(select.value).toBe("loading");
  });

  it("an event without a valid start has no repeat field", () => {
    const { container } = render(<RepeatField draft={draft([], { startDate: "" })} loading={false} onChange={vi.fn()} />);
    expect(container.innerHTML).toBe("");
  });
});

describe("custom repeat", () => {
  const custom = (rule = "RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE") => show(draft([rule]));

  it("a rule that isn't a preset opens the custom panel", () => {
    custom();
    expect(screen.getByRole("group", { name: "Days of the week" })).toBeTruthy();
    expect((screen.getByRole("spinbutton", { name: "Repeat every" }) as HTMLInputElement).value).toBe("2");
  });

  it("'Custom…' on a one-off event starts from weekly", () => {
    const { select, onChange } = show(draft());
    fireEvent.change(select, { target: { value: "custom" } });
    expect(onChange).toHaveBeenLastCalledWith(["RRULE:FREQ=WEEKLY;BYDAY=WE"]);
  });

  it("weekdays toggle, but the last one stays", () => {
    const { onChange, rerender } = custom("RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=WE");
    fireEvent.click(screen.getByRole("button", { name: "Fri", pressed: false }));
    expect(onChange).toHaveBeenLastCalledWith(["RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=WE,FR;WKST=SU"]);
    onChange.mockClear();
    rerender(<RepeatField draft={draft(["RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=WE"])} loading={false} onChange={onChange} />);
    fireEvent.click(screen.getByRole("button", { name: "Wed", pressed: true }));
    expect(onChange).not.toHaveBeenCalled();
  });

  it("a weekday can be taken off the list", () => {
    const { onChange } = custom();
    fireEvent.click(screen.getByRole("button", { name: "Mon", pressed: true }));
    expect(onChange).toHaveBeenLastCalledWith(["RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=WE;WKST=SU"]);
  });

  it("days are only for weekly; going back to weekly starts from the event's day", () => {
    const { onChange, rerender } = custom();
    fireEvent.change(screen.getByRole("combobox", { name: "Repeat period" }), { target: { value: "DAILY" } });
    expect(onChange).toHaveBeenLastCalledWith(["RRULE:FREQ=DAILY;INTERVAL=2"]);
    rerender(<RepeatField draft={draft(["RRULE:FREQ=DAILY;INTERVAL=2"])} loading={false} onChange={onChange} />);
    expect(screen.queryByRole("group", { name: "Days of the week" })).toBeNull();
    fireEvent.change(screen.getByRole("combobox", { name: "Repeat period" }), { target: { value: "WEEKLY" } });
    expect(onChange).toHaveBeenLastCalledWith(["RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=WE;WKST=SU"]);
  });

  it("each choice of the end is named by itself, without the field next to it", () => {
    custom("RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=WE;COUNT=7");
    const radios = screen.getAllByRole("radio");
    expect(["Never", "On", "After"].map((name) => screen.getByRole("radio", { name }))).toEqual(radios);
  });

  it("the end fields show the rule's own count and date", () => {
    const counted = custom("RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=WE;COUNT=7");
    const radios = screen.getAllByRole("radio") as HTMLInputElement[];
    expect(radios.map((r) => r.checked)).toEqual([false, false, true]);
    expect((screen.getByRole("spinbutton", { name: "After" }) as HTMLInputElement).value).toBe("7");
    fireEvent.click(radios[0]);
    expect(counted.onChange).toHaveBeenLastCalledWith(["RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=WE"]);
    cleanup();
    custom(`RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=WE;UNTIL=${untilOf(2026, 11, 30)}`);
    expect((screen.getAllByRole("radio") as HTMLInputElement[]).map((r) => r.checked)).toEqual([false, true, false]);
    expect((document.querySelector("input[data-date-field]") as HTMLInputElement).value).toBe("12/30/2026");
    cleanup();
    custom();
    expect((screen.getAllByRole("radio") as HTMLInputElement[]).map((r) => r.checked)).toEqual([true, false, false]);
    expect((document.querySelector("input[data-date-field]") as HTMLInputElement).value).toBe("02/04/2027");
  });

  it.each<[string, Partial<EventDraft>]>([
    ["of an event of a series", { recurringEventId: "s", originalStart: { dateTime: "2026-11-04T06:00:00Z", timeZone: "Europe/Berlin" }, originalRecurrence: ["RRULE:FREQ=DAILY"] }],
    ["of a copy", {}],
  ])("the end set after another time zone was chosen is shown as it was set: the form %s", (_, over) => {
    const original = { zone: "Europe/Berlin", start: new Date("2026-11-04T06:00:00Z"), end: new Date("2026-11-04T07:00:00Z") };
    const endOfDayThere = "20261111T075959Z";
    show(draft([`RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=WE;UNTIL=${endOfDayThere}`], { startTime: "07:00", timeZone: "America/Los_Angeles", originalTimes: original, ...over }));
    expect((document.querySelector("input[data-date-field]") as HTMLInputElement).value).toBe("11/10/2026");
  });

  it("a series that ends exactly with its last event shows that day, also when the event is moved to a later hour", () => {
    const at = new Date(2026, 10, 4, 10);
    const exact = at.toISOString().replace(/[-:]|\.\d+/g, "");
    show(draft([`RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=WE;UNTIL=${exact}`], { startTime: "15:00", recurringEventId: "s", originalStart: { dateTime: at.toISOString() } }));
    expect((document.querySelector("input[data-date-field]") as HTMLInputElement).value).toBe("11/04/2026");
  });

  it("the custom option names the rule while it's open", () => {
    const { select } = custom();
    expect(select.value).toBe("custom");
    expect(select.selectedOptions[0].text).toBe("Every 2 weeks, on Mon & Wed");
  });

  it("'Custom…' on a preset opens the panel without changing the rule; a Google-only rule stays put", () => {
    const { select, onChange } = show(draft(["RRULE:FREQ=DAILY"]));
    expect(screen.queryByRole("spinbutton", { name: "Repeat every" })).toBeNull();
    fireEvent.change(select, { target: { value: "custom" } });
    expect(onChange).not.toHaveBeenCalled();
    expect(select.value).toBe("custom");
    expect(screen.getByRole("spinbutton", { name: "Repeat every" })).toBeTruthy();
    fireEvent.change(select, { target: { value: "daily" } });
    expect(onChange).toHaveBeenLastCalledWith(["RRULE:FREQ=DAILY"]);
    expect(screen.queryByRole("spinbutton", { name: "Repeat every" })).toBeNull();
    cleanup();
    const special = show(draft(["RRULE:FREQ=WEEKLY;BYSETPOS=2;BYDAY=MO,TU"]));
    fireEvent.change(special.select, { target: { value: "special" } });
    expect(special.onChange).not.toHaveBeenCalled();
  });

  it("the interval stays between 1 and 99", () => {
    const { onChange } = custom();
    const interval = screen.getByRole("spinbutton", { name: "Repeat every" });
    fireEvent.change(interval, { target: { value: "0" } });
    expect(onChange).toHaveBeenLastCalledWith(["RRULE:FREQ=WEEKLY;BYDAY=MO,WE"]);
    fireEvent.change(interval, { target: { value: "500" } });
    expect(onChange).toHaveBeenLastCalledWith(["RRULE:FREQ=WEEKLY;INTERVAL=99;BYDAY=MO,WE;WKST=SU"]);
  });

  it("the end can be a count of up to 999 or a date", () => {
    const { onChange } = custom();
    fireEvent.click(screen.getAllByRole("radio")[2]);
    expect(onChange).toHaveBeenLastCalledWith(["RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE;COUNT=10"]);
    fireEvent.change(screen.getByRole("spinbutton", { name: "After" }), { target: { value: "5000" } });
    expect(onChange).toHaveBeenLastCalledWith(["RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE;COUNT=999"]);
    fireEvent.click(screen.getAllByRole("radio")[1]);
    expect(onChange.mock.lastCall?.[0][0]).toBe(`RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE;UNTIL=${untilOf(2027, 1, 4)}`);
  });

  it("a date typed as the end makes the rule end on that day", () => {
    const { onChange } = custom();
    fireEvent.change(document.querySelector("input[data-date-field]") as HTMLInputElement, { target: { value: "12/30/2026" } });
    expect(onChange).toHaveBeenLastCalledWith([`RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE;UNTIL=${untilOf(2026, 11, 30)}`]);
  });

  it("a rule every two weeks says where the week starts when it is not Monday; another part of an old rule leaves that alone", () => {
    const old = "RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE";
    const { onChange } = custom(old);
    fireEvent.change(document.querySelector("input[data-date-field]") as HTMLInputElement, { target: { value: "12/30/2026" } });
    expect(onChange).toHaveBeenLastCalledWith([`${old};UNTIL=${untilOf(2026, 11, 30)}`]);
    const interval = screen.getByRole("spinbutton", { name: "Repeat every" });
    fireEvent.change(interval, { target: { value: "3" } });
    expect(onChange).toHaveBeenLastCalledWith(["RRULE:FREQ=WEEKLY;INTERVAL=3;BYDAY=MO,WE;WKST=SU"]);
    setFormat({ weekStart: "saturday" });
    fireEvent.change(interval, { target: { value: "4" } });
    expect(onChange).toHaveBeenLastCalledWith(["RRULE:FREQ=WEEKLY;INTERVAL=4;BYDAY=MO,WE;WKST=SA"]);
    setFormat({ weekStart: "monday" });
    fireEvent.change(interval, { target: { value: "5" } });
    expect(onChange).toHaveBeenLastCalledWith(["RRULE:FREQ=WEEKLY;INTERVAL=5;BYDAY=MO,WE"]);
  });

  it.each([
    ["never", 0, ""],
    ["after a number of events", 2, ";COUNT=10"],
  ])("a wrong date of the end does not stay when the series ends %s instead", async (_, radio, end) => {
    const changes = vi.fn();
    const Form = () => {
      const [recurrence, setRecurrence] = useState(["RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=WE"]);
      return <RepeatField draft={draft(recurrence)} loading={false} onChange={(r) => (changes(r), setRecurrence(r))} />;
    };
    render(<Form />);
    const radios = () => screen.getAllByRole("radio") as HTMLInputElement[];
    const date = () => document.querySelector("input[data-date-field]") as HTMLInputElement;
    for (const wrong of ["11/31/2026", ""]) {
      fireEvent.input(date(), { target: { value: wrong } });
      expect(radios().map((r) => r.checked)).toEqual([false, true, false]);
      expect([date().value, date().checkValidity()]).toEqual([wrong, false]);
      fireEvent.click(radios()[radio]);
      expect([date().value, date().checkValidity()]).toEqual(["02/04/2027", true]);
      expect(changes).toHaveBeenLastCalledWith([`RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=WE${end}`]);
    }
    fireEvent.input(date(), { target: { value: "12/30/2026" } });
    expect(changes).toHaveBeenLastCalledWith([`RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=WE;UNTIL=${untilOf(2026, 11, 30)}`]);
    fireEvent.input(date(), { target: { value: "12/3" } });
    expect(date().value).toBe("12/3");
  });

  it("Esc in the calendar of the end brings back a series without an end, with its rule as it was", () => {
    const changes = vi.fn();
    const rule = "RRULE:WKST=MO;FREQ=WEEKLY;INTERVAL=2;BYDAY=WE";
    const Form = () => {
      const [recurrence, setRecurrence] = useState([rule]);
      return <RepeatField draft={draft(recurrence)} loading={false} onChange={(r) => (changes(r), setRecurrence(r))} />;
    };
    render(<Form />);
    fireEvent.click(screen.getByRole("button", { name: "Choose a date" }));
    const calendar = screen.getByRole("application", { name: "Choose a date" });
    fireEvent.keyDown(calendar, { key: "ArrowRight" });
    expect((screen.getAllByRole("radio") as HTMLInputElement[]).map((r) => r.checked)).toEqual([false, true, false]);
    fireEvent.keyDown(calendar, { key: "Escape" });
    expect(changes).toHaveBeenLastCalledWith(["RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=WE;WKST=MO"]);
    expect((screen.getAllByRole("radio") as HTMLInputElement[]).map((r) => r.checked)).toEqual([true, false, false]);
  });

  it("switching to monthly can repeat on the nth weekday", () => {
    const { onChange, rerender } = custom();
    const freq = screen.getByRole("combobox", { name: "Repeat period" });
    fireEvent.change(freq, { target: { value: "MONTHLY" } });
    expect(onChange).toHaveBeenLastCalledWith(["RRULE:FREQ=MONTHLY;INTERVAL=2"]);
    rerender(<RepeatField draft={draft(["RRULE:FREQ=MONTHLY;INTERVAL=2"])} loading={false} onChange={onChange} />);
    const variant = screen.getByRole("combobox", { name: "Monthly on" }) as HTMLSelectElement;
    expect(variant.value).toBe("day");
    fireEvent.change(variant, { target: { value: "nth" } });
    expect(onChange).toHaveBeenLastCalledWith(["RRULE:FREQ=MONTHLY;INTERVAL=2;BYDAY=1WE"]);
    rerender(<RepeatField draft={draft(["RRULE:FREQ=MONTHLY;INTERVAL=2;BYDAY=1WE"])} loading={false} onChange={onChange} />);
    const nth = screen.getByRole("combobox", { name: "Monthly on" }) as HTMLSelectElement;
    expect(nth.value).toBe("nth");
    fireEvent.change(nth, { target: { value: "day" } });
    expect(onChange).toHaveBeenLastCalledWith(["RRULE:FREQ=MONTHLY;INTERVAL=2"]);
  });
});

describe("names of the repeat lists", () => {
  it("a custom monthly rule has three lists, each with its own name for a screen reader", () => {
    show(draft(["RRULE:FREQ=MONTHLY;INTERVAL=2"]));
    fireEvent.change(screen.getByRole("combobox", { name: "Repeat" }), { target: { value: "custom" } });
    const names = screen.getAllByRole("combobox").map((c) => c.getAttribute("aria-label") ?? c.closest("label")?.firstChild?.textContent);
    expect(names).toEqual(["Repeat", "Repeat period", "Monthly on"]);
  });
});

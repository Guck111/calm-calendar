// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLang } from "../shared/i18n";
import { ReminderField, type ReminderValue } from "./ReminderField";

beforeEach(() => setLang("en", "en-GB"));
afterEach(() => {
  cleanup();
  setLang("ru");
});

type Setup = { value: ReminderValue; allDay?: boolean; calendarDefaults?: number[]; max?: number; emailCount?: number; saved?: boolean };

/** the field keeps no value of its own: the form does */
const show = ({ value, allDay = false, calendarDefaults = [], max = 5, emailCount = 0, saved = false }: Setup) => {
  const changes = vi.fn();
  const Form = () => {
    const [current, setCurrent] = useState(value);
    return (
      <ReminderField
        value={current}
        allDay={allDay}
        calendarDefaults={calendarDefaults}
        max={max}
        emailCount={emailCount}
        saved={saved}
        onChange={(next) => {
          changes(next);
          setCurrent(next);
        }}
      />
    );
  };
  render(<Form />);
  return changes;
};

const rows = () => screen.getAllByRole("combobox", { name: "Reminder" }) as HTMLSelectElement[];
const chosen = (select: HTMLSelectElement) => select.selectedOptions[0].textContent;
const options = (select: HTMLSelectElement) => [...select.options].map((o) => o.textContent);
const pick = (select: HTMLSelectElement, label: string) => {
  const option = [...select.options].find((o) => o.textContent === label);
  if (!option) throw new Error(`no option "${label}" among: ${options(select).join(" | ")}`);
  fireEvent.change(select, { target: { value: option.value } });
};
const add = () => screen.queryByRole("button", { name: "Add a reminder" });
const removes = () => screen.queryAllByRole("button", { name: "Remove the reminder" });
const amount = () => screen.getByRole("spinbutton", { name: "How long before" }) as HTMLInputElement;
const unit = () => screen.getByRole("combobox", { name: "Unit of time" }) as HTMLSelectElement;
const days = () => screen.getByRole("spinbutton", { name: "Days before" }) as HTMLInputElement;
const time = () => screen.getByLabelText("Time") as HTMLInputElement;

describe("reminder of a timed event", () => {
  it("a new event follows the calendar and names its reminders", () => {
    show({ value: "default", calendarDefaults: [10, 60] });
    expect(rows()).toHaveLength(1);
    expect(chosen(rows()[0])).toBe("As in the calendar (10 minutes before, 1 hour before)");
    expect(options(rows()[0])).toEqual([
      "As in the calendar (10 minutes before, 1 hour before)",
      "No reminder",
      "At the start",
      "5 minutes before",
      "10 minutes before",
      "30 minutes before",
      "1 hour before",
      "1 day before",
      "Custom…",
    ]);
    expect(add()).toBeNull();
    expect(removes()).toHaveLength(0);
  });

  it("a calendar without popup reminders is just named", () => {
    show({ value: "default" });
    expect(chosen(rows()[0])).toBe("As in the calendar");
  });

  it("a usual time, no reminder and back to the calendar's", () => {
    const changes = show({ value: "default" });
    pick(rows()[0], "30 minutes before");
    expect(changes).toHaveBeenLastCalledWith([30]);
    expect(chosen(rows()[0])).toBe("30 minutes before");
    pick(rows()[0], "No reminder");
    expect(changes).toHaveBeenLastCalledWith([]);
    expect(chosen(rows()[0])).toBe("No reminder");
    expect(add()).toBeNull();
    pick(rows()[0], "As in the calendar");
    expect(changes).toHaveBeenLastCalledWith("default");
  });

  it("more reminders are added up to the limit, each with the next usual time", () => {
    const changes = show({ value: [10], max: 3 });
    fireEvent.click(add() as HTMLElement);
    expect(changes).toHaveBeenLastCalledWith([10, 30]);
    fireEvent.click(add() as HTMLElement);
    expect(changes).toHaveBeenLastCalledWith([10, 30, 60]);
    expect(rows().map(chosen)).toEqual(["10 minutes before", "30 minutes before", "1 hour before"]);
    expect(add()).toBeNull();
  });

  it("several reminders: each row has only times and its own cross", () => {
    const changes = show({ value: [30, 1440] });
    expect(options(rows()[0])).not.toContain("No reminder");
    expect(options(rows()[1])).not.toContain("As in the calendar");
    expect(removes()).toHaveLength(2);
    pick(rows()[1], "1 hour before");
    expect(changes).toHaveBeenLastCalledWith([30, 60]);
    fireEvent.click(removes()[0]);
    expect(changes).toHaveBeenLastCalledWith([60]);
    expect(rows().map(chosen)).toEqual(["1 hour before"]);
    expect(removes()).toHaveLength(0);
    expect(options(rows()[0])).toContain("No reminder");
  });

  it("an unusual time from Google is shown as it is, with the fields to change it", () => {
    const changes = show({ value: [45] });
    expect(chosen(rows()[0])).toBe("45 minutes before");
    expect(amount().value).toBe("45");
    expect(chosen(unit())).toBe("minutes");
    fireEvent.change(amount(), { target: { value: "50" } });
    expect(changes).toHaveBeenLastCalledWith([50]);
    pick(unit(), "hours");
    expect(changes).toHaveBeenLastCalledWith([3000]);
    expect(chosen(rows()[0])).toBe("50 hours before");
  });

  it("Custom opens the fields with the time the row had; a usual time closes them", () => {
    const changes = show({ value: [30] });
    pick(rows()[0], "Custom…");
    expect(changes).not.toHaveBeenCalled();
    expect(amount().value).toBe("30");
    expect(chosen(rows()[0])).toBe("Custom…");
    pick(rows()[0], "5 minutes before");
    expect(screen.queryByRole("spinbutton")).toBeNull();
  });

  it("Custom from the calendar's reminders starts with ten minutes", () => {
    const changes = show({ value: "default" });
    pick(rows()[0], "Custom…");
    expect(changes).toHaveBeenLastCalledWith([10]);
    expect(amount().value).toBe("10");
  });

  it("the unit stays while the number is typed: 60 minutes do not turn into 1 hour", () => {
    show({ value: [45] });
    fireEvent.change(amount(), { target: { value: "60" } });
    expect(amount().value).toBe("60");
    expect(chosen(unit())).toBe("minutes");
    fireEvent.change(amount(), { target: { value: "600" } });
    expect(amount().value).toBe("600");
  });

  it("no more than four weeks", () => {
    const changes = show({ value: [45] });
    pick(unit(), "weeks");
    expect(changes).toHaveBeenLastCalledWith([40320]);
    expect(amount().value).toBe("4");
  });

  it("a cleared number waits for the new one instead of jumping to zero", () => {
    const changes = show({ value: [45] });
    fireEvent.change(amount(), { target: { value: "" } });
    expect(changes).not.toHaveBeenCalled();
    expect(amount().value).toBe("");
    fireEvent.change(amount(), { target: { value: "7" } });
    expect(changes).toHaveBeenLastCalledWith([7]);
    expect(amount().value).toBe("7");
    // leaving the field shows what was saved
    fireEvent.change(amount(), { target: { value: "" } });
    fireEvent.blur(amount());
    expect(amount().value).toBe("7");
    expect(amount().min).toBe("0");
  });

  it("a removed row takes its custom fields and its unit with it", () => {
    show({ value: [30, 10] });
    pick(rows()[0], "Custom…");
    expect(amount().value).toBe("30");
    fireEvent.click(removes()[0]);
    expect(rows().map(chosen)).toEqual(["10 minutes before"]);
    expect(screen.queryByRole("spinbutton")).toBeNull();
    cleanup();

    show({ value: [45, 120] });
    fireEvent.change(screen.getAllByRole("spinbutton")[0], { target: { value: "50" } });
    fireEvent.click(removes()[0]);
    // the two hours left are not counted in the minutes of the removed row
    expect(amount().value).toBe("2");
    expect(chosen(unit())).toBe("hours");
  });

  it("with no room left for a reminder the list offers no times", () => {
    const changes = show({ value: "default", calendarDefaults: [10], max: 0 });
    expect(options(rows()[0])).toEqual(["As in the calendar (10 minutes before)", "No reminder"]);
    pick(rows()[0], "No reminder");
    expect(changes).toHaveBeenLastCalledWith([]);
    expect(options(rows()[0])).toEqual(["As in the calendar (10 minutes before)", "No reminder"]);
  });

  it("with the limit reached there is no Add", () => {
    show({ value: [0, 5, 10, 30, 60] });
    expect(add()).toBeNull();
    cleanup();
    show({ value: [10], max: 1 });
    expect(add()).toBeNull();
  });
});

describe("reminder of an all-day event", () => {
  it("offers a day and a time, not minutes before midnight", () => {
    show({ value: "default", allDay: true, calendarDefaults: [10] });
    // Google doesn't tell the all-day defaults of a calendar
    expect(options(rows()[0])).toEqual([
      "As in the calendar",
      "No reminder",
      "1 day before, at 09:00",
      "1 day before, at 18:00",
      "2 days before, at 09:00",
      "7 days before, at 09:00",
      "Custom…",
    ]);
  });

  it("a second reminder takes the next usual time", () => {
    const changes = show({ value: [900], allDay: true });
    fireEvent.click(add() as HTMLElement);
    expect(changes).toHaveBeenLastCalledWith([900, 360]);
  });

  it("a custom one is days before and a clock time", () => {
    const changes = show({ value: [3 * 1440 - 450], allDay: true });
    expect(chosen(rows()[0])).toBe("3 days before, at 07:30");
    expect(days().value).toBe("3");
    expect(time().value).toBe("07:30");
    fireEvent.change(days(), { target: { value: "5" } });
    expect(changes).toHaveBeenLastCalledWith([5 * 1440 - 450]);
    fireEvent.change(time(), { target: { value: "20:00" } });
    expect(changes).toHaveBeenLastCalledWith([5 * 1440 - 1200]);
  });

  it("the fields are a number of days from 1 to 28 and a clock time", () => {
    show({ value: [3 * 1440 - 450], allDay: true });
    expect([days().type, days().min, days().max]).toEqual(["number", "1", "28"]);
    expect(time().value).toBe("07:30");
    expect(days().checkValidity()).toBe(true);
  });

  it("cleared days wait for the new number: 3 typed after clearing is 3, not 13", () => {
    const changes = show({ value: [900], allDay: true });
    pick(rows()[0], "Custom…");
    fireEvent.change(days(), { target: { value: "" } });
    expect(changes).not.toHaveBeenCalled();
    expect(days().value).toBe("");
    fireEvent.change(days(), { target: { value: "3" } });
    expect(changes).toHaveBeenLastCalledWith([3 * 1440 - 540]);
    expect(days().value).toBe("3");
  });

  it("a reminder on the day itself does not hold the form back: zero days is allowed while it is shown", () => {
    for (const minutes of [0, -540]) {
      show({ value: [minutes], allDay: true });
      expect(days().value).toBe("0");
      expect(days().min).toBe("0");
      expect(days().checkValidity()).toBe(true);
      cleanup();
    }
  });

  it("a fifth reminder is a new time, not a copy of the first", () => {
    const changes = show({ value: [900, 360, 2340, 9540], allDay: true });
    fireEvent.click(add() as HTMLElement);
    expect(changes).toHaveBeenLastCalledWith([900, 360, 2340, 9540, 3780]);
    expect(rows().map(chosen).at(-1)).toBe("3 days before, at 09:00");
  });

  it("a reminder on the day itself, set on the Google website, is shown; a change moves it to the day before", () => {
    const changes = show({ value: [-540], allDay: true });
    expect(chosen(rows()[0])).toBe("On the day, at 09:00");
    fireEvent.change(time(), { target: { value: "10:00" } });
    expect(changes).toHaveBeenLastCalledWith([1440 - 600]);
  });
});

describe("email reminders set in Google", () => {
  const warning = () => screen.queryByText("Email reminders set in Google will be removed");

  it("are named as going away only when the calendar's reminders are chosen", () => {
    show({ value: [30], emailCount: 1 });
    expect(warning()).toBeNull();
    pick(rows()[0], "As in the calendar");
    expect(warning()).toBeTruthy();
    expect(screen.getByRole("group", { description: "Email reminders set in Google will be removed" })).toBeTruthy();
    pick(rows()[0], "No reminder");
    expect(warning()).toBeNull();
  });

  it("without them nothing is said", () => {
    show({ value: "default" });
    expect(warning()).toBeNull();
  });
});

describe("reminders on the day of an all-day event, set on the Google website", () => {
  const note = () => screen.queryByText("Reminders on the day itself, set on the Google website, are not shown here");

  it("are named as unseen when Google says a saved all-day event has no reminder", () => {
    show({ value: [], allDay: true, saved: true });
    expect(note()).toBeTruthy();
    expect(screen.getByRole("group", { description: "Reminders on the day itself, set on the Google website, are not shown here" })).toBeTruthy();
  });

  it("are not mentioned for a new event, a timed one, or one with reminders", () => {
    for (const setup of [
      { value: [], allDay: true },
      { value: [], saved: true },
      { value: [900], allDay: true, saved: true },
      { value: "default", allDay: true, saved: true },
    ] as Setup[]) {
      show(setup);
      expect(note()).toBeNull();
      cleanup();
    }
  });
});

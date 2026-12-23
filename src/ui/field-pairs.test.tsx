// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { allSettled, type Scope } from "effector";
import * as fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { $draft, $editorError, editClicked, editorClosed, eventOpened, loadSeriesFx, saveFx, slotClicked } from "../model/editor";
import { draftRule, followingRecurrence } from "../shared/api/calendar";
import type { EventDraft } from "../shared/api/types";
import { setLang } from "../shared/i18n";
import { fromDateKey } from "../shared/lib/date";
import { displayDate, parseDate } from "../shared/lib/date-input";
import { minutesOfKey, parseTime } from "../shared/lib/time-input";
import { EventEditor } from "./EventEditor";
import { appScope, event, renderIn } from "./app-scope.test-utils";

let scope: Scope;
let saves: EventDraft[];

beforeEach(() => setLang("en", "en-GB"));
afterEach(async () => {
  cleanup();
  await allSettled(editorClosed, { scope });
  setLang("ru");
});

const open = async () => {
  saves = [];
  scope = await appScope({ handlers: [[saveFx, async ({ draft }: { draft: EventDraft }) => void saves.push(draft)]] });
  await allSettled(slotClicked, { scope, params: { start: new Date(2026, 10, 11, 9) } });
  renderIn(scope, <EventEditor />);
};

const field = (name: string) => screen.getByLabelText(name) as HTMLInputElement;
const until = () => document.querySelectorAll<HTMLInputElement>("[data-date-field]")[2];
const leave = (el: HTMLElement) => act(() => el.blur());
const typeIn = (el: HTMLInputElement, text: string) => {
  act(() => el.focus());
  fireEvent.input(el, { target: { value: text } });
  leave(el);
};
const press = (el: HTMLInputElement, key: string, shiftKey = false) => {
  act(() => el.focus());
  fireEvent.keyDown(el, { key, shiftKey });
  leave(el);
};
const end = (index: number) => fireEvent.click(screen.getAllByRole("radio")[index]);

const steps = {
  start: (text: string) => typeIn(field("Start date"), text),
  end: (text: string) => typeIn(field("End date"), text),
  from: (text: string) => typeIn(field("Start time"), text),
  to: (text: string) => typeIn(field("End time"), text),
  until: (text: string) => typeIn(until(), text),
  weekEarlier: () => press(field("Start date"), "ArrowDown", true),
  allDay: () => fireEvent.click(screen.getByRole("checkbox", { name: "All day" })),
  repeat: () => fireEvent.change(screen.getByRole("combobox", { name: "Repeat" }), { target: { value: "custom" } }),
  never: () => end(0),
  on: () => end(1),
  after: () => end(2),
};
type Step = [keyof typeof steps, string?];
const run = ([name, text = ""]: Step) => steps[name](text);

const endOf = (d: EventDraft) => {
  const { rule } = draftRule(d);
  if (!rule) return "";
  return rule.end.kind === "until" ? ` until ${rule.end.date}` : rule.end.kind === "count" ? ` ${rule.end.count} times` : " never ends";
};
const summary = (d: EventDraft) =>
  `${d.startDate}${d.allDay ? "" : ` ${d.startTime}`} - ${d.endDate}${d.allDay ? "" : ` ${d.endTime}`}${endOf(d)}`;
const save = async () => {
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await act(async () => {});
  return saves.length ? summary(saves[0]) : (scope.getState($editorError) ?? "a field is wrong");
};

describe("fields that change each other are saved as they are shown", () => {
  it.each<[string, Step[], string]>([
    ["start, then end", [["start", "20/11/2026"], ["end", "21/11/2026"]], "2026-11-20 09:00 - 2026-11-21 10:00"],
    ["end, then start: the length stays", [["end", "13/11/2026"], ["start", "20/11/2026"]], "2026-11-20 09:00 - 2026-11-22 10:00"],
    ["end before the start", [["end", "10/11/2026"]], "The event ends before it starts"],
    ["end before the start, then an earlier start", [["end", "10/11/2026"], ["start", "02/11/2026"]], "2026-11-02 09:00 - 2026-11-02 09:15"],
    ["wrong end, then start", [["end", "31/11/2026"], ["start", "20/11/2026"]], "2026-11-20 09:00 - 2026-11-20 10:00"],
    ["wrong start, then end", [["start", "31/11/2026"], ["end", "12/11/2026"]], "a field is wrong"],
    ["start time, then end time", [["from", "13:00"], ["to", "15:30"]], "2026-11-11 13:00 - 2026-11-11 15:30"],
    ["end time, then start time", [["to", "11:30"], ["from", "13:00"]], "2026-11-11 13:00 - 2026-11-11 15:30"],
    ["wrong end time, then start time", [["to", "24:30"], ["from", "23:30"]], "2026-11-11 23:30 - 2026-11-12 00:30"],
    ["wrong start time, then end time", [["from", "24:30"], ["to", "12:00"]], "a field is wrong"],
    ["start date, then end time before the start", [["start", "20/11/2026"], ["to", "8:00"]], "The event ends before it starts"],
    ["repeat end, then start", [["repeat"], ["until", "20/12/2026"], ["start", "13/11/2026"]], "2026-11-13 09:00 - 2026-11-13 10:00 until 2026-12-20"],
    ["start, then repeat end", [["repeat"], ["start", "02/11/2026"], ["until", "10/11/2026"]], "2026-11-02 09:00 - 2026-11-02 10:00 until 2026-11-10"],
    ["repeat end before the start, then an earlier start", [["repeat"], ["until", "10/11/2026"], ["start", "02/11/2026"]], "2026-11-02 09:00 - 2026-11-02 10:00 until 2026-11-10"],
    ["the same without a year", [["repeat"], ["until", "20/12/2026"], ["until", "10/11"], ["start", "02/11/2026"]], "2026-11-02 09:00 - 2026-11-02 10:00 until 2026-11-10"],
    ["the same with the arrows", [["repeat"], ["until", "10/11/2026"], ["weekEarlier"]], "2026-11-04 09:00 - 2026-11-04 10:00 until 2026-11-10"],
    ["the same all day", [["repeat"], ["allDay"], ["until", "10/11/2026"], ["start", "02/11/2026"]], "2026-11-02 - 2026-11-02 until 2026-11-10"],
    ["repeat end before the start", [["repeat"], ["until", "10/11/2026"]], "a field is wrong"],
    ["repeat end, then a start after it", [["repeat"], ["until", "20/11/2026"], ["start", "01/12/2026"]], "The repeat ends before the event starts"],
    ["the same, then the start back", [["repeat"], ["until", "20/11/2026"], ["start", "01/12/2026"], ["start", "12/11/2026"]], "2026-11-12 09:00 - 2026-11-12 10:00 until 2026-11-20"],
    ["wrong repeat end, then start", [["repeat"], ["until", "31/11/2026"], ["start", "02/11/2026"]], "a field is wrong"],
    ["wrong start, then repeat end", [["repeat"], ["start", "31/11/2026"], ["until", "20/11/2026"]], "a field is wrong"],
    ["wrong time, then all day", [["from", "24:30"], ["allDay"]], "2026-11-11 - 2026-11-11"],
    ["wrong time, then all day and back", [["from", "24:30"], ["allDay"], ["allDay"]], "2026-11-11 09:00 - 2026-11-11 10:00"],
    ["wrong date, then all day", [["start", "31/11/2026"], ["allDay"]], "a field is wrong"],
    ["repeat end, then all day", [["repeat"], ["until", "20/11/2026"], ["allDay"]], "2026-11-11 - 2026-11-11 until 2026-11-20"],
    ["wrong repeat end, then never", [["repeat"], ["until", "31/11/2026"], ["never"]], "2026-11-11 09:00 - 2026-11-11 10:00 never ends"],
    ["wrong repeat end, then a number", [["repeat"], ["until", "31/11/2026"], ["after"]], "2026-11-11 09:00 - 2026-11-11 10:00 10 times"],
    ["repeat end before the start, then never, an earlier start and a date again", [["repeat"], ["until", "10/11/2026"], ["never"], ["start", "02/11/2026"], ["on"]], "2026-11-02 09:00 - 2026-11-02 10:00 until 2027-02-02"],
    ["never, then a repeat end", [["repeat"], ["never"], ["until", "20/11/2026"]], "2026-11-11 09:00 - 2026-11-11 10:00 until 2026-11-20"],
    ["a number, then a wrong repeat end", [["repeat"], ["after"], ["until", "31/11/2026"]], "a field is wrong"],
  ])("%s", async (_, list, saved) => {
    await open();
    list.forEach(run);
    expect(await save()).toBe(saved);
  });

  it("a repeat end that became right is shown as the region writes it", async () => {
    await open();
    for (const step of [["repeat"], ["until", "20/12/2026"], ["until", "10/11"]] as Step[]) run(step);
    expect([until().value, until().checkValidity()]).toEqual(["10/11", false]);
    run(["start", "02/11/2026"]);
    expect([until().value, until().checkValidity()]).toEqual([displayDate("2026-11-10"), true]);
  });

  it("whatever is typed in whatever order, a field that is not wrong shows what the form holds", async () => {
    const text = (...texts: string[]) => fc.constantFrom(...texts);
    const dates = text("11/11/2026", "10/11/2026", "02/11/2026", "20/11/2026", "01/12", "5/1", "14/12/20", "31/11/2026", "x", "");
    const times = text("9:00", "23:30", "00:15", "12", "8:05 pm", "24:30", "x", "");
    const step = fc.oneof(
      fc.tuple(fc.constantFrom("start", "end", "until", "until"), dates),
      fc.tuple(fc.constantFrom("from", "to"), times),
      fc.tuple(fc.constantFrom("weekEarlier", "allDay", "never", "on", "after"), fc.constant("")),
    ) as fc.Arbitrary<Step>;
    const shown = () => {
      const d = scope.getState($draft) as EventDraft;
      const day = (el: HTMLInputElement, key: string) => !el.checkValidity() || parseDate(el.value, fromDateKey(key)) === key;
      const time = (name: string, key: string) => d.allDay || !field(name).checkValidity() || parseTime(field(name).value) === minutesOfKey(key);
      const last = endOf(d).split(" until ")[1];
      return [day(field("Start date"), d.startDate), day(field("End date"), d.endDate), time("Start time", d.startTime), time("End time", d.endTime), !last || day(until(), last)];
    };
    await fc.assert(
      fc.asyncProperty(fc.array(step, { minLength: 2, maxLength: 6 }), async (list) => {
        await open();
        run(["repeat"]);
        for (const one of list) {
          if (one[0] === "from" || one[0] === "to") if (!screen.queryByLabelText("Start time")) continue;
          run(one);
          expect(shown()).toEqual([true, true, true, true, true]);
        }
        cleanup();
        await allSettled(editorClosed, { scope });
      }),
      { numRuns: 40, seed: 2 },
    );
  }, 60_000);
});

describe("the end typed for a series in the form of one of its events", () => {
  const openSeries = async (rule: string, day: string) => {
    saves = [];
    const start = new Date(`${day}T08:00:00Z`);
    const originalStart = { dateTime: start.toISOString(), timeZone: "Europe/Warsaw" };
    const master = { id: "s", recurrence: [`RRULE:${rule}`], start: { dateTime: "2026-01-01T08:00:00Z", timeZone: "Europe/Warsaw" } };
    scope = await appScope({
      handlers: [
        [saveFx, async ({ draft }: { draft: EventDraft }) => void saves.push(draft)],
        [loadSeriesFx, async () => ({ recurrence: master.recurrence, start: master.start })],
      ],
    });
    const end = new Date(start.getTime() + 3_600_000);
    await allSettled(eventOpened, { scope, params: event({ start, end, timeZone: "Europe/Warsaw", recurring: true, recurringEventId: "s", originalStart }) });
    await allSettled(editClicked, { scope });
    renderIn(scope, <EventEditor />);
    return master;
  };
  const byKeys = (el: HTMLInputElement, text: string) => {
    act(() => el.focus());
    for (let length = 1; length <= text.length; length++) fireEvent.input(el, { target: { value: text.slice(0, length) } });
    leave(el);
  };
  const saveAs = async (button: string, master: Parameters<typeof followingRecurrence>[1]) => {
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await act(async () => {});
    const scopeButton = screen.queryByRole("button", { name: button });
    if (scopeButton) fireEvent.click(scopeButton);
    await act(async () => {});
    return saves.length ? followingRecurrence(saves[0], master, 0)[0].replace("RRULE:", "") : (scope.getState($editorError) ?? "a field is wrong");
  };
  const following = "This and following events";
  const last = ";UNTIL=20270316T225959Z";

  it.each([
    ["FREQ=MONTHLY;BYDAY=2WE", "2026-11-11", "FREQ=MONTHLY;BYDAY=1MO"],
    ["FREQ=MONTHLY;BYDAY=-1WE", "2026-11-25", "FREQ=MONTHLY;BYDAY=1MO"],
    ["FREQ=MONTHLY;BYMONTHDAY=11", "2026-11-11", "FREQ=MONTHLY"],
    ["FREQ=MONTHLY", "2026-11-11", "FREQ=MONTHLY"],
    ["FREQ=YEARLY;BYMONTH=11;BYMONTHDAY=11", "2026-11-11", "FREQ=YEARLY"],
    ["FREQ=WEEKLY;BYDAY=WE", "2026-11-11", "FREQ=WEEKLY;BYDAY=MO"],
    ["FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE", "2026-11-11", "FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE"],
    ["FREQ=DAILY", "2026-11-11", "FREQ=DAILY"],
  ])("%s on %s: an end before the start is saved once the start moves before it, and is not saved until then", async (rule, day, saved) => {
    for (const [type, refusal] of [[typeIn, "a field is wrong"], [byKeys, "The repeat ends before the event starts"]] as const) {
      const master = await openSeries(rule + last, day);
      type(until(), "10/11/2026");
      expect(await saveAs(following, master)).toBe("a field is wrong");
      type(field("Start date"), displayDate(day));
      expect([until().value, await saveAs(following, master)]).toEqual(["10/11/2026", refusal]);
      type(field("Start date"), "02/11/2026");
      expect([until().value, until().checkValidity()]).toEqual(["10/11/2026", true]);
      expect(await saveAs(following, master)).toBe(`${saved};UNTIL=20261110T225959Z`);
      cleanup();
      await allSettled(editorClosed, { scope });
    }
  });

  it.each<[string, () => void, string]>([
    ["all day", () => steps.allDay(), "FREQ=MONTHLY;BYDAY=1MO;UNTIL=20261110"],
    ["another hour", () => steps.from("23:30"), "FREQ=MONTHLY;BYDAY=1MO;UNTIL=20261110T225959Z"],
    ["weeks", () => fireEvent.change(screen.getByRole("combobox", { name: "Repeat period" }), { target: { value: "WEEKLY" } }), "FREQ=WEEKLY;BYDAY=MO;UNTIL=20261110T225959Z"],
    ["the day of the month", () => fireEvent.change(screen.getByRole("combobox", { name: "Monthly on" }), { target: { value: "day" } }), "FREQ=MONTHLY;UNTIL=20261110T225959Z"],
  ])("an end before the start stays wrong after a change to %s and is saved once the start moves before it", async (_, change, saved) => {
    const master = await openSeries(`FREQ=MONTHLY;BYDAY=2WE${last}`, "2026-11-11");
    byKeys(until(), "10/11/2026");
    change();
    expect([until().value, until().checkValidity(), await saveAs(following, master)]).toEqual(["10/11/2026", false, "a field is wrong"]);
    byKeys(field("Start date"), "02/11/2026");
    expect(await saveAs(following, master)).toBe(saved);
  });

  it("an end before the start does not let this event alone be saved either", async () => {
    const master = await openSeries(`FREQ=MONTHLY;BYDAY=2WE${last}`, "2026-11-11");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await act(async () => {});
    byKeys(until(), "10/11/2026");
    expect(await saveAs("This event", master)).toBe("a field is wrong");
  });

  it("a rule nobody changed is shown as it is saved: it follows the start and keeps its end", async () => {
    const master = await openSeries(`FREQ=MONTHLY;BYDAY=2WE${last}`, "2026-11-11");
    byKeys(field("Start date"), "03/11/2026");
    expect(screen.getByRole("option", { name: "Monthly, on the first Tuesday, until 16 March 2027" })).toBeTruthy();
    expect(until().value).toBe("16/03/2027");
    expect(await saveAs(following, master)).toBe(`FREQ=MONTHLY;BYDAY=1TU${last}`);
  });
});

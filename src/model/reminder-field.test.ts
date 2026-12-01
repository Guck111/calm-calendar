// The "Reminder" field of the event form: what the draft holds and what survives an edit, a copy and a series split
import { allSettled, fork } from "effector";
import { describe, expect, it } from "vitest";
import { bodyBaseline, changedFields, draftToBody, planFollowing, toCalendarEvent, type RawEvent } from "../shared/api/calendar";
import type { CalendarEvent } from "../shared/api/types";
import { $draft, applyChange, draftChanged, duplicateDraft, fromEvent, slotClicked } from "./editor";

const MINE = "me@example.com\u0000primary";

const event = (over: Record<string, unknown> = {}): CalendarEvent =>
  toCalendarEvent(MINE, {
    id: "e1",
    summary: "Dentist",
    start: { dateTime: "2026-11-11T16:00:00Z", timeZone: "UTC" },
    end: { dateTime: "2026-11-11T16:45:00Z", timeZone: "UTC" },
    ...over,
  }) as CalendarEvent;

const own = { useDefault: false, overrides: [{ method: "popup", minutes: 30 }, { method: "email", minutes: 60 }, { method: "popup", minutes: 1440 }] };

describe("reminders in the draft", () => {
  it("an event opens with its own reminders, or with the calendar's", () => {
    expect(fromEvent(event({ reminders: own }))).toMatchObject({ reminders: [30, 1440], emailReminders: [60] });
    expect(fromEvent(event()).reminders).toBe("default");
    expect(fromEvent(event())).not.toHaveProperty("emailReminders");
    expect(fromEvent(event({ reminders: { useDefault: false } })).reminders).toEqual([]);
  });

  it("a new event starts with the calendar's reminders", async () => {
    const scope = fork();
    await allSettled(slotClicked, { scope, params: { start: new Date(2026, 10, 11, 9, 0) } });
    expect(scope.getState($draft)?.reminders).toBe("default");
  });

  it("an opened event with nothing changed sends no reminders", () => {
    const draft = fromEvent(event({ reminders: own }));
    expect(changedFields(draftToBody(draft), draft.baseline)).toEqual({});
  });

  it("a change in the form sends the new list and keeps the email reminder", async () => {
    const scope = fork();
    await allSettled($draft, { scope, params: fromEvent(event({ reminders: own })) });
    await allSettled(draftChanged, { scope, params: { reminders: [10] } });
    const draft = scope.getState($draft);
    expect(draft && changedFields(draftToBody(draft), draft.baseline)).toEqual({
      reminders: { useDefault: false, overrides: [{ method: "popup", minutes: 10 }, { method: "email", minutes: 60 }] },
    });
  });

  it("the baseline of the form knows the reminders", () => {
    expect(JSON.parse(bodyBaseline(fromEvent(event({ reminders: own }))).reminders)).toEqual({
      useDefault: false,
      overrides: [{ method: "popup", minutes: 30 }, { method: "popup", minutes: 1440 }, { method: "email", minutes: 60 }],
    });
  });
});

describe("all day and reminders", () => {
  const timed = fromEvent(event({ reminders: own }));

  it("switching to all day or back returns to the calendar's reminders: minutes mean another time there", () => {
    const allDay = applyChange(timed, { allDay: true });
    expect(allDay.reminders).toBe("default");
    expect(applyChange({ ...allDay, reminders: [900] }, { allDay: false }).reminders).toBe("default");
  });

  it("no reminder stays no reminder: it means the same for both kinds of event", () => {
    const none = { ...timed, reminders: [] };
    expect(applyChange(none, { allDay: true }).reminders).toEqual([]);
    expect(applyChange({ ...none, allDay: true }, { allDay: false }).reminders).toEqual([]);
    expect(applyChange({ ...timed, reminders: "default" }, { allDay: true }).reminders).toBe("default");
  });

  it("other changes and the same all-day value keep them", () => {
    expect(applyChange(timed, { startTime: "10:00" }).reminders).toEqual([30, 1440]);
    expect(applyChange(timed, { allDay: false }).reminders).toEqual([30, 1440]);
    expect(applyChange(timed, { title: "x" }).reminders).toEqual([30, 1440]);
  });

  it("a draft without the field stays without it", () => {
    const { reminders: _, ...bare } = timed;
    expect(applyChange(bare, { allDay: true })).not.toHaveProperty("reminders");
  });

  it("reminders chosen together with the switch are kept", () => {
    expect(applyChange(timed, { allDay: true, reminders: [900] }).reminders).toEqual([900]);
  });
});

describe("reminders outside one event", () => {
  it("a copy has the same reminders and sends them with the new event", () => {
    const copy = duplicateDraft(event({ reminders: own }), [MINE]);
    expect(copy).toMatchObject({ reminders: [30, 1440], emailReminders: [60] });
    expect(draftToBody(copy).reminders).toEqual({
      useDefault: false,
      overrides: [{ method: "popup", minutes: 30 }, { method: "popup", minutes: 1440 }, { method: "email", minutes: 60 }],
    });
  });

  // weekly series on Wednesdays from November 4, 2026; the occurrence of November 11
  const master: RawEvent & Record<string, unknown> = {
    id: "s",
    start: { dateTime: "2026-11-04T16:00:00Z", timeZone: "UTC" },
    end: { dateTime: "2026-11-04T16:45:00Z", timeZone: "UTC" },
    recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE"],
    reminders: own,
  };
  const occurrence = (over: Record<string, unknown> = {}) =>
    fromEvent(
      event({ id: "s_20261111", recurringEventId: "s", originalStartTime: { dateTime: "2026-11-11T16:00:00Z", timeZone: "UTC" }, reminders: own, ...over }),
      master.recurrence,
    );

  it("this and following: the new series keeps the reminders of the old one", () => {
    const plan = planFollowing(occurrence(), master, 0);
    expect(plan.kind === "split" && plan.create.reminders).toEqual({
      useDefault: false,
      overrides: [{ method: "popup", minutes: 30 }, { method: "popup", minutes: 1440 }, { method: "email", minutes: 60 }],
    });
  });

  it("this and following: reminders changed in the form go to the new series", () => {
    const plan = planFollowing({ ...occurrence(), reminders: [5] }, master, 0);
    expect(plan.kind === "split" && plan.create.reminders).toEqual({
      useDefault: false,
      overrides: [{ method: "popup", minutes: 5 }, { method: "email", minutes: 60 }],
    });
  });

  it("this and following from the first occurrence changes the whole series", () => {
    const first = occurrence({ id: "s_20261104", originalStartTime: { dateTime: "2026-11-04T16:00:00Z", timeZone: "UTC" } });
    const plan = planFollowing({ ...first, reminders: [] }, master, 0);
    expect(plan.kind === "series" && plan.patch.reminders).toEqual({ useDefault: false, overrides: [{ method: "email", minutes: 60 }] });
  });
});

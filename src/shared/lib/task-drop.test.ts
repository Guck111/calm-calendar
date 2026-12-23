import { describe, expect, it } from "vitest";
import type { Task } from "@/shared/api/tasks";
import type { Calendar } from "@/shared/api/types";
import { calendarForTask, eventFromTask, minutesAt, sameDrop, TASK_EVENT_MINUTES } from "./task-drop";

const task: Task = {
  key: "l\u0000t",
  id: "t",
  listId: "l",
  account: "me@gmail.com",
  title: "Fix the kitchen tap",
  notes: "The washer is in the toolbox",
  completed: false,
  position: "1",
};

const calendar = (id: string, over: Partial<Calendar> = {}): Calendar =>
  ({ id, googleId: id, account: "me@gmail.com", name: id, accessRole: "owner", primary: false, ...over }) as Calendar;

describe("the time under the pointer in a day column", () => {
  // a column 1440 px high: a pixel is a minute
  const column = { top: 100, height: 1440 };

  it("is the quarter of an hour the pointer is in", () => {
    expect(minutesAt(column, 100 + 14 * 60)).toBe(14 * 60);
    expect(minutesAt(column, 100 + 14 * 60 + 14)).toBe(14 * 60);
    expect(minutesAt(column, 100 + 14 * 60 + 15)).toBe(14 * 60 + 15);
  });

  it("stays inside the day, with room for the hour the event takes", () => {
    expect(minutesAt(column, 20)).toBe(0);
    expect(minutesAt(column, 100 + 1440 + 50)).toBe(24 * 60 - TASK_EVENT_MINUTES);
    expect(minutesAt(column, 100 + 23 * 60 + 40)).toBe(23 * 60);
  });

  it("follows the height of the column on screen", () => {
    expect(minutesAt({ top: 0, height: 720 }, 360)).toBe(12 * 60);
  });
});

describe("an event made from a task", () => {
  it("takes an hour from the dropped time, with the task's title and notes", () => {
    const draft = eventFromTask(task, { kind: "time", day: "2026-11-11", minutes: 14 * 60 + 30 }, "cal");
    expect(draft).toMatchObject({
      calendarId: "cal",
      title: "Fix the kitchen tap",
      description: "The washer is in the toolbox",
      allDay: false,
      startDate: "2026-11-11",
      startTime: "14:30",
      endDate: "2026-11-11",
      endTime: "15:30",
      location: "",
      recurrence: [],
    });
    expect(draft.id).toBeUndefined();
  });

  it("the last hour of the day ends at midnight of the next one", () => {
    const draft = eventFromTask({ ...task, notes: undefined }, { kind: "time", day: "2026-11-30", minutes: 23 * 60 }, "cal");
    expect(draft).toMatchObject({ startDate: "2026-11-30", startTime: "23:00", endDate: "2026-12-01", endTime: "00:00", description: "" });
  });
});

describe("the calendar for that event", () => {
  it("is the main calendar of the task's account", () => {
    const list = [calendar("team"), calendar("me", { primary: true }), calendar("other", { account: "work@company.com", primary: true })];
    expect(calendarForTask(task, list)?.id).toBe("me");
  });

  it("is the first one that can be written to when the main one cannot", () => {
    const list = [calendar("me", { primary: true, accessRole: "reader" }), calendar("holidays", { accessRole: "reader" }), calendar("team", { accessRole: "writer" })];
    expect(calendarForTask(task, list)?.id).toBe("team");
  });

  it("is none when the account has nothing to write to", () => {
    expect(calendarForTask(task, [calendar("other", { account: "work@company.com" }), calendar("ro", { accessRole: "reader" })])).toBeNull();
  });
});

describe("the same place twice", () => {
  it("is told apart by day and by time", () => {
    expect(sameDrop({ kind: "day", day: "2026-11-11" }, { kind: "day", day: "2026-11-11" })).toBe(true);
    expect(sameDrop({ kind: "day", day: "2026-11-11" }, { kind: "day", day: "2026-11-12" })).toBe(false);
    expect(sameDrop({ kind: "day", day: "2026-11-11" }, { kind: "time", day: "2026-11-11", minutes: 0 })).toBe(false);
    expect(sameDrop({ kind: "time", day: "2026-11-11", minutes: 60 }, { kind: "time", day: "2026-11-11", minutes: 75 })).toBe(false);
    expect(sameDrop(null, null)).toBe(true);
    expect(sameDrop(null, { kind: "day", day: "2026-11-11" })).toBe(false);
  });
});

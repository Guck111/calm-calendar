import { describe, expect, it } from "vitest";
import type { FreeOptions, Slot } from "./free";
import { commonSlots, guestState, withoutSlot } from "./find-time";

const at = (day: number, hour: number, minute = 0, month = 10) => new Date(2026, month, day, hour, minute);
const slot = (day: number, from: [number, number], to: [number, number]): Slot => ({ start: at(day, ...from), end: at(day, ...to) });
const hours = (slots: Slot[]) =>
  slots.map((s) => `${s.start.getDate()} ${s.start.getHours()}:${String(s.start.getMinutes()).padStart(2, "0")}`);

// Wednesday 11 November 2026, 9:50
const NOW = at(11, 9, 50);
const WORK: FreeOptions = { from: 9 * 60, to: 18 * 60, minLength: 30, weekends: false };

describe("a guest at the time of the event", () => {
  const busy = [slot(11, [14, 0], [15, 0]), slot(11, [16, 0], [16, 30])];

  it("is busy when something of theirs overlaps it, and the answer says with what", () => {
    expect(guestState(busy, at(11, 14, 30), at(11, 15, 30))).toEqual({ kind: "busy", slot: busy[0] });
    expect(guestState(busy, at(11, 13, 0), at(11, 17, 0))).toEqual({ kind: "busy", slot: busy[0] });
  });

  it("is free when their time only touches the event", () => {
    expect(guestState(busy, at(11, 15, 0), at(11, 16, 0))).toEqual({ kind: "free" });
    expect(guestState(busy, at(11, 13, 0), at(11, 14, 0))).toEqual({ kind: "free" });
    expect(guestState([], at(11, 13, 0), at(11, 14, 0))).toEqual({ kind: "free" });
  });

  it("is unknown when Google does not tell: never shown as free", () => {
    expect(guestState("unknown", at(11, 13, 0), at(11, 14, 0))).toEqual({ kind: "unknown" });
  });
});

describe("the event being edited does not block its own time", () => {
  it("its old time is cut out of everybody's busy time", () => {
    const busy = [slot(11, [10, 0], [12, 0]), slot(11, [14, 0], [15, 0])];
    expect(withoutSlot(busy, slot(11, [11, 0], [12, 0]))).toEqual([slot(11, [10, 0], [11, 0]), slot(11, [14, 0], [15, 0])]);
    expect(withoutSlot(busy, slot(11, [10, 30], [11, 0]))).toEqual([
      slot(11, [10, 0], [10, 30]),
      slot(11, [11, 0], [12, 0]),
      slot(11, [14, 0], [15, 0]),
    ]);
    expect(withoutSlot(busy, slot(11, [14, 0], [15, 0]))).toEqual([slot(11, [10, 0], [12, 0])]);
  });

  it("a new event cuts nothing, and unknown stays unknown", () => {
    const busy = [slot(11, [10, 0], [12, 0])];
    expect(withoutSlot(busy, null)).toBe(busy);
    expect(withoutSlot("unknown", slot(11, [10, 0], [12, 0]))).toBe("unknown");
  });
});

describe("times when everyone is free", () => {
  it("start on the half hour, not before now, inside working hours", () => {
    const found = commonSlots([], NOW, 60, WORK, NOW);
    expect(hours(found).slice(0, 3)).toEqual(["11 10:00", "11 10:30", "11 11:00"]);
    expect(found.every((s) => s.end.getTime() - s.start.getTime() === 60 * 60_000)).toBe(true);
  });

  it("are the gaps between everybody's busy time", () => {
    const me = [slot(11, [10, 0], [12, 0])];
    const anna = [slot(11, [12, 30], [14, 0]), slot(11, [15, 0], [17, 30])];
    // 12:00–12:30 and 17:30–18:00 are too short for an hour: only 14:00–15:00 is left today
    expect(hours(commonSlots([me, anna], NOW, 60, WORK, NOW))[0]).toBe("11 14:00");
    expect(hours(commonSlots([me, anna], NOW, 30, WORK, NOW)).slice(0, 3)).toEqual(["11 12:00", "11 14:00", "11 14:30"]);
  });

  it("at most three a day and six in all, over a week from the day of the event", () => {
    const found = commonSlots([], NOW, 30, WORK, NOW);
    expect(hours(found)).toEqual(["11 10:00", "11 10:30", "11 11:00", "12 9:00", "12 9:30", "12 10:00"]);
    const lateWeek = commonSlots([[{ start: at(11, 0), end: at(17, 0) }]], NOW, 30, WORK, NOW);
    // Tuesday 17 is the seventh day; the week ends there
    expect(hours(lateWeek)).toEqual(["17 9:00", "17 9:30", "17 10:00"]);
    expect(commonSlots([[{ start: at(11, 0), end: at(18, 0) }]], NOW, 30, WORK, NOW)).toEqual([]);
  });

  it("skip the weekend unless it is switched on", () => {
    const friday = at(13, 17, 0);
    expect(hours(commonSlots([], friday, 60, WORK, friday))).toEqual(["13 17:00", "16 9:00", "16 9:30", "16 10:00", "17 9:00", "17 9:30"]);
    expect(hours(commonSlots([], friday, 60, { ...WORK, weekends: true }, friday)).slice(0, 2)).toEqual(["13 17:00", "14 9:00"]);
  });

  it("an event planned for a later day starts the search on that day", () => {
    expect(hours(commonSlots([], at(18, 15, 0), 60, WORK, NOW))[0]).toBe("18 9:00");
  });

  it("an event in the past starts the search today", () => {
    expect(hours(commonSlots([], at(5, 15, 0), 60, WORK, NOW))[0]).toBe("11 10:00");
  });

  it("a meeting longer than the working day finds nothing", () => {
    expect(commonSlots([], NOW, 10 * 60, WORK, NOW)).toEqual([]);
  });

  it("working hours stay on the clock across the change to winter time", () => {
    // Sunday 25 October 2026 has 25 hours in Europe; the working day still starts at 9 on the clock
    const saturday = at(24, 8, 0, 9);
    const found = commonSlots([], saturday, 60, { ...WORK, weekends: true }, saturday);
    expect(found.map((s) => `${s.start.getDate()} ${s.start.getHours()}`)).toEqual(["24 9", "24 9", "24 10", "25 9", "25 9", "25 10"]);
  });

  it("busy time in any order and overlapping is one busy time", () => {
    const messy = [slot(11, [13, 0], [15, 0]), slot(11, [10, 0], [12, 0]), slot(11, [11, 0], [13, 30])];
    expect(hours(commonSlots([messy], NOW, 60, WORK, NOW))[0]).toBe("11 15:00");
  });
});

// The days deleted from a series while all of it gets another time, over a Google that keeps its events: Google itself makes
// the days of such a series anew and forgets the deleted ones
import { beforeEach, describe, expect, it, vi } from "vitest";
import { bodyBaseline, instant, type RawEvent } from "./google-events";
import { memoryEvents } from "./memory";
import { calendarRef } from "./ref";
import { deleteOccurrence } from "./event-delete";
import { saveEditedEvent } from "./event-save";
import { notInGoogle } from "./repeated-save";
import type { AppError, EventDraft, EventTime, Scope } from "./types";
import { forgetMovesOfOthers } from "./write-queue";
import { t } from "@/shared/i18n";
import { addCalendarDays, addDays, fromDateKey, localTimeZone, toDateKey, toTimeKey } from "@/shared/lib/date";
import { fromZoned, wallClock } from "@/shared/lib/tz";

const googleRequest = vi.hoisted(() => vi.fn());
vi.mock("./bridge", async (original) => ({ ...(await original<typeof import("./bridge")>()), googleRequest }));

type Json = Record<string, unknown>;
const ME = "me@x";
const EVENTS = /^\/calendar\/v3\/calendars\/([^/]+)\/events(?:\/([^/?]+))?(\/instances|\/move)?$/;
const WARSAW = "Europe/Warsaw";
const WEEKDAYS = "RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR";
const GUEST = { email: "ann@x", responseStatus: "accepted" as const };

let events: Json[];
/** what a request gets instead of its answer; Google has done it when lost */
let fails: ((method: string, path: string) => { error: AppError; lost?: boolean } | undefined) | undefined;

const ask = (method: string, suffix = "", query: Record<string, string> = {}, body?: Json): unknown => {
  const path = `/calendar/v3/calendars/primary/events${suffix}`;
  const lists = { primary: events };
  const answer = memoryEvents(lists, "primary", EVENTS.exec(path) as RegExpExecArray, () => "made", method, query, body);
  events = lists.primary;
  return JSON.parse(JSON.stringify(answer));
};

beforeEach(() => {
  forgetMovesOfOthers([]);
  events = [];
  fails = undefined;
  googleRequest.mockReset();
  googleRequest.mockImplementation(async (account: string, method: string, path: string, query?: Record<string, string>, body?: Json) => {
    expect([account, path]).toEqual([ME, expect.stringMatching(/^\/calendar\/v3\/calendars\/primary\/events/)]);
    const failure = fails?.(method, path);
    if (failure && !failure.lost) throw failure.error;
    try {
      const answer = ask(method, path.slice("/calendar/v3/calendars/primary/events".length), query, body);
      if (failure) throw failure.error;
      return answer;
    } catch (e) {
      const status = Number(/^\d{3}/.exec((e as AppError).message)?.[0]);
      throw Object.assign({}, e, status ? { status } : {});
    }
  });
});

const at = (day: string, time: string, timeZone = WARSAW): EventTime => ({ dateTime: fromZoned(day, time, timeZone).toISOString(), timeZone });
/** at 8:00 for half an hour, from Monday 2 November 2026 */
const put = (over: Json = {}): void => {
  events = [{ id: "s", iCalUID: "s@google.com", summary: "Swimming", recurrence: [WEEKDAYS], start: at("2026-11-02", "08:00"), end: at("2026-11-02", "08:30"), ...over }];
};
const daysOf = (id = "s", until = "2026-12-05"): RawEvent[] => (ask("GET", `/${id}/instances`, { timeMax: `${until}T00:00:00Z` }) as { items: RawEvent[] }).items;
const planned = (day: RawEvent): string => {
  const { date, timeZone } = day.originalStartTime as EventTime;
  return date ?? toDateKey(wallClock(instant(day.originalStartTime) as Date, timeZone as string));
};
const remove = (...days: string[]): void => days.forEach((day) => void ask("DELETE", `/${daysOf().find((d) => planned(d) === day)?.id}`));

/** the form of a day, as the app opens it */
const opened = (day = "2026-11-02", id = "s"): EventDraft => {
  const master = ask("GET", `/${id}`) as RawEvent;
  const raw = daysOf(id, day < "2026-12-01" ? undefined : "2028-12-31").find((d) => planned(d) === day) as RawEvent;
  const { date, timeZone } = raw.start as EventTime;
  const [start, end] = [raw.start, raw.end].map((t) => (date ? fromDateKey((t as EventTime).date as string) : wallClock(instant(t) as Date, timeZone as string)));
  const draft: EventDraft = {
    id: raw.id, calendarId: calendarRef(ME, "primary"), recurringEventId: id, title: raw.summary ?? "", location: "", description: "",
    allDay: Boolean(date), ...(date ? {} : { timeZone }), originalStart: raw.originalStartTime,
    startDate: toDateKey(start), startTime: toTimeKey(start), endDate: toDateKey(date ? addCalendarDays(end, -1) : end), endTime: toTimeKey(end),
    recurrence: master.recurrence ?? [], originalRecurrence: master.recurrence ?? [], guests: raw.attendees ?? [],
  };
  return { ...draft, baseline: bodyBaseline(draft) };
};
const save = (over: Partial<EventDraft>, draft = opened(), scope: Scope = "following") => saveEditedEvent({ ...draft, ...over }, scope);
const HALF_PAST = { startTime: "08:30", endTime: "09:00" };

const writes = () => googleRequest.mock.calls.filter(([, method]) => method !== "GET").map(([, method, path, query, body]) => ({ method, path, query, body }));
/** the days the person sees, all the series together */
const shown = (from: string, to: string): string[] =>
  (ask("GET", "", { timeMin: addDays(fromDateKey(from), -1).toISOString(), timeMax: addDays(fromDateKey(to), 2).toISOString() }) as { items: RawEvent[] }).items
    .map((e) => {
      const { date, timeZone } = e.start as EventTime;
      if (date) return date;
      const start = wallClock(instant(e.start) as Date, timeZone as string);
      return `${toDateKey(start)} ${toTimeKey(start)}`;
    })
    .filter((day) => day.slice(0, 10) >= from && day.slice(0, 10) <= to);
const november = (days: number[], time?: string) => days.map((day) => `2026-11-${String(day).padStart(2, "0")}${time ? ` ${time}` : ""}`);

describe("a day deleted from a series stays deleted when the whole series is moved", () => {
  it("to another time: one day, several, past and ahead, in one request", async () => {
    put({ attendees: [GUEST] });
    remove("2026-11-04", "2026-11-12", "2026-11-17");
    await save(HALF_PAST);
    expect(shown("2026-11-02", "2026-11-20")).toEqual(november([2, 3, 5, 6, 9, 10, 11, 13, 16, 18, 19, 20], "08:30"));
    expect(writes()).toHaveLength(1);
    expect(writes()[0]).toMatchObject({ method: "PATCH", path: "/calendar/v3/calendars/primary/events/s", query: { sendUpdates: "all" } });
  });

  it("deleted on another device after the form was opened", async () => {
    put();
    const form = opened();
    remove("2026-11-12");
    await save(HALF_PAST, form);
    expect(shown("2026-11-09", "2026-11-13")).toEqual(november([9, 10, 11, 13], "08:30"));
  });

  it("to another zone at the same clock, over a change of clocks there", async () => {
    put({ recurrence: ["RRULE:FREQ=DAILY"], start: at("2026-10-20", "20:00", "Asia/Tokyo"), end: at("2026-10-20", "21:00", "Asia/Tokyo") });
    remove("2026-10-30", "2026-11-03");
    await save({ timeZone: "America/New_York" }, opened("2026-10-20"));
    expect(shown("2026-10-29", "2026-11-04")).toEqual(["2026-10-29 20:00", "2026-10-31 20:00", ...november([1, 2, 4], "20:00")]);
  });

  it.each([
    ["every Monday to Tuesday: that week has none", "RRULE:FREQ=WEEKLY;BYDAY=MO", "2026-11-03", ["2026-11-16"], [3, 10, 24]],
    ["Monday, Wednesday and Friday, from the Wednesday: the date stays, a day before the start is no matter", "RRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR", "2026-11-04", ["2026-11-13"], [4, 6, 9, 11, 16, 18, 20, 23, 25, 27]],
    ["every day, from the deleted day itself: the person put the start there", "RRULE:FREQ=DAILY;COUNT=5", "2026-11-04", ["2026-11-04", "2026-11-06"], [4, 5, 7, 8]],
    ["Mondays ended by a count: a day beyond the end stays no day", "RRULE:FREQ=WEEKLY;BYDAY=MO;COUNT=3", "2026-11-03", ["2026-11-16"], [3, 10]],
  ])("to another day, %s", async (_, rule, to, deleted, left) => {
    put({ recurrence: [rule] });
    remove(...deleted);
    await save({ startDate: to, endDate: to });
    expect(shown("2026-11-02", "2026-11-27")).toEqual(november(left, "08:00"));
  });

  it("from the 2nd Tuesday of the month to the 2nd Wednesday: that month has none", async () => {
    put({ recurrence: ["RRULE:FREQ=MONTHLY;BYDAY=2TU"], start: at("2026-06-09", "08:00"), end: at("2026-06-09", "08:30") });
    // the 2nd Wednesday of July is the 8th, six days before the 2nd Tuesday
    remove("2026-07-14");
    await save({ startDate: "2026-06-10", endDate: "2026-06-10" }, opened("2026-06-09"));
    expect(shown("2026-06-01", "2026-09-30")).toEqual(["2026-06-10 08:00", "2026-08-12 08:00", "2026-09-09 08:00"]);
  });

  it("a day moved on its own is not a deleted one: it is there, at its place in the series, as Google puts it", async () => {
    put();
    remove("2026-11-12");
    ask("PATCH", `/${daysOf().find((d) => planned(d) === "2026-11-10")?.id}`, {}, { start: at("2026-11-10", "15:00"), end: at("2026-11-10", "15:30") });
    await save(HALF_PAST);
    expect(shown("2026-11-09", "2026-11-13")).toEqual(november([9, 10, 11, 13], "08:30"));
  });

  it("with the days of an all-day series", async () => {
    put({ recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=MO"], start: { date: "2026-11-02" }, end: { date: "2026-11-03" } });
    remove("2026-11-16");
    await save({ startDate: "2026-11-03", endDate: "2026-11-03" });
    expect(shown("2026-11-02", "2026-11-27")).toEqual(november([3, 10, 24]));
    expect(writes()[0].body.recurrence).toEqual(["RRULE:FREQ=WEEKLY;BYDAY=TU", "EXDATE;VALUE=DATE:20261117"]);
  });

  it("from a time to all day and back", async () => {
    put();
    remove("2026-11-12");
    await save({ allDay: true });
    expect(shown("2026-11-09", "2026-11-13")).toEqual(november([9, 10, 11, 13]));
    await save({ allDay: false, timeZone: WARSAW, startTime: "10:00", endTime: "11:00" });
    expect(shown("2026-11-09", "2026-11-13")).toEqual(november([9, 10, 11, 13], "10:00"));
  });

  it("again, to a third time", async () => {
    put();
    remove("2026-11-12");
    await save(HALF_PAST);
    remove("2026-11-17");
    await save({ startTime: "09:00", endTime: "09:30" });
    expect(shown("2026-11-09", "2026-11-18")).toEqual(november([9, 10, 11, 13, 16, 18], "09:00"));
    expect(writes()[1].body.recurrence).toEqual([WEEKDAYS, "EXDATE;TZID=Europe/Warsaw:20261112T090000,20261117T090000"]);
  });

  it("then split from a later day at another time: it is missing in the new series too", async () => {
    put();
    remove("2026-11-05", "2026-11-12");
    await save(HALF_PAST);
    await save({ startTime: "09:00", endTime: "09:30" }, opened("2026-11-10"));
    expect(shown("2026-11-02", "2026-11-13")).toEqual([...november([2, 3, 4, 6, 9], "08:30"), ...november([10, 11, 13], "09:00")]);
  });

  it("ended by a count: it still counts, also when the series is split later", async () => {
    put({ recurrence: [`${WEEKDAYS};COUNT=10`] });
    remove("2026-11-04", "2026-11-05");
    await save(HALF_PAST);
    expect(shown("2026-11-02", "2026-11-30")).toEqual(november([2, 3, 6, 9, 10, 11, 12, 13], "08:30"));
    await save({ title: "Diving" }, opened("2026-11-10"));
    expect(shown("2026-11-02", "2026-11-30")).toEqual(november([2, 3, 6, 9, 10, 11, 12, 13], "08:30"));
  });

  it.each([
    ["at a time the series never had a day", "EXDATE;TZID=Europe/Warsaw:20261104T120000"],
    ["on a day the series never had", "EXDATE;TZID=Europe/Warsaw:20261107T080000"],
    ["on a date added to it", "RDATE;TZID=Europe/Warsaw:20261107T080000\nEXDATE;TZID=Europe/Warsaw:20261107T080000"],
    ["before the series starts", "EXDATE;TZID=Europe/Warsaw:20261030T080000"],
    ["not a date", "EXDATE:soon"],
  ])("a day left out %s does not count in the repeats", async (_, lines) => {
    put({ recurrence: [`${WEEKDAYS};COUNT=10`, ...lines.split("\n")] });
    await save({ title: "Diving" }, opened("2026-11-10"));
    expect(writes()[0].body.recurrence[0]).toBe(`${WEEKDAYS};COUNT=4`);
  });

  it("days of the rule left out, the first one too, count in the repeats", async () => {
    put({ recurrence: [`${WEEKDAYS};COUNT=10`, "exdate:20261102T070000Z,20261104T070000Z"] });
    await save({ title: "Diving" }, opened("2026-11-10"));
    expect(writes()[0].body.recurrence[0]).toBe(`${WEEKDAYS};COUNT=4`);
  });

  it("so does the first day of an all-day series", async () => {
    put({ recurrence: ["RRULE:FREQ=DAILY;COUNT=5", "EXDATE;VALUE=DATE:20261102"], start: { date: "2026-11-02" }, end: { date: "2026-11-03" } });
    await save({ title: "Diving" }, opened("2026-11-04"));
    expect(writes()[0].body.recurrence[0]).toBe("RRULE:FREQ=DAILY;COUNT=3");
  });

  describe("with the rule changed in the form as well", () => {
    it("a date added to the series stays left out, and the day the series starts on now is there", async () => {
      put({ recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=MO", "RDATE;TZID=Europe/Warsaw:20261112T080000", "EXDATE;TZID=Europe/Warsaw:20261112T080000"] });
      remove("2026-11-09", "2026-11-16");
      const lines = ["RRULE:FREQ=DAILY", "RDATE;TZID=Europe/Warsaw:20261112T080000"];
      await save({ ...HALF_PAST, startDate: "2026-11-09", endDate: "2026-11-09", recurrence: lines, recurrenceChosen: true });
      expect(writes()[0].body.recurrence).toEqual(["RRULE:FREQ=DAILY", "EXDATE;TZID=Europe/Warsaw:20261116T083000"]);
    });

    it.each([
      ["to every day: missing on its date", WEEKDAYS, "RRULE:FREQ=DAILY", "2026-11-03", "2026-11-12", [9, 10, 11, 13, 14, 15]],
      ["to every Tuesday: the days it kept are all there", WEEKDAYS, "RRULE:FREQ=WEEKLY;BYDAY=TU", "2026-11-03", "2026-11-09", [10]],
      ["from Mondays to Tuesdays, with another end: missing that week", "RRULE:FREQ=WEEKLY;BYDAY=MO", "RRULE:FREQ=WEEKLY;BYDAY=TU;COUNT=9", "2026-11-03", "2026-11-09", []],
      ["from Mondays to Tuesdays and Thursdays: neither was deleted", "RRULE:FREQ=WEEKLY;BYDAY=MO", "RRULE:FREQ=WEEKLY;BYDAY=TU,TH", "2026-11-03", "2026-11-09", [10, 12]],
      ["to a rule the form cannot follow: it may be back, as the app cannot tell where it is now", WEEKDAYS, "RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=1,2,3,4,5", "2026-11-02", "2026-11-12", undefined],
    ])("%s", async (_, rule, edited, start, deleted, left) => {
      put({ recurrence: [rule] });
      remove(deleted);
      await save({ ...HALF_PAST, startDate: start, endDate: start, recurrence: [edited], recurrenceChosen: true });
      if (left) expect(shown("2026-11-09", "2026-11-15")).toEqual(november(left, "08:30"));
      else expect(writes()[0].body.recurrence).toEqual([edited]);
    });
  });

  it("to all day, with the rule changed", async () => {
    put();
    remove("2026-11-12");
    await save({ allDay: true, recurrence: ["RRULE:FREQ=DAILY"], recurrenceChosen: true });
    expect(shown("2026-11-09", "2026-11-15")).toEqual(november([9, 10, 11, 13, 14, 15]));
  });

  it("without a repeat any more: one event is left", async () => {
    put();
    remove("2026-11-12");
    await save({ ...HALF_PAST, recurrence: [], recurrenceChosen: true });
    expect(writes()[0].body.recurrence).toEqual([]);
  });

  it("a date added to the series and deleted stays deleted", async () => {
    put({ recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=MO", "RDATE;TZID=Europe/Warsaw:20261112T080000", "EXDATE;TZID=Europe/Warsaw:20261112T080000"] });
    await save(HALF_PAST);
    expect(writes()[0].body.recurrence).toEqual(["RRULE:FREQ=WEEKLY;BYDAY=MO"]);
  });

  it.each([["the title", { title: "Diving" }], ["the length", { endTime: "09:00" }]])("nothing is said of the deleted days when only %s changes: Google keeps them deleted", async (_, change) => {
    put();
    remove("2026-11-12");
    await save(change);
    expect(shown("2026-11-09", "2026-11-13")).toEqual(november([9, 10, 11, 13], "08:00"));
    expect(JSON.stringify(writes())).not.toContain("EXDATE");
  });

  describe("a meeting nobody deleted is never hidden", () => {
    const KEPT = "EXDATE;TZID=Europe/Warsaw:20261112T080000";

    it.each([
      ["a line left from an earlier time of the series", KEPT],
      ["a date in a series with a time", "EXDATE;VALUE=DATE:20261112"],
    ])("%s takes nothing out, neither at the new time nor back at the old one", async (_, line) => {
      put({ recurrence: [WEEKDAYS, line], start: at("2026-11-02", "08:30"), end: at("2026-11-02", "09:00") });
      await save({ startTime: "09:00", endTime: "09:30" });
      expect(shown("2026-11-09", "2026-11-13")).toEqual(november([9, 10, 11, 12, 13], "09:00"));
      await save({ startTime: "08:00", endTime: "08:30" });
      expect(shown("2026-11-09", "2026-11-13")).toEqual(november([9, 10, 11, 12, 13], "08:00"));
    });

    it("nor does a deletion Google keeps from an earlier time of the series", async () => {
      put({ start: at("2026-11-02", "08:30"), end: at("2026-11-02", "09:00") });
      events.push({ id: "s_20261112T070000Z", iCalUID: "s@google.com", recurringEventId: "s", status: "cancelled", originalStartTime: at("2026-11-12", "08:00"), start: at("2026-11-12", "08:00"), end: at("2026-11-12", "08:30") });
      await save({ startTime: "09:00", endTime: "09:30" });
      expect(shown("2026-11-09", "2026-11-13")).toEqual(november([9, 10, 11, 12, 13], "09:00"));
    });

    it("a deleted day before a split is the first day of the new series, when it is moved there", async () => {
      put({ recurrence: ["RRULE:FREQ=DAILY"] });
      remove("2026-11-04");
      await save(HALF_PAST);
      await save({ startDate: "2026-11-04", endDate: "2026-11-04", startTime: "08:30", endTime: "09:00" }, opened("2026-11-05"));
      expect(shown("2026-11-02", "2026-11-06")).toEqual(november([2, 3, 4, 5, 6], "08:30"));
    });

    it("a deleted week before a split takes nothing out of the new series", async () => {
      put({ recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=MO"] });
      remove("2026-11-09");
      await save(HALF_PAST);
      await save({ startDate: "2026-11-17", endDate: "2026-11-17" }, opened("2026-11-16"));
      expect(shown("2026-11-02", "2026-11-30")).toEqual(november([2, 17, 24], "08:30"));
    });

    it("a second meeting of a day, added and deleted: the series' own one is there, the added one is not", async () => {
      put({ recurrence: ["RRULE:FREQ=DAILY", "RDATE;TZID=Europe/Warsaw:20261104T120000", "EXDATE;TZID=Europe/Warsaw:20261104T120000"] });
      await save(HALF_PAST);
      expect(shown("2026-11-03", "2026-11-05")).toEqual(november([3, 4, 5], "08:30"));
      expect(writes()[0].body.recurrence).toEqual(["RRULE:FREQ=DAILY"]);
    });

    it("the day saved in the form is there, though another device deleted it meanwhile", async () => {
      put();
      const form = opened();
      remove("2026-11-02", "2026-11-04");
      await save(HALF_PAST, form);
      expect(shown("2026-11-02", "2026-11-05")).toEqual(november([2, 3, 5], "08:30"));
    });
  });

  it.each([["ended by a count", "COUNT=3"], ["ended by a date", "UNTIL=20261116T225959Z"]])("moved past its old end, %s: with another number of repeats: no later week is hidden", async (_, end) => {
    put({ recurrence: [`RRULE:FREQ=WEEKLY;BYDAY=MO;${end}`] });
    remove("2026-11-09");
    const longer = ["RRULE:FREQ=WEEKLY;BYDAY=MO;COUNT=4"];
    await save({ startDate: "2026-11-16", endDate: "2026-11-16", recurrence: longer, recurrenceChosen: true });
    expect(shown("2026-11-02", "2026-12-31")).toEqual(["2026-11-16 08:00", "2026-11-23 08:00", "2026-11-30 08:00", "2026-12-07 08:00"]);
  });

  it.each(["COUNT=3", "UNTIL=20261116T225959Z"])("the last day of a series ended by %s", async (end) => {
    put({ recurrence: [`RRULE:FREQ=WEEKLY;BYDAY=MO;${end}`] });
    remove("2026-11-16");
    await save(HALF_PAST);
    expect(shown("2026-11-02", "2026-11-30")).toEqual(november([2, 9], "08:30"));
  });

  it("the last of five Tuesdays and Thursdays started on a Monday, which Google shows and does not count", async () => {
    put({ recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=TU,TH;COUNT=5"] });
    expect(shown("2026-11-02", "2026-11-30")).toEqual(november([2, 3, 5, 10, 12, 17], "08:00"));
    remove("2026-11-17");
    await save(HALF_PAST);
    expect(shown("2026-11-02", "2026-11-30")).toEqual(november([2, 3, 5, 10, 12], "08:30"));
  });

  it.each([3, 10, 17])("five Tuesdays and Thursdays started on a Monday are as many after a split at the %ith", async (n) => {
    put({ recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=TU,TH;COUNT=5"] });
    await save({ title: "Diving" }, opened(`2026-11-${String(n).padStart(2, "0")}`));
    expect(shown("2026-11-02", "2026-11-30")).toEqual(november([2, 3, 5, 10, 12, 17], "08:00"));
  });

  describe("a split counts a day left out once", () => {
    const counted = `${WEEKDAYS};COUNT=10`;

    it.each([
      ["left out twice", [counted, "EXDATE;TZID=Europe/Warsaw:20261104T080000", "EXDATE:20261104T070000Z"], "COUNT=4"],
      ["of a rule the form cannot follow", [`${WEEKDAYS};BYSETPOS=1,2,3,4,5;COUNT=10`, "EXDATE;TZID=Europe/Warsaw:20261104T080000"], "COUNT=4"],
    ])("%s", async (_, recurrence, left) => {
      put();
      const form = { ...opened("2026-11-10"), recurrence, originalRecurrence: recurrence };
      put({ recurrence });
      const real = googleRequest.getMockImplementation() as (...args: unknown[]) => Promise<{ items: RawEvent[] }>;
      // the stand-in lays out no rule the form cannot follow
      const passed = november([2, 3, 5, 6, 9, 10]).map((day) => ({ id: `s_${day}`, originalStartTime: at(day, "08:00") }));
      googleRequest.mockImplementation(async (...args: unknown[]) => (String(args[2]).endsWith("/s/instances") ? { items: passed } : real(...args)));
      await save({ title: "Diving" }, form);
      expect((writes()[0].body.recurrence as string[])[0]).toContain(left);
    });

    it("left out and still cancelled at Google, as after the number of repeats alone was changed", async () => {
      put({ recurrence: [`${WEEKDAYS};COUNT=8`] });
      remove("2026-11-04");
      await save({ recurrence: [counted], recurrenceChosen: true });
      const real = googleRequest.getMockImplementation() as (...args: unknown[]) => Promise<{ items: RawEvent[] }>;
      googleRequest.mockImplementation(async (...args: unknown[]) => {
        const answer = await real(...args);
        const isAsked = String(args[2]).endsWith("/s/instances") && (args[3] as Json)?.showDeleted;
        return isAsked ? { items: [...answer.items, { id: "s_20261104T070000Z", status: "cancelled", originalStartTime: at("2026-11-04", "08:00") }] } : answer;
      });
      googleRequest.mockClear();
      await save({ title: "Diving" }, opened("2026-11-10"));
      expect((writes()[0].body.recurrence as string[])[0]).toBe(`${WEEKDAYS};COUNT=4`);
    });
  });

  it("a Wednesday series started on an added Friday is as long after a second split", async () => {
    put({ recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE;COUNT=3", "RDATE;TZID=Europe/Warsaw:20261106T080000"], start: at("2026-11-06", "08:00"), end: at("2026-11-06", "08:30") });
    await save({ title: "Diving" }, opened("2026-11-11"));
    expect(shown("2026-11-02", "2026-12-31")).toEqual(november([6, 11, 18, 25], "08:00"));
  });

  it("a date added on a day of the rule is a day of the rule for the number of repeats", async () => {
    put({ recurrence: [`${WEEKDAYS};COUNT=10`, "RDATE;TZID=Europe/Warsaw:20261102T080000,20261104T080000"] });
    await save({ title: "Diving" }, opened("2026-11-10"));
    expect(writes()[0].body.recurrence[0]).toBe(`${WEEKDAYS};COUNT=4`);
  });

  it("so is one of an all-day series", async () => {
    put({ recurrence: ["RRULE:FREQ=DAILY;COUNT=5", "RDATE;VALUE=DATE:20261103"], start: { date: "2026-11-02" }, end: { date: "2026-11-03" } });
    await save({ title: "Diving" }, opened("2026-11-04"));
    expect(writes()[0].body.recurrence[0]).toBe("RRULE:FREQ=DAILY;COUNT=3");
  });

  it.each([
    ["from all day to midnight", { start: { date: "2026-11-02" }, end: { date: "2026-11-03" } }, { allDay: false, timeZone: localTimeZone(), startTime: "00:00", endTime: "01:00" }, "00:00"],
    ["from midnight to all day", { start: at("2026-11-02", "00:00", localTimeZone()), end: at("2026-11-02", "01:00", localTimeZone()) }, { allDay: true }, undefined],
  ])("%s", async (_, series, change, time) => {
    put(series);
    remove("2026-11-12");
    await save(change);
    expect(writes()[0].body.recurrence[1]).toMatch(time ? /^EXDATE(?!;VALUE)/ : /^EXDATE;VALUE=DATE:/);
    expect(shown("2026-11-09", "2026-11-13")).toEqual(november([9, 10, 11, 13], time));
  });

  describe.each(["Pacific/Auckland", "Asia/Kolkata", "UTC", "America/Los_Angeles"])("near midnight in %s, another date for most of the world", (zone) => {
    it.each([
      ["00:15", "23:15", "EXDATE", "RRULE:FREQ=DAILY"], ["23:15", "00:15", "EXDATE", "RRULE:FREQ=DAILY"],
      ["00:15", "23:15", "deleted", "RRULE:FREQ=DAILY"], ["23:15", "00:15", "deleted", WEEKDAYS],
    ])("from %s to %s, a day missing by %s", async (from, to, by, rule) => {
      const end = (time: string) => time.replace("15", "45");
      put({ recurrence: [rule, ...(by === "EXDATE" ? [`EXDATE;TZID=${zone}:20261112T${from.replace(":", "")}00`] : [])], start: at("2026-11-02", from, zone), end: at("2026-11-02", end(from), zone) });
      if (by === "deleted") remove("2026-11-12");
      await save({ startTime: to, endTime: end(to) });
      expect(shown("2026-11-09", "2026-11-13")).toEqual(november([9, 10, 11, 13], to));
    });

    it.each(["00:15", "23:15"])("ended by a count at %s, split after the deleted day", async (time) => {
      put({ recurrence: ["RRULE:FREQ=DAILY;COUNT=10"], start: at("2026-11-02", time, zone), end: at("2026-11-02", time.replace("15", "45"), zone) });
      remove("2026-11-04");
      await save({ title: "Diving" }, opened("2026-11-06"));
      expect(shown("2026-11-01", "2026-11-30")).toEqual(november([2, 3, 5, 6, 7, 8, 9, 10, 11], time));
    });
  });

  it("a series with seconds in its time", async () => {
    const seconds = (time: EventTime): EventTime => ({ ...time, dateTime: time.dateTime?.replace(":00.000Z", ":30.000Z") });
    put({ start: seconds(at("2026-11-02", "08:00")), end: seconds(at("2026-11-02", "08:30")) });
    remove("2026-11-12");
    await save(HALF_PAST);
    expect(shown("2026-11-09", "2026-11-13")).toEqual(november([9, 10, 11, 13], "08:30"));
  });

  describe("a date added to the series meets a day of its rule", () => {
    const [ADDED, TAKEN_OUT] = ["RDATE", "EXDATE"].map((name) => `${name};TZID=Europe/Warsaw:20261112T`);

    it("deleted, and the series starts there now: the meeting saved is there", async () => {
      put({ recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=MO", `${ADDED}080000`, `${TAKEN_OUT}080000`] });
      await save({ startDate: "2026-11-12", endDate: "2026-11-12" });
      expect(shown("2026-11-02", "2026-11-20")).toEqual(november([12, 19], "08:00"));
    });

    it("deleted, and the days of the rule move to its time: the day of the rule is there", async () => {
      put({ recurrence: ["RRULE:FREQ=DAILY", `${ADDED}120000`, `${TAKEN_OUT}120000`] });
      await save({ startTime: "12:00", endTime: "12:30" });
      expect(shown("2026-11-11", "2026-11-13")).toEqual(november([11, 12, 13], "12:00"));
    });

    it("not deleted, and the deleted day of the rule moves to its time: it is there", async () => {
      put({ recurrence: ["RRULE:FREQ=DAILY", `${ADDED}083000`, `${TAKEN_OUT}080000`] });
      await save(HALF_PAST);
      expect(shown("2026-11-11", "2026-11-13")).toEqual(november([11, 12, 13], "08:30"));
    });

    it("deleted, in a rule the form cannot follow: whether it has that day cannot be told, so it stays deleted", async () => {
      const rule = "RRULE:FREQ=WEEKLY;BYDAY=MO,TU;BYSETPOS=1";
      put({ recurrence: [rule, `${ADDED}083000`, `${TAKEN_OUT}083000`] });
      await save(HALF_PAST);
      expect(writes()[0].body.recurrence).toEqual([rule]);
    });

    it("both at one time, deleted: the day is missing at the old time and at the new one", async () => {
      put({ recurrence: ["RRULE:FREQ=DAILY", `${ADDED}080000`, `${TAKEN_OUT}080000`] });
      await save(HALF_PAST);
      expect(shown("2026-11-11", "2026-11-13")).toEqual(november([11, 13], "08:30"));
    });
  });

  describe("a split at the same time with the rule changed", () => {
    const [TUESDAY, THURSDAY] = ["10", "12"].map((n) => `EXDATE;TZID=Europe/Warsaw:202611${n}T080000`);

    it("a line that left out no day hides none the rule has now, a day left out stays out", async () => {
      put({ recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=MO,TH", TUESDAY, THURSDAY] });
      const recurrence = ["RRULE:FREQ=WEEKLY;BYDAY=MO,TU,TH", TUESDAY, THURSDAY];
      await save({ recurrence, recurrenceChosen: true }, opened("2026-11-09"));
      expect(shown("2026-11-09", "2026-11-13")).toEqual(november([9, 10], "08:00"));
    });

    it("a day left out in Google while the form was open stays out", async () => {
      put();
      const form = opened("2026-11-09");
      put({ recurrence: [WEEKDAYS, THURSDAY] });
      await save({ recurrence: ["RRULE:FREQ=DAILY"], recurrenceChosen: true }, form);
      expect(shown("2026-11-09", "2026-11-15")).toEqual(november([9, 10, 11, 13, 14, 15], "08:00"));
    });
  });

  it("a longer meeting alone asks for no deleted days", async () => {
    put();
    remove("2026-11-12");
    await save({ endTime: "09:00" });
    expect(googleRequest.mock.calls.some(([, , , query]) => query?.showDeleted)).toBe(false);
  });

  describe("when something goes wrong", () => {
    const OFFLINE: AppError = { kind: "network", message: "offline" };
    const failed = (saving: Promise<unknown>): Promise<AppError> => saving.then(() => { throw new Error("saved"); }, (e: AppError) => e);

    it.each([true, false])("the answer lost, Google has done it: %s. Saved again, it is moved once and the day stays deleted", async (lost) => {
      put({ attendees: [GUEST] });
      remove("2026-11-12", "2026-11-17");
      const form = { ...opened(), ...HALF_PAST };
      fails = (method) => (method === "PATCH" ? { error: OFFLINE, lost } : undefined);
      const { draft } = await failed(saveEditedEvent(form, "following"));
      fails = undefined;
      googleRequest.mockClear();
      await saveEditedEvent({ ...form, ...draft }, "following");
      expect(shown("2026-11-09", "2026-11-18")).toEqual(november([9, 10, 11, 13, 16, 18], "08:30"));
      expect(writes()).toHaveLength(lost ? 0 : 1);
    });

    it("the answer lost to a change of the time and the rule: saved again, the days stay deleted", async () => {
      put();
      remove("2026-11-12", "2026-11-13");
      const form = { ...opened(), ...HALF_PAST, recurrence: ["RRULE:FREQ=DAILY"], recurrenceChosen: true };
      fails = (method) => (method === "PATCH" ? { error: OFFLINE, lost: true } : undefined);
      const { draft } = await failed(saveEditedEvent(form, "following"));
      fails = undefined;
      googleRequest.mockClear();
      // Google may keep them in its own order and writing
      const kept = (line: string) => line.replace(/^EXDATE;.*/, "EXDATE:20261113T073000Z,20261112T073000Z");
      events = events.map((e) => (e.recurrence ? { ...e, recurrence: (e.recurrence as string[]).map(kept) } : e));
      await saveEditedEvent({ ...form, ...draft }, "following");
      expect(shown("2026-11-09", "2026-11-15")).toEqual(november([9, 10, 11, 14, 15], "08:30"));
      expect(writes()).toEqual([]);
    });

    it("a series that leaves out another day than it is to is not taken for a saved one", () => {
      const recurrence = [WEEKDAYS, "EXDATE:20261112T073000Z"];
      expect(notInGoogle({ id: "s", recurrence: [WEEKDAYS, "EXDATE:20261113T073000Z"] }, { recurrence })).toEqual({ recurrence });
    });

    it("a time without a zone is one of the series' zone, and a day left out twice is left out once", () => {
      const now = { id: "s", start: at("2026-11-02", "05:30", "Asia/Kolkata"), recurrence: [WEEKDAYS, "EXDATE:20261112T053000,20261112T053000"] };
      expect(notInGoogle(now, { recurrence: [WEEKDAYS, "EXDATE;TZID=Asia/Kolkata:20261112T053000"] })).toEqual({});
      expect(notInGoogle(now, { recurrence: [WEEKDAYS, "EXDATE;TZID=Europe/Warsaw:20261112T053000"] })).not.toEqual({});
    });

    it("the same days left out in another order and writing are the same", () => {
      const now = [WEEKDAYS, "EXDATE:20261113T073000Z,20261112T073000Z"];
      expect(notInGoogle({ id: "s", recurrence: now }, { recurrence: [WEEKDAYS, "EXDATE;TZID=Europe/Warsaw:20261112T083000,20261113T083000"] })).toEqual({});
    });

    it("the deleted days cannot be read: nothing is changed", async () => {
      put();
      remove("2026-11-12");
      const form = opened();
      fails = (method, path) => (method === "GET" && path.endsWith("/events") ? { error: OFFLINE } : undefined);
      expect(await failed(save(HALF_PAST, form))).toMatchObject({ kind: "network" });
      expect(writes()).toEqual([]);
    });
  });
});

describe("a series split from a later day is made without its deleted days", () => {
  const FOLLOWING = { method: "POST", path: "/calendar/v3/calendars/primary/events" };

  it("two requests, however many days are deleted, and none of them is there in between", async () => {
    put({ recurrence: ["RRULE:FREQ=DAILY"], attendees: [GUEST] });
    const deleted = Array.from({ length: 14 }, (_, i) => 12 + i);
    remove(...november(deleted));
    await save({ title: "Diving" }, opened("2026-11-09"));
    expect(shown("2026-11-08", "2026-11-28")).toEqual(november([8, 9, 10, 11, 26, 27, 28], "08:00"));
    expect(writes()).toMatchObject([FOLLOWING, { method: "PATCH", path: "/calendar/v3/calendars/primary/events/s" }]);
    expect(writes()[0].body.recurrence).toHaveLength(2);
  });

  it("weekdays changed to Tuesdays, a Monday deleted: every Tuesday is there", async () => {
    put();
    remove("2026-11-16");
    await save({ startDate: "2026-11-10", endDate: "2026-11-10", recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=TU"], recurrenceChosen: true }, opened("2026-11-09"));
    expect(shown("2026-11-06", "2026-11-25")).toEqual(november([6, 10, 17, 24], "08:00"));
  });

  it.each([["the title", { title: "Diving" }, "08:00"], ["the time", HALF_PAST, "08:30"]])("the day saved is there with %s changed, though another device deleted it and a later one meanwhile", async (_, change, time) => {
    put();
    const form = opened("2026-11-11");
    remove("2026-11-11", "2026-11-13");
    await save(change, form);
    expect(shown("2026-11-10", "2026-11-16")).toEqual(["2026-11-10 08:00", ...november([11, 12, 16], time)]);
  });

  describe("with dates added to it", () => {
    const added = (...times: string[]) => `RDATE;TZID=Europe/Warsaw:${times.map((time) => `202611${time}00`)}`;

    it("one changed on its own on a day of the rule keeps its change, the day of the rule does not get it", async () => {
      put({ recurrence: ["RRULE:FREQ=DAILY", added("12T0830")] });
      ask("PATCH", "/s_20261112T073000Z", {}, { location: "Pool 2" });
      await save({ title: "Diving" }, opened("2026-11-10"));
      const places = (ask("GET", "", { timeMin: "2026-11-12T00:00:00Z", timeMax: "2026-11-13T00:00:00Z" }) as { items: RawEvent[] }).items.map((e) => [toTimeKey(wallClock(instant(e.start) as Date, WARSAW)), e.location]);
      expect(places.sort()).toEqual([["08:00", undefined], ["08:30", "Pool 2"]]);
    });

    it.each([
      ["with a later one: only the two are left", ["20T0800", "24T0800"], ["RRULE:FREQ=DAILY;COUNT=1", added("20T0800", "24T0800")], [2, 3, 20, 24]],
      ["the last one: only it is left", ["18T0800", "20T0800"], ["RRULE:FREQ=DAILY;COUNT=1", added("20T0800")], [2, 3, 18, 20]],
    ])("from one after the last day of the rule, %s", async (_, dates, recurrence, left) => {
      put({ recurrence: ["RRULE:FREQ=DAILY;COUNT=2", added(...dates)] });
      await save({ title: "Diving" }, opened("2026-11-20"));
      expect(writes()[0].body.recurrence).toEqual(recurrence);
      expect(shown("2026-11-01", "2026-11-30")).toEqual(november(left, "08:00"));
    });

    it("from one of them at another time: it is not at its old time as well, and keeps its own place", async () => {
      put({ recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=MO", added("12T0800")] });
      ask("PATCH", "/s_20261112T070000Z", {}, { location: "Pool 2" });
      await save(HALF_PAST, opened("2026-11-12"));
      expect(shown("2026-11-08", "2026-11-17")).toEqual([...november([9], "08:00"), ...november([12, 16], "08:30")]);
      expect(writes()[1]).toMatchObject({ method: "PATCH", path: expect.stringContaining("_20261112T073000Z"), body: { location: "Pool 2" } });
    });

    it("one that is a day of the rule as well, changed on its own, goes along with the rule", async () => {
      put({ recurrence: ["RRULE:FREQ=DAILY", added("12T0800")] });
      ask("PATCH", "/s_20261112T070000Z", {}, { location: "Pool 2" });
      await save(HALF_PAST, opened("2026-11-10"));
      expect(writes()[1]).toMatchObject({ method: "PATCH", path: expect.stringContaining("_20261112T073000Z"), body: { location: "Pool 2" } });
    });

    it("the last one, changed on its own, keeps its change", async () => {
      put({ recurrence: ["RRULE:FREQ=DAILY;COUNT=2", added("12T0800")] });
      ask("PATCH", "/s_20261112T070000Z", {}, { location: "Pool 2" });
      await save({ title: "Diving" }, opened("2026-11-12"));
      expect(writes()[1]).toMatchObject({ method: "PATCH", body: { location: "Pool 2" } });
    });

    it("a series of added dates alone: the deleted one stays deleted", async () => {
      put({ recurrence: [added("10T0800", "12T0800", "14T0800")] });
      remove("2026-11-12");
      await save({ title: "Diving" }, opened("2026-11-10"));
      expect(shown("2026-11-01", "2026-11-30")).toEqual(november([2, 10, 14], "08:00"));
      expect(writes()).toHaveLength(2);
    });

    it("one at another time than the series, renamed with the later ones, is still there at its time", async () => {
      put({ recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=MO", added("12T1200")] });
      await save({ title: "Diving" }, opened("2026-11-12"));
      expect(shown("2026-11-12", "2026-11-12")).toContain("2026-11-12 12:00");
    });
  });

  it("only the days from the split on are left out of the new series", async () => {
    put({ recurrence: [WEEKDAYS, "EXDATE;TZID=Europe/Warsaw:20261104T080000,20261112T080000"] });
    await save({ title: "Diving" }, opened("2026-11-10"));
    expect(writes()[0].body.recurrence).toEqual([WEEKDAYS, "EXDATE;TZID=Europe/Warsaw:20261112T080000"]);
  });

  it("a date added on a day of a rule the app cannot read stays deleted when the time is the same", async () => {
    const recurrence = ["RRULE:FREQ=WEEKLY;BYDAY=MO,TU;BYSETPOS=1", "RDATE;TZID=Europe/Warsaw:20261116T080000", "EXDATE;TZID=Europe/Warsaw:20261116T080000"];
    put();
    const form = { ...opened("2026-11-09"), recurrence, originalRecurrence: recurrence };
    put({ recurrence });
    await save({ title: "Diving" }, form);
    expect(writes()[0].body.recurrence).toEqual([recurrence[0], recurrence[2]]);
  });

  it("a rule with several times a day keeps a day left out at one of them", async () => {
    const recurrence = ["RRULE:FREQ=DAILY;BYHOUR=8,12", "EXDATE;TZID=Europe/Warsaw:20261112T120000"];
    put();
    const form = { ...opened("2026-11-10"), recurrence, originalRecurrence: recurrence };
    put({ recurrence });
    await save({ title: "Diving" }, form);
    expect(writes()[0].body.recurrence).toEqual(recurrence);
  });

  it("the last of a counted series that starts at half a minute is still a day of it", async () => {
    const half = (day: string, clock: string): EventTime => ({ dateTime: (instant(at(day, clock)) as Date).toISOString().replace(":00.000Z", ":30.000Z"), timeZone: WARSAW });
    put({ recurrence: ["RRULE:FREQ=DAILY;COUNT=5"], start: half("2026-11-02", "08:00"), end: half("2026-11-02", "08:30") });
    await save({ title: "Diving" }, opened("2026-11-06"));
    expect(writes()[0].body.recurrence).toEqual(["RRULE:FREQ=DAILY;COUNT=1"]);
  });

  it("a monthly series moved from the 30th to the 28th: a day changed on its own stays in its month", async () => {
    put({ start: at("2026-11-30", "08:00"), end: at("2026-11-30", "08:30"), recurrence: ["RRULE:FREQ=MONTHLY"] });
    ask("PATCH", "/s_20270330T060000Z", {}, { location: "Pool 2" });
    await save({ startDate: "2026-12-28", endDate: "2026-12-28" }, opened("2026-12-30"));
    expect(writes()[1]).toMatchObject({ method: "PATCH", path: expect.stringContaining("_20270328T060000Z"), body: { location: "Pool 2" } });
  });

  it.each([true, false])("the shortening of the old series not confirmed, done by Google: %s. Saved again, the deleted days stay deleted", async (lost) => {
    put({ recurrence: [WEEKDAYS, "EXDATE;TZID=Europe/Warsaw:20261117T080000"] });
    remove("2026-11-12");
    const form = { ...opened("2026-11-10"), title: "Diving" };
    let made = false;
    fails = (method, path) => {
      made ||= method === "POST";
      const isOld = path.endsWith("/s");
      return made && ((isOld && method !== "DELETE") || method === "DELETE") ? { error: { kind: "network", message: "offline" }, lost: lost && method === "PATCH" } : undefined;
    };
    const { draft } = (await saveEditedEvent(form, "following").catch((e: unknown) => e)) as AppError;
    expect(draft?.creation).toBeDefined();
    fails = undefined;
    await saveEditedEvent({ ...form, ...draft, title: "Rowing" }, "following");
    expect(shown("2026-11-06", "2026-11-18")).toEqual(november([6, 9, 10, 11, 13, 16, 18], "08:00"));
  });

  it.each([
    ["by the rule", [WEEKDAYS]],
    ["ended by a count", [`${WEEKDAYS};COUNT=20`]],
    ["an added date", ["RDATE;TZID=Europe/Warsaw:20261109T080000,20261116T080000"]],
  ])("a day a deletion on its way cuts off, %s, is not saved: nothing is sent, and the form says why", async (_, recurrence) => {
    put({ recurrence });
    const form = opened("2026-11-16");
    await deleteOccurrence(opened("2026-11-09"), "following");
    googleRequest.mockClear();
    await expect(save(HALF_PAST, form)).rejects.toEqual({ kind: "series_changed", message: t.errors.dayNotInSeries });
    expect(writes()).toEqual([]);
  });

  it("so is a series Google has with no repeat any more", async () => {
    put();
    const form = opened("2026-11-16");
    ask("PATCH", "/s", {}, { recurrence: null });
    await expect(save(HALF_PAST, form)).rejects.toMatchObject({ kind: "series_changed" });
  });

  it("the new series an earlier try has made goes, when the day is cut off before the next try", async () => {
    put();
    const form = { ...opened("2026-11-16"), title: "Diving" };
    fails = (method) => (method === "POST" ? { error: { kind: "network", message: "offline" }, lost: true } : undefined);
    const { draft } = (await saveEditedEvent(form, "following").catch((e: unknown) => e)) as AppError;
    fails = undefined;
    await deleteOccurrence(opened("2026-11-09"), "following");
    await expect(saveEditedEvent({ ...form, ...draft }, "following")).rejects.toMatchObject({ kind: "series_changed", draft: { creation: undefined } });
    expect(shown("2026-11-05", "2026-11-30")).toEqual(november([5, 6], "08:00"));
  });
});

describe("a deleted day is hidden only when it is certain where it is now", () => {
  const monthly = (first: string) => ({ start: at(first, "08:00"), end: at(first, "08:30"), recurrence: ["RRULE:FREQ=MONTHLY"] });
  const cancel = (date: string) => void events.push({ id: `s_${date}`, iCalUID: "s@google.com", recurringEventId: "s", status: "cancelled", originalStartTime: at(date, "08:00") });
  const moved = async (first: string, to: string) => {
    const outcome = await save({ startDate: to, endDate: to }, opened(first));
    return { lines: writes()[0].body.recurrence as string[], mayBeBack: (outcome?.mayBeBack ?? []).map((day) => toDateKey(wallClock(day, WARSAW))) };
  };

  it.each([
    ["2027-01-30", "2027-03-30", "2027-01-28", ["20270328"]],
    ["2027-01-28", "2027-03-28", "2027-01-30", ["20270330"]],
    ["2027-01-31", "2027-03-31", "2027-01-30", ["20270330"]],
    ["2027-01-31", "2027-04-30", "2027-01-30", []],
    ["2027-01-28", "2027-02-28", "2027-01-30", []],
  ])("monthly from %s, %s deleted, moved to %s: the same month is missing, no other", async (first, deleted, to, out) => {
    put(monthly(first));
    cancel(deleted);
    const { lines, mayBeBack } = await moved(first, to);
    expect(lines).toEqual(["RRULE:FREQ=MONTHLY", ...out.map((day) => `EXDATE;TZID=Europe/Warsaw:${day}T080000`)]);
    expect(mayBeBack).toEqual([]);
  });

  it("monthly, moved to another month: no month is the same, so none is hidden", async () => {
    put(monthly("2027-01-30"));
    cancel("2027-03-30");
    expect(await moved("2027-01-30", "2027-02-02")).toEqual({ lines: ["RRULE:FREQ=MONTHLY"], mayBeBack: ["2027-03-30"] });
  });

  it("yearly on 29 February moved to the 28th: only that year is missing", async () => {
    put({ ...monthly("2028-02-29"), recurrence: ["RRULE:FREQ=YEARLY"] });
    cancel("2032-02-29");
    expect(await moved("2028-02-29", "2028-02-28")).toEqual({ lines: ["RRULE:FREQ=YEARLY", "EXDATE;TZID=Europe/Warsaw:20320228T080000"], mayBeBack: [] });
  });

  it.each([
    ["RRULE:FREQ=DAILY;BYDAY=MO,TU,WE,TH,FR", "2026-11-02", "2026-11-11", "2026-11-03"],
    ["RRULE:FREQ=MONTHLY;BYMONTHDAY=1,15", "2026-11-01", "2026-12-01", "2026-11-15"],
  ])("a rule the app cannot read, %s from %s: %s keeps its own date, no other is hidden, and it is named", async (rule, first, deleted, to) => {
    put({ ...monthly(first), recurrence: [rule] });
    cancel(deleted);
    expect(await moved(first, to)).toEqual({ lines: [rule, `EXDATE;TZID=Europe/Warsaw:${deleted.replaceAll("-", "")}T080000`], mayBeBack: [deleted] });
  });

  it.each(["2026-11-02", "2026-11-10"])("someone else's series changed from %s: a day a guest took off their own calendar is there for the others", async (first) => {
    put({ organizer: { email: "ann@x" } });
    remove("2026-11-12");
    const outcome = await save(HALF_PAST, opened(first));
    expect(JSON.stringify(writes())).not.toContain("EXDATE");
    expect(outcome?.mayBeBack).toEqual([instant(at("2026-11-12", "08:00"))]);
  });

  it("every Monday moved by more than a week to a Tuesday: which one it is now cannot be told", async () => {
    put({ recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=MO"] });
    remove("2026-11-16");
    expect(await moved("2026-11-02", "2026-11-10")).toEqual({ lines: ["RRULE:FREQ=WEEKLY;BYDAY=TU"], mayBeBack: ["2026-11-16"] });
  });
});

describe("the repeat edited in the form", () => {
  const edited = (lines: string[], over: Partial<EventDraft> = {}) => ({ ...over, recurrence: lines, recurrenceChosen: true });

  it.each(["2026-11-02", "2026-11-09"])("no repeat any more, from %s: nothing is left out and no day is named", async (day) => {
    put({ recurrence: ["RRULE:FREQ=DAILY", "EXDATE;TZID=Europe/Warsaw:20261117T080000"] });
    remove("2026-11-16");
    const outcome = await save(edited([]), opened(day));
    expect(writes()[0].body.recurrence).toEqual([]);
    expect(outcome?.mayBeBack).toBeUndefined();
  });

  it.each([
    ["every Monday to Tuesday", "2026-11-02", "RRULE:FREQ=WEEKLY;BYDAY=MO", "2026-11-16", "2026-11-03", "RRULE:FREQ=WEEKLY;BYDAY=TU", "20261117"],
    ["the 30th of a month to the 28th", "2026-11-30", "RRULE:FREQ=MONTHLY", "2026-12-30", "2026-11-28", "RRULE:FREQ=MONTHLY", "20261228"],
  ])("%s, and only its end changed besides: the deleted day goes along", async (_, first, rule, deleted, to, moved, out) => {
    put({ start: at(first, "08:00"), end: at(first, "08:30"), recurrence: [rule] });
    events.push({ id: "gone", iCalUID: "s@google.com", recurringEventId: "s", status: "cancelled", originalStartTime: at(deleted, "08:00") });
    await save(edited([`${moved};COUNT=6`], { startDate: to, endDate: to }), opened(first));
    expect(writes()[0].body.recurrence).toEqual([`${moved};COUNT=6`, `EXDATE;TZID=Europe/Warsaw:${out}T080000`]);
  });

  it("a series that starts at half a minute keeps its deleted days when only the repeat is changed", async () => {
    const half = (clock: string): EventTime => ({ dateTime: (instant(at("2026-11-02", clock)) as Date).toISOString().replace(":00.000Z", ":30.000Z"), timeZone: WARSAW });
    put({ recurrence: ["RRULE:FREQ=DAILY"], start: half("08:00"), end: half("08:30") });
    remove("2026-11-04");
    await save(edited(["RRULE:FREQ=DAILY;COUNT=5"]));
    expect(shown("2026-11-01", "2026-11-30")).toEqual(november([2, 3, 5, 6], "08:00"));
  });

  it("a day moved on its own and a deleted one beside it, the start and the repeat changed: both stay as they were", async () => {
    put();
    ask("PATCH", "/s_20261112T070000Z", {}, { start: at("2026-11-12", "14:00"), end: at("2026-11-12", "14:30"), location: "Pool 2" });
    remove("2026-11-13");
    await save(edited(["RRULE:FREQ=DAILY"], { startDate: "2026-11-10", endDate: "2026-11-10" }), opened("2026-11-09"));
    expect(shown("2026-11-10", "2026-11-14")).toEqual(["2026-11-10 08:00", "2026-11-11 08:00", "2026-11-12 14:00", "2026-11-14 08:00"]);
  });

  it("a day changed on its own whose date the new days do not have goes as far as the first day", async () => {
    put({ recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=MO"] });
    ask("PATCH", "/s_20261116T070000Z", {}, { location: "Pool 2" });
    await save(edited(["RRULE:FREQ=WEEKLY;BYDAY=TU,TH"], { startDate: "2026-11-10", endDate: "2026-11-10" }), opened("2026-11-09"));
    expect(writes()[1]).toMatchObject({ method: "PATCH", path: expect.stringContaining("_20261117T070000Z"), body: { location: "Pool 2" } });
  });

  it("dates added to the series on another device meanwhile stay, and those taken off it do not come back", async () => {
    const dates = (...days: number[]) => `RDATE;TZID=Europe/Warsaw:${days.map((day) => `202611${day}T080000`)}`;
    put({ recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=MO", dates(18)] });
    const form = opened();
    ask("PATCH", "/s", {}, { recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=MO", dates(20)] });
    await save(edited(["RRULE:FREQ=WEEKLY;BYDAY=MO,TU", dates(18)]), form);
    expect(writes()[0].body.recurrence).toEqual(["RRULE:FREQ=WEEKLY;BYDAY=MO,TU", dates(20)]);
  });
});

it.each(["2026-11-04", "2026-11-09"])("%s moved past an end the series got meanwhile: nothing is sent, and the form says why", async (day) => {
  put({ recurrence: ["RRULE:FREQ=DAILY"] });
  const form = opened(day);
  await deleteOccurrence(opened("2026-11-10"), "following");
  googleRequest.mockClear();
  await expect(save({ startDate: "2026-11-17", endDate: "2026-11-17" }, form)).rejects.toEqual({ kind: "series_changed", message: t.errors.dayNotInSeries });
  expect(writes()).toEqual([]);
});

it("a date added after the end of the series is saved with a new title", async () => {
  put({ recurrence: ["RRULE:FREQ=DAILY;UNTIL=20261110T225959Z", "RDATE;TZID=Europe/Warsaw:20261120T080000"] });
  await save({ title: "Diving" }, opened("2026-11-20"));
  expect(writes()[0]).toMatchObject({ method: "POST", body: { start: { dateTime: "2026-11-20T07:00:00.000Z" } } });
});

describe("days not known to be deleted, over a lost answer", () => {
  const OFFLINE: AppError = { kind: "network", message: "offline" };
  const NAMED = [instant(at("2026-11-12", "08:00"))];
  const failed = async (form: EventDraft) => ((await saveEditedEvent(form, "following").catch((e: unknown) => e)) as AppError).draft;

  it("all of someone else's series moved: the save sent again names them", async () => {
    put({ organizer: { email: "ann@x" } });
    remove("2026-11-12");
    const form = { ...opened(), ...HALF_PAST };
    fails = (method) => (method === "PATCH" ? { error: OFFLINE, lost: true } : undefined);
    const progress = await failed(form);
    fails = undefined;
    expect((await saveEditedEvent({ ...form, ...progress }, "following"))?.mayBeBack).toEqual(NAMED);
  });

  it("someone else's series split, its shortening not confirmed: the next save hides nothing and names them", async () => {
    put({ organizer: { email: "ann@x" } });
    remove("2026-11-12");
    const form = { ...opened("2026-11-10"), title: "Diving" };
    fails = (method, path) => (method !== "POST" && path.endsWith("/s") && writes().length ? { error: OFFLINE } : undefined);
    const progress = await failed(form);
    expect(progress?.splitSeries).toEqual([WEEKDAYS]);
    fails = undefined;
    const outcome = await saveEditedEvent({ ...form, ...progress }, "following");
    expect(JSON.stringify(writes())).not.toContain("EXDATE");
    expect(outcome?.mayBeBack).toEqual(NAMED);
  });
});

describe("a deletion of the later days sent before a save of the repeat", () => {
  it.each([
    ["Tuesdays added", ["RRULE:FREQ=WEEKLY;BYDAY=MO"], ["RRULE:FREQ=WEEKLY;BYDAY=MO,TU"], [2, 3, 9, 10]],
    ["of a rule the app cannot read", ["RRULE:FREQ=WEEKLY;BYDAY=MO;BYSETPOS=1"], ["RRULE:FREQ=WEEKLY;BYDAY=MO,TU"], [2, 3, 9, 10]],
    ["of a series ended by a count", ["RRULE:FREQ=WEEKLY;BYDAY=MO;COUNT=9"], ["RRULE:FREQ=WEEKLY;BYDAY=MO,TU;COUNT=9"], [2, 3, 9, 10]],
    ["the end changed in the form too: that is the newer choice", ["RRULE:FREQ=WEEKLY;BYDAY=MO"], ["RRULE:FREQ=WEEKLY;BYDAY=MO;COUNT=4"], [2, 9, 16, 23]],
  ])("the end it gave stays, %s", async (_, recurrence, edited, left) => {
    put({ recurrence });
    const form = opened();
    const later = { ...form, id: "s_20261116T070000Z", originalStart: at("2026-11-16", "08:00") };
    await deleteOccurrence(later, "following");
    await save({ recurrence: edited, recurrenceChosen: true }, form);
    expect(shown("2026-11-01", "2026-11-30")).toEqual(november(left, "08:00"));
  });

  it.each([
    ["all of the series: the new number is kept", "2026-11-02", "RRULE:FREQ=DAILY;COUNT=5"],
    ["its part from a later day on: the ones left are kept", "2026-11-04", "RRULE:FREQ=DAILY;COUNT=3"],
  ])("a number of repeats given on another device meanwhile, then %s", async (_, day, rule) => {
    put();
    const form = opened(day);
    ask("PATCH", "/s", {}, { recurrence: [`${WEEKDAYS};COUNT=5`] });
    await save({ recurrence: ["RRULE:FREQ=DAILY"], recurrenceChosen: true }, form);
    expect(writes()[0].body.recurrence).toEqual([rule]);
  });
});

describe("the rule changed on another device while the form with another repeat was open", () => {
  const CUSTOM = "RRULE:FREQ=WEEKLY;BYDAY=MO,TU;BYSETPOS=";
  it.each([
    ["it got an end by a date, the form's part from a later day on gets it too", "2026-11-04", WEEKDAYS, "RRULE:FREQ=DAILY;UNTIL=20261120T225959Z", "RRULE:FREQ=DAILY", "RRULE:FREQ=DAILY;UNTIL=20261120T225959Z"],
    ["to one the app cannot read: the form's is saved as it is", "2026-11-02", WEEKDAYS, `${CUSTOM}1`, "RRULE:FREQ=DAILY", "RRULE:FREQ=DAILY"],
    ["from one the app cannot read, and the form's cannot be read either: it is saved as it is", "2026-11-02", `${CUSTOM}1`, "RRULE:FREQ=DAILY;COUNT=5", `${CUSTOM}2`, `${CUSTOM}2`],
  ])("%s", async (_, day, before, meanwhile, edited, sent) => {
    put();
    const form = { ...opened(day), originalRecurrence: [before] };
    ask("PATCH", "/s", {}, { recurrence: [meanwhile] });
    await save({ recurrence: [edited], recurrenceChosen: true }, form);
    expect(writes()[0].body.recurrence).toEqual([sent]);
  });
});

describe("random series with days added and deleted", () => {
  type Series = { start: string; rule: string; added: string[]; excluded: string[]; deleted: string[]; live: string[]; ofRule: Set<string>; pick: <T>(list: T[]) => T };
  const stamp = (day: string) => `${day.slice(0, 10).replaceAll("-", "")}T${day.slice(11).replace(":", "")}00`;
  const everything = () => shown("2026-10-01", "2026-12-31").sort();
  const dayOf = (e: RawEvent) => {
    const wall = wallClock(instant(e.originalStartTime) as Date, WARSAW);
    return `${toDateKey(wall)} ${toTimeKey(wall)}`;
  };

  /** the same number gives the same series */
  const putRandom = (number: number): Series => {
    let seed = 1000 + number * 7919;
    const below = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const pick = <T>(list: T[]): T => list[below(list.length)];
    const isOffRule = !below(4);
    const start = isOffRule ? "2026-11-06" : "2026-11-02";
    const every = pick(isOffRule ? ["RRULE:FREQ=WEEKLY;BYDAY=WE", "RRULE:FREQ=WEEKLY;BYDAY=MO,TH"] : ["RRULE:FREQ=DAILY", WEEKDAYS, "RRULE:FREQ=WEEKLY;BYDAY=MO", "RRULE:FREQ=WEEKLY;BYDAY=MO,TH"]);
    const rule = every + pick(["", `;COUNT=${4 + below(6)}`, `;COUNT=${4 + below(6)}`, ";UNTIL=20261127T225959Z"]);
    const added = [...new Set(Array.from({ length: below(4) }, () => `2026-11-${String(4 + below(22)).padStart(2, "0")} ${pick(["08:00", "08:00", "08:30", "12:00"])}`))];
    const times = { start: at(start, "08:00"), end: at(start, "08:30") };
    put({ ...times, recurrence: [rule] });
    const ofRule = new Set(everything());
    const lines = [rule, ...(added.length ? [`RDATE;TZID=${WARSAW}:${added.map(stamp)}`] : [])];
    put({ ...times, recurrence: lines });
    const [excluded, deleted, live]: string[][] = [[], [], []];
    for (const day of everything()) {
      const isKept = below(5) || day.startsWith(start) || day > "2026-12-01";
      (isKept ? live : pick([excluded, deleted])).push(day);
    }
    if (excluded.length) put({ ...times, recurrence: [...lines, `EXDATE;TZID=${WARSAW}:${excluded.map(stamp)}`] });
    for (const day of deleted) ask("DELETE", `/${daysOf().find((e) => dayOf(e) === day)?.id}`);
    expect(everything()).toEqual(live);
    return { start, rule, added, excluded, deleted, live, ofRule, pick };
  };
  const halfAnHourLater = ({ ofRule, added }: Series, days: string[], saved: string): string[] =>
    days.flatMap((day) => [...(ofRule.has(day) || day === saved ? [`${day.slice(0, 10)} 08:30`] : []), ...(added.includes(day) && day !== saved ? [day] : [])]);
  const once = (days: string[]) => [...new Set(days)].sort();
  /** days a split can start at: later than the first one, alone on their date, at the time of the series */
  const canSplit = ({ live, start }: Series, after = start): string[] =>
    live.filter((day) => day.endsWith("08:00") && day.slice(0, 10) > after && day < "2026-12-01" && live.filter((other) => other.slice(0, 10) === day.slice(0, 10)).length === 1);

  const KINDS: Record<string, (series: Series) => Promise<string[] | undefined>> = {
    "all of it moved": async (series) => {
      await save(HALF_PAST, opened(series.start));
      return halfAnHourLater(series, series.live, `${series.start} 08:00`);
    },
    "split and renamed, twice": async (series) => {
      const first = series.pick(canSplit(series));
      if (!first) return undefined;
      await save({ title: "Diving" }, opened(first.slice(0, 10)));
      const second = series.pick(canSplit(series, first.slice(0, 10)));
      const made = events.find((e) => e.id !== "s" && e.recurrence)?.id as string;
      if (second) await save({ title: "Rowing" }, opened(second.slice(0, 10), made));
      return series.live;
    },
    "split and moved": async (series) => {
      const from = series.pick(canSplit(series));
      if (!from) return undefined;
      await save(HALF_PAST, opened(from.slice(0, 10)));
      return [...series.live.filter((day) => day < from), ...halfAnHourLater(series, series.live.filter((day) => day >= from), from)];
    },
  };

  it.each(Object.entries(KINDS))("%s: no day nobody deleted is lost, no deleted one is back", async (_, change) => {
    const wrong: unknown[] = [];
    let tried = 0;
    for (let number = 0; number < 350; number++) {
      forgetMovesOfOthers([]);
      const series = putRandom(number);
      const expected = await change(series);
      if (!expected) continue;
      tried++;
      const now = everything();
      const missing = once(expected).filter((day) => !now.includes(day));
      const extra = now.filter((day, i) => !expected.includes(day) || now.indexOf(day) !== i);
      const { rule, start, added, excluded, deleted } = series;
      if (missing.length || extra.length) wrong.push({ number, missing, extra, rule, start, added, excluded, deleted });
    }
    expect(wrong).toEqual([]);
    expect(tried).toBeGreaterThan(200);
  }, 60_000);
});

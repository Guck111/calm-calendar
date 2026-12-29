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

  it("a day moved on its own is not a deleted one: it is there, at its place in the series, as Google puts it", async () => {
    put();
    remove("2026-11-12");
    ask("PATCH", `/${daysOf().find((d) => planned(d) === "2026-11-10")?.id}`, {}, { start: at("2026-11-10", "15:00"), end: at("2026-11-10", "15:30") });
    await save(HALF_PAST);
    expect(shown("2026-11-09", "2026-11-13")).toEqual(november([9, 10, 11, 13], "08:30"));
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
      ["of such a rule, with a line from the series it was split from", [`${WEEKDAYS};BYSETPOS=1,2,3,4,5;COUNT=10`, "EXDATE;TZID=Europe/Warsaw:20261030T080000,20261104T080000"], "COUNT=4"],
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

  describe("a split at the same time with the rule changed", () => {
    const THURSDAY = "EXDATE;TZID=Europe/Warsaw:20261112T080000";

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

    it.each([
      ["with a later one: only the two are left", ["20T0800", "24T0800"], ["RRULE:FREQ=DAILY;COUNT=1", added("20T0800", "24T0800")], [2, 3, 20, 24]],
      ["the last one: only it is left", ["18T0800", "20T0800"], ["RRULE:FREQ=DAILY;COUNT=1", added("20T0800")], [2, 3, 18, 20]],
    ])("from one after the last day of the rule, %s", async (_, dates, recurrence, left) => {
      put({ recurrence: ["RRULE:FREQ=DAILY;COUNT=2", added(...dates)] });
      await save({ title: "Diving" }, opened("2026-11-20"));
      expect(writes()[0].body.recurrence).toEqual(recurrence);
      expect(shown("2026-11-01", "2026-11-30")).toEqual(november(left, "08:00"));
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
    await expect(save(HALF_PAST, form)).rejects.toEqual({ kind: "series_changed", message: t.errors.seriesChanged });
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

describe("the repeat edited in the form", () => {
  const edited = (lines: string[], over: Partial<EventDraft> = {}) => ({ ...over, recurrence: lines, recurrenceChosen: true });

  it.each(["2026-11-02", "2026-11-09"])("no repeat any more, from %s: nothing is left out and no day is named", async (day) => {
    put({ recurrence: ["RRULE:FREQ=DAILY", "EXDATE;TZID=Europe/Warsaw:20261117T080000"] });
    remove("2026-11-16");
    const outcome = await save(edited([]), opened(day));
    expect(writes()[0].body.recurrence).toEqual([]);
    expect(outcome?.mayBeBack).toBeUndefined();
  });

  it("a series that starts at half a minute keeps its deleted days when only the repeat is changed", async () => {
    const half = (clock: string): EventTime => ({ dateTime: (instant(at("2026-11-02", clock)) as Date).toISOString().replace(":00.000Z", ":30.000Z"), timeZone: WARSAW });
    put({ recurrence: ["RRULE:FREQ=DAILY"], start: half("08:00"), end: half("08:30") });
    remove("2026-11-04");
    await save(edited(["RRULE:FREQ=DAILY;COUNT=5"]));
    expect(shown("2026-11-01", "2026-11-30")).toEqual(november([2, 3, 5, 6], "08:00"));
  });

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

describe("a deleted day is a date", () => {
  const lines = () => writes()[0].body.recurrence as string[];
  const named = (outcome: Awaited<ReturnType<typeof save>>) => (outcome?.mayBeBack ?? []).map((day) => toDateKey(wallClock(day, WARSAW)));

  it.each<[string, Json, string, Partial<EventDraft>]>([
    ["weekly, moved to another weekday", { recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=MO"] }, "2026-11-16", { startDate: "2026-11-03", endDate: "2026-11-03" }],
    ["every day, started a day later", { recurrence: ["RRULE:FREQ=DAILY"] }, "2026-11-16", { startDate: "2026-11-03", endDate: "2026-11-03" }],
    ["another zone, the clock kept", { recurrence: ["RRULE:FREQ=DAILY"] }, "2026-11-16", { timeZone: "America/New_York" }],
    ["a rule the app cannot read, another first day", { recurrence: ["RRULE:FREQ=DAILY;BYDAY=MO,TU,WE,TH,FR"] }, "2026-11-11", { startDate: "2026-11-03", endDate: "2026-11-03" }],
    ["someone else's series: a guest may have taken the day off their own calendar", { organizer: { email: "ann@x" } }, "2026-11-12", HALF_PAST],
    ["dates added to the series", { recurrence: ["RRULE:FREQ=DAILY", "RDATE;TZID=Europe/Warsaw:20261112T083000"] }, "2026-11-12", HALF_PAST],
    ["several times a day", { recurrence: ["RRULE:FREQ=DAILY;BYHOUR=8,12", "EXDATE:soon"] }, "2026-11-12", HALF_PAST],
  ])("%s: where it is now would be a guess, so none is left out and it is named", async (_, series, deleted, change) => {
    put(series);
    const form = opened();
    events.push({ id: "gone", iCalUID: "s@google.com", recurringEventId: "s", status: "cancelled", originalStartTime: at(deleted, "08:00") });
    const outcome = await save(change, form);
    expect(lines().join()).not.toContain("EXDATE");
    expect(named(outcome)).toEqual([deleted]);
  });

  it.each<[string, string[], Partial<EventDraft>, string]>([
    ["a rule the app cannot read", ["RRULE:FREQ=DAILY;BYDAY=MO,TU,WE,TH,FR"], HALF_PAST, "EXDATE;TZID=Europe/Warsaw:20261112T083000"],
    ["to all day", [WEEKDAYS], { allDay: true }, "EXDATE;VALUE=DATE:20261112"],
    ["with its end changed", [WEEKDAYS], { ...HALF_PAST, recurrence: [`${WEEKDAYS};COUNT=20`], recurrenceChosen: true }, "EXDATE;TZID=Europe/Warsaw:20261112T083000"],
    ["with other days of the repeat, which have this one", [WEEKDAYS], { recurrence: ["RRULE:FREQ=DAILY"], recurrenceChosen: true }, "EXDATE;TZID=Europe/Warsaw:20261112T080000"],
  ])("the first day on its date, %s: the date stays out, and nothing is said", async (_, recurrence, change, line) => {
    put({ recurrence });
    const form = opened();
    events.push({ id: "gone", iCalUID: "s@google.com", recurringEventId: "s", status: "cancelled", originalStartTime: at("2026-11-12", "08:00") });
    const outcome = await save(change, form);
    expect(lines()[1]).toBe(line);
    expect(named(outcome)).toEqual([]);
  });

  it("other days of the repeat, which have its meeting on another date: the date stays out and is named as well", async () => {
    put({ recurrence: ["RRULE:FREQ=MONTHLY"] });
    remove("2026-12-02");
    const outcome = await save({ recurrence: ["RRULE:FREQ=MONTHLY;BYDAY=1MO"], recurrenceChosen: true });
    expect(lines()).toEqual(["RRULE:FREQ=MONTHLY;BYDAY=1MO", "EXDATE;TZID=Europe/Warsaw:20261202T080000"]);
    expect(named(outcome)).toEqual(["2026-12-02"]);
  });

  it("the date is the one Google plans, not the one in the form: a day moved on its own, then changed with the later ones", async () => {
    put({ recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=MO"] });
    remove("2026-11-16");
    ask("PATCH", "/s_20261109T070000Z", {}, { start: at("2026-11-10", "08:00"), end: at("2026-11-10", "08:30") });
    const outcome = await save(HALF_PAST, opened("2026-11-09"));
    expect(writes()[0].body.start).toMatchObject({ dateTime: "2026-11-10T07:30:00.000Z" });
    expect(lines()).toEqual(["RRULE:FREQ=WEEKLY;BYDAY=TU"]);
    expect(named(outcome)).toEqual(["2026-11-16"]);
  });

  it.each([
    ["days up to the new first day are not named: it is there, and none before it", "2026-11-02", "2026-11-06", ["2026-11-12"]],
    ["days of the old series are not named when the new one starts before them; the day saved, gone meanwhile, is", "2026-11-10", "2026-11-03", ["2026-11-10", "2026-11-12"]],
  ])("%s", async (_, day, to, back) => {
    put({ recurrence: ["RRULE:FREQ=DAILY", "EXDATE;TZID=Europe/Warsaw:20261104T080000,20261106T080000"] });
    const form = opened(day);
    if (day !== "2026-11-02") remove(day);
    remove("2026-11-12");
    expect(named(await save({ startDate: to, endDate: to }, form))).toEqual(back);
  });

  it("between a time in another zone than the computer's and all day the date stays out", async () => {
    put({ start: at("2026-11-02", "08:00", "Asia/Tokyo"), end: at("2026-11-02", "08:30", "Asia/Tokyo") });
    remove("2026-11-12");
    await save({ allDay: true, timeZone: undefined });
    expect(lines()[1]).toBe("EXDATE;VALUE=DATE:20261112");
    await save({ allDay: false, timeZone: "Asia/Tokyo", startTime: "09:00", endTime: "10:00" });
    expect(writes()[1].body.recurrence[1]).toBe("EXDATE;TZID=Asia/Tokyo:20261112T090000");
  });

  it("the day saved, deleted meanwhile, is there also when the shortening was not confirmed and it is saved again", async () => {
    put();
    const form = { ...opened("2026-11-11"), title: "Diving" };
    remove("2026-11-11", "2026-11-13");
    fails = (method, path) => (method !== "POST" && path.endsWith("/s") && writes().length ? { error: { kind: "network", message: "offline" } } : undefined);
    const { draft } = (await saveEditedEvent(form, "following").catch((e: unknown) => e)) as AppError;
    fails = undefined;
    await saveEditedEvent({ ...form, ...draft }, "following");
    expect(shown("2026-11-09", "2026-11-16")).toEqual(november([9, 10, 11, 12, 16], "08:00"));
  });

  it("the day saved is there, though a line of the series has left it out meanwhile", async () => {
    put();
    const form = opened("2026-11-09");
    put({ recurrence: [WEEKDAYS, "EXDATE;TZID=Europe/Warsaw:20261109T080000,20261112T080000"] });
    await save({ title: "Diving" }, form);
    expect(shown("2026-11-09", "2026-11-13")).toEqual(november([9, 10, 11, 13], "08:00"));
  });

  it("someone else's series split with a new title: the day saved is there and is not named, another one off the guest's calendar is", async () => {
    put({ organizer: { email: "ann@x" } });
    const form = opened("2026-11-09");
    remove("2026-11-09", "2026-11-12");
    const outcome = await save({ title: "Diving" }, form);
    expect(shown("2026-11-09", "2026-11-13")).toEqual(november([9, 10, 11, 12, 13], "08:00"));
    expect(named(outcome)).toEqual(["2026-11-12"]);
  });

  it("as the clock goes back, the second of two equal times stays the one left out", async () => {
    const night = (clock: string) => at("2026-10-29", clock, "America/New_York");
    put({ recurrence: ["RRULE:FREQ=DAILY", "RDATE:20261101T063000Z", "EXDATE:20261101T063000Z"], start: night("01:30"), end: night("02:00") });
    await save({ title: "Diving" }, opened("2026-10-30"));
    expect(lines()).toEqual(["RRULE:FREQ=DAILY", "RDATE:20261101T063000Z", "EXDATE:20261101T063000Z"]);
  });

  it("a second meeting of the first day, added and deleted, is named when it may be back", async () => {
    put({ recurrence: [WEEKDAYS, "RDATE;TZID=Europe/Warsaw:20261102T120000", "EXDATE;TZID=Europe/Warsaw:20261102T120000"] });
    expect(named(await save(HALF_PAST))).toEqual(["2026-11-02"]);
  });

  it("an added date being saved, deleted meanwhile, is there and is not named", async () => {
    put({ recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=MO", "RDATE;TZID=Europe/Warsaw:20261112T080000"] });
    const form = opened("2026-11-12");
    remove("2026-11-12", "2026-11-16");
    expect(named(await save(HALF_PAST, form))).toEqual(["2026-11-16"]);
    expect(shown("2026-11-12", "2026-11-12")).toContain("2026-11-12 08:30");
  });

  it("from an added date at another time, only its length changed: the later days take its time, so the deleted one is named", async () => {
    put({ recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=MO", "RDATE;TZID=Europe/Warsaw:20261112T130500"] });
    remove("2026-11-23");
    expect(named(await save({ endTime: "14:00" }, opened("2026-11-12")))).toEqual(["2026-11-23"]);
  });

  it("from the day the clocks skip the time of the series: the later days take the time after it, and the deleted one stays out", async () => {
    put({ recurrence: ["RRULE:FREQ=MONTHLY", "EXDATE;TZID=Europe/Warsaw:20270628T023000"], start: at("2026-12-28", "02:30"), end: at("2026-12-28", "03:00") });
    const outcome = await save({ endTime: "04:30" }, opened("2027-03-28"));
    expect(lines()).toEqual(["RRULE:FREQ=MONTHLY", "EXDATE;TZID=Europe/Warsaw:20270628T033000"]);
    expect(named(outcome)).toEqual([]);
  });

  it("someone else's all-day series from a day whose midnight the clocks of the computer skip: what its organizer left out stays out", async () => {
    vi.stubEnv("TZ", "America/Santiago");
    try {
      put({ recurrence: ["RRULE:FREQ=DAILY", "EXDATE;VALUE=DATE:20260908"], start: { date: "2026-09-01" }, end: { date: "2026-09-02" }, organizer: { email: "ann@x" } });
      const outcome = await save({ endDate: "2026-09-07" }, opened("2026-09-06"));
      expect(lines()).toEqual(["RRULE:FREQ=DAILY", "EXDATE;VALUE=DATE:20260908"]);
      expect(outcome?.mayBeBack).toBeUndefined();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it.each<[string, string, Partial<EventDraft>]>([
    ["the next day already", "23:15", { timeZone: "Asia/Tokyo", startDate: "2026-11-10", endDate: "2026-11-10", startTime: "07:15", endTime: "07:45" }],
    ["still the day before", "00:15", { timeZone: "America/New_York", startDate: "2026-11-08", endDate: "2026-11-08", startTime: "18:15", endTime: "18:45" }],
  ])("to a zone where it is %s: the deleted day right after the saved one is named too", async (_, clock, there) => {
    put({ recurrence: ["RRULE:FREQ=DAILY"], start: at("2026-11-02", clock), end: at("2026-11-02", clock.replace("15", "45")) });
    remove("2026-11-10");
    expect(named(await save(there, opened("2026-11-09")))).toEqual(["2026-11-10"]);
  });

  it("to a zone in the east with the date and the clock kept: the saved day, deleted meanwhile on another device, is there and is not named", async () => {
    put({ recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=MO"], start: at("2026-11-02", "23:15"), end: at("2026-11-02", "23:45") });
    const form = opened("2026-11-09");
    remove("2026-11-09", "2026-11-23");
    expect(named(await save({ timeZone: "Asia/Tokyo" }, form))).toEqual(["2026-11-23"]);
  });

  it("the clocks change right after the saved day, so in the other zone the deleted next one has its date: it is named", async () => {
    put({ recurrence: ["RRULE:FREQ=DAILY"], start: at("2027-03-20", "16:30"), end: at("2027-03-20", "17:00") });
    events.push({ id: "gone", iCalUID: "s@google.com", recurringEventId: "s", status: "cancelled", originalStartTime: at("2027-03-28", "16:30") });
    const there = { timeZone: "Asia/Tokyo", startDate: "2027-03-28", endDate: "2027-03-28", startTime: "00:30", endTime: "01:00" };
    expect(named(await save(there, opened("2027-03-27")))).toEqual(["2027-03-28"]);
  });

  it("a change Google refuses at once leaves nothing to name either", async () => {
    put({ organizer: { email: "ann@x" } });
    remove("2026-11-12");
    const refused = { kind: "google" as const, message: "403", status: 403 };
    const form = opened();
    fails = (method) => (method === "PATCH" ? { error: refused } : undefined);
    await expect(save(HALF_PAST, form)).rejects.toEqual(refused);
  });

  it("a split taken back leaves nothing to name", async () => {
    put({ recurrence: ["RRULE:FREQ=DAILY"] });
    remove("2026-11-12");
    const form = opened("2026-11-09");
    fails = (method, path) => (method === "PATCH" && path.endsWith("/s") ? { error: { kind: "google", message: "403", status: 403 } } : undefined);
    const { draft } = (await saveEditedEvent({ ...form, startDate: "2026-11-10", endDate: "2026-11-10" }, "following").catch((e: unknown) => e)) as AppError;
    expect(draft).toMatchObject({ creation: undefined });
    expect(draft).toHaveProperty("mayBeBack", undefined);
  });

  it("past the end chosen in the form no day is named", async () => {
    put();
    remove("2026-11-12");
    expect(named(await save({ recurrence: ["RRULE:FREQ=DAILY;COUNT=3"], recurrenceChosen: true }))).toEqual([]);
  });
});

describe("the repeat edited in a form opened before the series got another rule", () => {
  it.each<[string, () => Promise<unknown>]>([
    ["by a deletion of the later days", () => deleteOccurrence(opened("2026-11-16"), "following")],
    ["on another device", async () => ask("PATCH", "/s", {}, { recurrence: [`${WEEKDAYS};COUNT=9`] })],
  ])("%s: nothing is saved, and the form says to open the event again", async (_, change) => {
    put();
    const form = opened();
    await change();
    googleRequest.mockClear();
    const daily = { recurrence: ["RRULE:FREQ=DAILY"], recurrenceChosen: true };
    await expect(save(daily, form)).rejects.toEqual({ kind: "series_changed", message: t.errors.seriesChanged });
    expect(writes()).toEqual([]);
    await save(daily);
    expect(writes()[0].body.recurrence).toEqual(["RRULE:FREQ=DAILY"]);
  });

  it("the time alone changed: it is saved with the rule Google has", async () => {
    put();
    const form = opened();
    await deleteOccurrence(opened("2026-11-16"), "following");
    await save(HALF_PAST, form);
    expect(shown("2026-11-11", "2026-11-20")).toEqual(november([11, 12, 13], "08:30"));
  });

  it("a rule changed on another device after the first try is not overwritten by the second", async () => {
    put();
    const form = { ...opened(), recurrence: ["RRULE:FREQ=DAILY"], recurrenceChosen: true };
    fails = (method) => (method === "PATCH" ? { error: { kind: "network", message: "offline" } } : undefined);
    const { draft } = (await saveEditedEvent(form, "following").catch((e: unknown) => e)) as AppError;
    fails = undefined;
    ask("PATCH", "/s", {}, { recurrence: [`${WEEKDAYS};COUNT=5`] });
    await expect(saveEditedEvent({ ...form, ...draft }, "following")).rejects.toMatchObject({ kind: "series_changed" });
  });

  it("a rule sent by a first try whose answer was lost is no one else's: another one can be chosen after it", async () => {
    put();
    let form: EventDraft = opened();
    for (const [rule, lost] of [["DAILY", true], ["WEEKLY;BYDAY=TU", false]] as const) {
      form = { ...form, recurrence: [`RRULE:FREQ=${rule}`], recurrenceChosen: true };
      fails = (method) => (method === "PATCH" ? { error: { kind: "network", message: "offline" }, lost } : undefined);
      const { draft } = (await saveEditedEvent(form, "following").catch((e: unknown) => e)) as AppError;
      form = { ...form, ...draft };
    }
    fails = undefined;
    await saveEditedEvent({ ...form, recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE"] }, "following");
    expect(events.find((e) => e.id === "s")?.recurrence).toEqual(["RRULE:FREQ=WEEKLY;BYDAY=WE"]);
  });

  it("a split whose end is not known is finished with another repeat, though another device had changed the rule: no day is lost", async () => {
    put();
    const form = opened("2026-11-09");
    ask("PATCH", "/s", {}, { recurrence: [`${WEEKDAYS};COUNT=30`] });
    let isCut = false;
    fails = (method, path) => {
      if (!path.endsWith("/s")) return undefined;
      const isLost = isCut || method === "PATCH";
      isCut ||= method === "PATCH";
      return isLost ? { error: { kind: "network", message: "offline" }, lost: true } : undefined;
    };
    const { draft } = (await saveEditedEvent({ ...form, ...HALF_PAST }, "following").catch((e: unknown) => e)) as AppError;
    expect(draft?.splitSeries).toBeDefined();
    fails = undefined;
    await saveEditedEvent({ ...form, ...HALF_PAST, ...draft, recurrence: ["RRULE:FREQ=DAILY"], recurrenceChosen: true }, "following");
    expect(shown("2026-11-05", "2026-11-12")).toEqual([...november([5, 6], "08:00"), ...november([9, 10, 11, 12], "08:30")]);
  });

  it("a refused second try gives the guests' answers of single days back, which the first one took", async () => {
    const [me, asked] = [{ email: ME, self: true, organizer: true, responseStatus: "accepted" as const }, { ...GUEST, responseStatus: "needsAction" as const }];
    put({ attendees: [me, asked], organizer: { email: ME, self: true } });
    const form = { ...opened(), recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=MO,TH"], recurrenceChosen: true };
    const waiting = { answersBack: [{ id: "s_20261105T070000Z", guests: [{ ...GUEST, responseStatus: "declined" as const }], series: [asked] }], sentRecurrences: [["RRULE:FREQ=DAILY"]] };
    ask("PATCH", "/s", {}, { recurrence: [`${WEEKDAYS};COUNT=20`] });
    await expect(saveEditedEvent({ ...form, ...waiting }, "following")).rejects.toMatchObject({ kind: "series_changed" });
    const guests = daysOf().find((day) => planned(day) === "2026-11-05")?.attendees;
    expect(guests?.find(({ email }) => email === GUEST.email)?.responseStatus).toBe("declined");
    expect(events.find((e) => e.id === "s")?.recurrence).toEqual([`${WEEKDAYS};COUNT=20`]);
  });

  it("the days of the week in another order are no change", async () => {
    put();
    const form = opened();
    ask("PATCH", "/s", {}, { recurrence: ["RRULE:BYDAY=FR,TH,WE,TU,MO;FREQ=WEEKLY"] });
    googleRequest.mockClear();
    await save({ recurrence: ["RRULE:FREQ=DAILY"], recurrenceChosen: true }, form);
    expect(writes()).toHaveLength(1);
  });

  it("the same rule in another order is no change", async () => {
    put({ recurrence: ["RRULE:FREQ=DAILY", "RDATE;TZID=Europe/Warsaw:20261112T120000"] });
    const form = opened();
    events = events.map((e) => ({ ...e, recurrence: [...(e.recurrence as string[])].reverse() }));
    await save({ recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=MO", "RDATE;TZID=Europe/Warsaw:20261112T120000"], recurrenceChosen: true }, form);
    expect(writes()).toHaveLength(1);
  });

  it("a repeat saved again after a lost answer finds its own change", async () => {
    put();
    const form = { ...opened(), recurrence: ["RRULE:FREQ=DAILY"], recurrenceChosen: true };
    fails = (method) => (method === "PATCH" ? { error: { kind: "network", message: "offline" }, lost: true } : undefined);
    const { draft } = (await saveEditedEvent(form, "following").catch((e: unknown) => e)) as AppError;
    fails = undefined;
    await saveEditedEvent({ ...form, ...draft }, "following");
    expect(shown("2026-11-06", "2026-11-09")).toEqual(november([6, 7, 8, 9], "08:00"));
  });
});

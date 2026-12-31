// A series given another zone, where its meetings are on other dates: they stay the same meetings
import { beforeEach, describe, expect, it, vi } from "vitest";
import { saveEditedEvent } from "./event-save";
import { bodyBaseline, type RawEvent } from "./google-events";
import { memoryEvents } from "./memory";
import { calendarRef } from "./ref";
import { draftRule, withChosenRecurrence } from "./series/plan";
import type { AppError, EventDraft } from "./types";
import { forgetMovesOfOthers } from "./write-queue";
import { t } from "@/shared/i18n";
import { toDateKey, toTimeKey } from "@/shared/lib/date";
import { fromZoned, wallClock } from "@/shared/lib/tz";

const googleRequest = vi.hoisted(() => vi.fn());
vi.mock("./bridge", async (original) => ({ ...(await original<typeof import("./bridge")>()), googleRequest }));

const EVENTS = /^\/calendar\/v3\/calendars\/([^/]+)\/events(?:\/([^/?]+))?(\/instances|\/move)?$/;
const [WARSAW, TOKYO, NEW_YORK] = ["Europe/Warsaw", "Asia/Tokyo", "America/New_York"];
const WEEKDAYS = "RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR";
const [ME, ANN] = [{ email: "me@x", self: true, organizer: true, responseStatus: "accepted" }, { email: "ann@x", responseStatus: "needsAction" }];
type Json = Record<string, unknown>;

let events: Json[];
let fails: ((method: string, path: string, body?: Json) => AppError | undefined) | undefined;
const BASE = "/calendar/v3/calendars/primary/events";
const ask = (method: string, suffix = "", query: Record<string, string> = {}, body?: Json): unknown => {
  const lists = { primary: events };
  const answer = memoryEvents(lists, "primary", EVENTS.exec(BASE + suffix) as RegExpExecArray, () => "made", method, query, body);
  events = lists.primary;
  return JSON.parse(JSON.stringify(answer));
};

beforeEach(() => {
  forgetMovesOfOthers([]);
  fails = undefined;
  googleRequest.mockReset();
  googleRequest.mockImplementation(async (_: string, method: string, path: string, query?: Record<string, string>, body?: Json) => {
    const failure = fails?.(method, path, body);
    if (failure) throw failure;
    return ask(method, path.slice(BASE.length), query, body);
  });
});

const at = (day: string, time: string, timeZone = WARSAW) => ({ dateTime: fromZoned(day, time, timeZone).toISOString(), timeZone });
/** half an hour from 23:15 in Warsaw, which is 7:15 of the next day in Tokyo */
const put = (rule: string[], { start = "2026-11-02", clock = "23:15", ...over }: Json & { start?: string; clock?: string } = {}) => {
  const [first, end] = [at(start, clock), at(start, clock.replace("15", "45"))];
  events = [{ id: "s", iCalUID: "s@google.com", summary: "Swimming", recurrence: rule, start: first, end, organizer: { email: "me@x", self: true }, ...over }];
};
const daysOf = (id: string) => (ask("GET", `/${id}/instances`, { timeMax: "2027-04-01T00:00:00Z" }) as { items: RawEvent[] }).items;
const change = (day: string, over: Json) => ask("PATCH", `/${daysOf("s").find((d) => clockOf({ ...d, start: d.originalStartTime }, WARSAW).startsWith(day))?.id}`, {}, over);
const clockOf = (day: RawEvent, zone: string) => {
  const start = wallClock(new Date(day.start?.dateTime as string), zone);
  return `${toDateKey(start)} ${toTimeKey(start)}`;
};
const opened = (day: string): EventDraft => {
  const master = ask("GET", "/s") as RawEvent;
  const raw = daysOf("s").find((d) => clockOf({ ...d, start: d.originalStartTime }, WARSAW).startsWith(day)) as RawEvent;
  const [start, end] = [raw.start, raw.end].map((time) => wallClock(new Date(time?.dateTime as string), WARSAW));
  const draft: EventDraft = {
    id: raw.id, calendarId: calendarRef("me@x", "primary"), recurringEventId: "s", title: "Swimming", location: "", description: "", allDay: false, timeZone: WARSAW, originalStart: raw.originalStartTime,
    startDate: toDateKey(start), startTime: toTimeKey(start), endDate: toDateKey(end), endTime: toTimeKey(end), recurrence: master.recurrence ?? [], originalRecurrence: master.recurrence ?? [], guests: (raw.attendees ?? []) as EventDraft["guests"],
  };
  return { ...draft, baseline: bodyBaseline(draft) };
};
const inZone = (draft: EventDraft, timeZone: string, day: string, startTime: string, endTime: string): EventDraft => ({ ...draft, timeZone, startDate: day, endDate: day, startTime, endTime });
const inTokyo = (draft: EventDraft, day: string, startTime = "07:15", endTime = "07:45") => inZone(draft, TOKYO, day, startTime, endTime);
const save = (draft: EventDraft) => saveEditedEvent(draft, "following");
const failed = async (draft: EventDraft) => ({ ...draft, ...((await save(draft).catch((e: unknown) => e)) as AppError).draft });
const writes = () => googleRequest.mock.calls.filter(([, method]) => method !== "GET").map(([, method, , , body]) => ({ method, body: body as Json }));

describe("a series in a zone where its meetings are on another date", () => {
  it.each([
    ["at the same moment", "07:15", "07:45"],
    ["a quarter later: the time is typed anew after the zone", "07:30", "08:00"],
  ])("weekdays are Tuesday to Saturday and the last meeting stays, %s", async (_, start, end) => {
    put([`${WEEKDAYS};UNTIL=20261130T225959Z`]);
    const form = inTokyo(opened("2026-11-02"), "2026-11-03", start, end);
    expect(draftRule(form).rule).toMatchObject({ days: ["TU", "WE", "TH", "FR", "SA"], end: { kind: "until", date: "2026-12-01" } });
    await save(form);
    const days = daysOf("s").map((day) => clockOf(day, TOKYO));
    expect(days).toHaveLength(21);
    expect([days[0], days[4], days[20]]).toEqual([`2026-11-03 ${start}`, `2026-11-07 ${start}`, `2026-12-01 ${start}`]);
  });

  it("to the west, from the middle of the series: no meeting more, and a changed day keeps its place and time", async () => {
    put([`${WEEKDAYS};UNTIL=20261130T225959Z`], { clock: "00:15" });
    change("2026-11-11", { location: "Pool 2" });
    change("2026-11-13", { start: at("2026-11-13", "14:00"), end: at("2026-11-13", "14:30") });
    await save(inZone(opened("2026-11-09"), NEW_YORK, "2026-11-08", "18:15", "18:45"));
    const days = daysOf(events.find((e) => e.id !== "s" && e.recurrence)?.id as string);
    expect(clockOf(days[days.length - 1], NEW_YORK)).toBe("2026-11-29 18:15");
    expect(days.filter((day) => day.location).map((day) => clockOf(day, WARSAW))).toEqual(["2026-11-11 00:15"]);
    expect(days.map((day) => clockOf(day, WARSAW))).toContain("2026-11-13 14:00");
  });

  it("a day moved on its own opens the series the same way", () => {
    put([WEEKDAYS]);
    change("2026-11-11", { start: at("2026-11-11", "22:00"), end: at("2026-11-11", "22:30") });
    expect(draftRule(inTokyo(opened("2026-11-11"), "2026-11-12", "06:00", "06:30")).rule?.days).toEqual(["TU", "WE", "TH", "FR", "SA"]);
  });

  it("the clock kept, so the first day is not the one the zone gives: the days of the repeat stay", async () => {
    put([WEEKDAYS]);
    await save(inTokyo(opened("2026-11-02"), "2026-11-02", "23:15", "23:45"));
    expect(writes()[0].body.recurrence).toEqual([WEEKDAYS]);
  });

  it("a repeat chosen in the form is saved as it is", async () => {
    put([WEEKDAYS]);
    const daily = "RRULE:FREQ=DAILY;UNTIL=20261130T145959Z";
    const form = withChosenRecurrence({ ...inTokyo(opened("2026-11-02"), "2026-11-03"), recurrence: [daily] });
    expect(draftRule(form).rule).toMatchObject({ freq: "DAILY", end: { kind: "until", date: "2026-11-30" } });
    await save(form);
    expect(writes()[0].body.recurrence).toEqual([daily]);
  });

  it("dates added to a series without a rule are moments, and stay", async () => {
    put(["RDATE;TZID=Europe/Warsaw:20261112T231500"]);
    await save(inTokyo(opened("2026-11-02"), "2026-11-03"));
    expect(daysOf("s").map((day) => clockOf(day, WARSAW))).toEqual(["2026-11-02 23:15", "2026-11-12 23:15"]);
  });

  it.each([
    ["every month on the 30th", "RRULE:FREQ=MONTHLY", "2026-11-30", "2026-12-01"],
    ["the 2nd Tuesday", "RRULE:FREQ=MONTHLY;BYDAY=2TU", "2026-11-10", "2026-11-11"],
    ["a rule the app cannot read", "RRULE:FREQ=DAILY;BYDAY=MO,TU,WE,TH,FR", "2026-11-02", "2026-11-03"],
  ])("%s: nothing is saved until the repeat is chosen, and the very same one can be", async (_, rule, start, there) => {
    put([rule], { start });
    const form = inTokyo(opened(start), there);
    expect(draftRule(form).rule).toBeNull();
    await expect(save(form)).rejects.toEqual({ kind: "other", message: t.errors.repeatNotInZone, field: "repeat" });
    expect(writes()).toEqual([]);
    await save(withChosenRecurrence({ ...form, recurrence: ["RRULE:FREQ=MONTHLY"] }));
    expect(writes()[0].body.recurrence).toEqual(["RRULE:FREQ=MONTHLY"]);
  });

  it("a day in a zone of its own shows the repeat of its series until its start is changed", () => {
    put(["RRULE:FREQ=MONTHLY;BYDAY=2TU"], { start: "2026-11-10" });
    const form = inTokyo(opened("2026-11-10"), "2026-11-11");
    expect(draftRule({ ...form, baseline: bodyBaseline(form) }).rule).toMatchObject({ freq: "MONTHLY", nth: 2 });
    expect(draftRule(form).rule).toBeNull();
  });

  it.each([
    ["the day has a zone of its own", (): EventDraft => {
      const form = inTokyo(opened("2026-12-08"), "2026-12-09");
      return { ...form, baseline: bodyBaseline(form) };
    }],
    ["another device moved the series there meanwhile", (): EventDraft => {
      const form = opened("2026-12-08");
      ask("PATCH", "/s", {}, { start: at("2026-11-11", "07:15", TOKYO), end: at("2026-11-11", "07:45", TOKYO) });
      return form;
    }],
  ])("the 2nd Tuesday, the title alone changed: saved, though %s", async (_, formOf) => {
    put(["RRULE:FREQ=MONTHLY;BYDAY=2TU"], { start: "2026-11-10" });
    await save({ ...formOf(), title: "Diving" });
    expect(writes()[0].body).toMatchObject({ summary: "Diving", recurrence: [expect.stringContaining("FREQ=MONTHLY")] });
  });

  it("an end one second before a meeting leaves that meeting out in the other zone too", async () => {
    put(["RRULE:FREQ=DAILY;UNTIL=20261104T221529Z"], { start: "2026-11-02" });
    Object.assign(events[0], { start: { dateTime: "2026-11-02T22:15:30.000Z", timeZone: WARSAW }, end: { dateTime: "2026-11-02T22:45:30.000Z", timeZone: WARSAW } });
    await save(inTokyo(opened("2026-11-02"), "2026-11-03"));
    expect(daysOf("s").map((day) => clockOf(day, TOKYO))).toEqual(["2026-11-03 07:15", "2026-11-04 07:15"]);
  });

  it("a series ended by a count is split on its last day, though the clocks skip its time then", async () => {
    events = [{ id: "s", iCalUID: "s@google.com", summary: "Swimming", recurrence: ["RRULE:FREQ=DAILY;COUNT=7"], start: at("2027-03-08", "02:30", NEW_YORK), end: at("2027-03-08", "03:00", NEW_YORK), organizer: { email: "me@x", self: true } }];
    const skipped = "2027-03-14T07:30:00.000Z";
    const form: EventDraft = { ...inZone(opened("2027-03-08"), NEW_YORK, "2027-03-14", "03:30", "04:00"), id: "s_20270314T073000Z", originalStart: { dateTime: skipped, timeZone: NEW_YORK } };
    await save({ ...form, baseline: bodyBaseline(form), title: "Diving" });
    expect(writes().map(({ method, body }) => [method, body.recurrence])).toEqual([["POST", ["RRULE:FREQ=DAILY;COUNT=1"]], ["PATCH", ["RRULE:FREQ=DAILY;UNTIL=20270314T072959Z"]]]);
  });

  it("a series made all day in the other zone has its meetings on the dates of that zone", async () => {
    put([`${WEEKDAYS};UNTIL=20261130T225959Z`]);
    await save({ ...inTokyo(opened("2026-11-02"), "2026-11-03"), allDay: true });
    expect(writes()[0].body.recurrence).toEqual(["RRULE:FREQ=WEEKLY;BYDAY=TU,WE,TH,FR,SA;UNTIL=20261201"]);
  });

  it("this event alone is saved with any repeat", async () => {
    put(["RRULE:FREQ=MONTHLY"], { start: "2026-11-30" });
    const day = opened("2026-11-30");
    await saveEditedEvent(inTokyo(day, "2026-12-01", "08:00", "08:30"), "this");
    expect(googleRequest.mock.calls.filter(([, method]) => method !== "GET").map(([, method, path]) => [method, path])).toEqual([["PATCH", `${BASE}/${day.id}`]]);
  });

  it("the same change sent again after a lost answer moves the days once", async () => {
    put([WEEKDAYS]);
    let isLost = false;
    fails = (method, path, body) => {
      if (method !== "PATCH" || isLost) return undefined;
      isLost = true;
      ask(method, path.slice(BASE.length), {}, body);
      return { kind: "network", message: "offline" };
    };
    const form = await failed(inTokyo(opened("2026-11-02"), "2026-11-03"));
    await save(form);
    expect(writes()).toHaveLength(1);
    expect((ask("GET", "/s") as RawEvent).recurrence).toEqual(["RRULE:FREQ=WEEKLY;BYDAY=TU,WE,TH,FR,SA"]);
  });

  it.each<[string, Partial<EventDraft>, object]>([
    ["at a time", {}, { dateTime: "2026-11-02T22:15:00.000Z", timeZone: TOKYO }],
    ["all day", { allDay: true }, { date: "2026-11-03" }],
  ])("saved, but the guests' answers not given back, %s: the first day is planned at its new place, without the empty fields a journal of deletions refuses", async (_, over, planned) => {
    put([WEEKDAYS], { attendees: [ME] });
    change("2026-11-05", { attendees: [ME, { ...ANN, responseStatus: "declined" }] });
    fails = (_method, path) => (writes().length && path.includes("/s_") ? { kind: "google", message: "403", status: 403 } : undefined);
    const form = await failed({ ...inTokyo(opened("2026-11-02"), "2026-11-03"), ...over, guests: [{ email: "ann@x" }] });
    expect(form.originalStart).toEqual(planned);
  });

  it("saved, but the guests' answers not given back: the form shows the saved days, not a day later once more", async () => {
    put([WEEKDAYS], { attendees: [ME] });
    change("2026-11-05", { attendees: [ME, { ...ANN, responseStatus: "declined" }] });
    fails = (_method, path) => (writes().length && path.includes("/s_") ? { kind: "google", message: "403", status: 403 } : undefined);
    const start = opened("2026-11-02");
    const form = await failed({ ...inTokyo(start, "2026-11-03"), guests: [...(start.guests ?? []), { email: "ann@x" }] });
    expect(form.answersBack).toBeDefined();
    for (const next of [form, { ...form, startTime: "08:00", endTime: "08:30" }]) expect(draftRule(next).rule?.days).toEqual(["TU", "WE", "TH", "FR", "SA"]);
  });
});

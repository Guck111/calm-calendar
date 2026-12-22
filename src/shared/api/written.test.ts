import { beforeEach, describe, expect, it, vi } from "vitest";
import { calendarRef, moveEvent, onEventWritten, respondToEvent, saveEvent, toCalendarEvent, type RawEvent, type WrittenEvent } from "./calendar";
import { eventWritten } from "../../model/events";
import type { CalendarEvent, EventDraft } from "./types";
import { inEach, withWritten } from "./written";

const googleRequest = vi.hoisted(() => vi.fn());
vi.mock("./bridge", async (original) => ({ ...(await original<typeof import("./bridge")>()), googleRequest }));
beforeEach(() => void googleRequest.mockReset());

const MINE = calendarRef("me@x", "primary");
const WORK = calendarRef("work@x", "primary");
const time = (h: number) => ({ dateTime: new Date(2026, 10, 10, h).toISOString() });
const raw = (id: string, h: number, over: Partial<RawEvent> = {}): RawEvent => ({ id, summary: id, iCalUID: `${id}@google`, start: time(h), end: time(h + 1), ...over });
const event = (calendarId: string, r: RawEvent) => toCalendarEvent(calendarId, r) as CalendarEvent;
const known = () => ({
  [MINE]: [event(MINE, raw("m", 9)), event(MINE, raw("other", 9))],
  [WORK]: [event(WORK, raw("m", 9)), event(WORK, raw("later", 9, { iCalUID: "m@google", start: time(12), end: time(13) }))],
});
const times = (events: Record<string, CalendarEvent[]>) =>
  Object.fromEntries(Object.entries(events).map(([id, list]) => [id, list.map((e) => `${e.id} ${e.start.getHours()}-${e.end.getHours()}`).sort()]));

describe("a change Google took, put into the events read before it", () => {
  it("replaces the event and moves the copies of the same time along, and nothing else", () => {
    const after = withWritten(known(), { calendarId: MINE, raw: raw("m", 15, { summary: "New" }) });
    expect(times(after)).toEqual({ [MINE]: ["m 15-16", "other 9-10"], [WORK]: ["later 12-13", "m 15-16"] });
    expect(after[MINE].find((e) => e.id === "m")?.title).toBe("New");
    expect(after[WORK].find((e) => e.id === "m")).toMatchObject({ title: "m", allDay: false });
    expect(times(withWritten(known(), { calendarId: MINE, raw: raw("other", 15) }))).toEqual({ [MINE]: ["m 9-10", "other 15-16"], [WORK]: ["later 12-13", "m 9-10"] });
  });

  it("in an answer from the middle of the change a copy goes along when it already did on screen, and nothing else", () => {
    const written = { calendarId: MINE, raw: raw("m", 15) };
    const onItsWay = { ...known(), [MINE]: [event(MINE, raw("m", 15))] };
    expect(times(withWritten(onItsWay, written))[WORK]).toEqual(["later 12-13", "m 9-10"]);
    expect(times(withWritten(onItsWay, written, withWritten(known(), written)))[WORK]).toEqual(["later 12-13", "m 15-16"]);
    expect(times(withWritten(onItsWay, written, {}))[WORK]).toEqual(["later 12-13", "m 9-10"]);
    const others = { [WORK]: [event(WORK, raw("m", 15, { iCalUID: "x" })), event(WORK, raw("later", 15, { iCalUID: undefined }))] };
    expect(times(withWritten(onItsWay, written, others))[WORK]).toEqual(["later 12-13", "m 9-10"]);
    const noUid = { calendarId: MINE, raw: raw("m", 15, { iCalUID: undefined }) };
    expect(times(withWritten({ [WORK]: [event(WORK, raw("later", 9))] }, noUid, others))[WORK]).toEqual(["later 9-10"]);
    const gone = { calendarId: MINE, raw: raw("m", 15, { status: "cancelled" }) };
    expect(times(withWritten(onItsWay, gone, others))).toEqual({ [MINE]: [], [WORK]: ["later 12-13", "m 9-10"] });
  });

  it("an event that became all-day takes its copies along", () => {
    const after = withWritten(known(), { calendarId: MINE, raw: raw("m", 9, { start: { date: "2026-11-10" }, end: { date: "2026-11-11" } }) });
    expect(after[WORK].find((e) => e.id === "m")?.allDay).toBe(true);
  });

  it("adds a new event only to its calendar, and leaves events without a common id alone", () => {
    const alone = { [MINE]: [event(MINE, raw("x", 9, { iCalUID: undefined }))], [WORK]: [event(WORK, raw("y", 9, { iCalUID: undefined }))] };
    expect(times(withWritten(alone, { calendarId: MINE, raw: raw("new", 11) }))).toEqual({ [MINE]: ["new 11-12", "x 9-10"], [WORK]: ["y 9-10"] });
    expect(times(withWritten(alone, { calendarId: MINE, raw: raw("x", 11, { iCalUID: undefined }) }))).toEqual({ [MINE]: ["x 11-12"], [WORK]: ["y 9-10"] });
    expect(withWritten({ [WORK]: [] }, { calendarId: MINE, raw: raw("new", 11) })).toEqual({ [WORK]: [] });
  });

  it("an event moved to another calendar leaves the first one; a cancelled one is gone", () => {
    const team = calendarRef("me@x", "team");
    expect(times(withWritten({ ...known(), [team]: [] }, { calendarId: team, raw: raw("other", 9), from: MINE }))[team]).toEqual(["other 9-10"]);
    expect(times(withWritten({ ...known(), [team]: [] }, { calendarId: team, raw: raw("other", 9), from: MINE }))[MINE]).toEqual(["m 9-10"]);
    const moved = { calendarId: team, raw: raw("other", 9), from: MINE };
    expect(times(withWritten(withWritten({ ...known(), [team]: [] }, moved), moved))[team]).toEqual(["other 9-10"]);
    expect(times(withWritten(known(), { calendarId: MINE, raw: raw("m", 9, { status: "cancelled" }) }))).toEqual({ [MINE]: ["other 9-10"], [WORK]: ["later 12-13", "m 9-10"] });
  });

  it("a series is left as it was: only Google can tell its occurrences", () => {
    const before = known();
    expect(withWritten(before, { calendarId: MINE, raw: raw("m", 15, { recurrence: ["RRULE:FREQ=DAILY"] }) })).toBe(before);
    expect(times(withWritten(before, { calendarId: MINE, raw: raw("m", 15, { recurrence: [] }) }))[MINE]).toContain("m 15-16");
  });

  it("a series that lost its rule is one event: its days go, in the other account but for the copy of the changed one", () => {
    const days = (calendarId: string) => [9, 12, 15].map((h) => event(calendarId, raw(`s_${h}`, h, { recurringEventId: "s", iCalUID: "s@g" })));
    const before = { [MINE]: [...days(MINE), event(MINE, raw("other", 9))], [WORK]: [...days(WORK), event(WORK, raw("x", 12))] };
    const written = { calendarId: MINE, raw: raw("s", 10, { iCalUID: "s@g" }) };
    expect(times(withWritten(before, written))).toEqual({ [MINE]: ["other 9-10", "s 10-11"], [WORK]: ["s_9 10-11", "x 12-13"] });
    expect(times(withWritten(withWritten(before, written), written))).toEqual({ [MINE]: ["other 9-10", "s 10-11"], [WORK]: ["s_9 10-11", "x 12-13"] });
    const noUid = { [MINE]: [event(MINE, raw("s_9", 9, { recurringEventId: "s", iCalUID: undefined }))], [WORK]: [event(WORK, raw("x", 12, { iCalUID: undefined }))] };
    expect(times(withWritten(noUid, written))[WORK]).toEqual(["x 12-13"]);
  });

  it("keeps the guests Google left out of the answer", () => {
    const guests = [{ email: "me@x", self: true, responseStatus: "needsAction" as const }, { email: "anna@x" }];
    const before = { [MINE]: [event(MINE, raw("m", 9, { attendees: guests }))] };
    const answered = { email: "me@x", self: true, responseStatus: "accepted" as const };
    const guestsAfter = (over: Partial<RawEvent>) => withWritten(before, { calendarId: MINE, raw: raw("m", 9, over) })[MINE][0].attendees;
    expect(guestsAfter({ attendeesOmitted: true, attendees: [answered] })).toEqual([answered, guests[1]]);
    expect(guestsAfter({ attendeesOmitted: true })).toEqual(guests);
    expect(guestsAfter({ attendees: [answered] })).toEqual([answered]);
    expect(withWritten(known(), { calendarId: MINE, raw: raw("m", 9, { attendeesOmitted: true }) })[MINE].map((e) => e.attendees)).toEqual([undefined, undefined]);
    expect(withWritten(before, { calendarId: MINE, raw: raw("m", 9, { attendeesOmitted: true, status: "cancelled" }) })[MINE]).toEqual([]);
    expect(withWritten({ [MINE]: [] }, { calendarId: MINE, raw: raw("m", 9, { attendeesOmitted: true }) })[MINE][0].attendees).toBeUndefined();
  });

  it("a time without a zone is read in the zone the event had", () => {
    const local = { start: { dateTime: "2026-11-10T15:00:00" }, end: { dateTime: "2026-11-10T16:00:00" } };
    const before = { [MINE]: [event(MINE, raw("m", 9, { start: { ...time(9), timeZone: "Asia/Tokyo" } }))] };
    expect(withWritten(before, { calendarId: MINE, raw: raw("m", 9, local) })[MINE][0].start.toISOString()).toBe("2026-11-10T06:00:00.000Z");
  });

  it("a change of every calendar knows which one it is", () => {
    expect(inEach({ a: [], b: [] }, (_, id) => [{ id } as CalendarEvent])).toEqual({ a: [{ id: "a" }], b: [{ id: "b" }] });
  });
});

describe("what is told about a write", () => {
  const draft = (over: Partial<EventDraft> = {}) => ({
    calendarId: MINE, title: "Call", startDate: "2026-11-10", startTime: "09:00", endDate: "2026-11-10", endTime: "10:00", allDay: false,
    location: "", description: "", timeZone: "UTC", recurrence: [], ...over,
  }) as EventDraft;
  const told = async (run: () => Promise<unknown>) => {
    const heard: WrittenEvent[] = [];
    const stop = onEventWritten((w) => heard.push(w));
    await run();
    stop();
    return heard;
  };

  it("the event as Google answered with it, for a new one, a move, a response and another calendar", async () => {
    googleRequest.mockResolvedValue(raw("m", 9));
    expect(await told(() => saveEvent(draft()))).toEqual([{ calendarId: MINE, raw: raw("m", 9) }]);
    expect(await told(() => moveEvent({ ...draft(), id: "m" }))).toEqual([{ calendarId: MINE, raw: raw("m", 9) }]);
    const invited = event(MINE, raw("m", 9, { attendees: [{ email: "me@x", self: true }] }));
    expect(await told(() => respondToEvent(invited, "accepted"))).toEqual([{ calendarId: MINE, raw: raw("m", 9) }]);
    const team = calendarRef("me@x", "team");
    expect((await told(() => saveEvent({ ...draft(), id: "m", calendarId: team, originalCalendarId: MINE })))[0]).toEqual({ calendarId: team, raw: raw("m", 9), from: MINE });
  });

  it("reaches the model", async () => {
    const heard = vi.fn();
    const stop = eventWritten.watch(heard);
    googleRequest.mockResolvedValue(raw("m", 9));
    await moveEvent({ ...draft(), id: "m" });
    stop();
    expect(heard.mock.calls).toEqual([[{ calendarId: MINE, raw: raw("m", 9) }]]);
  });

  it("nothing for a read, a refusal, an empty answer or once nobody listens", async () => {
    googleRequest.mockResolvedValue(null);
    expect(await told(() => moveEvent({ ...draft(), id: "m" }))).toEqual([]);
    googleRequest.mockRejectedValue({ kind: "google", status: 403, message: "" });
    expect(await told(() => expect(moveEvent({ ...draft(), id: "m" })).rejects.toMatchObject({ status: 403 }))).toEqual([]);
    googleRequest.mockResolvedValue(raw("m", 9));
    const heard = vi.fn();
    onEventWritten(heard)();
    await moveEvent({ ...draft(), id: "m" });
    expect(heard).not.toHaveBeenCalled();
    const { loadSeries } = await import("./calendar");
    expect(await told(() => loadSeries(MINE, "m"))).toEqual([]);
  });
});

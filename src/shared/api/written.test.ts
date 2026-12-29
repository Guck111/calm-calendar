import { beforeEach, describe, expect, it, vi } from "vitest";
import { calendarRef } from "./ref";
import { deleteOccurrence } from "./event-delete";
import { loadSeries } from "./series/read";
import { moveEvent, saveEvent } from "./event-save";
import { respondToEvent } from "./attendance";
import { forgetMovesOfOthers } from "./write-queue";
import { toCalendarEvent, type RawEvent } from "./google-events";
import type { TouchedCalendars, WrittenEvent } from "./event-requests";
import { eventsChanged } from "@/model/events";
import { onEventsChanged, type EventsChanged } from "./changes";
import type { CalendarEvent, EventDraft } from "./types";
import { mergeSharedMeetings } from "@/shared/lib/shared-meetings";
import { affectedBy, inEach, withWritten } from "./written";

const googleRequest = vi.hoisted(() => vi.fn());
vi.mock("./bridge", async (original) => ({ ...(await original<typeof import("./bridge")>()), googleRequest }));
beforeEach(() => {
  googleRequest.mockReset();
  forgetMovesOfOthers([]);
});

const MINE = calendarRef("me@x", "me@x");
const WORK = calendarRef("work@x", "work@x");
/** one Google calendar, which both accounts have in their lists */
const [FAMILY, FAMILY_AT_WORK] = ["me@x", "work@x"].map((account) => calendarRef(account, "family@group.calendar.google.com"));
const time = (h: number) => ({ dateTime: new Date(2026, 10, 10, h).toISOString() });
const raw = (id: string, h: number, over: Partial<RawEvent> = {}): RawEvent => ({ id, summary: id, iCalUID: `${id}@google`, start: time(h), end: time(h + 1), ...over });
const event = (calendarId: string, r: RawEvent) => toCalendarEvent(calendarId, r) as CalendarEvent;
const known = () => ({
  [MINE]: [event(MINE, raw("m", 9)), event(MINE, raw("other", 9))],
  [WORK]: [event(WORK, raw("m", 9)), event(WORK, raw("later", 9, { iCalUID: "m@google", start: time(12), end: time(13) }))],
});
const times = (events: Record<string, CalendarEvent[]>) =>
  Object.fromEntries(Object.entries(events).map(([id, list]) => [id, list.map((e) => `${e.id} ${e.start.getHours()}-${e.end.getHours()}`).sort()]));

describe("the calendars a change may have altered", () => {
  const TEAM = calendarRef("me@x", "Team@group.calendar.google.com");
  const HOME = calendarRef("me@x", "home");
  const calendars = [[MINE, true], [TEAM, false], [HOME, false], [WORK, true]].map(([id, primary]) => ({
    id: id as string, googleId: (id as string).split("\u0000")[1], primary: primary as boolean,
  }));
  const among = (change: TouchedCalendars | WrittenEvent, events: Record<string, CalendarEvent[]> = known()) => affectedBy(change, Object.values(events).flat(), calendars);
  const only = (...ids: string[]) => ({ now: ids, copies: [] });
  /** copies wait: the event Google answered with moves them on screen */
  const andLater = (now: string[], ...copies: string[]) => ({ now, copies });
  const guests = (...emails: string[]) => ({ attendees: emails.map((email) => ({ email })) });

  it("a new or changed event without guests or copies: only its own", () => {
    expect(among({ calendarId: HOME, raw: raw("new", 9) })).toEqual(only(HOME));
    expect(among({ calendarId: MINE, raw: raw("other", 9) })).toEqual(only(MINE));
    expect(among({ calendarId: HOME, raw: raw("new", 9, { iCalUID: undefined }) }, { [WORK]: [event(WORK, raw("x", 9, { iCalUID: undefined }))] })).toEqual(only(HOME));
    expect(among({ calendarId: "hidden", raw: raw("new", 9) })).toEqual(only());
  });

  it("a calendar that two accounts have: in both at once, also when the one it was made in is not known", () => {
    const shared = (...ids: string[]) => [...calendars, ...ids.map((id) => ({ id, googleId: id.split("\u0000")[1], primary: false }))];
    const at = (change: TouchedCalendars | WrittenEvent, ids = [FAMILY, FAMILY_AT_WORK], events: CalendarEvent[] = []) => affectedBy(change, events, shared(...ids));
    expect(at({ calendarId: FAMILY, raw: raw("new", 9) })).toEqual(only(FAMILY, FAMILY_AT_WORK));
    expect(at({ calendarId: FAMILY, raw: raw("new", 9) }, [FAMILY_AT_WORK])).toEqual(only(FAMILY_AT_WORK));
    expect(at({ calendarId: TEAM, from: FAMILY, raw: raw("a", 9) })).toEqual(only(TEAM, FAMILY, FAMILY_AT_WORK));
    expect(at({ calendarIds: [FAMILY], id: "a" }, undefined, [event(FAMILY_AT_WORK, raw("a", 9)), event(WORK, raw("copy", 9, { iCalUID: "a@google" }))])).toEqual(andLater([FAMILY, FAMILY_AT_WORK, WORK], WORK));
  });

  it("an event moved to another calendar: both", () => {
    expect(among({ calendarId: TEAM, from: MINE, raw: raw("other", 9) }, {})).toEqual(only(MINE, TEAM));
  });

  it("a meeting with a copy in another account: its calendar too, at once when the event is gone or the change failed", () => {
    expect(among({ calendarId: MINE, raw: raw("m", 12) })).toEqual(andLater([MINE], WORK));
    expect(among({ calendarIds: [MINE], id: "m" })).toEqual(andLater([MINE, WORK], WORK));
    expect(among({ calendarIds: [MINE], id: "other" })).toEqual(only(MINE));
    expect(among({ calendarIds: [HOME], id: "m" })).toEqual(only(HOME));
    expect(among({ calendarIds: [MINE] })).toEqual(only(MINE));
  });

  it("a whole series named by its own id: the calendars with copies of its occurrences", () => {
    const day = (calendarId: string) => event(calendarId, raw("s_1", 9, { recurringEventId: "s", iCalUID: "s@google" }));
    expect(among({ calendarIds: [MINE], id: "s" }, { [MINE]: [day(MINE)], [WORK]: [event(WORK, raw("x", 9)), day(WORK)] })).toEqual(andLater([MINE, WORK], WORK));
  });

  it("a changed series: its copies at once too, as nothing moves them on screen", () => {
    expect(among({ calendarId: MINE, raw: raw("m", 9, { recurrence: ["RRULE:FREQ=DAILY"] }) })).toEqual(andLater([MINE, WORK], WORK));
  });

  it("guests, now or before the change: the primary calendars and the ones invited by their address", () => {
    expect(among({ calendarId: HOME, raw: raw("new", 9, guests("anna@y")) })).toEqual(andLater([HOME], MINE, WORK));
    expect(among({ calendarId: HOME, raw: raw("new", 9, guests("team@group.calendar.google.com")) })).toEqual(andLater([HOME], MINE, TEAM, WORK));
    const invited = { [HOME]: [event(HOME, raw("old", 9, guests("team@group.calendar.google.com")))] };
    expect(among({ calendarId: HOME, raw: raw("old", 9) }, invited)).toEqual(andLater([HOME], MINE, TEAM, WORK));
    expect(among({ calendarIds: [HOME], guests: ["Team@group.calendar.google.com"] })).toEqual(andLater([HOME, MINE, TEAM, WORK], MINE, TEAM, WORK));
    expect(among({ calendarIds: [HOME], id: "old" }, invited)).toEqual(andLater([HOME, MINE, TEAM, WORK], MINE, TEAM, WORK));
  });
});

describe("a change Google took, put into the events read before it", () => {
  it("replaces the event and moves the copies of the same time along, and nothing else", () => {
    const after = withWritten(known(), { calendarId: MINE, raw: raw("m", 15, { summary: "New" }) });
    expect(times(after)).toEqual({ [MINE]: ["m 15-16", "other 9-10"], [WORK]: ["later 12-13", "m 15-16"] });
    expect(after[MINE].find((e) => e.id === "m")?.title).toBe("New");
    expect(after[WORK].find((e) => e.id === "m")).toMatchObject({ title: "m", allDay: false });
    expect(times(withWritten(known(), { calendarId: MINE, raw: raw("other", 15) }))).toEqual({ [MINE]: ["m 9-10", "other 15-16"], [WORK]: ["later 12-13", "m 9-10"] });
  });

  it("another day of the series at the same time stays there, with its copy", () => {
    const day = (calendarId: string, id: string, planned: number) => event(calendarId, raw(id, 9, { iCalUID: "s@google", recurringEventId: "s", originalStartTime: { dateTime: new Date(2026, 10, planned, 9).toISOString() } }));
    const both = (calendarId: string) => [day(calendarId, "s_9", 9), day(calendarId, "s_10", 10)];
    const moved = raw("s_9", 15, { iCalUID: "s@google", recurringEventId: "s", originalStartTime: { dateTime: new Date(2026, 10, 9, 9).toISOString() } });
    expect(times(withWritten({ [MINE]: both(MINE), [WORK]: both(WORK) }, { calendarId: MINE, raw: moved }))).toEqual({ [MINE]: ["s_10 9-10", "s_9 15-16"], [WORK]: ["s_10 9-10", "s_9 15-16"] });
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

  it("an answer read after the change, with what was changed elsewhere since, stays as it is, the copies too", () => {
    const at = (minutes: number) => ({ updated: new Date(2026, 10, 9, 8, minutes).toISOString() });
    const read = { [MINE]: [event(MINE, raw("m", 12, at(5)))], [WORK]: [event(WORK, raw("m", 12, at(5)))] };
    expect(withWritten(read, { calendarId: MINE, raw: raw("m", 15, at(1)) })).toBe(read);
    expect(times(withWritten(read, { calendarId: MINE, raw: raw("m", 15, at(6)) }))).toEqual({ [MINE]: ["m 15-16"], [WORK]: ["m 15-16"] });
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

  it("is in the same calendar of another account too, with what that account set for itself", () => {
    const reminders = { useDefault: false, overrides: [{ method: "popup", minutes: 5 }, { method: "email", minutes: 60 }] };
    const before = { [FAMILY]: [event(FAMILY, raw("a", 9))], [FAMILY_AT_WORK]: [event(FAMILY_AT_WORK, raw("a", 9, { reminders }))], [WORK]: [] };
    const change = (over: Partial<WrittenEvent>, known: Record<string, CalendarEvent[]> = before) => withWritten(known, { calendarId: FAMILY, raw: raw("a", 12, { summary: "New" }), ...over });
    const [there] = change({})[FAMILY_AT_WORK];
    expect(there).toMatchObject({ title: "New", start: new Date(2026, 10, 10, 12), calendarId: FAMILY_AT_WORK, account: "work@x", key: before[FAMILY_AT_WORK][0].key, reminders: [5], emailReminders: [60] });
    const own = { raw: raw("b", 12, { reminders }) };
    expect(change(own)[FAMILY].at(-1)).toMatchObject({ reminders: [5], emailReminders: [60] });
    expect(change(own)[FAMILY_AT_WORK].at(-1)).toMatchObject({ id: "b", reminders: "default", emailReminders: undefined });
    expect(times(change(own, { [FAMILY_AT_WORK]: [] }))).toEqual({ [FAMILY_AT_WORK]: ["b 12-13"] });
    expect(times(change({ calendarId: MINE, from: FAMILY }))).toEqual({ [FAMILY]: [], [FAMILY_AT_WORK]: [], [WORK]: [] });
    expect(times(change({ from: MINE, raw: raw("b", 12) }))[FAMILY_AT_WORK]).toEqual(["a 9-10", "b 12-13"]);
    expect(times(change({ raw: raw("a", 9, { status: "cancelled" }) }))).toEqual({ [FAMILY]: [], [FAMILY_AT_WORK]: [], [WORK]: [] });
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

  it.each([["lost its rule", "s"], ["a day of it was moved", "s_9"]])("a copy that goes along is still one meeting with it: %s", (_, id) => {
    const day = (calendarId: string) => event(calendarId, raw("s_9", 9, { recurringEventId: "s", iCalUID: "s@g", originalStartTime: time(9) }));
    const of = id === "s" ? {} : { recurringEventId: "s", originalStartTime: time(9) };
    const after = withWritten({ [MINE]: [day(MINE)], [WORK]: [day(WORK)] }, { calendarId: MINE, raw: raw(id, 10, { iCalUID: "s@g", ...of }) });
    expect(mergeSharedMeetings([...after[MINE], ...after[WORK]], new Set()).map((e) => [e.id, e.alsoIn?.length])).toEqual([[id, 1]]);
  });

  it("in an answer from the middle of the change another day of the series, at the new time already, keeps its day", () => {
    const day = (id: string, planned: number, h: number) => raw(id, h, { recurringEventId: "s", iCalUID: "s@g", originalStartTime: { dateTime: new Date(2026, 10, planned, 9).toISOString() } });
    const before = { [MINE]: [event(MINE, day("s_9", 9, 9))], [WORK]: [event(WORK, day("s_9", 9, 9)), event(WORK, day("s_10", 10, 15))] };
    const written = { calendarId: MINE, raw: day("s_9", 9, 15) };
    const after = withWritten(before, written, withWritten(before, written));
    expect(mergeSharedMeetings([...after[MINE], ...after[WORK]], new Set()).map((e) => [e.id, e.alsoIn?.map((c) => c.id)])).toEqual([["s_9", ["s_9"]], ["s_10", undefined]]);
  });

  it("the planned day without an offset goes along in the zone of the changed event", () => {
    const planned = (over: Partial<RawEvent>) => raw("s_9", 9, { recurringEventId: "s", iCalUID: "s@g", ...over });
    const inTokyo = { ...planned({ originalStartTime: { dateTime: "2026-11-10T17:45:00" } }), start: { ...time(9), timeZone: "Asia/Tokyo" } };
    const inUtc = { ...planned({ originalStartTime: { dateTime: "2026-11-10T08:45:00Z" } }), start: { ...time(9), timeZone: "UTC" } };
    const after = withWritten({ [MINE]: [event(MINE, inTokyo)], [WORK]: [event(WORK, inUtc)] }, { calendarId: MINE, raw: { ...inTokyo, start: { ...time(15), timeZone: "Asia/Tokyo" }, end: time(16) } });
    expect(mergeSharedMeetings([...after[MINE], ...after[WORK]], new Set())).toHaveLength(1);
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
    const stop = onEventsChanged(({ comes }) => heard.push(...comes.map(({ sent: _, began: __, at: ___, ...event }) => event)));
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
    expect((await told(() => saveEvent({ ...draft(), id: "m", calendarId: team, originalCalendarId: MINE })))[0]).toMatchObject({ calendarId: team, raw: raw("m", 9), from: MINE });
  });

  it("reaches the model", async () => {
    const heard = vi.fn();
    const stop = eventsChanged.watch(heard);
    googleRequest.mockResolvedValue(raw("m", 9));
    await moveEvent({ ...draft(), id: "m" });
    stop();
    expect(heard.mock.calls).toEqual([[{ goes: [], touched: [], comes: [expect.objectContaining({ calendarId: MINE, raw: raw("m", 9), sent: ["start", "end"] })] }]]);
  });

  it("nothing for a read, a refusal, an empty answer or once nobody listens", async () => {
    googleRequest.mockResolvedValue(null);
    expect(await told(() => moveEvent({ ...draft(), id: "m" }))).toEqual([]);
    googleRequest.mockRejectedValue({ kind: "google", status: 403, message: "" });
    expect(await told(() => expect(moveEvent({ ...draft(), id: "m" })).rejects.toMatchObject({ status: 403 }))).toEqual([]);
    googleRequest.mockResolvedValue(raw("m", 9));
    const heard = vi.fn();
    onEventsChanged(heard)();
    await moveEvent({ ...draft(), id: "m" });
    expect(heard).not.toHaveBeenCalled();
    expect(await told(() => loadSeries(MINE, "m"))).toEqual([]);
  });

  const touched = async (run: () => Promise<unknown>) => {
    const heard: TouchedCalendars[] = [];
    const stop = onEventsChanged(({ touched }) => heard.push(...touched));
    await run().catch(() => undefined);
    stop();
    return heard;
  };

  it("the calendars are named when no event comes back: a deletion, a failed change, a failed move to both", async () => {
    const team = calendarRef("me@x", "team");
    googleRequest.mockImplementation(async (_account: string, method: string) => (method === "GET" ? { id: "a/b" } : null));
    expect(await touched(() => deleteOccurrence({ ...draft(), id: "a/b" }, "this"))).toEqual([{ calendarIds: [MINE], id: "a/b" }]);
    expect(await touched(() => moveEvent({ ...draft(), id: "m" }))).toEqual([{ calendarIds: [MINE], id: "m" }]);
    googleRequest.mockRejectedValue({ kind: "google", status: 403, message: "" });
    expect(await touched(() => moveEvent({ ...draft(), id: "m" }))).toEqual([{ calendarIds: [MINE], id: "m" }]);
    expect(await touched(() => saveEvent(draft()))).toEqual([{ calendarIds: [MINE] }]);
    expect((await touched(() => saveEvent({ ...draft(), id: "m", calendarId: team, originalCalendarId: MINE })))[0]).toEqual({ calendarIds: [MINE, team], id: "m" });
  });

  it("a day deleted is gone by the id it had on screen too, when the series was moved and its days have new ones", async () => {
    const series = raw("s", 12, { recurrence: ["RRULE:FREQ=DAILY"] });
    googleRequest.mockImplementation(async (_account: string, method: string, path: string) =>
      (method === "DELETE" ? null : path.endsWith("/instances") ? { items: [raw("s_new", 12, { recurringEventId: "s", originalStartTime: time(12) })] } : series));
    const heard = vi.fn<(change: EventsChanged) => void>();
    const stop = onEventsChanged(heard);
    await deleteOccurrence({ ...draft(), id: "s_old", recurringEventId: "s", originalStart: time(9), answersBack: [] }, "this");
    stop();
    expect(heard.mock.calls[0][0].goes.map((gone) => "id" in gone && gone.id)).toEqual(["s_new", "s_old"]);
  });

  it("the guests are told too: they may be invited already, and no event on screen names them", async () => {
    const invited: EventDraft = { ...draft(), guests: [{ email: "Work@x" }] };
    googleRequest.mockRejectedValue({ kind: "network", message: "" });
    expect((await touched(() => saveEvent(invited)))[0]).toEqual({ calendarIds: [MINE], guests: ["Work@x"] });
    expect((await touched(() => saveEvent({ ...draft(), guests: [] })))[0]).toEqual({ calendarIds: [MINE] });
  });

  it("no calendar is named for a read or a change that brought the event, or once nobody listens", async () => {
    googleRequest.mockResolvedValue(raw("m", 9));
    expect(await touched(() => moveEvent({ ...draft(), id: "m" }))).toEqual([]);
    googleRequest.mockRejectedValue({ kind: "google", status: 403, message: "" });
    expect(await touched(() => loadSeries(MINE, "m"))).toEqual([]);
    const heard = vi.fn();
    onEventsChanged(heard)();
    await moveEvent({ ...draft(), id: "m" }).catch(() => undefined);
    expect(heard).not.toHaveBeenCalled();
  });

  it("the named calendars reach the model", async () => {
    const heard = vi.fn<(change: EventsChanged) => void>();
    const stop = eventsChanged.watch(heard);
    googleRequest.mockRejectedValue({ kind: "network", message: "" });
    await moveEvent({ ...draft(), id: "m" }).catch(() => undefined);
    stop();
    expect(heard.mock.calls).toEqual([[{ goes: [], comes: [], touched: [{ calendarIds: [MINE], id: "m" }] }]]);
  });
});

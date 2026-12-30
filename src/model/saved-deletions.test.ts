// The list of deletions earlier versions kept in the browser storage, as records of mine.db
import { beforeEach, describe, expect, it, vi } from "vitest";
import { isDeletion } from "./deletion";
import { deletionsBefore } from "./saved-deletions";

const logError = vi.hoisted(() => vi.fn());
vi.mock("@/shared/lib/log", async (original) => ({ ...(await original<typeof import("@/shared/lib/log")>()), logError }));

const [MINE, WORK] = ["me@x\u0000me@x", "work@x\u0000work@x"];
/** as 0.20.8 wrote it, with its dates as texts */
const draft = {
  id: "s_20261104T090000Z", originalCalendarId: MINE, calendarId: WORK, movingTo: WORK, title: "Yoga", allDay: false,
  startDate: "2026-11-04", startTime: "10:00", endDate: "2026-11-04", endTime: "11:00", timeZone: "Europe/Warsaw",
  originalTimes: { zone: "Europe/Warsaw", start: "2026-11-04T09:00:00.000Z", end: "2026-11-04T10:00:00.000Z" },
  location: "", description: "secret", recurrence: [], recurringEventId: "s", originalStart: { dateTime: "2026-11-04T09:00:00Z", timeZone: "UTC" },
  guests: [{ email: "ann@x" }], alsoIn: [{ calendarId: WORK, id: "w_4", recurringEventId: "w", own: true, notifiesGuests: false }, { calendarId: "work@x\u0000team", id: "t" }],
};

beforeEach(() => void logError.mockReset());

describe("the list of an earlier version", () => {
  it("becomes records: where the event was, the moment of its day, the copies deleted with it", async () => {
    const [record, ...others] = await deletionsBefore([{ draft, scope: "following" }]);
    const day = { from: { at: Date.UTC(2026, 10, 4, 9) }, zone: "Europe/Warsaw" };
    expect(others).toEqual([]);
    expect(isDeletion(JSON.parse(JSON.stringify(record)))).toBe(true);
    expect(record).toMatchObject({
      kind: "delete", scope: "following", before: { title: "Yoga", from: day.from, until: Date.UTC(2026, 10, 4, 10) },
      copies: [
        { calendarId: MINE, id: draft.id, day: { series: "s", ...day }, organizes: true, state: "waiting" },
        { calendarId: WORK, id: "w_4", day: { series: "w", ...day }, organizes: false, state: "waiting" },
      ],
    });
  });

  it("read twice gives the same records, as the app may close before the list is erased; each of its deletions has an id of its own", async () => {
    const list = [{ draft, scope: "following" }, { draft, scope: "this" }, { draft: { ...draft, id: "other" }, scope: "this" }, { draft: { ...draft, originalCalendarId: WORK }, scope: "this" }];
    const ids = async () => (await deletionsBefore(list)).map(({ id }) => id);
    expect(await ids()).toEqual(await ids());
    expect(new Set(await ids()).size).toBe(4);
    for (const id of await ids()) expect(id).toMatch(/^[0-9a-f]{64}$/);
  });

  it.each([undefined, null, 5])("keeps a deletion whose title is %s: the record is whole all the same", async (title) => {
    const [record] = await deletionsBefore([{ draft: { ...draft, title }, scope: "this" }]);
    expect(record.before.title).toBe("");
    expect(isDeletion(JSON.parse(JSON.stringify(record)))).toBe(true);
  });

  it("that is damaged gives the deletions that are whole", async () => {
    expect(await deletionsBefore([null, { draft: { ...draft, id: "" }, scope: "this" }, { draft, scope: "this" }])).toHaveLength(1);
    expect(logError).toHaveBeenCalledOnce();
    expect(await Promise.all([null, {}, "x"].map(deletionsBefore))).toEqual([[], [], []]);
  });

  const copy = { calendarId: "work@example.com\u0000primary", id: "w", own: true };
  it.each<[string, unknown]>([
    ["null", null],
    ["without an event", { scope: "this" }],
    ["without how much of the series goes", { draft }],
    ["with a damaged word for it", { draft, scope: null }],
    ["with an unknown word for it", { draft, scope: "all" }],
    ["of an event without an id", { draft: { ...draft, id: undefined }, scope: "this" }],
    ["of an event with an empty id", { draft: { ...draft, id: "" }, scope: "this" }],
    ["of an event without a calendar", { draft: { ...draft, calendarId: 5 }, scope: "this" }],
    ["of an event with an empty calendar", { draft: { ...draft, calendarId: "" }, scope: "this" }],
    ["with damaged guests", { draft: { ...draft, guests: null }, scope: "this" }],
    ["with a damaged guest", { draft: { ...draft, guests: [null] }, scope: "this" }],
    ["with damaged copies", { draft: { ...draft, alsoIn: {} }, scope: "this" }],
    ["with an empty copy", { draft: { ...draft, alsoIn: [null] }, scope: "this" }],
    ["with a copy that says in a text whether to write to the guests", { draft: { ...draft, alsoIn: [{ ...copy, notifiesGuests: "false" }] }, scope: "this" }],
    ["with a copy that says in a text whose calendar it is in", { draft: { ...draft, alsoIn: [{ ...copy, own: "false" }] }, scope: "this" }],
    ["with a copy that says in a text whether it can be changed", { draft: { ...draft, alsoIn: [{ ...copy, readOnly: "false" }] }, scope: "this" }],
    ["with a copy of a damaged series", { draft: { ...draft, alsoIn: [{ ...copy, recurringEventId: 5 }] }, scope: "this" }],
    ["of a damaged series", { draft: { ...draft, recurringEventId: 5 }, scope: "this" }],
    ["in a damaged calendar before", { draft: { ...draft, originalCalendarId: 5 }, scope: "this" }],
    ["moving to a damaged calendar", { draft: { ...draft, movingTo: 5 }, scope: "this" }],
    ["of a day with a number for its time", { draft: { ...draft, originalStart: { dateTime: 1, timeZone: "UTC" } }, scope: "following" }],
    ["of a day with a number for its date", { draft: { ...draft, originalStart: { date: 1 } }, scope: "following" }],
    ["of a day with a damaged zone", { draft: { ...draft, originalStart: { ...draft.originalStart, timeZone: 5 } }, scope: "following" }],
    ["of a day with a text that is no time, but is read as 2001", { draft: { ...draft, originalStart: { dateTime: "1", timeZone: "UTC" } }, scope: "following" }],
    ["of a day whose time stands after other text", { draft: { ...draft, originalStart: { dateTime: "x2026-11-04T09:00:00Z" } }, scope: "following" }],
    ["of a day with a date cut short", { draft: { ...draft, originalStart: { date: "2026" } }, scope: "following" }],
    ["of a day with a time in place of its date", { draft: { ...draft, originalStart: { date: "2026-11-04T09:00:00Z" } }, scope: "following" }],
    ["of a day with a damaged start of its date", { draft: { ...draft, originalStart: { date: "02026-11-04" } }, scope: "following" }],
    ["of a day with its date in a list", { draft: { ...draft, originalStart: { date: ["2026-11-04"] } }, scope: "following" }],
    ["with times that cannot be read at all", { draft: { ...draft, originalTimes: { zone: "UTC", start: { toString: null }, end: "2026-11-04T10:00:00.000Z" } }, scope: "following" }],
    ["with a damaged end", { draft: { ...draft, originalTimes: { zone: "UTC", start: "2026-11-04T09:00:00.000Z", end: { toString: null } } }, scope: "following" }],
    ["with a start that is read as 1970", { draft: { ...draft, originalTimes: { zone: "UTC", start: null, end: "2026-11-04T10:00:00.000Z" } }, scope: "following" }],
    ["with times in a damaged zone", { draft: { ...draft, originalTimes: { zone: 5, start: "2026-11-04T09:00:00.000Z", end: "2026-11-04T10:00:00.000Z" } }, scope: "following" }],
    ["of a day that is in no month", { draft: { ...draft, originalStart: { date: "2026-11-00" } }, scope: "following" }],
    ["of a day whose time is in no month", { draft: { ...draft, originalStart: { dateTime: "2026-11-00T09:00:00", timeZone: "UTC" } }, scope: "following" }],
    ["of a day that February does not have", { draft: { ...draft, originalStart: { dateTime: "2026-02-30T09:00:00Z" } }, scope: "following" }],
    ["of a day at an hour no clock shows", { draft: { ...draft, originalStart: { dateTime: "2026-11-04T25:00:00Z" } }, scope: "following" }],
    ["of a day with a time cut to its date", { draft: { ...draft, originalStart: { dateTime: "2026-11-04", timeZone: "UTC" } }, scope: "following" }],
    ["with a number for the repeats of its series", { draft: { ...draft, originalRecurrence: 5 }, scope: "following" }],
    ["with a damaged line of its repeats", { draft: { ...draft, originalRecurrence: [5] }, scope: "following" }],
    ["with a number for its zone", { draft: { ...draft, timeZone: 5 }, scope: "following" }],
    ["of a whole day without its end", { draft: { ...draft, allDay: true, endDate: undefined }, scope: "this" }],
    ["of a whole day with nothing for its end", { draft: { ...draft, allDay: true, endDate: null }, scope: "this" }],
    ["of a whole day with a number for its end", { draft: { ...draft, allDay: true, endDate: 5 }, scope: "this" }],
    ["without its first day in the form", { draft: { ...draft, startDate: undefined }, scope: "following" }],
    ["with a number for its hour in the form", { draft: { ...draft, startTime: 9 }, scope: "following" }],
    ["with an empty answer to give back", { draft: { ...draft, answersBack: [{}] }, scope: "following" }],
    ["with an answer to give back without its series", { draft: { ...draft, answersBack: [{ id: "d", guests: [] }] }, scope: "following" }],
    ["with an answer to give back without its guests", { draft: { ...draft, answersBack: [{ id: "d", series: [] }] }, scope: "following" }],
    ["with an answer to give back without its day", { draft: { ...draft, answersBack: [{ guests: [], series: [] }] }, scope: "following" }],
    ["of a day that is no time", { draft: { ...draft, originalStart: "2026-11-04" }, scope: "following" }],
    ["with damaged answers to give back", { draft: { ...draft, answersBack: "false" }, scope: "following" }],
    ["with a damaged answer to give back", { draft: { ...draft, answersBack: [null] }, scope: "following" }],
    ["with a copy that says nothing of it", { draft: { ...draft, alsoIn: [copy, { ...copy, notifiesGuests: null }] }, scope: "this" }],
  ])("loses only an entry that is no deletion: %s", async (_, damaged) => {
    expect(await deletionsBefore([damaged, { draft, scope: "following" }])).toEqual(await deletionsBefore([{ draft, scope: "following" }]));
    expect(logError.mock.calls).toEqual([["a waiting deletion is damaged and is not sent"]]);
  });
});

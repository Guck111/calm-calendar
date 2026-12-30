// The list of deletions earlier versions kept in the browser storage, as records of mine.db
import { describe, expect, it, vi } from "vitest";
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

describe("the list of an earlier version", () => {
  it("becomes records: where the event was, the moment of its day, the copies deleted with it", () => {
    const [record, ...others] = deletionsBefore([{ draft, scope: "following" }]);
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

  it("read twice gives the same records, as the app may close before the list is erased; each of its deletions has an id of its own", () => {
    const list = [{ draft, scope: "following" }, { draft, scope: "this" }, { draft: { ...draft, id: "other" }, scope: "this" }, { draft: { ...draft, originalCalendarId: WORK }, scope: "this" }];
    const ids = () => deletionsBefore(list).map(({ id }) => id);
    expect(ids()).toEqual(ids());
    expect(new Set(ids()).size).toBe(4);
  });

  it("that is damaged gives the deletions that are whole", () => {
    expect(deletionsBefore([null, { draft: { ...draft, id: "" }, scope: "this" }, { draft, scope: "this" }])).toHaveLength(1);
    expect(logError).toHaveBeenCalledOnce();
    expect([null, {}, "x"].map(deletionsBefore)).toEqual([[], [], []]);
  });
});

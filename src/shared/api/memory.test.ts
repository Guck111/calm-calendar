import { describe, expect, it } from "vitest";
import { flatten, memoryEvents, memoryTasks, openTask } from "./memory";

type Json = Record<string, unknown>;
const NOT_FOUND = { kind: "google", message: "404: Not Found" };

const thrown = (run: () => unknown) => {
  try {
    run();
  } catch (e) {
    return e;
  }
  throw new Error("nothing was thrown");
};

describe("tasks in memory", () => {
  const LISTS = "/tasks/v1/users/@me/lists";
  const TASKS = "/tasks/v1/lists/my%20list/tasks";
  const store = (list?: Json[]) => {
    const tasks: Record<string, Json[]> = list ? { "my list": list } : {};
    let seq = 0;
    const lists = { me: [{ id: "my list" }] };
    const ask = (method: string, path: string, q: Record<string, string> = {}, body?: Json, account = "me") =>
      memoryTasks(tasks, lists, () => ++seq, account, method, path, q, body);
    const ids = (q: Record<string, string> = {}) => (ask("GET", TASKS, q) as { items: Json[] }).items.map((t) => t.id);
    return { ask, ids };
  };
  const done = (id: string, completed: string, more: Json = {}) => ({ ...openTask(id, id, 1), status: "completed", completed, ...more });

  it("orders tasks by a position of a fixed length", () => {
    expect(openTask("a", "A", 12).position).toBe("00000000000000000012");
  });

  it("gives an account only its own lists", () => {
    const { ask } = store();
    expect(ask("GET", LISTS)).toEqual({ items: [{ id: "my list" }] });
    expect(ask("GET", LISTS, {}, undefined, "other")).toEqual({ items: [] });
  });

  it("answers 404 for another list, another account, a wrong path and a missing task", () => {
    const { ask } = store([openTask("a", "A", 1)]);
    for (const path of ["/tasks/v1/lists/none/tasks", `${TASKS}/a/move/more`, `/x${TASKS}`, `${TASKS}/none`]) {
      expect(thrown(() => ask("GET", path))).toEqual(NOT_FOUND);
    }
    expect(thrown(() => ask("GET", TASKS, {}, undefined, "other"))).toEqual(NOT_FOUND);
    expect(thrown(() => ask("PATCH", TASKS, {}, { title: "No task named" }))).toEqual(NOT_FOUND);
  });

  it("reads a list with no tasks as empty", () => {
    expect(store().ids()).toEqual([]);
  });

  it("shows completed and hidden tasks only as asked, from the given time on", () => {
    const { ids } = store([
      openTask("open", "Open", 1),
      done("early", "2027-01-01T10:00:00Z"),
      done("exact", "2027-01-02T10:00:00Z"),
      done("hidden", "2027-01-03T10:00:00Z", { hidden: true }),
    ]);
    expect(ids()).toEqual(["open", "early", "exact"]);
    expect(ids({ showHidden: "true" })).toEqual(["open", "early", "exact", "hidden"]);
    expect(ids({ showCompleted: "false", showHidden: "true" })).toEqual(["open"]);
    expect(ids({ completedMin: "2027-01-02T10:00:00Z", showHidden: "true" })).toEqual(["open", "exact", "hidden"]);
  });

  it("puts a new task first, above the one added before it, and keeps its parent", () => {
    const { ask, ids } = store([openTask("a", "A", 1)]);
    const first = ask("POST", TASKS, {}, { title: "First" }) as Json;
    const second = ask("POST", TASKS, { parent: "a" }) as Json;
    expect(first).toEqual({ id: "t1", title: "First", status: "needsAction", position: expect.any(String) });
    expect(second).toEqual({ id: "t2", title: "", status: "needsAction", parent: "a", position: expect.any(String) });
    expect(ids()).toEqual(["t2", "t1", "a"]);
    const positions = [second.position, first.position, openTask("a", "A", 1).position] as string[];
    expect([...positions].sort()).toEqual(positions);
  });

  it("changes a task: null takes a field off, completing stamps the time once", () => {
    const { ask } = store([openTask("a", "A", 1, { notes: "Text", due: "2027-01-01T00:00:00.000Z" })]);
    const before = Date.now();
    const completed = ask("PATCH", `${TASKS}/a`, {}, { notes: null, status: "completed" }) as Json;
    expect(completed).toEqual({ ...openTask("a", "A", 1), due: "2027-01-01T00:00:00.000Z", status: "completed", completed: expect.any(String) });
    expect(new Date(completed.completed as string).getTime()).toBeGreaterThanOrEqual(before);
    const stamped = ask("PATCH", `${TASKS}/a`, {}, { completed: "2027-01-02T00:00:00.000Z" }) as Json;
    expect(stamped.completed).toBe("2027-01-02T00:00:00.000Z");
    expect(ask("PATCH", `${TASKS}/a`, {}, { title: "B" })).toEqual({ ...stamped, title: "B" });
    expect(ask("PATCH", `${TASKS}/a`, {}, { status: "needsAction", completed: null })).not.toHaveProperty("completed");
  });

  it("deletes a task with its subtasks and nothing else", () => {
    const { ask, ids } = store([
      openTask("a", "A", 1), openTask("b", "B", 1, { parent: "a" }), openTask("c", "C", 2), openTask("d", "D", 1, { parent: "c" }),
    ]);
    expect(ask("DELETE", `${TASKS}/a`)).toBeNull();
    expect(ids()).toEqual(["c", "d"]);
  });

  it("refuses what Google has no such request for", () => {
    const { ask, ids } = store([openTask("a", "A", 1)]);
    expect(thrown(() => ask("PUT", `${TASKS}/a`))).toEqual({ kind: "other", message: "mock: PUT" });
    expect(thrown(() => ask("POST", `${TASKS}/a`))).toEqual({ kind: "other", message: "mock: POST" });
    expect(thrown(() => ask("GET", `${TASKS}/a/move`))).toEqual({ kind: "other", message: "mock: GET" });
    expect(ids()).toEqual(["a"]);
  });
});

const starts = (events: Json[]) =>
  events.map((e) => {
    const start = e.start as { date?: string; dateTime?: string };
    return start.date ?? start.dateTime;
  });

describe("series in memory", () => {
  const days = (rule: string, date: string, next: string): Json => ({ id: "a", recurrence: [rule], start: { date }, end: { date: next } });
  const zoned = (timeZone: string, start: string, end: string, rule: string, more: Json = {}): Json =>
    ({ id: "z", recurrence: [rule], start: { dateTime: start, timeZone }, end: { dateTime: end, ...more } });

  it("leaves an event with an empty rule as it is", () => {
    const event = { id: "a", recurrence: [], start: { date: "2027-01-01" }, end: { date: "2027-01-02" } };
    expect(flatten([event])).toEqual([event]);
  });

  it("shows the dates added to a series in their order, one on a day of the rule once, in the zone of the series", () => {
    const series = { id: "z", recurrence: ["RRULE:FREQ=DAILY;COUNT=2", "RDATE:20270101T200000,20270102T090000", "EXDATE:20270101T200000"], start: { dateTime: "2027-01-01T03:30:00.000Z", timeZone: "Asia/Kolkata" }, end: { dateTime: "2027-01-01T04:30:00.000Z" } };
    expect(starts(flatten([series]))).toEqual(["2027-01-01T03:30:00.000Z", "2027-01-02T03:30:00.000Z"]);
    expect(starts(flatten([{ ...series, recurrence: series.recurrence.slice(0, 2) }]))).toEqual(["2027-01-01T03:30:00.000Z", "2027-01-01T14:30:00.000Z", "2027-01-02T03:30:00.000Z"]);
  });

  it.each([["Pacific/Auckland", "2026-12-31T11:15:00.000Z"], ["America/Los_Angeles", "2027-01-01T08:15:00.000Z"], ["America/Los_Angeles", "2027-01-02T07:15:00.000Z"]])("shows the first day of a series in %s from %s, with a rule it cannot lay out, at its own moment", (zone, start) => {
    expect(starts(flatten([zoned(zone, start, start, "RRULE:FREQ=WEEKLY;BYDAY=MO,TU;BYSETPOS=1")]))).toEqual([start]);
  });

  it("shows the first day of a series with dates and no rule, and the dates", () => {
    expect(starts(flatten([days("RDATE;VALUE=DATE:20270105", "2027-01-01", "2027-01-02")]))).toEqual(["2027-01-01", "2027-01-05"]);
  });

  it("has no day the rule leaves out", () => {
    const { recurrence, ...rest } = days("RRULE:FREQ=DAILY;COUNT=4", "2027-01-01", "2027-01-02");
    expect(starts(flatten([{ ...rest, recurrence: [...(recurrence as string[]), "EXDATE;VALUE=DATE:20270102,20270104"] }]))).toEqual(["2027-01-01", "2027-01-03"]);
  });

  it("without a limit gives every day, the changed one in its place", () => {
    const changed = { id: "a_20270102", recurringEventId: "a", originalStartTime: { date: "2027-01-02" }, start: { date: "2027-02-01" }, end: { date: "2027-02-02" } };
    expect(starts(flatten([days("RRULE:FREQ=DAILY;COUNT=3", "2027-01-01", "2027-01-02"), changed]))).toEqual(["2027-01-01", "2027-02-01", "2027-01-03"]);
  });

  it("finds a day moved to long before its own date and hides the days after the limit", () => {
    const moved = { id: "a_20270305", recurringEventId: "a", originalStartTime: { date: "2027-03-05" }, start: { date: "2027-01-05" }, end: { date: "2027-01-06" } };
    expect(flatten([days("RRULE:FREQ=DAILY;COUNT=5", "2027-03-01", "2027-03-02"), moved], new Date(2027, 1, 1))).toEqual([moved]);
  });

  // the day of the zone's clock is ahead of this computer's
  const KIRITIMATI = ["Pacific/Kiritimati", "2026-12-31T11:00:00.000Z", "2026-12-31T12:00:00.000Z"] as const;

  it("gives the occurrences before the limit and not the one at it, in a zone far ahead", () => {
    const list = [zoned(...KIRITIMATI, "RRULE:FREQ=DAILY")];
    expect(starts(flatten(list, new Date("2027-01-01T12:00:00Z")))).toEqual(["2026-12-31T11:00:00.000Z", "2027-01-01T11:00:00.000Z"]);
    expect(starts(flatten(list, new Date("2027-01-01T11:00:00Z")))).toEqual(["2026-12-31T11:00:00.000Z"]);
  });

  it.each(["FREQ=DAILY;UNTIL=20270102T110000Z", "UNTIL=20270102T110000Z;FREQ=DAILY"])("ends with the occurrence at the end time itself: %s", (rule) => {
    expect(starts(flatten([zoned(...KIRITIMATI, `RRULE:${rule}`)]))).toEqual([
      "2026-12-31T11:00:00.000Z", "2027-01-01T11:00:00.000Z", "2027-01-02T11:00:00.000Z",
    ]);
  });

  it("starts in the second of the two repeated hours when the series does", () => {
    const list = [zoned("America/New_York", "2026-11-01T06:30:00.000Z", "2026-11-01T07:30:00.000Z", "RRULE:FREQ=DAILY;COUNT=2")];
    expect(starts(flatten(list))).toEqual(["2026-11-01T06:30:00.000Z", "2026-11-02T06:30:00.000Z"]);
  });

  it("keeps the own zone of the end", () => {
    const [flight] = flatten([
      zoned("America/New_York", "2027-01-01T15:00:00.000Z", "2027-01-01T22:00:00.000Z", "RRULE:FREQ=DAILY;COUNT=1", { timeZone: "Europe/London" }),
    ]);
    expect(flight.end).toEqual({ dateTime: "2027-01-01T22:00:00.000Z", timeZone: "Europe/London" });
  });
});

describe("events in memory", () => {
  const day = (id: string, n: number, more: Json = {}): Json =>
    ({ id, iCalUID: id, start: { date: `2027-01-0${n}` }, end: { date: `2027-01-0${n + 1}` }, ...more });
  const series = (id: string, count: number) => day(id, 1, { recurrence: [`RRULE:FREQ=DAILY;COUNT=${count}`] });
  const store = (list?: Json[]) => {
    const events: Record<string, Json[]> = list ? { cal: list } : {};
    let seq = 0;
    const ask = (method: string, path = "", q: Record<string, string> = {}, body?: Json) =>
      memoryEvents(events, "cal", `cal/events${path}`.match(/^(cal)\/events(?:\/([^/]+))?(\/move|\/instances)?$/)!, () => `n${++seq}`, method, q, body);
    const ids = (path: string, q: Record<string, string> = {}) => (ask("GET", path, q) as { items: Json[] }).items.map((e) => e.id);
    return { ask, ids, events };
  };
  const WEEK = { timeMin: new Date(2027, 0, 1).toISOString(), timeMax: new Date(2027, 0, 8).toISOString() };

  it("finds copies of a meeting by its shared id, deleted ones only when asked", () => {
    const { ids } = store([day("a", 1, { iCalUID: "m" }), day("b", 2, { iCalUID: "m", status: "cancelled" }), day("c", 3), day("d", 4, { status: "cancelled" })]);
    expect(ids("", { iCalUID: "m" })).toEqual(["a"]);
    expect(ids("", { iCalUID: "m", showDeleted: "true" })).toEqual(["a", "b"]);
  });

  it("lists the range without an event that starts at its end", () => {
    const { ids } = store([day("before", 1), day("inside", 3), day("at the end", 5), day("after", 7)]);
    expect(ids("", { timeMin: new Date(2027, 0, 2).toISOString(), timeMax: new Date(2027, 0, 5).toISOString() })).toEqual(["inside"]);
  });

  it("searches inside one field at a time", () => {
    const { ids } = store([day("a", 1, { summary: "Tea", location: "Room" }), day("b", 2, { description: "With tea" })]);
    expect(ids("", { ...WEEK, q: "TEA" })).toEqual(["a", "b"]);
    for (const q of ["aro", "stryker", "undefined"]) expect(ids("", { ...WEEK, q })).toEqual([]);
  });

  it("reads a calendar with no events as empty", () => {
    expect(store().events.cal).toBeUndefined();
    expect(store().ids("", WEEK)).toEqual([]);
  });

  it("names an event saved without an id, even an empty one", () => {
    const { ask } = store([]);
    expect(ask("POST")).toEqual({ id: "n1", iCalUID: "n1" });
  });

  it("gives the days of one series, the deleted ones only when asked", () => {
    const { ask, ids } = store([series("s", 3), series("other", 2), day("single", 5)]);
    ask("DELETE", "/s_20270102");
    ask("PATCH", "/s_20270103", {}, { start: { date: "2027-01-05" }, end: { date: "2027-01-06" } });
    ask("PATCH", "/other_20270101", {}, { summary: "Changed" });
    expect(ids("/s/instances")).toEqual(["s_20270101", "s_20270103"]);
    expect(ids("/s/instances", { timeMax: new Date(2027, 0, 2).toISOString() })).toEqual(["s_20270101"]);
    const { items } = ask("GET", "/s/instances", { showDeleted: "true" }) as { items: Json[] };
    expect(items.map((e) => [e.id, e.status])).toEqual([["s_20270101", undefined], ["s_20270102", "cancelled"], ["s_20270103", undefined]]);
    expect(starts(items)[2]).toBe("2027-01-05");
    expect(thrown(() => ask("GET", "/none/instances"))).toEqual({ kind: "google", message: "404: Not Found" });
  });

  it("answers as Google about an event that is not there", () => {
    const { ask } = store([day("single", 1), series("s", 2)]);
    expect(thrown(() => ask("PATCH", "", {}, { summary: "No event named" }))).toEqual(NOT_FOUND);
    for (const id of ["none", "none_20270101", "single_20270101", "s_20270109"]) {
      expect(thrown(() => ask("PATCH", `/${id}`, {}, { summary: "Lost" }))).toEqual(NOT_FOUND);
      expect(thrown(() => ask("DELETE", `/${id}`))).toEqual({ kind: "google", message: "410: Gone" });
    }
  });

  it("finds an occurrence by the time in its id", () => {
    const { ask } = store([
      { id: "s", recurrence: ["RRULE:FREQ=DAILY;COUNT=3"], start: { dateTime: "2027-12-30T10:45:00.000Z" }, end: { dateTime: "2027-12-30T11:00:00.000Z" } },
    ]);
    expect(ask("GET", "/s_20271231T104500Z")).toMatchObject({ start: { dateTime: "2027-12-31T10:45:00.000Z" } });
  });

  it("moves an event to another calendar", () => {
    const moved = day("a", 1);
    const reminders = { useDefault: false, overrides: [{ method: "popup", minutes: 5 }] };
    const { ask, events } = store([{ ...moved, reminders }, day("b", 2)]);
    expect(ask("POST", "/a/move", { destination: "new" })).toEqual({ ...moved, reminders, status: "cancelled" });
    expect(events).toEqual({ cal: [day("b", 2)], new: [moved] });
    ask("POST", "/b/move", { destination: "new" });
    expect(events.new).toEqual([moved, day("b", 2)]);
  });

  it("changes only the answers of the guests named in an answer to an invitation", () => {
    const guests = [{ email: "me@example.com", comment: "Late" }, { email: "ann@example.com", responseStatus: "accepted" }];
    const { ask } = store([day("a", 1, { attendees: guests }), day("alone", 2), { ...series("s", 2), attendees: guests }]);
    const answer = { attendeesOmitted: true, attendees: [{ email: "me@example.com", responseStatus: "declined" }] };
    const answered = [{ ...guests[0], responseStatus: "declined" }, guests[1]];
    expect(ask("PATCH", "/a", {}, { ...answer, summary: "Tea" })).toEqual(day("a", 1, { attendees: answered, summary: "Tea" }));
    expect(ask("PATCH", "/alone", {}, answer)).toEqual(day("alone", 2, { attendees: [] }));
    expect(ask("PATCH", "/s_20270102", {}, answer)).toMatchObject({ id: "s_20270102", attendees: answered });
    expect(ask("GET", "/s_20270101")).toMatchObject({ attendees: guests });
  });

  it("replaces the guests when the whole list is sent", () => {
    const { ask } = store([day("a", 1, { attendees: [{ email: "me@example.com" }] })]);
    expect(ask("PATCH", "/a", {}, { attendees: [{ email: "ann@example.com" }] })).toEqual(day("a", 1, { attendees: [{ email: "ann@example.com" }] }));
  });

  it("makes a series longer without its changed days", () => {
    const { ask } = store([series("s", 3)]);
    ask("PATCH", "/s_20270101", {}, { summary: "Own" });
    ask("PATCH", "/s", {}, { summary: "All", location: "Office", end: { date: "2027-01-03" } });
    expect(ask("GET", "/s_20270101")).toMatchObject({ summary: "Own", location: "Office", end: { date: "2027-01-02" } });
    expect(ask("GET", "/s_20270102")).toMatchObject({ summary: "All", location: "Office", end: { date: "2027-01-04" } });
  });

  it("gives a series moved to another time new days without the changes of single ones, as Google does", () => {
    const { ask, events } = store([day("s", 2, { recurrence: ["RRULE:FREQ=DAILY;COUNT=3"] }), series("other", 2)]);
    ask("PATCH", "/s_20270103", {}, { summary: "Own" });
    ask("DELETE", "/s_20270104");
    ask("PATCH", "/other_20270102", {}, { summary: "Own" });
    ask("PATCH", "/s", {}, { start: { date: "2027-01-01" }, end: { date: "2027-01-02" } });
    expect((ask("GET", "/s/instances", {}) as { items: Json[] }).items.map((e) => [(e.start as Json).date, e.summary])).toEqual([
      ["2027-01-01", undefined], ["2027-01-02", undefined], ["2027-01-03", undefined],
    ]);
    expect(events.cal.map((e) => e.id)).toEqual(["s", "other", "other_20270102"]);
  });

  it.each([["title", { summary: "All" }], ["length", { end: { date: "2027-01-03" } }]])("keeps a day deleted when the series gets another %s, as Google does", (_, change) => {
    const { ask } = store([series("s", 3)]);
    ask("DELETE", "/s_20270102");
    ask("PATCH", "/s", {}, change);
    expect(starts((ask("GET", "/s/instances", {}) as { items: Json[] }).items)).toEqual(["2027-01-01", "2027-01-03"]);
  });

  it("gives an event that became all-day, at the same midnight, new days too", () => {
    const at = (date: Date) => ({ dateTime: date.toISOString() });
    const { ask, events } = store([{ ...series("s", 2), start: at(new Date(2027, 0, 1)), end: at(new Date(2027, 0, 2)) }]);
    const [, second] = (ask("GET", "/s/instances", {}) as { items: Json[] }).items;
    ask("PATCH", `/${second.id}`, {}, { summary: "Own" });
    ask("PATCH", "/s", {}, { start: at(new Date(2027, 0, 1)), summary: "Same time" });
    expect(events.cal).toHaveLength(2);
    ask("PATCH", "/s", {}, { start: { date: "2027-01-01" }, end: { date: "2027-01-02" } });
    expect(events.cal).toHaveLength(1);
  });

  it("forgets the changed days a shorter series no longer has: they do not come back with a longer one", () => {
    const { ask } = store([series("s", 4)]);
    const days = () => (ask("GET", "/s/instances", {}) as { items: Json[] }).items.map((e) => [(e.start as Json).date, e.summary]);
    ask("PATCH", "/s_20270102", {}, { summary: "Kept" });
    ask("PATCH", "/s_20270104", {}, { summary: "Gone" });
    ask("PATCH", "/s", {}, { recurrence: ["RRULE:FREQ=DAILY;COUNT=2"] });
    ask("PATCH", "/s", {}, { recurrence: ["RRULE:FREQ=DAILY;COUNT=4"] });
    expect(days()).toEqual([["2027-01-01", undefined], ["2027-01-02", "Kept"], ["2027-01-03", undefined], ["2027-01-04", undefined]]);
  });

  it("deletes a changed day, and a series with its own changed days only", () => {
    const { ask, ids, events } = store([series("s", 2), series("other", 2)]);
    ask("PATCH", "/s_20270101", {}, { summary: "Changed" });
    ask("PATCH", "/other_20270101", {}, { summary: "Changed" });
    expect(ask("DELETE", "/s_20270101")).toBeNull();
    expect(ids("", WEEK)).toEqual(["other_20270101", "s_20270102", "other_20270102"]);
    expect(ask("DELETE", "/s")).toBeNull();
    expect(events.cal.map((e) => e.id)).toEqual(["other", "other_20270101"]);
  });

  it("refuses what Google has no such request for", () => {
    const { ask, events } = store([day("a", 1)]);
    for (const method of ["PUT", "POST"]) expect(thrown(() => ask(method, "/a"))).toEqual({ kind: "other", message: `mock: ${method}` });
    expect(events.cal).toHaveLength(1);
  });
});

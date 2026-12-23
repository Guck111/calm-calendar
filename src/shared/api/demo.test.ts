import { afterEach, describe, expect, it, vi } from "vitest";
import { googleRequest } from "./bridge";
import { calendarRef } from "./ref";
import { deleteOccurrence } from "./event-delete";
import { listEvents } from "./calendar";
import { loadSeries } from "./series/read";
import { readWithCache } from "./pages";
import { saveEvent } from "./event-save";
import { clearCompleted, createTask, listTaskLists, listTasks, moveTask, patchTask } from "./tasks";
import { orderTasks } from "@/shared/lib/tasks";
import { addDays, fromDateKey } from "@/shared/lib/date";
import { fromEvent } from "@/model/event-draft";
import { DEMO, demoStatus, clearDemo } from "./demo";
import { LANGS, dictOf, lang, setLang } from "@/shared/i18n";

describe("editing examples across reads", () => {
  afterEach(clearDemo);
  const calendarId = calendarRef(DEMO, "sample");
  const daily = (day: string, count: number) => ({
    calendarId, title: "Series", allDay: true, startDate: day, endDate: day, startTime: "09:00", endTime: "10:00",
    location: "", description: "", recurrence: ["RRULE:FREQ=DAILY;COUNT=" + count],
  });
  const read = async (start: string, end: string) =>
    (await listEvents(calendarId, { start: fromDateKey(start), end: fromDateKey(end) })).filter((e) => e.recurring);

  it.each(["new", "sample"])("keeps deleted and moved days when splitting a %s series", async (source) => {
    const draft = daily("2027-01-01", 5);
    const days = async () => (await read("2027-01-01", "2027-01-08")).map((e) => fromEvent(e, draft.recurrence));
    if (source === "sample") {
      const now = new Date();
      const examples = await listEvents(calendarId, { start: addDays(now, -1), end: addDays(now, 1) });
      const sample = examples.find((e) => e.id === "day0")!;
      await saveEvent({ ...fromEvent(sample), ...draft });
    } else await saveEvent(draft);
    const initial = await days();
    await deleteOccurrence(initial[3], "this");
    await saveEvent({ ...initial[4], startDate: "2027-01-06", endDate: "2027-01-06" });
    await saveEvent({ ...initial[1], title: "Changed" }, "following");
    expect((await days()).map((e) => [e.startDate, e.title])).toEqual([
      ["2027-01-01", "Series"], ["2027-01-02", "Changed"], ["2027-01-03", "Changed"], ["2027-01-06", "Changed"],
    ]);
  });

  it("keeps an explicit change of time when splitting in the gap", async () => {
    const draft = { ...daily("2027-03-13", 4), allDay: false, timeZone: "America/New_York", startTime: "02:30", endTime: "03:30" };
    await saveEvent(draft);
    const days = async () => (await read("2027-03-12", "2027-03-19")).map((e) => fromEvent(e, draft.recurrence));
    await saveEvent({ ...(await days())[1], startTime: "05:30", endTime: "06:30" }, "following");
    expect((await days()).map((e) => e.startTime)).toEqual(["02:30", "05:30", "05:30", "05:30"]);
  });

  it("splits a sparse series without scanning thousands of future years", async () => {
    const recurrence = ["RRULE:FREQ=YEARLY;INTERVAL=99;COUNT=999"];
    await saveEvent({ ...daily("1927-01-01", 999), recurrence });
    const [second] = await read("2026-01-01", "2026-01-02");
    const before = performance.now();
    await saveEvent({ ...fromEvent(second, recurrence), title: "Changed" }, "following");
    expect(performance.now() - before).toBeLessThan(2000);
    const [changed] = await read("2026-01-01", "2026-01-02");
    expect((await loadSeries(calendarId, changed.recurringEventId!)).recurrence).toEqual(["RRULE:FREQ=YEARLY;INTERVAL=99;COUNT=998"]);
  });

  it("counts cancelled days and days moved past the split by their original dates", async () => {
    const draft = daily("2027-01-01", 4);
    await saveEvent(draft);
    const [first, second, third] = (await read("2027-01-01", "2027-01-06")).map((e) => fromEvent(e, draft.recurrence));
    await deleteOccurrence(first, "this");
    await saveEvent({ ...second, startDate: "2027-01-06", endDate: "2027-01-06" });
    await saveEvent({ ...third, title: "Changed" }, "following");
    const events = await read("2027-01-01", "2027-01-08");
    expect(events.map((e) => [fromEvent(e).startDate, e.title])).toEqual([
      ["2027-01-03", "Changed"], ["2027-01-04", "Changed"], ["2027-01-06", "Series"],
    ]);
  });

  it("renames a moved day with its series and leaves the days with their own names", async () => {
    const draft = { ...daily("2027-01-01", 5), location: "Office" };
    await saveEvent(draft);
    const days = async () => (await read("2027-01-01", "2027-01-12")).map((e) => fromEvent(e, draft.recurrence));
    const initial = await days();
    await saveEvent({ ...initial[2], startDate: "2027-01-09", endDate: "2027-01-09" });
    await saveEvent({ ...initial[3], title: "Own" });
    await saveEvent({ ...initial[0], title: "Renamed" }, "following");
    expect((await days()).map((e) => [e.startDate, e.title, e.location])).toEqual([
      ["2027-01-01", "Renamed", "Office"], ["2027-01-02", "Renamed", "Office"], ["2027-01-04", "Own", "Office"],
      ["2027-01-05", "Renamed", "Office"], ["2027-01-09", "Renamed", "Office"],
    ]);
  });

  it("clears a completed task together with its completed subtask", async () => {
    const [list] = await listTaskLists(DEMO);
    const [parent] = await listTasks(list);
    const child = await createTask(list, { title: "Child", parent: parent.id });
    const completed = [await patchTask(parent, { completed: true }), await patchTask(child, { completed: true })];
    await expect(clearCompleted(completed)).resolves.toBeUndefined();
    expect(await listTasks(list)).toEqual([]);
  });

  it("counts every occurrence before the split across 2100", async () => {
    const draft = daily("2099-12-31", 3);
    const days = async () => (await read("2099-12-30", "2100-01-05")).map((e) => fromEvent(e, draft.recurrence));
    await saveEvent(draft);
    await saveEvent({ ...(await days())[2], title: "Changed" }, "following");
    expect((await days()).map((e) => [e.startDate, e.title])).toEqual([
      ["2099-12-31", "Series"], ["2100-01-01", "Series"], ["2100-01-02", "Changed"],
    ]);
  });

  it.each([
    ["America/New_York", "2027-03-13", "2027-03-13T14:00:00.000Z", "2027-03-14T13:00:00.000Z"],
    ["Europe/Warsaw", "2027-03-27", "2027-03-27T08:00:00.000Z", "2027-03-28T07:00:00.000Z"],
  ])("reopens a series at 09:00 across DST in %s", async (timeZone, day, first, second) => {
    await saveEvent({ ...daily(day, 2), allDay: false, timeZone });
    const events = await read(day, "2027-04-01");
    expect(events.map((e) => e.start.toISOString())).toEqual([first, second]);
    for (const event of events) expect(fromEvent(event)).toMatchObject({ timeZone, startTime: "09:00", endTime: "10:00" });
  });

  it.each([true, false])("preserves order on repeated moves out of a parent (%s)", async (out) => {
    const [list] = await listTaskLists(DEMO);
    const [parent] = await listTasks(list);
    const child = out ? { parent: parent.id } : {};
    const a = await createTask(list, { title: "A", ...child });
    const b = await createTask(list, { title: "B", ...child });
    for (const task of [b, a]) await moveTask(task, out ? { previous: parent.id } : { parent: parent.id });
    const rows = orderTasks(await listTasks(list));
    expect(rows.map(({ task, depth }) => [task.id, depth])).toEqual([[parent.id, 0], [a.id, out ? 0 : 1], [b.id, out ? 0 : 1]]);
  });
});

describe("signed-out preview", () => {
  it("uses a separate account only before sign-in", () => {
    const status = { clientSource: "build" as const, accounts: [] };
    expect(demoStatus(status)).toEqual({ ...status, accounts: [{ email: DEMO, signedIn: true, features: ["tasks"] }] });
    expect(demoStatus({ ...status, clientSource: "none" }).accounts[0]?.email).toBe(DEMO);
    const real = { ...status, accounts: [{ email: "one", signedIn: true, features: [] }] };
    expect(demoStatus(real)).toBe(real);
    const expired = { ...status, accounts: [{ email: "one", signedIn: false, features: [] }] };
    expect(demoStatus(expired)).toBe(expired);
    expect(demoStatus({ ...expired, clientSource: "none" }).accounts).toBe(expired.accounts);
  });

  it("starts with one labeled calendar, an example on each day a week back and ahead, and a task for today", async () => {
    const original = lang;
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 10, 11, 12));
    try {
      setLang("en");
      await clearDemo();
      expect(await googleRequest(DEMO, "GET", "/calendar/v3/users/me/calendarList")).toEqual({
        items: [{ id: "sample", summary: "This is an example", primary: true, selected: true, accessRole: "owner", backgroundColor: "#4f8ef7" }],
      });
      const { items } = await googleRequest<{ items: object[] }>(DEMO, "GET", "/calendar/v3/calendars/sample/events", { timeMin: "2026-10-01", timeMax: "2027-01-01" });
      const kinds = [["Team meeting", "7", 10], ["Lunch with friends", "5", 13], ["Evening walk", "2", 17], ["Yoga", "3", 9]] as const;
      expect(items).toHaveLength(15);
      items.forEach((event, i) => {
        const [summary, colorId, hour] = kinds[i % 4];
        const id = `day${i - 7}`;
        expect(event).toMatchObject({
          id, iCalUID: id, summary, colorId,
          start: { dateTime: new Date(2026, 10, 4 + i, hour).toISOString() },
          end: { dateTime: new Date(2026, 10, 4 + i, hour + 1).toISOString() },
        });
      });
      expect(await googleRequest(DEMO, "GET", "/tasks/v1/users/@me/lists")).toEqual({ items: [{ id: "sample", title: dictOf("en").tasks.title }] });
      expect(await googleRequest(DEMO, "GET", "/tasks/v1/lists/sample/tasks")).toMatchObject({
        items: [{ id: "shopping", title: "Buy groceries", due: "2026-11-11T00:00:00.000Z", status: "needsAction" }],
      });
    } finally {
      vi.useRealTimers();
      setLang(original);
      await clearDemo();
    }
  });

  it("adds examples for the days that came since the app started, and no deleted one comes back", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      await clearDemo();
      const days = async () => {
        const now = new Date();
        const { items } = await googleRequest<{ items: { id: string; start: { dateTime: string } }[] }>(DEMO, "GET", "/calendar/v3/calendars/sample/events", {
          timeMin: addDays(now, -30).toISOString(), timeMax: addDays(now, 30).toISOString(),
        });
        return items.map((e) => [e.id, new Date(e.start.dateTime).getDate()]);
      };
      vi.setSystemTime(new Date(2026, 10, 11, 12));
      await days();
      await googleRequest(DEMO, "DELETE", "/calendar/v3/calendars/sample/events/day3");
      vi.setSystemTime(new Date(2026, 10, 14, 12));
      const later = await days();
      expect(later).toHaveLength(17);
      expect(later.slice(-4)).toEqual([["day7", 18], ["day8", 19], ["day9", 20], ["day10", 21]]);
      vi.setSystemTime(new Date(2026, 10, 1, 12));
      expect(await days()).toEqual(later);
    } finally {
      vi.useRealTimers();
      await clearDemo();
    }
  });

  it("gives every new event an id of its own", async () => {
    const create = async () => {
      const day = { start: { date: "2030-01-01" }, end: { date: "2030-01-02" } };
      return (await googleRequest<{ id: string }>(DEMO, "POST", "/calendar/v3/calendars/sample/events", {}, day)).id;
    };
    try {
      expect([await create(), await create()]).toEqual(["n101", "n102"]);
    } finally {
      await clearDemo();
    }
  });

  it.each([
    "/calendar/v3/freeBusy", "/calendar/v3/calendars/work/events", "/calendar/v3/calendars/sample/events/day0/move", "/x/calendar/v3/calendars/sample/events",
  ])("refuses %s: the preview has one calendar and no guests", async (path) => {
    await expect(googleRequest(DEMO, "POST", path)).rejects.toEqual({ kind: "no_access", message: "Unavailable in demo" });
  });

  it("keeps edits and tasks out of the disk cache and discards them together", async () => {
    const setItem = vi.fn();
    vi.stubGlobal("localStorage", { setItem, getItem: () => null });
    try {
      const path = "/calendar/v3/calendars/sample/events";
      const query = { timeMin: "2000-01-01", timeMax: "2100-01-01" };
      const list = async () => (await readWithCache<{ items: { summary: string }[] }>(DEMO, path, query)).items;
      const before = await list();
      expect(before.length).toBeGreaterThan(3);
      const search = await readWithCache<{ items: unknown[] }>(DEMO, path, { ...query, q: before[0].summary });
      expect(search.items.length).toBeGreaterThan(0);
      await googleRequest(DEMO, "POST", path, {}, { id: "new", summary: "Private", start: { date: "2030-01-01" }, end: { date: "2030-01-02" } });
      await googleRequest(DEMO, "PATCH", path + "/new", {}, { summary: "Edited", start: { date: "2030-01-03" }, end: { date: "2030-01-04" } });
      expect(await list()).toContainEqual(expect.objectContaining({ summary: "Edited", start: { date: "2030-01-03" } }));
      await googleRequest(DEMO, "DELETE", path + "/new");
      expect(await list()).toEqual(before);
      const tasks = "/tasks/v1/lists/sample/tasks";
      await googleRequest(DEMO, "POST", tasks, {}, { title: "Private" });
      expect(JSON.stringify(await googleRequest(DEMO, "GET", tasks))).toContain("Private");
      await googleRequest(DEMO, "DELETE", path + "/day0");
      expect(await list()).toHaveLength(before.length - 1);
      expect(setItem).not.toHaveBeenCalled();
      await clearDemo();
      expect(await list()).toEqual(before);
      expect(JSON.stringify(await googleRequest(DEMO, "GET", tasks))).not.toContain("Private");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("uses local days for an all-day series and its edited occurrence", async () => {
    const path = "/calendar/v3/calendars/sample/events";
    const days = async () => {
      const result = await googleRequest<{ items: { start: { date: string }; summary: string }[] }>(DEMO, "GET", path, { timeMin: "2027-01-03", timeMax: "2027-01-09", q: "Toronto" });
      return result.items.map((e) => [e.start.date, e.summary]);
    };
    await googleRequest(DEMO, "POST", path, {}, { id: "series", summary: "Toronto", recurrence: ["RRULE:FREQ=DAILY;COUNT=2"], start: { date: "2027-01-05" }, end: { date: "2027-01-06" } });
    expect(await days()).toEqual([["2027-01-05", "Toronto"], ["2027-01-06", "Toronto"]]);
    await googleRequest(DEMO, "PATCH", path + "/series_20270106", {}, { summary: "Toronto trip" });
    expect(await days()).toEqual([["2027-01-05", "Toronto"], ["2027-01-06", "Toronto trip"]]);
    await googleRequest(DEMO, "DELETE", path + "/series_20270106");
    expect(await days()).toEqual([["2027-01-05", "Toronto"]]);
    await clearDemo();
  });

  it("finds a moved exception only in the month it moved to", async () => {
    const path = "/calendar/v3/calendars/sample/events";
    const days = async (timeMin: string, timeMax: string) => {
      const result = await googleRequest<{ items: { start: { date: string } }[] }>(DEMO, "GET", path, { timeMin, timeMax, q: "Moved" });
      return result.items.map((e) => e.start.date);
    };
    await googleRequest(DEMO, "POST", path, {}, { id: "moved", summary: "Moved", recurrence: ["RRULE:FREQ=DAILY;COUNT=2"], start: { date: "2027-03-04" }, end: { date: "2027-03-05" } });
    await googleRequest(DEMO, "PATCH", path + "/moved_20270305", {}, { start: { date: "2027-01-05" }, end: { date: "2027-01-06" } });
    expect(await days("2027-01-01", "2027-02-01")).toEqual(["2027-01-05"]);
    expect(await days("2027-03-01", "2027-04-01")).toEqual(["2027-03-04"]);
    expect(await days("2027-01-01", "2027-04-01")).toEqual(["2027-01-05", "2027-03-04"]);
    await clearDemo();
  });

  it("shows day 1001 of an unbounded daily series", async () => {
    const path = "/calendar/v3/calendars/sample/events";
    await googleRequest(DEMO, "POST", path, {}, { id: "long", summary: "Long", recurrence: ["RRULE:FREQ=DAILY"], start: { date: "2024-01-01" }, end: { date: "2024-01-02" } });
    const result = await googleRequest<{ items: unknown[] }>(DEMO, "GET", path, { timeMin: new Date(2026, 8, 27).toISOString(), timeMax: new Date(2026, 8, 28).toISOString(), q: "Long" });
    expect(result.items).toHaveLength(1);
    await clearDemo();
  });

  it.each([
    [{ date: "2099-12-31" }, { date: "2100-01-01" }, "21000101", "21000102"],
    [{ dateTime: "2099-12-31T10:00:00Z" }, { dateTime: "2099-12-31T11:00:00Z" }, "21000101T100000Z", "21000102T100000Z"],
  ] as const)("edits and deletes occurrences beyond 2099 for %j", async (start, end, edited, removed) => {
    const path = "/calendar/v3/calendars/sample/events";
    try {
      await googleRequest(DEMO, "POST", path, {}, { id: "my_series", summary: "Future", recurrence: ["RRULE:FREQ=DAILY;COUNT=3"], start, end });
      await googleRequest(DEMO, "PATCH", path + "/my_series_" + edited, {}, { summary: "Future edited" });
      await googleRequest(DEMO, "DELETE", path + "/my_series_" + removed);
      const result = await googleRequest<{ items: { summary: string }[] }>(DEMO, "GET", path, { timeMin: "2099-12-30", timeMax: "2100-01-04", q: "Future" });
      expect(result.items.map((e) => e.summary)).toEqual(["Future", "Future edited"]);
    } finally {
      await clearDemo();
    }
  });

  it("matches the title, location and description once per event", async () => {
    const path = "/calendar/v3/calendars/sample/events";
    await googleRequest(DEMO, "POST", path, {}, { summary: "Cafe", location: "Toronto", description: "Toronto airport", start: { date: "2028-01-05" }, end: { date: "2028-01-06" } });
    for (const q of ["cafe", "toronto", "airport"]) {
      const result = await googleRequest<{ items: unknown[] }>(DEMO, "GET", path, { timeMin: "2028-01-03", timeMax: "2028-01-09", q });
      expect(result.items).toHaveLength(1);
    }
    await clearDemo();
  });

  it("translates untouched examples and keeps custom titles when changing language", async () => {
    const original = lang;
    const path = "/calendar/v3/calendars/sample/events";
    try {
      setLang("en");
      await googleRequest(DEMO, "PATCH", path + "/day0", {}, { summary: "Custom" });
      const tasks = "/tasks/v1/lists/sample/tasks";
      await googleRequest(DEMO, "POST", tasks, {}, { title: "Custom task" });
      const titles = async () => (await googleRequest<{ items: { title: string }[] }>(DEMO, "GET", tasks)).items.map((task) => task.title);
      expect(await titles()).toContain(dictOf("en").demo.shopping);
      setLang("de");
      expect(await titles()).toEqual(expect.arrayContaining(["Custom task", dictOf("de").demo.shopping]));
      expect(await googleRequest(DEMO, "GET", path + "/day0")).toMatchObject({ summary: "Custom" });
      expect(await googleRequest(DEMO, "GET", path + "/day1")).toMatchObject({ summary: dictOf("de").demo.team });
    } finally {
      setLang(original);
      await clearDemo();
    }
  });

  it.each(LANGS)("has a full set of examples in %s", (lang) => {
    const demo = dictOf(lang).demo;
    expect(Object.values(demo).every((v) => v.trim())).toBe(true);
    expect(new Set([demo.lunch, demo.walk, demo.team, demo.yoga]).size).toBe(4);
  });
});

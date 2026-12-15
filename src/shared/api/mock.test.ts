import { beforeEach, describe, expect, it, vi } from "vitest";

type RawTask = { id: string; parent?: string; position: string; status: string };

let mockInvoke: (cmd: string, args: Record<string, unknown>) => Promise<unknown>;

beforeEach(async () => {
  vi.resetModules();
  ({ mockInvoke } = await import("./mock"));
});

const request = async (method: string, path: string, query: [string, string][] = [], body?: unknown) => {
  vi.useFakeTimers();
  const answer = mockInvoke("google_request", { account: "me@example.com", method, path, query, body });
  await vi.runAllTimersAsync();
  vi.useRealTimers();
  return answer;
};

const move = (id: string, place: [string, string][]) => request("POST", `/tasks/v1/lists/mine/tasks/${id}/move`, place);

const orderUnder = async (parent?: string) => {
  const { items } = (await request("GET", "/tasks/v1/lists/mine/tasks")) as { items: RawTask[] };
  return items
    .filter((t) => t.parent === parent && t.status !== "completed")
    .sort((a, b) => (a.position < b.position ? -1 : 1))
    .map((t) => t.id);
};

describe("moving a demo Google task", () => {
  it("under a task after its last subtask puts it last there", async () => {
    await move("t1", [["parent", "t4"], ["previous", "t6"]]);
    expect(await orderUnder("t4")).toEqual(["t5", "t6", "t1"]);
  });

  it("under a task between two subtasks puts it between them", async () => {
    await move("t1", [["parent", "t4"], ["previous", "t5"]]);
    expect(await orderUnder("t4")).toEqual(["t5", "t1", "t6"]);
  });

  it("under a task with no previous puts it first there", async () => {
    await move("t1", [["parent", "t4"]]);
    expect(await orderUnder("t4")).toEqual(["t1", "t5", "t6"]);
  });

  it("out of its task puts it right after the task named previous", async () => {
    await move("t5", [["previous", "t4"]]);
    expect(await orderUnder()).toEqual(["t1", "t2", "t3", "t4", "t5"]);
    expect(await orderUnder("t4")).toEqual(["t6"]);
  });

  it("out of its task with no previous puts it first in the list", async () => {
    await move("t5", []);
    expect(await orderUnder()).toEqual(["t5", "t1", "t2", "t3", "t4"]);
  });

  it("with no previous puts it first even before a task just added", async () => {
    const { id } = (await request("POST", "/tasks/v1/lists/mine/tasks")) as { id: string };
    await move("t5", []);
    expect(await orderUnder()).toEqual(["t5", id, "t1", "t2", "t3", "t4"]);
  });
});

const CALENDAR = "/calendar/v3/calendars/me%40example.com/events";

const event = async (method: string, path: string, body?: unknown, query: [string, string][] = []) =>
  (await request(method, path, query, body)) as Record<string, unknown>;

const PROPERTIES = { private: { calmTravelMinutes: "45", other: "kept" }, shared: { team: "a" } };
const QUIET = { extendedProperties: { private: { calmRemindInQuiet: "1" } } };
const MERGED = { private: { calmTravelMinutes: "45", other: "kept", calmRemindInQuiet: "1" }, shared: { team: "a" } };

const firstOccurrence = async (seriesId: unknown) => {
  const { items } = await event("GET", `${CALENDAR}/${seriesId}/instances`, undefined, [["timeMax", "2030-02-01T00:00:00Z"]]);
  return (items as { id: string }[])[0];
};

const failure = async (method: string, path: string, body?: unknown) => {
  vi.useFakeTimers();
  const answer = mockInvoke("google_request", { account: "me@example.com", method, path, query: [], body }).then(
    () => null,
    (e: unknown) => e,
  );
  await vi.runAllTimersAsync();
  vi.useRealTimers();
  return answer;
};

describe("mock Google Calendar DELETE", () => {
  it("an event deleted before answers 410 Gone, as Google does, and is no longer found", async () => {
    const created = await event("POST", CALENDAR, {
      summary: "Dentist",
      start: { dateTime: "2030-01-08T10:00:00Z" },
      end: { dateTime: "2030-01-08T11:00:00Z" },
    });
    await event("DELETE", `${CALENDAR}/${created.id}`);

    expect(await failure("DELETE", `${CALENDAR}/${created.id}`)).toEqual({ kind: "google", message: "410: Gone" });
    expect(await failure("GET", `${CALENDAR}/${created.id}`)).toEqual({ kind: "google", message: "404: Not Found" });
  });
});

describe("mock Google Calendar POST", () => {
  const event0 = { start: { dateTime: "2030-01-08T10:00:00Z" }, end: { dateTime: "2030-01-08T11:00:00Z" } };

  it("keeps the event's own id and answers 409 when it is taken, as Google does", async () => {
    const created = await event("POST", CALENDAR, { ...event0, id: "0wn1d" });
    expect(created.id).toBe("0wn1d");
    expect(await failure("POST", CALENDAR, { ...event0, id: "0wn1d" })).toEqual({
      kind: "google",
      message: "409: The requested identifier already exists.",
    });
    expect((await event("POST", CALENDAR, event0)).id).toBeTruthy();
    expect((await event("POST", CALENDAR, event0)).id).toBeTruthy();
  });
});

describe("mock Google Calendar PATCH", () => {
  it("keeps the other hidden properties when one private property is patched", async () => {
    const created = await event("POST", CALENDAR, {
      summary: "Standup",
      start: { dateTime: "2030-01-07T10:00:00Z" },
      end: { dateTime: "2030-01-07T10:15:00Z" },
      extendedProperties: structuredClone(PROPERTIES),
    });

    await event("PATCH", `${CALENDAR}/${created.id}`, QUIET);

    expect((await event("GET", `${CALENDAR}/${created.id}`)).extendedProperties).toEqual(MERGED);
  });

  it("takes off a hidden property patched to null", async () => {
    const created = await event("POST", CALENDAR, {
      summary: "Review",
      start: { dateTime: "2030-01-09T10:00:00Z" },
      end: { dateTime: "2030-01-09T10:30:00Z" },
      extendedProperties: structuredClone(PROPERTIES),
    });

    await event("PATCH", `${CALENDAR}/${created.id}`, { extendedProperties: { private: { other: null } } });

    expect((await event("GET", `${CALENDAR}/${created.id}`)).extendedProperties).toEqual({ ...PROPERTIES, private: { calmTravelMinutes: "45" } });
  });

  it("keeps the series' hidden properties when one occurrence gets a private property", async () => {
    const series = await event("POST", CALENDAR, {
      summary: "Gym",
      start: { dateTime: "2030-01-07T18:00:00Z" },
      end: { dateTime: "2030-01-07T19:00:00Z" },
      recurrence: ["RRULE:FREQ=WEEKLY;COUNT=3"],
      extendedProperties: structuredClone(PROPERTIES),
    });
    const first = await firstOccurrence(series.id);

    await event("PATCH", `${CALENDAR}/${first.id}`, QUIET);

    expect((await event("GET", `${CALENDAR}/${first.id}`)).extendedProperties).toEqual(MERGED);
  });

  it("leaves the series' hidden properties as they were when one occurrence gets a private property", async () => {
    const series = await event("POST", CALENDAR, {
      summary: "Swim",
      start: { dateTime: "2030-01-08T18:00:00Z" },
      end: { dateTime: "2030-01-08T19:00:00Z" },
      recurrence: ["RRULE:FREQ=WEEKLY;COUNT=3"],
      extendedProperties: structuredClone(PROPERTIES),
    });
    const first = await firstOccurrence(series.id);

    await event("PATCH", `${CALENDAR}/${first.id}`, QUIET);

    expect((await event("GET", `${CALENDAR}/${series.id}`)).extendedProperties).toEqual(PROPERTIES);
  });
});

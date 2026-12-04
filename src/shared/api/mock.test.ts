import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mockInvoke } from "./mock";

const CALENDAR = "/calendar/v3/calendars/me%40example.com/events";

const google = async (method: string, path: string, body?: unknown, query: [string, string][] = []) => {
  const answer = mockInvoke("google_request", { account: "me@example.com", method, path, query, body });
  await vi.runAllTimersAsync();
  return (await answer) as Record<string, unknown>;
};

const PROPERTIES = { private: { calmTravelMinutes: "45", other: "kept" }, shared: { team: "a" } };
const QUIET = { extendedProperties: { private: { calmRemindInQuiet: "1" } } };
const MERGED = { private: { calmTravelMinutes: "45", other: "kept", calmRemindInQuiet: "1" }, shared: { team: "a" } };

describe("mock Google Calendar PATCH", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("keeps the other hidden properties when one private property is patched", async () => {
    const created = await google("POST", CALENDAR, {
      summary: "Standup",
      start: { dateTime: "2030-01-07T10:00:00Z" },
      end: { dateTime: "2030-01-07T10:15:00Z" },
      extendedProperties: structuredClone(PROPERTIES),
    });

    await google("PATCH", `${CALENDAR}/${created.id}`, QUIET);

    expect((await google("GET", `${CALENDAR}/${created.id}`)).extendedProperties).toEqual(MERGED);
  });

  it("keeps the series' hidden properties when one occurrence gets a private property", async () => {
    const series = await google("POST", CALENDAR, {
      summary: "Gym",
      start: { dateTime: "2030-01-07T18:00:00Z" },
      end: { dateTime: "2030-01-07T19:00:00Z" },
      recurrence: ["RRULE:FREQ=WEEKLY;COUNT=3"],
      extendedProperties: structuredClone(PROPERTIES),
    });
    const [first] = (await google("GET", `${CALENDAR}/${series.id}/instances`, undefined, [["timeMax", "2030-02-01T00:00:00Z"]]))
      .items as { id: string }[];

    await google("PATCH", `${CALENDAR}/${first.id}`, QUIET);

    expect((await google("GET", `${CALENDAR}/${first.id}`)).extendedProperties).toEqual(MERGED);
  });

  it("leaves the series' hidden properties as they were when one occurrence gets a private property", async () => {
    const series = await google("POST", CALENDAR, {
      summary: "Swim",
      start: { dateTime: "2030-01-08T18:00:00Z" },
      end: { dateTime: "2030-01-08T19:00:00Z" },
      recurrence: ["RRULE:FREQ=WEEKLY;COUNT=3"],
      extendedProperties: structuredClone(PROPERTIES),
    });
    const [first] = (await google("GET", `${CALENDAR}/${series.id}/instances`, undefined, [["timeMax", "2030-02-01T00:00:00Z"]]))
      .items as { id: string }[];

    await google("PATCH", `${CALENDAR}/${first.id}`, QUIET);

    expect((await google("GET", `${CALENDAR}/${series.id}`)).extendedProperties).toEqual(PROPERTIES);
  });
});

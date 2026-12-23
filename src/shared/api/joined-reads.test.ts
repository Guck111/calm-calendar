import { beforeEach, describe, expect, it, vi } from "vitest";
import { clearCache } from "./cache";
import { toDateKey, toTimeKey } from "@/shared/lib/date";
import { wallClock } from "@/shared/lib/tz";
import { calendarRef } from "./ref";
import { listCalendars, listEvents } from "./calendar";
import { readFresh } from "./pages";
import type { RawEvent } from "./google-events";

const googleRequest = vi.hoisted(() => vi.fn());
vi.mock("./bridge", async (original) => ({ ...(await original<typeof import("./bridge")>()), googleRequest }));

const [MINE, WORK, FULL] = [calendarRef("me@x", "mine"), calendarRef("work@x", "mine"), calendarRef("me@x", "full")];
const day = (d: number, h = 0) => new Date(2026, 10, d, h);
const days = (from: number, to: number) => ({ start: day(from), end: day(to) });
const raw = (id: string, d: number, h = 9, hours = 1): RawEvent => ({ id, summary: id, start: { dateTime: day(d, h).toISOString() }, end: { dateTime: day(d, h + hours).toISOString() } });
const events = [raw("before", 8), raw("monday", 9), raw("over midnight", 11, 23, 3), raw("thursday", 12), raw("late", 25)];

/** Google: gives the events of the period asked for, like the real one */
const google = (over: { pageSize?: number; items?: RawEvent[] } = {}) => {
  const { pageSize = 2500, items = events } = over;
  googleRequest.mockImplementation(async (_a: string, method: string, _p: string, q: Record<string, string>) => {
    if (method !== "GET") throw new Error(method);
    const found = items.filter((e) => (e.start!.dateTime as string) < q.timeMax && (e.end!.dateTime as string) > q.timeMin);
    const from = Number(q.pageToken ?? 0);
    return { timeZone: "UTC", items: found.slice(from, from + pageSize), ...(found.length > from + pageSize ? { nextPageToken: String(from + pageSize) } : {}) };
  });
};
const asked = () => googleRequest.mock.calls.map(([account, , , q]) => [account, new Date(q.timeMin), new Date(q.timeMax)]);
const ids = (list: { id: string }[]) => list.map((e) => e.id);

beforeEach(() => {
  clearCache();
  googleRequest.mockReset();
  google();
});

describe("reads of one calendar at the same moment", () => {
  it("go as one request when their days overlap or touch, and each gets its own days", async () => {
    const [week, soon, next] = await Promise.all([listEvents(MINE, days(9, 16)), listEvents(MINE, days(12, 14), readFresh), listEvents(MINE, days(16, 30))]);
    expect(asked()).toEqual([["me@x", day(9), day(30)]]);
    expect(ids(week)).toEqual(["monday", "over midnight", "thursday"]);
    expect(ids(soon)).toEqual(["over midnight", "thursday"]);
    expect(ids(next)).toEqual(["late"]);
    expect(week[0].timeZone).toBe("UTC");
  });

  it("stay apart when there are days between them that nobody asked for, whatever the order", async () => {
    await Promise.all([listEvents(MINE, days(20, 30)), listEvents(MINE, days(9, 11)), listEvents(MINE, days(10, 12))]);
    expect(asked()).toEqual([["me@x", day(9), day(12)], ["me@x", day(20), day(30)]]);
  });

  it("of other calendars, or a little later, are requests of their own", async () => {
    await Promise.all([listEvents(MINE, days(9, 16)), listEvents(WORK, days(9, 16))]);
    await listEvents(MINE, days(9, 16));
    expect(asked()).toEqual([["me@x", day(9), day(16)], ["work@x", day(9), day(16)], ["me@x", day(9), day(16)]]);
  });

  it("that did not fit on one page are made one by one, and so are the next ones of that calendar", async () => {
    google({ items: [...Array.from({ length: 2500 }, (_, i) => raw(`${i}`, 9)), raw("thursday", 12)] });
    const both = () => Promise.all([listEvents(FULL, days(9, 30)), listEvents(FULL, days(12, 14), readFresh)]);
    for (const requests of [4, 3]) {
      googleRequest.mockClear();
      const [all, some] = await both();
      expect([all.length, ids(some)]).toEqual([2501, ["thursday"]]);
      expect(googleRequest).toHaveBeenCalledTimes(requests);
    }
  });

  it.each([["with some of the events", 2], ["without events", 0]])("that got a page Google ended early, %s, are made one by one only that time", async (_, pageSize) => {
    const whole = googleRequest.getMockImplementation()!;
    let early = true;
    googleRequest.mockImplementation(async (...args: unknown[]) => {
      const answer = await whole(...args);
      if (!early) return answer;
      early = false;
      return { ...answer, items: pageSize ? answer.items.slice(0, pageSize) : undefined, nextPageToken: "2" };
    });
    const both = async () => {
      googleRequest.mockClear();
      const [all, some] = await Promise.all([listEvents(MINE, days(9, 30)), listEvents(MINE, days(12, 14), readFresh)]);
      expect([ids(all), ids(some)]).toEqual([["monday", "over midnight", "thursday", "late"], ["over midnight", "thursday"]]);
      return googleRequest.mock.calls.length;
    };
    expect(await both()).toBe(3);
    expect(await both()).toBe(1);
  });

  it.each(["Pacific/Kiritimati", "Pacific/Pago_Pago"])("each get the all-day events of their own days, by the day here: calendar in %s", async (timeZone) => {
    const allDay = (d: number): RawEvent => ({ id: `day ${d}`, summary: "", start: { date: `2026-11-${d}` }, end: { date: `2026-11-${d + 1}` } });
    googleRequest.mockResolvedValue({ timeZone, items: [11, 12, 13, 14, 15].map(allDay) });
    const [all, some] = await Promise.all([listEvents(MINE, days(11, 16)), listEvents(MINE, days(12, 15))]);
    expect(ids(all)).toEqual(["day 11", "day 12", "day 13", "day 14", "day 15"]);
    expect(ids(some)).toEqual(["day 12", "day 13", "day 14"]);
  });

  it.each(["Pacific/Kiritimati", "Pacific/Pago_Pago"])("each get the events without an offset by the zone of the event, else of the calendar: %s", async (zone) => {
    const here = (d: number, h: number) => {
      const wall = wallClock(day(d, h), zone);
      return `${toDateKey(wall)}T${toTimeKey(wall)}`;
    };
    const at = (d: number, timeZone?: string): RawEvent => ({ id: `${d} ${timeZone ? "own" : "calendar"}`, summary: "", start: { dateTime: here(d, 12), timeZone }, end: { dateTime: here(d, 13) } });
    for (const [items, timeZone] of [[[at(11, zone), at(12, zone)], "UTC"], [[at(11), at(12)], zone]] as const) {
      googleRequest.mockResolvedValue({ timeZone, items });
      const [first, second] = await Promise.all([listEvents(MINE, days(11, 12)), listEvents(MINE, days(12, 13))]);
      expect([ids(first), ids(second)]).toEqual([[items[0].id], [items[1].id]]);
      expect(first[0].start).toEqual(day(11, 12));
    }
  });

  it("each get the events that touch their days, one without a length at the first midnight too, as the screen shows it", async () => {
    const at = (id: string, start: Date, end: Date): RawEvent => ({ id, summary: "", start: { dateTime: start.toISOString() }, end: { dateTime: end.toISOString() } });
    googleRequest.mockResolvedValue({ items: [at("till the 12th", day(11, 9), day(12, 0)), at("no length", day(12, 0), day(12, 0)), at("from the 12th", day(12, 0), day(12, 1)), at("over it", day(11, 23), day(12, 1))] });
    const [first, second] = await Promise.all([listEvents(MINE, days(11, 12)), listEvents(MINE, days(12, 13))]);
    expect([ids(first), ids(second)]).toEqual([["till the 12th", "over it"], ["no length", "from the 12th", "over it"]]);
  });

  it("get nothing from an answer without events", async () => {
    googleRequest.mockResolvedValue({});
    expect(await Promise.all([listEvents(MINE, days(9, 16)), listEvents(MINE, days(12, 14))])).toEqual([[], []]);
  });

  it("without a period, as of the calendar list, are as they were", async () => {
    googleRequest.mockResolvedValue({ items: [{ id: "mine", summary: "Mine", accessRole: "owner" }] });
    const lists = await Promise.all([listCalendars("me@x"), listCalendars("me@x")]);
    expect(lists.map((l) => l.map((c) => c.name))).toEqual([["Mine"], ["Mine"]]);
  });

  it("a single one with several pages asks for the first page once", async () => {
    google({ pageSize: 2 });
    expect(ids(await listEvents(MINE, days(9, 30)))).toEqual(["monday", "over midnight", "thursday", "late"]);
    expect(googleRequest).toHaveBeenCalledTimes(2);
  });
});

describe("a joined read that failed", () => {
  const offline = { kind: "network", message: "offline" };

  it("is one request for all; each shows its own saved days, the one that wants no saved ones gets the failure", async () => {
    await listEvents(MINE, days(9, 16));
    await listEvents(MINE, days(14, 30));
    googleRequest.mockClear();
    googleRequest.mockRejectedValue(offline);
    const [week, month, soon] = await Promise.allSettled([listEvents(MINE, days(9, 16)), listEvents(MINE, days(14, 30)), listEvents(MINE, days(12, 14), readFresh)]);
    expect(googleRequest).toHaveBeenCalledTimes(1);
    expect(week).toMatchObject({ value: [{ id: "monday" }, { id: "over midnight" }, { id: "thursday" }] });
    expect(month).toMatchObject({ value: [{ id: "late" }] });
    expect(soon).toEqual({ status: "rejected", reason: offline });
  });

  it("each finds without a network what a joined one brought, by the days it asked for itself", async () => {
    await Promise.all([listEvents(MINE, days(9, 16)), listEvents(MINE, days(12, 30))]);
    googleRequest.mockRejectedValue(offline);
    expect(ids(await listEvents(MINE, days(9, 16)))).toEqual(["monday", "over midnight", "thursday"]);
    expect(ids(await listEvents(MINE, days(12, 30)))).toEqual(["over midnight", "thursday", "late"]);
    expect(ids(await listEvents(MINE, days(24, 26)))).toEqual(["late"]);
  });

  it("days read only for the reminders are not saved", async () => {
    await Promise.all([listEvents(MINE, days(9, 11)), listEvents(MINE, days(10, 14), readFresh)]);
    googleRequest.mockRejectedValue(offline);
    await expect(listEvents(MINE, days(10, 14))).rejects.toEqual(offline);
  });
});

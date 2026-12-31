// "This event" saved from a form that was open while its series, or the day itself, was changed on another device
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fromEvent } from "@/model/event-draft";
import { t } from "@/shared/i18n";
import { saveEditedEvent } from "./event-save";
import { googleThatKeeps } from "./memory.test-utils";
import { calendarRef } from "./ref";
import type { AppError, CalendarEvent, EventDraft } from "./types";
import { forgetMovesOfOthers } from "./write-queue";

const googleRequest = vi.hoisted(() => vi.fn());
vi.mock("./bridge", async (original) => ({ ...(await original<typeof import("./bridge")>()), googleRequest }));

type Json = Record<string, unknown>;
type Asked = [account: string, method: string, path: string, query?: Record<string, string>, body?: Json];
const CAL = calendarRef("me@x", "primary");
const DAY = "s_20261104T090000Z";
const ANN = { email: "ann@x", responseStatus: "accepted" as const };
const WITH_BOB = { guests: [ANN, { email: "bob@x" }] };
const at = (day: number, hour: number) => ({ dateTime: new Date(Date.UTC(2026, 10, day, hour)).toISOString(), timeZone: "Europe/Berlin" });
const hours = (day: number, hour: number) => ({ start: at(day, hour), end: at(day, hour + 1) });
const refusal = (status: number): AppError => ({ kind: "google", status, message: `${status}: no` });
const SERIES_CHANGED: AppError = { kind: "series_changed", message: t.errors.seriesChanged };

let google: ReturnType<typeof googleThatKeeps>;
/** what a request for the opened day gets instead of its answer */
let instead: Partial<Record<"GET" | "PATCH", AppError>>;
beforeEach(() => {
  forgetMovesOfOthers([]);
  google = googleThatKeeps();
  instead = {};
  googleRequest.mockReset().mockImplementation(async (...asked: Asked) => {
    const failure = asked[2].endsWith(DAY) ? instead[asked[1] as "GET"] : undefined;
    if (failure) throw failure;
    return google.request(...asked);
  });
  // every day at 10 in Berlin
  google.calendars[CAL] = [{ id: "s", iCalUID: "s@g", summary: "Swim", recurrence: ["RRULE:FREQ=DAILY;COUNT=5"], attendees: [ANN], ...hours(2, 9) }];
});

const requests = () => (googleRequest.mock.calls as Asked[]).map(([, method, path]) => `${method} ${path.split("/").at(-1)}`);
const opened = (): EventDraft => fromEvent(google.events().find(({ id }) => id === DAY) as CalendarEvent, ["RRULE:FREQ=DAILY;COUNT=5"]);
const change = (id: string, body: Json): unknown => google.request("me@x", "PATCH", `/calendar/v3/calendars/primary/events/${id}`, {}, body);
const removeDay = () => google.request("me@x", "DELETE", `/calendar/v3/calendars/primary/events/${DAY}`);
/** The series goes at 9 now. Seen live: Google gives its days new ids, the old one reads as cancelled and takes no change */
const moveSeries = async () => {
  await change("s", hours(2, 8));
  google.calendars[CAL].push({ id: DAY, status: "cancelled", recurringEventId: "s", originalStartTime: at(4, 9), ...hours(4, 9) });
  instead.PATCH = refusal(400);
};
const saveAfter = async (elsewhere: () => unknown, over: Partial<EventDraft>, form = opened()) => {
  await elsewhere();
  const before = JSON.stringify(google.events());
  googleRequest.mockClear();
  const error = await saveEditedEvent({ ...form, ...over }, "this").then(() => undefined, (e: AppError) => e);
  return { error, isUnchanged: JSON.stringify(google.events()) === before };
};

describe("the opened day is no more: the save says that the series has changed, and nothing changes", () => {
  it.each<[string, Partial<EventDraft>]>([["title", { title: "Run" }], ["time", { startTime: "12:00", endTime: "13:00" }]])(
    "the series was moved to another time, the %s is saved", async (_, over) => {
      expect(await saveAfter(moveSeries, over)).toEqual({ error: SERIES_CHANGED, isUnchanged: true });
    });

  it.each([400, 404])("Google refuses the change by %i, and the day is deleted for good", async (status) => {
    instead = { PATCH: refusal(status), GET: refusal(410) };
    expect(await saveAfter(() => {}, { title: "Run" })).toEqual({ error: SERIES_CHANGED, isUnchanged: true });
  });

  it("Google refuses the change as of a deleted event", async () => {
    instead = { PATCH: refusal(410) };
    expect(await saveAfter(() => {}, { title: "Run" })).toEqual({ error: SERIES_CHANGED, isUnchanged: true });
  });

  it("the day alone was deleted, and Google takes the change of it", async () => {
    expect(await saveAfter(removeDay, { title: "Run" })).toEqual({ error: SERIES_CHANGED, isUnchanged: true });
  });

  it.each<[string, () => unknown]>([["the day alone was deleted", removeDay], ["the day is deleted for good", () => (instead.GET = refusal(410))], ["the series was moved", moveSeries]])(
    "%s, a guest is added: nobody is written to", async (_, elsewhere) => {
      expect(await saveAfter(elsewhere, WITH_BOB)).toEqual({ error: SERIES_CHANGED, isUnchanged: true });
      expect(requests()).toEqual([`GET ${DAY}`]);
    });

  it("after a failed save of the whole series its first day was deleted, and nothing is left to send", async () => {
    const first = google.events()[0];
    const form = { ...fromEvent(first, ["RRULE:FREQ=DAILY;COUNT=5"]), answersBack: [] };
    const elsewhere = async () => {
      await change("s", { summary: "Run" });
      await google.request("me@x", "DELETE", `/calendar/v3/calendars/primary/events/${first.id}`);
    };
    expect(await saveAfter(elsewhere, { title: "Run" }, form)).toEqual({ error: SERIES_CHANGED, isUnchanged: true });
  });
});

describe("any other error stays as it is", () => {
  it.each<[string, typeof instead, Partial<EventDraft>, AppError]>([
    ["the change is refused, and the day is there", { PATCH: refusal(400) }, { title: "Run" }, refusal(400)],
    ["404 to the change and to the read: the calendar may be not seen any more", { PATCH: refusal(404), GET: { ...refusal(404), message: "of the read" } }, { title: "Run" }, refusal(404)],
    ["the day cannot be read after the refusal", { PATCH: refusal(400), GET: { kind: "network", message: "offline" } }, { title: "Run" }, refusal(400)],
    ["404 to the read before a change of the guests", { GET: refusal(404) }, WITH_BOB, refusal(404)],
  ])("%s", async (_, answers, over, error) => {
    instead = answers;
    expect(await saveAfter(() => {}, over)).toEqual({ error, isUnchanged: true });
  });

  it.each<AppError>([refusal(403), { ...refusal(403), reason: "rateLimitExceeded" }, refusal(429), refusal(503), { kind: "network", message: "offline" }])(
    "$status $kind $reason: the day is not asked for", async (error) => {
      instead = { PATCH: error };
      expect(await saveAfter(() => {}, { title: "Run" })).toEqual({ error, isUnchanged: true });
      expect(requests()).toEqual([`PATCH ${DAY}`]);
    });

  it("an event of no series", async () => {
    google.calendars[CAL] = [{ id: DAY, status: "confirmed", summary: "Dentist", ...hours(4, 9) }];
    instead = { PATCH: refusal(410) };
    expect(await saveAfter(() => {}, { title: "Run" })).toEqual({ error: refusal(410), isUnchanged: true });
    expect(requests()).toEqual([`PATCH ${DAY}`]);
  });
});

describe("the opened day is there: it is saved by one request", () => {
  it.each<[string, () => unknown]>([["nothing changed elsewhere", () => {}], ["the series was renamed", () => change("s", { summary: "Pool" })], ["the day alone was moved", () => change(DAY, hours(4, 15))]])(
    "%s", async (_, elsewhere) => {
      expect(await saveAfter(elsewhere, { location: "Hall" })).toEqual({ error: undefined, isUnchanged: false });
      expect(requests()).toEqual([`PATCH ${DAY}`]);
      expect(google.events().filter(({ location }) => location === "Hall")).toHaveLength(1);
    });
});

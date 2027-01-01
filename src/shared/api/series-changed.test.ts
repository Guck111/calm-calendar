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
const EVENTS = "/calendar/v3/calendars/primary/events";
/** what a request for an event of the calendar gets instead of its answer, by its method */
let instead: Partial<Record<"GET" | "PATCH", () => unknown>>;
const refuse = (error: AppError) => () => {
  throw error;
};
beforeEach(() => {
  forgetMovesOfOthers([]);
  google = googleThatKeeps();
  instead = {};
  googleRequest.mockReset().mockImplementation(async (...asked: Asked) => {
    const [account, method, path] = asked;
    const answer = account === "me@x" && /\/events\/s_[^/]+$/.test(path) ? instead[method as "GET"] : undefined;
    return answer ? answer() : google.request(...asked);
  });
  // every day at 10 in Berlin
  google.calendars[CAL] = [{ id: "s", iCalUID: "s@g", summary: "Swim", recurrence: ["RRULE:FREQ=DAILY;COUNT=5"], attendees: [ANN], ...hours(2, 9) }];
});

const requests = () => (googleRequest.mock.calls as Asked[]).map(([account, method, path]) => `${account} ${method} ${path}`);
const asked = (method: string, id: string) => `me@x ${method} ${EVENTS}/${id}`;
const opened = (): EventDraft => fromEvent(google.events().find(({ id }) => id === DAY) as CalendarEvent, ["RRULE:FREQ=DAILY;COUNT=5"]);
const change = (id: string, body: Json): unknown => google.request("me@x", "PATCH", `${EVENTS}/${id}`, {}, body);
const remove = (id: string): unknown => google.request("me@x", "DELETE", `${EVENTS}/${id}`);
const removeDay = () => remove(DAY);
/** The series goes at 9 now. Seen live: Google gives its days new ids, the old one reads as cancelled and takes no change */
const moveSeries = async () => {
  await change("s", hours(2, 8));
  google.calendars[CAL].push({ id: DAY, status: "cancelled", recurringEventId: "s", originalStartTime: at(4, 9), ...hours(4, 9) });
  instead.PATCH = refuse(refusal(400));
};
/** isSame: the person sees the same events as before the save */
const saveAfter = async (elsewhere: () => unknown, over: Partial<EventDraft>, form = opened()) => {
  await elsewhere();
  const before = JSON.stringify(google.events());
  googleRequest.mockClear();
  const error = await saveEditedEvent({ ...form, ...over }, "this").then(() => undefined, (e: AppError) => e);
  return { error, isSame: JSON.stringify(google.events()) === before };
};
const NEW_TITLE = { title: "Run" };
const nothing = () => {};

describe("the opened day is no more: the save says that the series has changed, and the calendar shows no change", () => {
  const CHANGED = { error: SERIES_CHANGED, isSame: true };

  it.each<[string, Partial<EventDraft>]>([["title", NEW_TITLE], ["time", { startTime: "12:00", endTime: "13:00" }]])(
    "the series was moved to another time, the %s is saved", async (_, over) => {
      expect(await saveAfter(moveSeries, over)).toEqual(CHANGED);
    });

  it("Google refuses the change as of a deleted event: the day is not asked for", async () => {
    instead = { PATCH: refuse(refusal(410)) };
    expect(await saveAfter(nothing, NEW_TITLE)).toEqual(CHANGED);
    expect(requests()).toEqual([asked("PATCH", DAY)]);
  });

  it("the day alone was deleted, and Google takes the change of it", async () => {
    expect(await saveAfter(removeDay, NEW_TITLE)).toEqual(CHANGED);
  });

  it.each<[string, () => unknown]>([["the day alone was deleted", removeDay], ["the day is deleted for good", () => (instead.GET = refuse(refusal(410)))], ["the series was moved", moveSeries]])(
    "%s, a guest is added: the list is not sent", async (_, elsewhere) => {
      expect(await saveAfter(elsewhere, WITH_BOB)).toEqual(CHANGED);
      expect(requests()).toEqual([asked("GET", DAY)]);
    });
});

describe("a refused change is told by what the day reads as", () => {
  const live = { id: DAY, status: "confirmed" };
  const answers: [string, () => unknown, boolean][] = [
    ["cancelled", () => ({ id: DAY, status: "cancelled" }), true],
    ["deleted for good", refuse(refusal(410)), true],
    ["there", () => live, false],
    ["there, with a field of an error", () => ({ ...live, kind: "series_changed" }), false],
    ["nothing", () => null, false],
    ["not found: the calendar may be not seen any more", refuse({ ...refusal(404), message: "of the read" }), false],
    ["not told: too many requests", refuse(refusal(429)), false],
    ["not told: no network", refuse({ kind: "network", message: "offline" }), false],
    ["not told: signed out meanwhile", refuse({ kind: "not_signed_in", message: "signed out" }), false],
  ];
  it.each([400, 404].flatMap((status) => answers.map(([what, read, isGone]) => ({ status, what, read, isGone }))))(
    "$status, and the day is $what", async ({ status, read, isGone }) => {
      instead = { PATCH: refuse(refusal(status)), GET: read };
      expect(await saveAfter(nothing, NEW_TITLE)).toEqual({ error: isGone ? SERIES_CHANGED : refusal(status), isSame: true });
      expect(requests()).toEqual([asked("PATCH", DAY), asked("GET", DAY)]);
    });
});

describe("after a failed save of the whole series", () => {
  const first = () => ({ ...fromEvent(google.events()[0], ["RRULE:FREQ=DAILY;COUNT=5"]), answersBack: [] });
  const [FIRST, MOVED] = ["s_20261102T090000Z", "s_20261102T080000Z"];

  it("its first day was deleted, and nothing is left to send", async () => {
    const elsewhere = async () => {
      await change("s", { summary: "Run" });
      await remove(FIRST);
    };
    expect(await saveAfter(elsewhere, NEW_TITLE, first())).toEqual({ error: SERIES_CHANGED, isSame: true });
    expect(requests().filter((request) => request.includes("PATCH"))).toEqual([]);
  });

  it("the first day has a new id, and the change of it is refused: the day is read by that id", async () => {
    const elsewhere = async () => {
      await change("s", hours(2, 8));
      instead = { PATCH: refuse(refusal(400)), GET: () => ({ id: MOVED, status: "cancelled" }) };
    };
    expect(await saveAfter(elsewhere, NEW_TITLE, first())).toEqual({ error: SERIES_CHANGED, isSame: true });
    expect(requests().slice(-2)).toEqual([asked("PATCH", MOVED), asked("GET", MOVED)]);
  });

  it("the series was deleted, and Google keeps only its id", async () => {
    const elsewhere = () => {
      google.calendars[CAL] = [{ id: "s", status: "cancelled" }];
      instead = { PATCH: refuse(refusal(400)), GET: () => ({ id: FIRST, status: "cancelled" }) };
    };
    const form = first();
    google.events = () => [];
    expect(await saveAfter(elsewhere, NEW_TITLE, form)).toEqual({ error: SERIES_CHANGED, isSame: true });
  });
});

describe("any other error stays as it is", () => {
  it("404 to the read before a change of the guests", async () => {
    instead = { GET: refuse(refusal(404)) };
    expect(await saveAfter(nothing, WITH_BOB)).toEqual({ error: refusal(404), isSame: true });
  });

  it.each<[AppError, Partial<EventDraft>?]>([
    [refusal(403)],
    // these may pass by themselves, and the change may be there: the next save asks
    ...[{ ...refusal(403), reason: "rateLimitExceeded" }, refusal(429), refusal(503), { kind: "network", message: "offline" } as const].map((error): [AppError, Partial<EventDraft>] => [error, { unanswered: { summary: JSON.stringify(NEW_TITLE.title) } }]),
  ])("$status $kind $reason: the day is not asked for", async (error, draft) => {
      instead = { PATCH: refuse(error) };
      expect(await saveAfter(nothing, NEW_TITLE)).toEqual({ error: { ...error, ...(draft ? { draft } : {}) }, isSame: true });
      expect(requests()).toEqual([asked("PATCH", DAY)]);
    });

  it.each<["GET" | "PATCH", string, Partial<EventDraft>]>([["PATCH", "title", NEW_TITLE], ["GET", "guests", WITH_BOB]])(
    "an event of no series is deleted (%s), the %s is saved", async (method, _, over) => {
      google.calendars[CAL] = [{ id: DAY, status: "confirmed", summary: "Dentist", attendees: [ANN], ...hours(4, 9) }];
      instead = { [method]: refuse(refusal(410)) };
      expect(await saveAfter(nothing, over)).toEqual({ error: refusal(410), isSame: true });
      expect(requests()).toEqual([asked(method, DAY)]);
    });
});

describe("the opened day is there: it is saved by one request", () => {
  it.each<[string, () => unknown]>([["nothing changed elsewhere", nothing], ["the series was renamed", () => change("s", { summary: "Pool" })], ["the day alone was moved", () => change(DAY, hours(4, 15))]])(
    "%s", async (_, elsewhere) => {
      expect(await saveAfter(elsewhere, { location: "Hall" })).toEqual({ error: undefined, isSame: false });
      expect(requests()).toEqual([asked("PATCH", DAY)]);
      expect(google.events().filter(({ location }) => location === "Hall")).toHaveLength(1);
    });
});

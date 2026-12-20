// Reading calendars and events from Google: field defaults, paging, time parsing, search and ordering
import { beforeEach, describe, expect, it, vi } from "vitest";
import { addDays } from "../lib/date";
import { FEED_ACCOUNT } from "../lib/feeds";
import {
  calendarRef,
  listAllCalendars,
  listCalendars,
  listEvents,
  laterOccurrence,
  loadSeries,
  searchEvents,
  sortByRelevance,
  splitRef,
  toCalendarEvent,
  type RawEvent,
} from "./calendar";
import { cacheKey, clearCache, markOnline, onConnectionChange, remember } from "./cache";
import { loadEvents } from "./load";
import type { Calendar, CalendarEvent, EventDraft, EventTime } from "./types";

const googleRequest = vi.hoisted(() => vi.fn());
vi.mock("./bridge", async (original) => ({ ...(await original<typeof import("./bridge")>()), googleRequest }));

beforeEach(() => {
  googleRequest.mockReset();
  clearCache();
  markOnline();
});

const ME = "me@x";
const offlineTimes = () => {
  const seen: (number | null)[] = [];
  const off = onConnectionChange((at) => seen.push(at));
  return { stop: () => (off(), seen) };
};
const denied = { kind: "google", message: "403", status: 403 };
const offline = { kind: "network", message: "" };
const CAL = calendarRef(ME, "primary");
const event = (over: Partial<RawEvent> = {}): RawEvent => ({ id: "e", start: { dateTime: "2026-11-04T09:00:00Z" }, ...over });
const read = (over: Partial<RawEvent> = {}, zone?: string) => toCalendarEvent(CAL, event(over), zone);

describe("app calendar ids", () => {
  it("an id without an account, or with an empty account, is a Google id", () => {
    expect(splitRef("primary")).toEqual({ account: "", googleId: "primary" });
    expect(splitRef(calendarRef("", "primary"))).toEqual({ account: "", googleId: "primary" });
  });
});

describe("calendar list", () => {
  it("asks for every calendar the account can read, across pages", async () => {
    googleRequest
      .mockResolvedValueOnce({ items: [{ id: "a", summary: "A", accessRole: "reader" }], nextPageToken: "p2" })
      .mockResolvedValueOnce({ items: [{ id: "b", summary: "B", accessRole: "reader" }] });
    expect((await listCalendars(ME)).map((c) => c.googleId)).toEqual(["a", "b"]);
    expect(googleRequest.mock.calls.map((c) => c.slice(0, 4))).toEqual([
      [ME, "GET", "/calendar/v3/users/me/calendarList", { minAccessRole: "reader" }],
      [ME, "GET", "/calendar/v3/users/me/calendarList", { minAccessRole: "reader", pageToken: "p2" }],
    ]);
  });

  it("fills names and colors, keeps only popup reminders, hides hidden calendars", async () => {
    googleRequest.mockResolvedValueOnce({
      items: [
        { id: "renamed", summary: "Google name", summaryOverride: "My name", accessRole: "owner", backgroundColor: "#111", foregroundColor: "#fff" },
        { id: "plain@x", accessRole: "owner", selected: true, timeZone: "Asia/Tokyo",
          defaultReminders: [{ method: "popup", minutes: 10 }, { method: "email", minutes: 30 }, { method: "popup" }, { method: "popup", minutes: 0 }] },
        { id: "hidden", summary: "Hidden", accessRole: "owner", hidden: true },
      ],
    });
    const [renamed, plain, ...rest] = await listCalendars(ME);
    expect(rest).toEqual([]);
    expect(renamed).toMatchObject({ name: "My name", color: "#111", textColor: "#fff", selected: false, defaultReminders: [] });
    expect(plain).toEqual({
      id: calendarRef(ME, "plain@x"),
      googleId: "plain@x",
      account: ME,
      name: "plain@x",
      color: "#8ab4f8",
      textColor: "#000000",
      accessRole: "owner",
      primary: false,
      selected: true,
      defaultReminders: [0, 10],
      timeZone: "Asia/Tokyo",
    });
  });

  it("a calendar is the account's own when it is its primary one or the account owns its data", async () => {
    googleRequest.mockResolvedValueOnce({
      items: [
        { id: "me@x", accessRole: "owner", primary: true },
        { id: "mine@group", accessRole: "owner", dataOwner: ME },
        { id: "kate@x", accessRole: "owner" },
        { id: "family@group", accessRole: "owner", dataOwner: "kate@x" },
      ],
    });
    const owned = (await listCalendars(ME)).map((c) => [c.googleId, c.owned]);
    expect(Object.fromEntries(owned)).toEqual({ "me@x": true, "mine@group": true, "kate@x": undefined, "family@group": undefined });
  });

  it("primary first, then own calendars, then the rest, each group by name", async () => {
    googleRequest.mockResolvedValueOnce({
      items: [
        { id: "1", summary: "Б чужой", accessRole: "reader" },
        { id: "2", summary: "Я свой", accessRole: "owner" },
        { id: "3", summary: "А чужой", accessRole: "writer" },
        { id: "4", summary: "Ю основной", accessRole: "owner", primary: true },
        { id: "5", summary: "В свой", accessRole: "owner" },
        { id: "6", summary: "Google name", summaryOverride: "Г свой", accessRole: "owner" },
      ],
    });
    expect((await listCalendars(ME)).map((c) => c.name)).toEqual(["Ю основной", "В свой", "Г свой", "Я свой", "А чужой", "Б чужой"]);
  });

  it("no accounts is not an error; all accounts failing is the first account's error", async () => {
    expect(await listAllCalendars([])).toEqual({ calendars: [], failed: [], lost: [] });
    googleRequest.mockImplementation((account: string) => Promise.reject({ kind: "network", message: account }));
    await expect(listAllCalendars(["a@x", "b@x"])).rejects.toEqual({ kind: "network", message: "a@x" });
  });

  it("all accounts failing marks the first account's refusal for a retry when another account failed only for a while", async () => {
    googleRequest.mockImplementation((account: string) =>
      Promise.reject(account === "a@x" ? { kind: "google", message: "403", status: 403 } : { kind: "network", message: "" }),
    );
    await expect(listAllCalendars(["a@x", "b@x"])).rejects.toEqual({ kind: "google", message: "403", status: 403, retry: true });
  });

  it("all accounts failing with something that is not an app error fails with an app error", async () => {
    googleRequest.mockRejectedValue(new Error("boom"));
    await expect(listAllCalendars(["a@x", "b@x"])).rejects.toMatchObject({ kind: "other", message: "boom" });
  });

  it("the age of saved calendars leaves out an account whose later page failed", async () => {
    const list = "/calendar/v3/users/me/calendarList";
    const query = { minAccessRole: "reader" };
    remember(`a@x|${cacheKey(list, query)}`, { items: [], nextPageToken: "2" }, 1000);
    remember(`b@x|${cacheKey(list, query)}`, { items: [] }, 3000);
    googleRequest.mockImplementation((account: string, _method: string, _path: string, q: Record<string, string>) =>
      Promise.reject(account === "a@x" && q.pageToken ? denied : offline));
    const banner = offlineTimes();
    expect((await listAllCalendars(["a@x", "b@x"])).cachedAt).toEqual({ "b@x": 3000 });
    expect(banner.stop()).toEqual([3000]);
  });

  it("an account that failed for another reason than sign-in is not lost", async () => {
    googleRequest.mockImplementation((account: string) =>
      account === "a@x" ? Promise.reject({ kind: "network", message: "" }) : Promise.resolve({ items: [] }),
    );
    expect(await listAllCalendars(["a@x", "b@x"])).toEqual({ calendars: [], failed: ["a@x"], temporarilyFailed: ["a@x"], lost: [] });
  });
});

describe("event times", () => {
  it("a time without an offset is read in the event's or the calendar's zone, with seconds and fractions", () => {
    const at = (dateTime: string, timeZone?: string, zone?: string) => read({ start: { dateTime, timeZone } }, zone)?.start.toISOString();
    expect(at("2026-11-04T09:00", "Asia/Tokyo")).toBe("2026-11-04T00:00:00.000Z");
    expect(at("2026-11-04T09:15:30", undefined, "Asia/Tokyo")).toBe("2026-11-04T00:15:30.000Z");
    expect(at("2026-11-04T09:15:30.25", "Asia/Tokyo")).toBe("2026-11-04T00:15:30.250Z");
    expect(at("2026-11-04T09:15:30.123456", "Asia/Tokyo")).toBe("2026-11-04T00:15:30.123Z");
    expect(at("2026-11-04T09:00:00+01:00", "Asia/Tokyo")).toBe("2026-11-04T08:00:00.000Z");
    expect(at("2026-11-04T09:00:00Z", "Asia/Tokyo")).toBe("2026-11-04T09:00:00.000Z");
    expect(read({ start: { dateTime: "2026-11-04T09:00", timeZone: "Asia/Tokyo" } })?.allDay).toBe(false);
  });

  it("an end that isn't after the start becomes the default length", () => {
    const allDay = read({ start: { date: "2026-11-04" }, end: { date: "2026-11-04" } });
    expect(allDay?.end).toEqual(new Date(2026, 10, 5));
    const timed = read({ end: { dateTime: "2026-11-04T08:00:00Z" } });
    expect(timed?.end.toISOString()).toBe("2026-11-04T09:00:00.000Z");
  });

  it("an all-day event has no time zones even if Google sends them", () => {
    const e = read({ start: { date: "2026-11-04", timeZone: "Asia/Tokyo" }, end: { date: "2026-11-05", timeZone: "Europe/London" } });
    expect(e).not.toHaveProperty("timeZone");
    expect(e).not.toHaveProperty("endTimeZone");
  });

  it("an end zone is kept only when it differs from the start zone", () => {
    const start = { dateTime: "2026-11-04T09:00:00", timeZone: "Asia/Tokyo" };
    expect(read({ start, end: { dateTime: "2026-11-04T10:00:00", timeZone: "Europe/London" } })?.endTimeZone).toBe("Europe/London");
    expect(read({ start, end: { dateTime: "2026-11-04T10:00:00", timeZone: "Asia/Tokyo" } })).not.toHaveProperty("endTimeZone");
  });

  it("a time zone name the system doesn't know falls back to the calendar's, so the event still opens", () => {
    const unknown = "Mars/Olympus";
    const e = read(
      { start: { dateTime: "2026-11-04T10:00:00", timeZone: unknown }, end: { dateTime: "2026-11-04T11:00:00", timeZone: unknown } },
      "Asia/Tokyo",
    );
    expect(e?.timeZone).toBe("Asia/Tokyo");
    expect(e).not.toHaveProperty("endTimeZone");
    expect(e?.start.toISOString()).toBe("2026-11-04T01:00:00.000Z");
    expect(read({ start: { dateTime: "2026-11-04T10:00:00Z", timeZone: unknown } }, unknown)).not.toHaveProperty("timeZone");
  });
});

describe("event fields", () => {
  it("title is trimmed, free time is marked", () => {
    expect(read({ summary: "  Йога  ", transparency: "transparent" })).toMatchObject({ title: "Йога", free: true });
    expect(read({ transparency: "opaque" })?.free).toBe(false);
  });

  it("own reminders are popup ones only, otherwise the calendar's", () => {
    const overrides = [{ method: "popup", minutes: 15 }, { method: "email", minutes: 60 }];
    expect(read({ reminders: { useDefault: false, overrides } })?.reminders).toEqual([15]);
    expect(read({ reminders: { useDefault: false } })?.reminders).toEqual([]);
    expect(read({ reminders: { useDefault: true, overrides } })?.reminders).toBe("default");
    expect(read({})?.reminders).toBe("default");
  });

  it("own reminders come nearest to the start first, whatever order Google returns", () => {
    const overrides = [45, 5, 1440, 0, 10].map((minutes) => ({ method: "popup", minutes }));
    expect(read({ reminders: { useDefault: false, overrides } })?.reminders).toEqual([0, 5, 10, 45, 1440]);
  });

  it("email reminders of the event are kept apart, so a save from the form can send them back", () => {
    const overrides = [{ method: "popup", minutes: 15 }, { method: "email", minutes: 60 }, { method: "email" }];
    expect(read({ reminders: { useDefault: false, overrides } })?.emailReminders).toEqual([60]);
    expect(read({ reminders: { useDefault: false, overrides: [{ method: "popup", minutes: 15 }] } })).not.toHaveProperty("emailReminders");
    expect(read({ reminders: { useDefault: true, overrides } })).not.toHaveProperty("emailReminders");
  });

  it("travel time is whole minutes from 1 to 24 hours", () => {
    const travel = (value?: string) =>
      read(value === undefined ? { extendedProperties: { shared: {} } } : { extendedProperties: { private: { calmTravelMinutes: value } } })?.travelMinutes;
    expect([travel("1"), travel("1440"), travel("29.6")]).toEqual([1, 1440, 30]);
    expect([travel("0"), travel("-5"), travel("1441"), travel("soon"), travel()]).toEqual([undefined, undefined, undefined, undefined, undefined]);
  });

  it("the mark to remind while Windows is quiet is read from the app's hidden field", () => {
    const marked = (value?: string) =>
      read(value === undefined ? {} : { extendedProperties: { private: { calmRemindInQuiet: value } } })?.remindInQuiet;
    expect([marked("1"), marked("0"), marked("yes"), marked()]).toEqual([true, undefined, undefined, undefined]);
  });

  it("an organizer who isn't us makes the meeting someone else's", () => {
    expect(read({ organizer: { email: "boss@x" } })?.organizerSelf).toBe(false);
    expect(read({ organizer: { email: "me@x", self: true } })?.organizerSelf).toBe(true);
    expect(read({})?.organizerSelf).toBe(true);
  });

  it("attachments without a link are dropped, the rest lose the icon", () => {
    const e = read({
      attachments: [
        { fileUrl: "", title: "broken" },
        { fileUrl: "https://drive/1", title: "", iconLink: "https://icon", mimeType: "application/pdf", fileId: "1" },
      ],
    });
    expect(e?.attachments).toEqual([{ fileUrl: "https://drive/1", title: "https://drive/1", mimeType: "application/pdf", fileId: "1" }]);
  });
});

describe("event list", () => {
  const range = { start: new Date(Date.UTC(2026, 10, 1)), end: new Date(Date.UTC(2026, 10, 8)) };

  it("asks Google for single occurrences in the range, across pages, in the calendar's zone", async () => {
    googleRequest
      .mockResolvedValueOnce({
        timeZone: "Asia/Tokyo",
        items: [event({ id: "a", start: { dateTime: "2026-11-04T09:00:00" } }), event({ id: "gone", status: "cancelled" })],
        nextPageToken: "p2",
      })
      .mockResolvedValueOnce({ timeZone: "Europe/London", items: [event({ id: "b", start: { dateTime: "2026-11-05T09:00:00" } })] })
      .mockResolvedValueOnce({});
    const events = await listEvents(calendarRef(ME, "team@x"), range);
    expect(events.map((e) => [e.id, e.start.toISOString()])).toEqual([
      ["a", "2026-11-04T00:00:00.000Z"],
      ["b", "2026-11-05T00:00:00.000Z"],
    ]);
    const query = {
      singleEvents: "true",
      orderBy: "startTime",
      timeMin: range.start.toISOString(),
      timeMax: range.end.toISOString(),
      maxResults: "2500",
    };
    expect(googleRequest.mock.calls.map((c) => c.slice(0, 4))).toEqual([
      [ME, "GET", "/calendar/v3/calendars/team%40x/events", query],
      [ME, "GET", "/calendar/v3/calendars/team%40x/events", { ...query, pageToken: "p2" }],
    ]);
    expect(await listEvents(calendarRef(ME, "empty"), range)).toEqual([]);
  });

  it("the age of saved events leaves out a calendar whose later page failed", async () => {
    const query = {
      singleEvents: "true",
      orderBy: "startTime",
      timeMin: range.start.toISOString(),
      timeMax: range.end.toISOString(),
      maxResults: "2500",
    };
    remember(`${ME}|${cacheKey("/calendar/v3/calendars/team/events", query)}`, { items: [], nextPageToken: "2" }, 1000);
    remember(`${ME}|${cacheKey("/calendar/v3/calendars/work/events", query)}`, { items: [] }, 3000);
    googleRequest.mockImplementation((_account: string, _method: string, path: string, q: Record<string, string>) =>
      Promise.reject(path.includes("team") && q.pageToken ? denied : offline));
    const calendar = (googleId: string) => ({ id: calendarRef(ME, googleId), name: googleId }) as Calendar;
    const banner = offlineTimes();
    expect((await loadEvents([calendar("team"), calendar("work")], range)).cachedAt).toEqual({ [ME]: 3000 });
    expect(banner.stop()).toEqual([3000]);
  });

  it("a subscription calendar doesn't go to Google", async () => {
    expect(await listEvents(calendarRef(FEED_ACCOUNT, "missing"), range)).toEqual([]);
    expect((await searchEvents(calendarRef(FEED_ACCOUNT, "missing"), "йога", new Date())).events).toEqual([]);
    expect(googleRequest).not.toHaveBeenCalled();
  });
});

describe("search", () => {
  it("asks Google for 2500 occurrences two years around now and reads them in the calendar's zone", async () => {
    const now = new Date(Date.UTC(2026, 10, 4));
    googleRequest.mockResolvedValueOnce({
      timeZone: "Asia/Tokyo",
      items: [event({ id: "a", start: { dateTime: "2026-11-04T09:00:00" } }), event({ id: "gone", status: "cancelled" })],
    });
    const { events: found, completeBefore } = await searchEvents(calendarRef(ME, "team@x"), "йога", now);
    expect(completeBefore).toBeUndefined();
    expect(found.map((e) => [e.id, e.start.toISOString()])).toEqual([["a", "2026-11-04T00:00:00.000Z"]]);
    expect(googleRequest).toHaveBeenCalledWith(ME, "GET", "/calendar/v3/calendars/team%40x/events", {
      q: "йога",
      singleEvents: "true",
      orderBy: "startTime",
      // two years each way in local days: a daylight saving change in between shifts the edge by an hour
      timeMin: addDays(now, -730).toISOString(),
      timeMax: addDays(now, 730).toISOString(),
      maxResults: "2500",
    }, undefined);
    googleRequest.mockResolvedValueOnce({});
    expect((await searchEvents(CAL, "йога", now)).events).toEqual([]);
  });

  it("reads on while Google gives a page token: a short or empty page is not the end", async () => {
    googleRequest
      .mockResolvedValueOnce({ nextPageToken: "p2", items: [] })
      .mockResolvedValueOnce({ nextPageToken: "p3", items: [event({ id: "a" })] })
      .mockResolvedValueOnce({ items: [event({ id: "b", start: { dateTime: "2026-11-05T09:00:00Z" } })] });
    const { events, completeBefore } = await searchEvents(CAL, "йога", new Date(Date.UTC(2026, 10, 4)));
    expect(events.map((e) => e.id)).toEqual(["a", "b"]);
    expect(completeBefore).toBeUndefined();
    expect(googleRequest.mock.calls.map((c) => c[3].pageToken)).toEqual([undefined, "p2", "p3"]);
  });

  it("stops at 2500 matches: they are complete only before the last one", async () => {
    const items = Array.from({ length: 2500 }, (_, i) => event({ id: `e${i}`, start: { dateTime: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString() } }));
    googleRequest.mockResolvedValueOnce({ nextPageToken: "p2", items });
    const { events, completeBefore } = await searchEvents(CAL, "йога", new Date(Date.UTC(2026, 10, 4)));
    expect(events).toHaveLength(2500);
    expect(completeBefore).toEqual(new Date(Date.UTC(2026, 0, 1, 0, 2499)));
    expect(googleRequest).toHaveBeenCalledTimes(1);
  });

  it("stops after ten pages: with nothing found by then no match is complete", async () => {
    const now = new Date(Date.UTC(2026, 10, 4));
    googleRequest.mockResolvedValue({ nextPageToken: "more", items: [] });
    expect(await searchEvents(CAL, "йога", now)).toEqual({ events: [], completeBefore: addDays(now, -730) });
    expect(googleRequest).toHaveBeenCalledTimes(10);
  });

  it("a cut at an all-day event is complete only before its midnight in the calendar's zone, when that comes first", async () => {
    const cutAt = async (timeZone: string, last: RawEvent) => {
      googleRequest.mockReset().mockResolvedValue({ nextPageToken: "more", timeZone, items: [last] });
      return (await searchEvents(CAL, "йога", new Date(Date.UTC(2026, 10, 4)))).completeBefore;
    };
    const allDay = event({ id: "d", start: { date: "2027-03-10" }, end: { date: "2027-03-11" } });
    expect(await cutAt("", allDay)).toEqual(new Date(2027, 2, 10));
    expect(await cutAt("Pacific/Kiritimati", allDay)).toEqual(new Date(Date.UTC(2027, 2, 9, 10)));
    expect(await cutAt("Etc/GMT+12", allDay)).toEqual(new Date(2027, 2, 10));
    expect(await cutAt("Pacific/Kiritimati", event({ id: "t", start: { dateTime: "2027-03-10T12:00:00Z" } }))).toEqual(new Date(Date.UTC(2027, 2, 10, 12)));
    expect(await cutAt("Etc/GMT+12", event({ id: "t", start: { dateTime: "2027-03-10T12:00:00Z" } }))).toEqual(new Date(2027, 2, 10));
    const lateEvening = new Date(Date.UTC(2027, 2, 10, 23));
    const nextLocalMidnight = new Date(2027, 2, 11);
    expect(await cutAt("Etc/GMT+12", event({ id: "t", start: { dateTime: lateEvening.toISOString() } }))).toEqual(
      nextLocalMidnight < lateEvening ? nextLocalMidnight : lateEvening,
    );
  });

  it("upcoming results first, nearest first; then past ones, newest first", () => {
    const now = new Date(Date.UTC(2026, 10, 4, 12));
    const ev = (id: string, startH: number, endH: number) =>
      ({ id, start: new Date(Date.UTC(2026, 10, 4, startH)), end: new Date(Date.UTC(2026, 10, 4, endH)) }) as CalendarEvent;
    const events = [ev("old", 1, 2), ev("later", 15, 16), ev("endsNow", 11, 12), ev("recent", 9, 10), ev("soon", 13, 14)];
    expect(sortByRelevance(events, now).map((e) => e.id)).toEqual(["endsNow", "soon", "later", "recent", "old"]);
  });
});

describe("series rule", () => {
  it("comes with the series start; a master event without a rule has an empty one", async () => {
    const start = { dateTime: "2026-11-04T09:00:00+01:00" };
    googleRequest.mockResolvedValueOnce({ id: "m" }).mockResolvedValueOnce({ id: "m", recurrence: ["RRULE:FREQ=DAILY"], start });
    expect(await loadSeries(CAL, "m")).toEqual({ recurrence: [], start: null });
    expect(await loadSeries(CAL, "m")).toEqual({ recurrence: ["RRULE:FREQ=DAILY"], start });
    expect(googleRequest).toHaveBeenCalledWith(ME, "GET", "/calendar/v3/calendars/primary/events/m", undefined, undefined);
  });

  describe("an occurrence after the series' first one", () => {
    const first = { dateTime: "2026-11-04T09:00:00+01:00" };
    const draft = (originalStart?: EventTime, over: Partial<EventDraft> = {}): EventDraft => ({
      calendarId: CAL, title: "", allDay: false, startDate: "2026-11-11", startTime: "09:00", endDate: "2026-11-11", endTime: "10:00",
      location: "", description: "", recurrence: [], recurringEventId: "m", originalStart, ...over,
    });

    it("is told by its place in the series, wherever it was moved", () => {
      expect(laterOccurrence(draft({ dateTime: "2026-11-11T09:00:00+01:00" }), first)).toBe(true);
      expect(laterOccurrence(draft({ dateTime: "2026-11-11T09:00:00+01:00" }, { startDate: "2026-11-01" }), first)).toBe(true);
      expect(laterOccurrence(draft({ dateTime: "2026-11-04T09:00:00+01:00" }, { startDate: "2026-11-20" }), first)).toBe(false);
      expect(laterOccurrence(draft(), first)).toBe(false);
      expect(laterOccurrence(draft({ dateTime: "2026-11-11T09:00:00+01:00" }), null)).toBe(false);
    });

    it("of an all-day series is told by its date", () => {
      const allDay = (date: string) => draft({ date }, { allDay: true });
      expect(laterOccurrence(allDay("2026-11-05"), { date: "2026-11-04" })).toBe(true);
      expect(laterOccurrence(allDay("2026-11-04"), { date: "2026-11-04" })).toBe(false);
    });

    it("reads a time without an offset in the series' zone on both sides, whatever zone the form shows", () => {
      const floating = { dateTime: "2026-11-04T09:00:00" };
      expect(laterOccurrence(draft(floating, { timeZone: "Pacific/Kiritimati" }), floating)).toBe(false);
      expect(laterOccurrence(draft(floating, { timeZone: "Pacific/Pago_Pago" }), floating)).toBe(false);
      expect(laterOccurrence(draft(floating, { timeZone: "Pacific/Pago_Pago" }), { ...floating, timeZone: "Pacific/Kiritimati" })).toBe(false);
      const eventZone = { zone: "Pacific/Kiritimati", start: new Date(), end: new Date() };
      expect(laterOccurrence(draft(floating, { timeZone: "Pacific/Pago_Pago", originalTimes: eventZone }), floating)).toBe(false);
      const westZone = { ...eventZone, zone: "Pacific/Pago_Pago" };
      expect(laterOccurrence(draft(floating, { timeZone: "Pacific/Kiritimati", originalTimes: westZone }), floating)).toBe(false);
    });
  });
});

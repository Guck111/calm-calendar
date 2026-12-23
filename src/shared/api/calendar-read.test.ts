// Reading calendars and events from Google: field defaults, paging, time parsing, search and ordering
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addDays } from "@/shared/lib/date";
import { FEED_ACCOUNT } from "@/shared/lib/feeds";
import { calendarRef, splitRef } from "./ref";
import { listAllCalendars, listCalendars, listEvents, searchEvents, sortByRelevance } from "./calendar";
import { laterOccurrence, seriesRule } from "./series/plan";
import { loadSeries } from "./series/read";
import { toCalendarEvent, type RawEvent } from "./google-events";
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
  it("of an account Google refused for too many requests tells when to ask again, unless another failed otherwise", async () => {
    const answers: Record<string, object> = { "b@x": { kind: "paused", message: "", retryIn: 60_000 }, "c@x": denied, "d@x": offline };
    googleRequest.mockImplementation((account: string) => (answers[account] ? Promise.reject(answers[account]) : Promise.resolve({ items: [] })));
    expect(await listAllCalendars(["a@x", "b@x", "c@x"])).toMatchObject({ temporarilyFailed: ["b@x"], retryIn: 60_000 });
    expect((await listAllCalendars(["a@x", "b@x", "d@x"])).retryIn).toBeUndefined();
  });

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

  it("an account that failed with nothing to tell why is not lost, and the others still show", async () => {
    googleRequest.mockImplementation((account: string) => (account === "a@x" ? Promise.reject(null) : Promise.resolve({ items: [] })));
    expect(await listAllCalendars(["a@x", "b@x"])).toEqual({ calendars: [], failed: ["a@x"], lost: [] });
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
    expect(read({ start: { dateTime: "2026-11-04T09:00", timeZone: "Mars/Base" } })?.start).toEqual(new Date(2026, 10, 4, 9));
    expect(read({ start: { dateTime: "+012026-11-04T09:00" } })?.start.getFullYear()).toBe(12026);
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

  describe("a week paged past without a request of its own", () => {
    const path = "/calendar/v3/calendars/primary/events";
    const asked = { singleEvents: "true", orderBy: "startTime", timeMin: range.start.toISOString(), timeMax: range.end.toISOString(), maxResults: "2500" };
    const around = { ...asked, timeMin: addDays(range.start, -14).toISOString(), timeMax: addDays(range.end, 14).toISOString() };
    const at = (id: string, start: Date, end: Date): RawEvent => ({ id, start: { dateTime: start.toISOString() }, end: { dateTime: end.toISOString() } });
    const hour = (date: Date, hours: number) => new Date(date.getTime() + hours * 3_600_000);
    const key = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const save = (query: Record<string, string>, body: object, time = 1000, where = path) => remember(`${ME}|${cacheKey(where, query)}`, body, time);
    beforeEach(() => void googleRequest.mockRejectedValue(offline));

    it("shows its own events without a network, from the saved answer it was a part of", async () => {
      const { start, end } = range;
      save(around, { items: [
        at("ended", hour(start, -1), start), at("over the start", hour(start, -1), hour(start, 1)), at("no length", start, start),
        at("inside", hour(start, 30), hour(start, 31)), at("over the end", hour(end, -1), hour(end, 1)), at("later", end, hour(end, 1)),
        { id: "whole day", start: { date: key(start) }, end: { date: key(addDays(start, 1)) } },
        { id: "day before", start: { date: key(addDays(start, -1)) }, end: { date: key(start) } },
        { id: "no end", start: { dateTime: hour(start, 5).toISOString() } }, { id: "cancelled", status: "cancelled" },
      ] });
      const banner = offlineTimes();
      expect((await loadEvents([{ id: CAL } as Calendar], range)).events.map((e) => e.id).sort())
        .toEqual(["inside", "no end", "no length", "over the end", "over the start", "whole day"]);
      expect(banner.stop()).toEqual([1000]);
    });

    it.each([["starts", { ...asked, timeMax: around.timeMax }], ["ends", { ...asked, timeMin: around.timeMin }]])("is found in an answer that %s with it", async (_, query) => {
      save(query, { items: [at("x", hour(range.start, 3), hour(range.start, 4))] });
      expect((await listEvents(CAL, range)).map((e) => e.id)).toEqual(["x"]);
    });

    it("is looked for without a second request, and does not count as an answer of Google", async () => {
      save(asked, { items: [at("own", hour(range.start, 3), hour(range.start, 4))] });
      const read = { start: addDays(range.start, -14), end: addDays(range.end, 14) };
      const loaded = await loadEvents([{ id: CAL, account: ME } as Calendar], range, {}, { read });
      expect(loaded.events.map((e) => e.id)).toEqual(["own"]);
      expect(loaded.cachedAt).toEqual({ [ME]: 1000 });
      expect(loaded.answers?.[CAL]).toEqual({ range, events: loaded.events, asked: 1000 });
      expect(googleRequest).toHaveBeenCalledTimes(1);
      save(around, { items: [] });
      expect((await loadEvents([{ id: CAL, account: ME } as Calendar], range, {}, { read })).answers?.[CAL]).toEqual({ range: read, events: [], asked: 1000 });
      clearCache();
      await expect(loadEvents([{ id: CAL, account: ME } as Calendar], range, {}, { read })).rejects.toEqual(offline);
      googleRequest.mockResolvedValue({ items: [] });
      expect((await loadEvents([{ id: CAL, account: ME } as Calendar], range)).answers?.[CAL]?.at).toEqual(expect.any(Number));
    });

    it("gives way to what is on screen: a change saved just before the network was lost is not in it", async () => {
      save(asked, { items: [at("before the change", hour(range.start, 3), hour(range.start, 4))] });
      const calendars = [{ id: CAL, account: ME } as Calendar];
      const changed = { range, events: [{ id: "changed", start: hour(range.start, 5), end: hour(range.start, 6) } as CalendarEvent], at: 7 };
      const read = { start: addDays(range.start, -14), end: addDays(range.end, 14) };
      for (const reading of [{}, { read }]) {
        const loaded = await loadEvents(calendars, range, { [CAL]: changed }, reading);
        expect(loaded.events.map((e) => e.id)).toEqual(["changed"]);
        expect(loaded).toMatchObject({ cachedAt: { [ME]: 1000 }, failed: [], answers: { [CAL]: { ...changed, at: undefined } } });
      }
      // the label is as old as the events shown, and stays so
      let times = offlineTimes();
      const first = await loadEvents(calendars, range, { [CAL]: { ...changed, asked: 500 } });
      expect(first.cachedAt).toEqual({ [ME]: 500 });
      expect(times.stop().at(-1)).toBe(500);
      // Google is there and does not answer: that is not "Offline"
      markOnline();
      times = offlineTimes();
      googleRequest.mockRejectedValue({ kind: "unavailable", message: "" });
      await loadEvents(calendars, range, { [CAL]: { ...changed, asked: 500 } });
      expect(times.stop()).toEqual([]);
      googleRequest.mockRejectedValue(offline);
      expect((await loadEvents(calendars, range, first.answers)).cachedAt).toEqual({ [ME]: 500 });
      const otherWeek = { start: addDays(range.start, 7), end: addDays(range.end, 7) };
      expect((await loadEvents(calendars, range, { [CAL]: { ...changed, range: otherWeek } })).events.map((e) => e.id)).toEqual(["before the change"]);
    });

    it("a lost second page is not made up for with it: the first page came from Google", async () => {
      save(around, { items: [at("a", hour(range.start, 3), hour(range.start, 4))] });
      googleRequest.mockImplementation((_account: string, _method: string, _path: string, query: Record<string, string>) =>
        query.pageToken ? Promise.reject(offline) : Promise.resolve({ items: [at("a", hour(range.start, 3), hour(range.start, 4))], nextPageToken: "p2" }));
      await expect(listEvents(CAL, range)).rejects.toEqual(offline);
    });

    it("takes the newest of such answers, its own one too", async () => {
      const ids = async () => (await listEvents(CAL, range)).map((e) => e.id);
      const one = (id: string) => ({ items: [at(id, hour(range.start, 3), hour(range.start, 4))] });
      save(around, one("old"), 1000);
      save({ ...around, timeMax: addDays(range.end, 20).toISOString() }, one("new"), 2000);
      expect(await ids()).toEqual(["new"]);
      save(asked, one("own"), 500);
      expect(await ids()).toEqual(["new"]);
      save(asked, one("own"), 2000);
      expect(await ids()).toEqual(["own"]);
    });

    it("takes an older whole one when the network was lost between the pages of the newest, not when all its pages are there", async () => {
      const calendars = [{ id: CAL, account: ME } as Calendar];
      const shown = async () => (await loadEvents(calendars, range)).events.map((e) => e.id);
      save(around, { items: [at("whole", hour(range.start, 3), hour(range.start, 4))] }, 1000);
      googleRequest.mockImplementation((_account: string, _method: string, _path: string, query: Record<string, string>) =>
        query.pageToken ? Promise.reject(offline) : Promise.resolve({ items: [at("first page", hour(range.start, 3), hour(range.start, 4))], nextPageToken: "2" }));
      expect(await shown()).toEqual(["whole"]);
      googleRequest.mockRejectedValue(offline);
      expect(await shown()).toEqual(["whole"]);
      save({ ...asked, pageToken: "2" }, { items: [at("second", hour(range.start, 5), hour(range.start, 6))], nextPageToken: "3" }, 3000);
      expect(await shown()).toEqual(["whole"]);
      save({ ...asked, pageToken: "3" }, { items: [at("third", hour(range.start, 7), hour(range.start, 8))] }, 3000);
      expect(await shown()).toEqual(["first page", "second", "third"]);
    });

    describe("of a meeting moved in Google", () => {
      const calendars = [{ id: CAL, account: ME } as Calendar];
      const read = { start: addDays(range.start, -14), end: addDays(range.end, 14) };
      afterEach(() => void vi.useRealTimers());
      const online = async (day: number, startsAt: number, step: object) => {
        vi.setSystemTime(addDays(range.start, day));
        googleRequest.mockResolvedValue({ items: [at("meeting", hour(range.start, startsAt), hour(range.start, startsAt + 1))] });
        await loadEvents(calendars, range, {}, step);
      };

      it.each([
        ["a refresh, as every read of version 0.20.7 was, then a step to the week", {}, { read }],
        ["a step to the week, then a refresh", { read }, {}],
      ])("shows the time that came last, in the week and after a step: %s", async (_, first, second) => {
        vi.useFakeTimers({ toFake: ["Date"] });
        await online(-4, 9, first);
        await online(-3, 15, second);
        googleRequest.mockRejectedValue(offline);
        for (const step of [{}, { read }]) {
          const { events, cachedAt } = await loadEvents(calendars, range, {}, step);
          expect(events.map((e) => e.start)).toEqual([hour(range.start, 15)]);
          expect(cachedAt).toEqual({ [ME]: addDays(range.start, -3).getTime() });
        }
      });
    });

    it("finds a week in a longer answer of several pages, once all of them are saved, as old as the oldest", async () => {
      const calendars = [{ id: CAL, account: ME } as Calendar];
      const read = { start: addDays(range.start, -14), end: addDays(range.end, 14) };
      const shown = async (step: object) => {
        const { events, cachedAt } = await loadEvents(calendars, range, {}, step);
        return [events.map((e) => e.id), cachedAt?.[ME]];
      };
      save(asked, { items: [at("old", hour(range.start, 1), hour(range.start, 2))] }, 1000);
      save(around, { items: [at("first page", hour(range.start, 3), hour(range.start, 4))], nextPageToken: "2" }, 3000);
      expect(await shown({})).toEqual([["old"], 1000]);
      save({ ...around, pageToken: "2" }, { items: [at("second", hour(range.start, 5), hour(range.start, 6)), at("later", hour(range.end, 5), hour(range.end, 6))] }, 2000);
      for (const step of [{}, { read }]) expect(await shown(step)).toEqual([["first page", "second"], 2000]);
      // the last days of a period no answer has whole
      const past = { start: addDays(range.start, -100), end: range.end };
      const { answers } = await loadEvents(calendars, past, {}, { needed: range.start });
      expect(answers?.[CAL]?.events.map((e) => e.id)).toEqual(["first page", "second"]);
    });

    it("saved while the clock of the computer was ahead gives way to any other", async () => {
      const calendars = [{ id: CAL, account: ME } as Calendar];
      const one = (id: string) => ({ items: [at(id, hour(range.start, 3), hour(range.start, 4))] });
      const shown = async () => (await loadEvents(calendars, range)).events.map((e) => e.id);
      const ahead = Date.now() + 2 * 86_400_000;
      save(around, one("ahead"), ahead);
      expect(await shown()).toEqual(["ahead"]);
      save(asked, one("own"), 1000);
      expect(await shown()).toEqual(["own"]);
      save(asked, one("own ahead"), ahead);
      save(around, one("since"), 1000);
      expect(await shown()).toEqual(["since"]);
    });

    it("an empty one counts as none: the failure is told as it is", async () => {
      save(asked, null as never);
      await expect(listEvents(CAL, range)).rejects.toEqual(offline);
      save(around, { items: [at("whole", hour(range.start, 3), hour(range.start, 4))] });
      expect((await listEvents(CAL, range)).map((e) => e.id)).toEqual(["whole"]);
    });

    it("does not take an answer for another period, calendar or search, nor a part of one", async () => {
      const body = { items: [at("x", hour(range.start, 3), hour(range.start, 4))] };
      save({ ...around, timeMin: hour(range.start, 1).toISOString() }, body);
      save({ ...around, timeMax: hour(range.end, -1).toISOString() }, body);
      save(around, body, 1000, "/calendar/v3/calendars/team/events");
      save({ ...around, q: "yoga" }, body);
      save({ iCalUID: "x" }, body);
      save({ ...around, pageToken: "2" }, body);
      save({ ...around, maxResults: "2" }, { ...body, nextPageToken: "2" });
      await expect(listEvents(CAL, range)).rejects.toEqual(offline);
      save(around, {});
      expect(await listEvents(CAL, range)).toEqual([]);
    });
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

  it("of an all-day event on the 4th is read on the 4th in a zone on either side of the computer's", () => {
    for (const zone of ["Pacific/Kiritimati", "Pacific/Pago_Pago"]) {
      const recurrence = ["RRULE:FREQ=MONTHLY;BYMONTHDAY=4"];
      const draft: EventDraft = {
        calendarId: CAL, title: "", allDay: true, startDate: "2026-11-04", startTime: "09:00", endDate: "2026-11-04", endTime: "10:00", timeZone: zone,
        location: "", description: "", recurrence, originalRecurrence: recurrence, recurringEventId: "m", originalStart: { date: "2026-11-04" },
      };
      expect(seriesRule(draft)).toMatchObject({ rule: { freq: "MONTHLY" }, start: new Date(2026, 10, 4) });
    }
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

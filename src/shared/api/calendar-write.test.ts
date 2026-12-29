// Writing to Google: request bodies, only changed fields, series edits and deletions, invitation responses
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bodyBaseline, draftFromJson, draftToBody, type RawEvent } from "./google-events";
import { triedAgainLater } from "./bridge";
import { calendarRef } from "./ref";
import { deleteOccurrence, onlyCopiesFailed } from "./event-delete";
import { followingRecurrence, laterOccurrence, occurrenceStart, planFollowing, type FollowingPlan } from "./series/plan";
import { moveEvent, patchEvent, saveEditedEvent, saveEvent, sendsNothing } from "./event-save";
import { myResponse, respondToEvent, withResponse } from "./attendance";
import { setCurrent } from "./active-account";
import type { AppError, Attendee, CalendarEvent, DayAnswers, EventDraft, MeetingCopy, Scope } from "./types";
import { forgetMovesOfOthers } from "./write-queue";
import { t } from "@/shared/i18n";
import { excludedTimes } from "@/shared/lib/rrule";

const googleRequest = vi.hoisted(() => vi.fn());
vi.mock("./bridge", async (original) => ({ ...(await original<typeof import("./bridge")>()), googleRequest }));
const logError = vi.hoisted(() => vi.fn());
vi.mock("@/shared/lib/log", async (original) => ({ ...(await original<typeof import("@/shared/lib/log")>()), logError }));

beforeEach(() => {
  forgetMovesOfOthers([]);
  logError.mockReset();
  googleRequest.mockReset();
  googleRequest.mockResolvedValue({ id: "created" });
});
afterEach(() => vi.unstubAllGlobals());

const ME = "me@x";
const PRIMARY = calendarRef(ME, "primary");
const EVENTS = "/calendar/v3/calendars/primary/events";
const GUEST = { email: "guest@x" };

const draft = (over: Partial<EventDraft> = {}): EventDraft => ({
  calendarId: PRIMARY,
  title: "Встреча",
  allDay: false,
  startDate: "2026-11-04",
  startTime: "09:00",
  endDate: "2026-11-04",
  endTime: "10:00",
  timeZone: "UTC",
  location: "",
  description: "",
  recurrence: [],
  ...over,
});

/** [method, path, query, body] of every request */
const requests = () => googleRequest.mock.calls.map(([, method, path, query, body]) => [method, path, query, body]);

describe("request body", () => {
  it("trims text and leaves alone what the form didn't touch", () => {
    const body = draftToBody(draft({ title: " T ", location: "  Зал ", description: "\nОписание\n" }));
    expect(body).toEqual({
      summary: "T",
      location: "Зал",
      description: "Описание",
      start: { dateTime: "2026-11-04T09:00:00.000Z", timeZone: "UTC", date: null },
      end: { dateTime: "2026-11-04T10:00:00.000Z", timeZone: "UTC", date: null },
    });
  });

  it("a draft that was on the disk keeps the second of the two hours when the clocks go back", () => {
    const originalTimes = { zone: "America/New_York", start: new Date("2026-11-01T06:30:00Z"), end: new Date("2026-11-01T07:30:00Z") };
    const day = { startDate: "2026-11-01", startTime: "01:30", endDate: "2026-11-01", endTime: "02:30", timeZone: "America/New_York" };
    const read = draftFromJson(JSON.parse(JSON.stringify(draft({ ...day, originalTimes }))));
    expect(draftToBody(read).start).toEqual({ dateTime: "2026-11-01T06:30:00.000Z", timeZone: "America/New_York", date: null });
  });

  it("no travel time is written as zero, not left alone", () => {
    expect(draftToBody(draft({ travelMinutes: 0 })).extendedProperties).toEqual({ private: { calmTravelMinutes: "0" } });
  });

  it("the mark to remind while Windows is quiet goes to the app's hidden field next to travel time", () => {
    expect(draftToBody(draft({ remindInQuiet: true })).extendedProperties).toEqual({ private: { calmRemindInQuiet: "1" } });
    expect(draftToBody(draft({ remindInQuiet: false, travelMinutes: 15 })).extendedProperties).toEqual({
      private: { calmTravelMinutes: "15", calmRemindInQuiet: "0" },
    });
    expect(draftToBody(draft())).not.toHaveProperty("extendedProperties");
  });

  it("guests go without extra fields", () => {
    const guests = [
      { email: "a@x", displayName: "Аня", responseStatus: "accepted" as const, optional: true, self: true },
      { email: "b@x", optional: false, additionalGuests: 2 },
    ];
    expect(draftToBody(draft({ guests })).attendees).toEqual([
      { email: "a@x", displayName: "Аня", responseStatus: "accepted", optional: true },
      { email: "b@x", additionalGuests: 2 },
    ]);
  });

  it("adding a guest keeps the note and the extra guests the other guests gave", async () => {
    const opened = draft({ id: "e", guests: [{ email: "guest@example.com", comment: "I'll bring colleagues", additionalGuests: 2 }, { email: "b@x" }] });
    googleRequest.mockImplementation(async (_account, method: string) => (method === "GET" ? { attendees: opened.guests } : {}));
    await saveEvent({ ...opened, baseline: bodyBaseline(opened), guests: [...(opened.guests ?? []), { email: "new@x" }] });
    expect(requests().find(([method]) => method === "PATCH")?.[3]).toStrictEqual({
      attendees: [{ email: "guest@example.com", comment: "I'll bring colleagues", additionalGuests: 2 }, { email: "b@x" }, { email: "new@x" }],
    });
  });

  it("calendar color resets the event's color only for an existing event", () => {
    expect(draftToBody(draft({ colorId: "5" }))).toHaveProperty("colorId", "5");
    expect(draftToBody(draft({ colorId: "", id: "e" }))).toHaveProperty("colorId", null);
    expect(draftToBody(draft({ colorId: "" }))).not.toHaveProperty("colorId");
    expect(draftToBody(draft({ id: "e" }))).not.toHaveProperty("colorId");
  });

  it("a new video meeting gets a fresh request id, with or without crypto.randomUUID", () => {
    const requestId = () =>
      (draftToBody(draft({ addMeet: true })).conferenceData as { createRequest: { requestId: string; conferenceSolutionKey: unknown } })
        .createRequest;
    const first = requestId();
    expect(first.conferenceSolutionKey).toEqual({ type: "hangoutsMeet" });
    expect(first.requestId).not.toBe(requestId().requestId);
    vi.stubGlobal("crypto", { randomUUID: () => "uuid-1" });
    expect(requestId().requestId).toBe("uuid-1");
    vi.stubGlobal("crypto", {});
    expect(requestId().requestId).toMatch(/^[0-9a-z]+-[0-9a-z]+$/);
    vi.stubGlobal("crypto", undefined);
    expect(requestId().requestId).toMatch(/^[0-9a-z]+-[0-9a-z]+$/);
  });
});

describe("reminders in the request body", () => {
  const sent = (over: Partial<EventDraft>) => draftToBody(draft(over)).reminders;

  it("the times chosen in the form go as popup reminders of the event", () => {
    expect(sent({ reminders: [10, 1440] })).toEqual({
      useDefault: false,
      overrides: [{ method: "popup", minutes: 10 }, { method: "popup", minutes: 1440 }],
    });
  });

  it("no reminder is an empty list, not the calendar's default", () => {
    expect(sent({ reminders: [] })).toEqual({ useDefault: false, overrides: [] });
  });

  it("the same time twice is sent once", () => {
    expect(sent({ reminders: [10, 30, 10] })).toEqual({
      useDefault: false,
      overrides: [{ method: "popup", minutes: 10 }, { method: "popup", minutes: 30 }],
    });
  });

  it("email reminders set in Google go back with the popup ones", () => {
    expect(sent({ reminders: [10], emailReminders: [60] })).toEqual({
      useDefault: false,
      overrides: [{ method: "popup", minutes: 10 }, { method: "email", minutes: 60 }],
    });
    expect(sent({ reminders: [], emailReminders: [60] })).toEqual({ useDefault: false, overrides: [{ method: "email", minutes: 60 }] });
  });

  it("as in the calendar: an existing event drops its own reminders, a new one sends nothing", () => {
    expect(sent({ id: "e", reminders: "default", emailReminders: [60] })).toEqual({ useDefault: true, overrides: null });
    expect(draftToBody(draft({ reminders: "default" }))).not.toHaveProperty("reminders");
  });

  it("a draft without the field leaves the reminders alone", () => {
    expect(draftToBody(draft({ id: "e" }))).not.toHaveProperty("reminders");
  });

  it("an untouched field is not sent; a changed one goes alone", async () => {
    const opened = draft({ id: "e", reminders: [10] });
    const baseline = bodyBaseline(opened);
    await saveEvent({ ...opened, baseline });
    expect(googleRequest).not.toHaveBeenCalled();
    await saveEvent({ ...opened, baseline, reminders: [30] });
    expect(requests()).toEqual([
      ["PATCH", `${EVENTS}/e`, undefined, { reminders: { useDefault: false, overrides: [{ method: "popup", minutes: 30 }] } }],
    ]);
  });

  it("a drag does not send them", async () => {
    await moveEvent({ ...draft({ reminders: [10] }), id: "e" });
    expect(Object.keys(requests()[0][3] as object).sort()).toEqual(["end", "start"]);
  });

  it("a new event with its own reminders is created with them", async () => {
    await saveEvent(draft({ reminders: [0] }));
    expect(requests()[0][3]).toMatchObject({ reminders: { useDefault: false, overrides: [{ method: "popup", minutes: 0 }] } });
  });
});

describe("saving an event", () => {
  it("a new event with a rule becomes a series; guests, attachments and Meet change the query", async () => {
    const attachments = [{ fileUrl: "https://drive/1", title: "План" }];
    await saveEvent(
      draft({ recurrence: ["RRULE:FREQ=DAILY"], guests: [GUEST], addMeet: true, attachments, attachmentsChanged: true }),
    );
    const [[method, path, query, body]] = requests();
    expect([method, path, query]).toEqual(["POST", EVENTS, { conferenceDataVersion: "1", supportsAttachments: "true", sendUpdates: "all" }]);
    expect(body).toMatchObject({ recurrence: ["RRULE:FREQ=DAILY"], attachments, attendees: [GUEST] });
  });

  it("a new event is not told as a new series split from another, also when it repeats", async () => {
    expect(await saveEditedEvent(draft())).toBeUndefined();
    expect(await saveEditedEvent(draft({ recurrence: ["RRULE:FREQ=DAILY"] }))).toBeUndefined();
  });

  it("attachments are sent only when the list was changed; only our own address is not a guest", async () => {
    await saveEvent(draft({ attachments: [{ fileUrl: "https://drive/1", title: "План" }], guests: [{ email: ME, self: true }] }));
    await saveEvent(draft({ attachmentsChanged: true }));
    expect(requests().map(([, , query, body]) => [query, body])).toEqual([
      [undefined, expect.not.objectContaining({ attachments: expect.anything() })],
      [undefined, expect.not.objectContaining({ attachments: expect.anything() })],
    ]);
  });

  it("one occurrence of a series is saved by itself, without a rule", async () => {
    const occurrence = draft({ id: "s_1", recurringEventId: "s", recurrence: ["RRULE:FREQ=DAILY"] });
    await saveEvent(occurrence, "this");
    expect(requests()).toEqual([["PATCH", `${EVENTS}/s_1`, undefined, expect.not.objectContaining({ recurrence: expect.anything() })]]);
  });

  it("a regular event saved with 'following' is a regular save", async () => {
    await saveEvent(draft({ id: "e" }), "following");
    expect(requests().map(([method, path]) => [method, path])).toEqual([["PATCH", `${EVENTS}/e`]]);
  });

  it("only changed fields are sent; start and end always go together", async () => {
    const opened = draft({ id: "e" });
    const baseline = bodyBaseline(opened);
    await saveEvent({ ...opened, baseline });
    expect(googleRequest).not.toHaveBeenCalled();

    await saveEvent({ ...opened, baseline, title: "Новое" });
    await saveEvent({ ...opened, baseline, startTime: "09:30" });
    expect(requests().map(([, , , body]) => Object.keys(body as object).sort())).toEqual([["summary"], ["end", "start"]]);
  });

  it("tells a save of an event that sends nothing to Google from one that sends something", async () => {
    const opened = draft({ id: "e" });
    const unchanged = { ...opened, baseline: bodyBaseline(opened) };
    const series = master();
    const saves: [EventDraft, Scope][] = [
      [unchanged, "this"],
      [unchanged, "following"],
      [{ ...unchanged, title: "Новое" }, "this"],
      [{ ...unchanged, originalCalendarId: PRIMARY, calendarId: calendarRef(ME, "sport") }, "this"],
      [opened, "this"],
      [{ ...occurrence(series), baseline: bodyBaseline(occurrence(series)) }, "this"],
      [{ ...occurrence(series), baseline: bodyBaseline(occurrence(series)) }, "following"],
      [{ ...occurrence(series, "2026-11-04"), baseline: bodyBaseline(occurrence(series, "2026-11-04")) }, "following"],
      [{ ...occurrence(series), baseline: bodyBaseline(occurrence(series)), recurrence: ["RRULE:FREQ=DAILY"] }, "following"],
      [{ ...occurrence(series), baseline: bodyBaseline(occurrence(series)), title: "New title" }, "following"],
      [{ ...occurrence(series), baseline: bodyBaseline(occurrence(series)), originalCalendarId: PRIMARY, calendarId: calendarRef(ME, "sport") }, "this"],
      [{ ...unchanged, originalCalendarId: PRIMARY, calendarId: calendarRef(ME, "sport") }, "following"],
      [{ ...occurrence(series), baseline: bodyBaseline(occurrence(series)), creation: { id: "made", calendarId: PRIMARY, tried: [] } }, "following"],
    ];
    const sent = [];
    for (const [shown, scope] of saves) {
      googleRequest.mockReset();
      google(series);
      await saveEvent(shown, scope);
      sent.push(googleRequest.mock.calls.length > 0);
    }
    expect(sent).toEqual([false, false, true, true, true, false, false, false, true, true, true, true, true]);
    expect(saves.map(([shown, scope]) => !sendsNothing(shown, scope))).toEqual(sent);
  });

  it("after a move to another calendar the event is patched in its new calendar", async () => {
    await saveEvent(draft({ id: "e", originalCalendarId: PRIMARY, calendarId: calendarRef(ME, "sport"), title: "Новое" }));
    expect(requests().map(([method, path]) => [method, path])).toEqual([
      ["POST", `${EVENTS}/e/move`],
      ["PATCH", "/calendar/v3/calendars/sport/events/e"],
    ]);
  });
});

describe("quick changes without the form", () => {
  const full = {
    ...draft(),
    id: "e",
    originalCalendarId: calendarRef(ME, "old"),
    travelMinutes: 15,
    remindInQuiet: true,
    guests: [GUEST],
    attachments: [{ fileUrl: "https://drive/1", title: "План" }],
    attachmentsChanged: true,
    colorId: "3",
    addMeet: true,
  };
  const sent = async (changed: (keyof EventDraft)[]) => {
    googleRequest.mockClear();
    await patchEvent(full, changed);
    return Object.keys(requests()[0][3] as object).sort();
  };

  it("each form field sends only its own part of the event", async () => {
    const table: [keyof EventDraft, string[]][] = [
      ["title", ["summary"]],
      ["location", ["location"]],
      ["description", ["description"]],
      ["allDay", ["end", "start"]],
      ["startDate", ["end", "start"]],
      ["startTime", ["end", "start"]],
      ["endDate", ["end", "start"]],
      ["endTime", ["end", "start"]],
      ["timeZone", ["end", "start"]],
      ["endTimeZone", ["end", "start"]],
      ["travelMinutes", ["extendedProperties"]],
      ["remindInQuiet", ["extendedProperties"]],
      ["guests", ["attendees"]],
      ["attachments", ["attachments"]],
      ["colorId", ["colorId"]],
      ["addMeet", ["conferenceData"]],
      ["recurrence", []],
    ];
    for (const [field, keys] of table) expect([field, await sent([field])]).toEqual([field, keys]);
  });

  it("goes to the calendar the event is in, with the save query", async () => {
    await patchEvent(full, ["title"]);
    expect(googleRequest).toHaveBeenCalledWith(ME, "PATCH", "/calendar/v3/calendars/old/events/e", {
      conferenceDataVersion: "1",
      supportsAttachments: "true",
      sendUpdates: "all",
    }, { summary: "Встреча" });
  });

  it("a drag sends only start and end", async () => {
    await moveEvent(full);
    expect(Object.keys(requests()[0][3] as object).sort()).toEqual(["end", "start"]);
  });
});

// weekly series on Wednesdays from November 4, 2026, 00:00 UTC; the occurrence of November 11
const master = (over: Partial<RawEvent> & Record<string, unknown> = {}): RawEvent & Record<string, unknown> => ({
  id: "s",
  start: { dateTime: "2026-11-04T00:00:00Z", timeZone: "UTC" },
  end: { dateTime: "2026-11-04T01:00:00Z", timeZone: "UTC" },
  recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE"],
  ...over,
});
const occurrence = (series: RawEvent, date = "2026-11-11", over: Partial<EventDraft> = {}): EventDraft =>
  draft({
    id: `s_${date}`,
    startDate: date,
    endDate: date,
    startTime: "00:00",
    endTime: "01:00",
    recurringEventId: series.id,
    originalStart: { dateTime: `${date}T00:00:00Z` },
    recurrence: series.recurrence ?? [],
    originalRecurrence: series.recurrence,
    ...over,
  });

/** Google with this master event and these occurrences (instances) */
const google = (series: RawEvent, instances: { items?: RawEvent[]; timeZone?: string } = { items: [] }) =>
  googleRequest.mockImplementation(async (_account, method: string, path: string) => {
    if (method === "GET" && path.endsWith("/instances")) return instances;
    if (method === "GET") return series;
    return { id: "created" };
  });

describe("'this and following'", () => {
  it("from the first occurrence the whole series is patched with Meet, attachments and guest emails", async () => {
    const series = master();
    google(series);
    await saveEvent(occurrence(series, "2026-11-04", { guests: [GUEST] }), "following");
    expect(requests().slice(1).map(([method, path, query]) => [method, path, query])).toEqual([
      ["PATCH", `${EVENTS}/s`, { conferenceDataVersion: "1", supportsAttachments: "true", sendUpdates: "all" }],
    ]);
  });

  describe("keeps what another device changed in the series after the form opened", () => {
    const phoneGuest = { email: "phone@x" };
    const opened = (date: string) => {
      const d = occurrence(master(), date, { location: "Room 1", guests: [] });
      return { ...d, baseline: bodyBaseline(d) };
    };
    const changedOnPhone = () => google(master({ summary: "Встреча", location: "Room 2", attendees: [phoneGuest] }));

    it("from the first occurrence only the renamed title goes to the series", async () => {
      changedOnPhone();
      await saveEvent({ ...opened("2026-11-04"), title: "Renamed" }, "following");
      expect(requests().slice(1).map(([method, path, , body]) => [method, path, body])).toEqual([
        ["PATCH", `${EVENTS}/s`, { summary: "Renamed" }],
      ]);
    });

    it("from the first occurrence a new time also sends the rule that follows it", async () => {
      changedOnPhone();
      await saveEvent({ ...opened("2026-11-04"), startDate: "2026-11-05", endDate: "2026-11-05" }, "following");
      expect(requests()[1][3]).toEqual({
        start: { dateTime: "2026-11-05T00:00:00.000Z", timeZone: "UTC", date: null },
        end: { dateTime: "2026-11-05T01:00:00.000Z", timeZone: "UTC", date: null },
        recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=TH"],
      });
    });

    it.each(["2026-11-04", "2026-11-11"])("from %s with nothing changed nothing is sent, so guests get no empty update", async (day) => {
      changedOnPhone();
      await expect(saveEditedEvent(opened(day), "following")).resolves.toBeUndefined();
      expect(requests()).toEqual([]);
    });

    it("from a later occurrence of a series Google gives without an end the new series keeps the form's time", async () => {
      google(master({ start: { dateTime: "2026-11-04T05:00:00Z", timeZone: "UTC" }, end: undefined }));
      await saveEvent({ ...opened("2026-11-11"), title: "Renamed" }, "following");
      expect(requests().find(([method]) => method === "POST")?.[3]).toMatchObject({
        start: { dateTime: "2026-11-11T00:00:00.000Z" },
        end: { dateTime: "2026-11-11T01:00:00.000Z" },
      });
    });

    it("from a later occurrence the new series takes the series' fresh place and guests with the new title", async () => {
      changedOnPhone();
      await saveEvent({ ...opened("2026-11-11"), title: "Renamed" }, "following");
      const [, , query, created] = requests().find(([method]) => method === "POST") ?? [];
      expect(query).toEqual({ conferenceDataVersion: "1", supportsAttachments: "true", sendUpdates: "all" });
      expect(created).toMatchObject({
        summary: "Renamed",
        location: "Room 2",
        attendees: [phoneGuest],
        start: { dateTime: "2026-11-11T00:00:00.000Z" },
        end: { dateTime: "2026-11-11T01:00:00.000Z" },
        recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE"],
      });
    });

    it("from a later occurrence the new series keeps the series' time and length set on another device", async () => {
      google(master({
        start: { dateTime: "2026-11-04T05:00:00Z", timeZone: "UTC" },
        end: { dateTime: "2026-11-04T07:00:00Z", timeZone: "Asia/Tokyo" },
      }));
      await saveEvent({ ...opened("2026-11-11"), title: "Renamed" }, "following");
      expect(requests().find(([method]) => method === "POST")?.[3]).toMatchObject({
        start: { dateTime: "2026-11-11T05:00:00.000Z", timeZone: "UTC" },
        end: { dateTime: "2026-11-11T07:00:00.000Z", timeZone: "Asia/Tokyo" },
        recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE"],
      });
    });

    it("from a later occurrence an all-day series made longer on another device stays longer", async () => {
      const allDay = master({ start: { date: "2026-11-04" }, end: { date: "2026-11-06" } });
      google(allDay);
      const d = occurrence(allDay, "2026-11-11", { allDay: true, originalStart: { date: "2026-11-11" } });
      await saveEvent({ ...d, baseline: bodyBaseline(d), title: "Renamed" }, "following");
      expect(requests().find(([method]) => method === "POST")?.[3]).toMatchObject({
        start: { date: "2026-11-11" },
        end: { date: "2026-11-13" },
      });
    });

    it.each([
      ["a rule Google keeps without its weekday", ["RRULE:FREQ=WEEKLY"]],
      ["an excluded date before the rule", ["EXDATE:20261118T000000Z", "RRULE:FREQ=WEEKLY;BYDAY=WE"]],
    ])("from the first occurrence %s is not sent again when only the title changed", async (_, recurrence) => {
      google(master({ recurrence }));
      const d = occurrence(master({ recurrence }), "2026-11-04");
      await saveEvent({ ...d, baseline: bodyBaseline(d), title: "Renamed" }, "following");
      expect(requests()[1][3]).toEqual({ summary: "Renamed" });
    });
  });

  describe("carries the days changed one by one to the new series", () => {
    const UID = "uid@google.com";
    const slot = (day: string, time = "00:00", length = 1) => {
      const start = new Date(`${day}T${time}:00Z`);
      return {
        start: { dateTime: start.toISOString().replace(".000", ""), timeZone: "UTC" },
        end: { dateTime: new Date(start.getTime() + length * 3_600_000).toISOString().replace(".000", ""), timeZone: "UTC" },
      };
    };
    const changedDay = (original: string, over: Partial<RawEvent> & Record<string, unknown> = {}): RawEvent => ({
      id: `s_${original}`,
      recurringEventId: "s",
      status: "confirmed",
      summary: "Meeting",
      originalStartTime: slot(original).start,
      ...slot(original),
      ...over,
    });
    const cancelled = (original: string): RawEvent =>
      ({ id: `s_${original}`, recurringEventId: "s", status: "cancelled", originalStartTime: slot(original).start });

    const googleWith = (series: RawEvent, changed: RawEvent[], newDays: RawEvent["originalStartTime"][] = []) => {
      let created = "";
      googleRequest.mockImplementation(async (_account, method: string, path: string, _query, body?: { id?: string }) => {
        if (method === "GET" && path === EVENTS) return { items: [series, ...changed] };
        if (method === "GET" && path.endsWith("/instances")) {
          return newDays.length ? { items: newDays.map((originalStartTime, i) => ({ id: `${created}_${i}`, recurringEventId: created, originalStartTime })) } : {};
        }
        if (method === "GET") return series;
        if (method === "POST") created = body?.id ?? "";
        return { id: created };
      });
      return () => created;
    };
    const renamed = (series: RawEvent, date = "2026-11-11", over: Partial<EventDraft> = {}) => {
      const d = occurrence(series, date, over);
      return { ...d, baseline: bodyBaseline(d), title: "Renamed" };
    };
    const writes = () => requests().filter(([method]) => method !== "GET");
    /** the days the new series is made without: no request deletes them after that */
    const madeWithout = (): string[] => {
      expect(writes().filter(([method]) => method === "DELETE")).toEqual([]);
      const { recurrence } = writes()[0][3] as { recurrence: string[] };
      return excludedTimes(recurrence, "UTC").map((day) => ("date" in day ? day.date : day.dateTime));
    };
    const midnight = (day: string) => `${day}T00:00:00.000Z`;

    it("a cancelled day stays cancelled and a moved day stays moved; days before the split are left alone", async () => {
      const series = master({ iCalUID: UID, summary: "Meeting" });
      const created = googleWith(
        series,
        [cancelled("2026-11-04"), cancelled("2026-11-18"), changedDay("2026-11-25", slot("2026-11-26")), changedDay("2026-12-02")],
        [slot("2026-11-11").start, slot("2026-11-18").start, slot("2026-11-25").start, slot("2026-12-02").start],
      );
      await saveEvent(renamed(series), "following");
      expect(requests()[1].slice(0, 3)).toEqual(["GET", EVENTS, { iCalUID: UID, showDeleted: "true" }]);
      expect(requests().filter(([method, path]) => method === "GET" && String(path).endsWith("/instances")).map(([, , query]) => query)).toEqual([
        { timeMin: "2026-11-23T00:00:00.000Z", timeMax: "2026-11-27T00:00:00.000Z" },
      ]);
      const outside = { sendUpdates: "externalOnly", conferenceDataVersion: "1", supportsAttachments: "true" };
      expect(writes().map(([method, path, query]) => [method, path, query])).toEqual([
        ["POST", EVENTS, { conferenceDataVersion: "1", supportsAttachments: "true" }],
        ["PATCH", `${EVENTS}/${created()}_2`, outside],
        ["PATCH", `${EVENTS}/s`, { sendUpdates: "externalOnly" }],
      ]);
      expect(writes()[0][3]).toMatchObject({ summary: "Renamed", recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE", "EXDATE:20261118T000000Z"] });
      expect(writes()[1][3]).toEqual(slot("2026-11-26"));
    });

    it("with an edited rule nothing is asked about the changed days before the split", async () => {
      const series = master({ iCalUID: UID });
      googleWith(series, [changedDay("2026-11-04", { location: "Room 5" }), changedDay("2026-11-18", { location: "Room 5" })]);
      await saveEvent(renamed(series, "2026-11-11", { recurrence: ["RRULE:FREQ=DAILY"] }), "following");
      expect(requests().filter(([, path]) => String(path).endsWith("/instances")).map(([, , query]) => query)).toEqual([
        { timeMin: "2026-11-16T00:00:00.000Z", timeMax: "2026-11-20T00:00:00.000Z" },
      ]);
    });

    it("a day with only another length keeps it; a day with its own Meet call keeps the call", async () => {
      const series = master({ iCalUID: UID, summary: "Meeting" });
      const meet = { entryPoints: [{ entryPointType: "video", uri: "https://meet.google.com/own-call" }] };
      googleWith(
        series,
        [changedDay("2026-11-18", slot("2026-11-18", "00:00", 2)), changedDay("2026-11-25", { conferenceData: meet })],
        [slot("2026-11-18").start, slot("2026-11-25").start],
      );
      await saveEvent(renamed(series), "following");
      expect(writes().slice(1, 3).map(([, , , body]) => body)).toEqual([slot("2026-11-18", "00:00", 2), { conferenceData: meet }]);
    });

    it("a series Google gives without its iCalendar id carries nothing", async () => {
      const series = master({ summary: "Meeting" });
      googleWith(series, [cancelled("2026-11-18")], [slot("2026-11-18").start]);
      await saveEvent(renamed(series), "following");
      expect(requests().map(([method]) => method)).toEqual(["GET", "POST", "PATCH"]);
    });

    it("a day keeps its own fields, except the ones edited in the form", async () => {
      const series = master({ iCalUID: UID, summary: "Meeting", location: "Room 1" });
      googleWith(series, [changedDay("2026-11-25", { summary: "Special", location: "Room 5" })], [slot("2026-11-25").start]);
      await saveEvent(renamed(series, "2026-11-11", { location: "Room 1" }), "following");
      expect(writes()[1][3]).toEqual({ location: "Room 5" });
    });

    it("a day where guests only answered otherwise is not carried: the new series asks them again; a day with other guests is", async () => {
      const ann = { email: "ann@outlook.com", responseStatus: "needsAction" as const };
      const bob = { email: "bob@outlook.com", responseStatus: "needsAction" as const };
      const me = { email: ME, self: true, responseStatus: "accepted" as const };
      const series = master({ iCalUID: UID, summary: "Meeting", attendees: [me, ann] });
      const answered = { ...ann, responseStatus: "declined" as const, comment: "Away", additionalGuests: 1 };
      const created = googleWith(
        series,
        [changedDay("2026-11-18", { attendees: [me, answered] }), changedDay("2026-11-25", { attendees: [me, answered, bob] }), changedDay("2026-12-02", { attendees: [me, bob] })],
        ["2026-11-18", "2026-11-25", "2026-12-02"].map((day) => slot(day).start),
      );
      await saveEvent(renamed(series), "following");
      expect(writes().slice(1, -1).map(([method, path, , body]) => [method, path, body])).toEqual([
        ["PATCH", `${EVENTS}/${created()}_1`, { attendees: [me, { email: ann.email }, { email: bob.email }] }],
        ["PATCH", `${EVENTS}/${created()}_2`, { attendees: [me, { email: bob.email }] }],
      ]);
    });

    it("a day the organizer answered otherwise keeps that answer", async () => {
      const me = { email: ME, self: true, responseStatus: "accepted" as const };
      const series = master({ iCalUID: UID, summary: "Meeting", attendees: [me, GUEST] });
      const created = googleWith(series, [changedDay("2026-11-25", { attendees: [{ ...me, responseStatus: "declined" }, GUEST] })], [slot("2026-11-25").start]);
      await saveEvent(renamed(series), "following");
      expect(writes()[1].slice(1, 2).concat(writes()[1][3])).toEqual([`${EVENTS}/${created()}_0`, { attendees: [{ ...me, responseStatus: "declined" }, GUEST] }]);
    });

    it("a day keeps a field cleared on it, which Google leaves out; a field neither has sends nothing", async () => {
      const series = master({ iCalUID: UID, summary: "Meeting", location: "Room 1", attendees: [GUEST], guestsCanModify: true, transparency: "transparent" });
      const same = { location: "Room 1", attendees: [GUEST], guestsCanModify: true, transparency: "transparent" };
      googleWith(series, [changedDay("2026-11-25"), changedDay("2026-12-02", same)], [slot("2026-11-25").start, slot("2026-12-02").start]);
      await saveEvent(renamed(series), "following");
      expect(writes().slice(1, -1).map(([, , , body]) => body)).toEqual([{ location: "", attendees: [], guestsCanModify: false, transparency: "opaque" }]);
    });

    it.each([
      ["summary", "Meeting", ""],
      ["description", "Agenda", ""],
      ["colorId", "2", null],
      ["attachments", [{ fileUrl: "https://drive/1", title: "Plan" }], []],
      ["conferenceData", { conferenceId: "abc" }, null],
      ["visibility", "private", "default"],
      ["guestsCanInviteOthers", false, true],
      ["guestsCanSeeOtherGuests", false, true],
      ["anyoneCanAddSelf", true, false],
      ["source", { url: "https://x" }, null],
    ])("a day without the series' %s had it cleared: the new series' day is cleared too", async (key, value, cleared) => {
      const series = master({ iCalUID: UID, [key]: value });
      const { [key]: _, ...day } = { ...changedDay("2026-11-25"), [key]: value } as RawEvent & Record<string, unknown>;
      googleWith(series, [day as RawEvent], [slot("2026-11-25").start]);
      const d = occurrence(series, "2026-11-11");
      await saveEvent({ ...d, baseline: bodyBaseline(d), ...(key === "summary" ? { location: "Room 9" } : { title: "Renamed" }) }, "following");
      expect(writes()[1][3]).toEqual({ [key]: cleared });
    });

    it("the split day moved to another day keeps its own time when only the title changed", async () => {
      const series = master({ iCalUID: UID, summary: "Meeting" });
      googleWith(series, [changedDay("2026-11-11", slot("2026-11-12", "14:00"))], [slot("2026-11-11").start]);
      await saveEvent(renamed(series, "2026-11-11", { startDate: "2026-11-12", endDate: "2026-11-12", startTime: "14:00", endTime: "15:00" }), "following");
      expect(writes()[0][3]).toMatchObject({ start: { dateTime: "2026-11-11T00:00:00.000Z" } });
      expect(writes()[1][3]).toEqual(slot("2026-11-12", "14:00"));
    });

    it("the split day takes the time edited in the form; other days follow the new time, a moved one keeps its own", async () => {
      const series = master({ iCalUID: UID, summary: "Meeting" });
      const moved = changedDay("2026-11-11", slot("2026-11-12", "14:00"));
      googleWith(
        series,
        [moved, cancelled("2026-11-18"), changedDay("2026-11-25", { location: "Room 5", ...slot("2026-11-26") })],
        [slot("2026-11-11", "02:00").start, slot("2026-11-18", "02:00").start, slot("2026-11-25", "02:00").start],
      );
      const d = occurrence(series, "2026-11-11", { startDate: "2026-11-12", endDate: "2026-11-12", startTime: "14:00", endTime: "15:00" });
      await saveEvent({ ...d, baseline: bodyBaseline(d), startTime: "02:00", endTime: "03:00", startDate: "2026-11-11", endDate: "2026-11-11" }, "following");
      expect(writes()[0][3]).toMatchObject({ recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE", "EXDATE:20261118T020000Z"] });
      expect(writes().slice(1).map(([method, path, , body]) => [method, String(path).slice(-2), body])).toEqual([
        ["PATCH", "_2", { location: "Room 5", ...slot("2026-11-26") }],
        ["PATCH", "/s", { recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE;UNTIL=20261110T235959Z"] }],
      ]);
    });

    it("a cancelled day of an all-day series stays cancelled", async () => {
      const series = master({ iCalUID: UID, start: { date: "2026-11-04" }, end: { date: "2026-11-05" } });
      googleWith(series, [{ id: "s_20261118", recurringEventId: "s", status: "cancelled", originalStartTime: { date: "2026-11-18" } }]);
      await saveEvent(renamed(series, "2026-11-11", { allDay: true, originalStart: { date: "2026-11-11" } }), "following");
      expect(madeWithout()).toEqual(["2026-11-18"]);
    });

    it("a series moved a day later moves its moved days a day later too, across a change of clocks; a cancelled one is not hidden", async () => {
      const berlin = (dateTime: string) => ({ dateTime, timeZone: "Europe/Berlin" });
      const series = master({ iCalUID: UID, summary: "Meeting", start: berlin("2026-03-04T09:00:00+01:00"), end: berlin("2026-03-04T10:00:00+01:00") });
      const moved = changedDay("2026-04-08", { originalStartTime: berlin("2026-04-08T09:00:00+02:00"), start: berlin("2026-04-08T14:00:00+02:00"), end: berlin("2026-04-08T15:00:00+02:00") });
      const created = googleWith(
        series,
        [{ ...cancelled("2026-04-01"), originalStartTime: berlin("2026-04-01T09:00:00+02:00") }, moved],
        ["2026-03-19T08:00:00Z", "2026-03-26T08:00:00Z", "2026-04-02T07:00:00Z", "2026-04-09T07:00:00Z"].map((dateTime) => ({ dateTime })),
      );
      const d = occurrence(series, "2026-03-18", { timeZone: "Europe/Berlin", startTime: "09:00", endTime: "10:00", originalStart: berlin("2026-03-18T09:00:00+01:00") });
      await saveEvent({ ...d, baseline: bodyBaseline(d), startDate: "2026-03-19", endDate: "2026-03-19" }, "following");
      expect(writes().slice(1).map(([method, path, , body]) => [method, path, body])).toEqual([
        ["PATCH", `${EVENTS}/${created()}_3`, { start: moved.start, end: moved.end }],
        ["PATCH", `${EVENTS}/s`, { recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE;UNTIL=20260318T075959Z"] }],
      ]);
      expect(madeWithout()).toEqual([]);
    });

    it.each([
      ["every day at another time in a zone where it is the next day already", "RRULE:FREQ=DAILY", "2026-11-10", ["2026-11-11", "06:00"], "2026-11-13"],
      ["every day started two days later in such a zone", "RRULE:FREQ=DAILY", "2026-11-10", ["2026-11-12", "20:00"], "2026-11-13"],
      ["Wednesdays started a week later in such a zone", "RRULE:FREQ=WEEKLY;BYDAY=WE", "2026-11-11", ["2026-11-18", "20:00"], "2026-11-25"],
      ["Mondays, Tuesdays and Thursdays at the same moment in such a zone, where Thursday is Friday", "RRULE:FREQ=WEEKLY;BYDAY=MO,TU,TH", "2026-11-09", ["2026-11-10", "05:00"], "2026-11-12"],
    ])("%s: where the cancelled day is now is not certain, so nothing is hidden, and the save names it", async (_, rule, from, [startDate, startTime], cancelledDay) => {
      const at = (date: string) => ({ dateTime: `${date}T20:00:00Z`, timeZone: "UTC" });
      const series = master({ iCalUID: UID, summary: "Meeting", start: at("2026-11-02"), end: undefined, recurrence: [rule] });
      googleWith(series, [{ ...cancelled(cancelledDay), originalStartTime: at(cancelledDay) }]);
      const d = occurrence(series, from, { startTime: "20:00", endTime: "20:00", originalStart: at(from) });
      const saved = await saveEditedEvent({ ...d, baseline: bodyBaseline(d), timeZone: "Asia/Tokyo", startDate, endDate: startDate, startTime, endTime: startTime }, "following");
      expect(madeWithout()).toEqual([]);
      expect(saved).toEqual({ newSeries: true, mayBeBack: [new Date(at(cancelledDay).dateTime)] });
    });

    const ROOM = { location: "Room 5" };
    /** the days of the new series that get the changes of the old ones */
    const carriedTo = () => writes().slice(1, -1).map(([, path]) => path);

    it.each([
      ["the 2nd Tuesday of a month moved to the 2nd Wednesday", "2025-12-09", "RRULE:FREQ=MONTHLY;BYDAY=2TU", ["2026-01-13", "2026-01-14"], ["2026-04-14"], ["2026-01-14", "2026-02-11", "2026-03-11", "2026-04-08"], ["_3"]],
      ["the last Friday of a month moved to the 4th Friday", "2027-01-29", "RRULE:FREQ=MONTHLY;BYDAY=-1FR", ["2027-04-30", "2027-04-23"], ["2027-07-30"], ["2027-04-23", "2027-05-28", "2027-06-25", "2027-07-23"], ["_3"]],
      ["the 4th Friday of a month moved to the last Friday", "2027-01-22", "RRULE:FREQ=MONTHLY;BYDAY=4FR", ["2027-04-23", "2027-04-30"], ["2027-07-23"], ["2027-04-30", "2027-05-28", "2027-06-25", "2027-07-30"], ["_3"]],
    ])("%s: a changed day stays changed at its place in the new series", async (_, first, rule, [from, to], changedDays, newDays, places) => {
      const series = master({ iCalUID: UID, summary: "Meeting", ...slot(first), recurrence: [rule] });
      const created = googleWith(series, changedDays.map((day) => changedDay(day, ROOM)), newDays.map((day) => slot(day).start));
      const d = occurrence(series, from);
      await saveEvent({ ...d, baseline: bodyBaseline(d), startDate: to, endDate: to }, "following");
      expect(carriedTo()).toEqual(places.map((n) => `${EVENTS}/${created()}${n}`));
    });

    it.each([
      ["Mondays, Wednesdays and Fridays from a Monday moved to the Wednesday", "RRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR", ["2026-11-09", "2026-11-11"], ["2026-11-13"], ["2026-11-11", "2026-11-13", "2026-11-16"], ["_1"]],
      ["Mondays and Wednesdays from a Wednesday moved to the Tuesday before", "RRULE:FREQ=WEEKLY;BYDAY=MO,WE", ["2026-11-11", "2026-11-10"], ["2026-11-16"], ["2026-11-10", "2026-11-11", "2026-11-16"], ["_2"]],
      ["Mondays, Wednesdays and Fridays from a Monday moved past the Wednesday", "RRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR", ["2026-11-09", "2026-11-12"], ["2026-11-11", "2026-11-16"], ["2026-11-12", "2026-11-13", "2026-11-16", "2026-11-18"], ["_2"]],
      ["Mondays and Wednesdays from a Monday moved to Tuesday", "RRULE:FREQ=WEEKLY;BYDAY=MO,WE", ["2026-11-09", "2026-11-10"], ["2026-11-16", "2026-11-18"], ["2026-11-10", "2026-11-11", "2026-11-16", "2026-11-18"], ["_2", "_3"]],
      ["Wednesdays from a Wednesday moved a week later", "RRULE:FREQ=WEEKLY;BYDAY=WE", ["2026-11-11", "2026-11-18"], ["2026-11-25"], ["2026-11-18", "2026-11-25", "2026-12-02"], ["_1"]],
      ["every day from a Monday moved to the Wednesday", "RRULE:FREQ=DAILY", ["2026-11-09", "2026-11-11"], ["2026-11-10", "2026-11-11", "2026-11-13"], ["2026-11-11", "2026-11-12", "2026-11-13"], ["_2"]],
    ])("%s: a changed day of a rule that keeps its days stays on its date, and one before the new start is gone", async (_, rule, [from, to], changedDays, newDays, places) => {
      const series = master({ iCalUID: UID, summary: "Meeting", ...slot("2026-11-02"), recurrence: [rule] });
      const created = googleWith(series, changedDays.map((day) => changedDay(day, ROOM)), newDays.map((day) => slot(day).start));
      const d = occurrence(series, from);
      await saveEvent({ ...d, baseline: bodyBaseline(d), startDate: to, endDate: to }, "following");
      expect(carriedTo()).toEqual(places.map((n) => `${EVENTS}/${created()}${n}`));
    });

    it.each([
      ["written as all seven weekdays to a zone where it is the next day already", "20:00", ["Asia/Tokyo", "2026-11-11", "05:00"], ["2026-11-10T20:00:00Z", "2026-11-11T20:00:00Z", "2026-11-12T20:00:00Z"], "RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR,SA,SU"],
      ["to a zone where it is the next day already", "20:00", ["Asia/Tokyo", "2026-11-11", "06:00"], ["2026-11-10T21:00:00Z", "2026-11-11T21:00:00Z", "2026-11-12T21:00:00Z"]],
      ["to a zone where it is still the day before", "02:00", ["America/New_York", "2026-11-09", "20:00"], ["2026-11-10T01:00:00Z", "2026-11-11T01:00:00Z", "2026-11-12T01:00:00Z"]],
      ["to another zone with the date and the clock kept", "20:00", ["Asia/Tokyo", "2026-11-10", "20:00"], ["2026-11-10T11:00:00Z", "2026-11-11T11:00:00Z", "2026-11-12T11:00:00Z"]],
    ])("every day moved %s: the changed second day stays the second one", async (_, time, [timeZone, startDate, startTime], newDays, rule = "RRULE:FREQ=DAILY") => {
      const at = (date: string) => ({ dateTime: `${date}T${time}:00Z`, timeZone: "UTC" });
      const series = master({ iCalUID: UID, summary: "Meeting", start: at("2026-11-02"), end: undefined, recurrence: [rule] });
      const created = googleWith(series, [{ ...changedDay("2026-11-11", ROOM), originalStartTime: at("2026-11-11"), start: at("2026-11-11"), end: undefined }], newDays.map((dateTime) => ({ dateTime })));
      const d = occurrence(series, "2026-11-10", { startTime: time, endTime: time, originalStart: at("2026-11-10") });
      await saveEvent({ ...d, baseline: bodyBaseline(d), timeZone, startDate, endDate: startDate, startTime, endTime: startTime }, "following");
      expect(carriedTo()).toEqual([`${EVENTS}/${created()}_1`]);
    });

    it.each([
      ["every day started two days later, the clock kept", "RRULE:FREQ=DAILY", "2026-11-10", ["2026-11-12", "20:00"], "2026-11-13", ["2026-11-12", "2026-11-13", "2026-11-14", "2026-11-15"]],
      ["Wednesdays started a week later", "RRULE:FREQ=WEEKLY;BYDAY=WE", "2026-11-11", ["2026-11-18", "20:00"], "2026-11-25", ["2026-11-18", "2026-11-25", "2026-12-02"]],
      ["Mondays, Wednesdays and Fridays from a Monday started on the Wednesday", "RRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR", "2026-11-09", ["2026-11-11", "20:00"], "2026-11-13", ["2026-11-11", "2026-11-13", "2026-11-16"]],
    ])("%s in a zone where it is the next day already: the changed day stays on its date", async (_, rule, from, [startDate, startTime], changedOne, newDays) => {
      const at = (date: string) => ({ dateTime: `${date}T20:00:00Z`, timeZone: "UTC" });
      const series = master({ iCalUID: UID, summary: "Meeting", start: at("2026-11-02"), end: undefined, recurrence: [rule] });
      const tokyo = (date: string) => ({ dateTime: new Date(`${date}T${startTime}:00+09:00`).toISOString() });
      const created = googleWith(series, [{ ...changedDay(changedOne, ROOM), originalStartTime: at(changedOne), start: at(changedOne), end: undefined }], newDays.map(tokyo));
      const d = occurrence(series, from, { startTime: "20:00", endTime: "20:00", originalStart: at(from) });
      await saveEvent({ ...d, baseline: bodyBaseline(d), timeZone: "Asia/Tokyo", startDate, endDate: startDate, startTime, endTime: startTime }, "following");
      expect(carriedTo()).toEqual([`${EVENTS}/${created()}_${newDays.indexOf(changedOne)}`]);
    });

    it.each([["05:00"], ["05:30"]])("Mondays, Tuesdays and Thursdays are Tuesdays, Wednesdays and Fridays in a zone where it is the next day already: the changed Thursday is the Friday, at %s", async (startTime) => {
      const at = (date: string) => ({ dateTime: `${date}T20:00:00Z`, timeZone: "UTC" });
      const series = master({ iCalUID: UID, summary: "Meeting", start: at("2026-11-02"), end: undefined, recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=MO,TU,TH"] });
      const newDays = ["2026-11-10", "2026-11-11", "2026-11-13"].map((date) => ({ dateTime: new Date(`${date}T${startTime}:00+09:00`).toISOString() }));
      const created = googleWith(series, [{ ...changedDay("2026-11-12", ROOM), originalStartTime: at("2026-11-12"), start: at("2026-11-12"), end: undefined }], newDays);
      const d = occurrence(series, "2026-11-09", { startTime: "20:00", endTime: "20:00", originalStart: at("2026-11-09") });
      await saveEvent({ ...d, baseline: bodyBaseline(d), timeZone: "Asia/Tokyo", startDate: "2026-11-10", endDate: "2026-11-10", startTime, endTime: startTime }, "following");
      expect(carriedTo()).toEqual([`${EVENTS}/${created()}_2`]);
    });

    it.each([
      ["a rule the form cannot edit", ["RRULE:FREQ=WEEKLY;BYDAY=WE;BYSETPOS=1"], {}],
      ["a rule edited in the form", ["RRULE:FREQ=WEEKLY;BYDAY=WE"], { recurrence: ["RRULE:FREQ=DAILY"] }],
    ])("with %s a changed day moves as many days as the start", async (_, recurrence, edited) => {
      const series = master({ iCalUID: UID, summary: "Meeting", recurrence });
      const days = Array.from({ length: 16 }, (_, i) => slot(`2026-11-${12 + i}`).start);
      const created = googleWith(series, [changedDay("2026-11-25", ROOM)], days);
      const d = occurrence(series, "2026-11-11");
      await saveEvent({ ...d, baseline: bodyBaseline(d), startDate: "2026-11-12", endDate: "2026-11-12", ...edited }, "following");
      expect(carriedTo()).toEqual([`${EVENTS}/${created()}_14`]);
    });

    it("a moved day of a rule that keeps its days moves the occurrence on its own date", async () => {
      const series = master({ iCalUID: UID, summary: "Meeting", ...slot("2026-11-02"), recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR"] });
      const created = googleWith(series, [changedDay("2026-11-13", { start: slot("2026-11-14").start, end: slot("2026-11-14").end })], ["2026-11-11", "2026-11-13", "2026-11-16"].map((day) => slot(day).start));
      const d = occurrence(series, "2026-11-09");
      await saveEvent({ ...d, baseline: bodyBaseline(d), startDate: "2026-11-11", endDate: "2026-11-11" }, "following");
      expect(writes()[1].slice(0, 2)).toEqual(["PATCH", `${EVENTS}/${created()}_1`]);
    });

    it("a series at a time the computer's clock skips on the split day still finds its days", async () => {
      vi.stubEnv("TZ", "Europe/Berlin");
      const tokyo = (dateTime: string) => ({ dateTime, timeZone: "Asia/Tokyo" });
      const series = master({ iCalUID: UID, summary: "Meeting", start: tokyo("2026-03-01T02:30:00+09:00"), end: tokyo("2026-03-01T03:30:00+09:00"), recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=SU"] });
      googleWith(series, [{ ...cancelled("2026-04-05"), originalStartTime: tokyo("2026-04-05T02:30:00+09:00") }]);
      const d = occurrence(series, "2026-03-29", { timeZone: "Asia/Tokyo", startTime: "02:30", endTime: "03:30", originalStart: tokyo("2026-03-29T02:30:00+09:00") });
      await saveEvent({ ...d, baseline: bodyBaseline(d), title: "Renamed" }, "following").finally(() => vi.unstubAllEnvs());
      expect(madeWithout()).toEqual(["2026-04-04T17:30:00.000Z"]);
    });

    it("a day of an all-day series on the day the clocks change keeps only what it changed", async () => {
      vi.stubEnv("TZ", "America/Los_Angeles");
      const series = master({ iCalUID: UID, summary: "Meeting", start: { date: "2026-01-04" }, end: { date: "2026-01-05" }, recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=SU"] });
      const titled = { id: "s_20260308", recurringEventId: "s", status: "confirmed", summary: "Special", originalStartTime: { date: "2026-03-08" }, start: { date: "2026-03-08" }, end: { date: "2026-03-09" } };
      const saturdays = ["2026-01-31", "2026-02-07", "2026-02-14", "2026-02-21", "2026-02-28", "2026-03-07"];
      const created = googleWith(series, [titled], saturdays.map((date) => ({ date })));
      const d = occurrence(series, "2026-02-01", { allDay: true, originalStart: { date: "2026-02-01" } });
      await saveEvent({ ...d, baseline: bodyBaseline(d), startDate: "2026-01-31", endDate: "2026-01-31" }, "following").finally(() => vi.unstubAllEnvs());
      expect(writes().slice(1, -1).map(([method, path, , body]) => [method, path, body])).toEqual([["PATCH", `${EVENTS}/${created()}_5`, { summary: "Special" }]]);
    });

    it("an all-day series Google gives without its end still carries its days", async () => {
      const series = master({ iCalUID: UID, summary: "Meeting", start: { date: "2026-11-04" }, end: undefined });
      const created = googleWith(series, [{ ...changedDay("2026-11-18"), originalStartTime: { date: "2026-11-18" }, start: { date: "2026-11-18" }, end: { date: "2026-11-19" }, location: "Room 5" }], [{ date: "2026-11-11" }, { date: "2026-11-18" }]);
      await saveEvent(renamed(series, "2026-11-11", { allDay: true, originalStart: { date: "2026-11-11" } }), "following");
      expect(writes()[1].slice(0, 2)).toEqual(["PATCH", `${EVENTS}/${created()}_1`]);
    });

    it("an all-day series Google gives without its end moved a day later leaves its changed day on the new weekday", async () => {
      const series = master({ iCalUID: UID, summary: "Meeting", start: { date: "2026-11-04" }, end: undefined });
      const created = googleWith(series, [{ ...changedDay("2026-11-18"), originalStartTime: { date: "2026-11-18" }, start: { date: "2026-11-18" }, end: { date: "2026-11-19" }, location: "Room 5" }], [{ date: "2026-11-12" }, { date: "2026-11-19" }]);
      const d = occurrence(series, "2026-11-11", { allDay: true, originalStart: { date: "2026-11-11" } });
      await saveEvent({ ...d, baseline: bodyBaseline(d), startDate: "2026-11-12", endDate: "2026-11-12" }, "following");
      expect(writes().slice(1, -1).map(([method, path, , body]) => [method, path, body])).toEqual([["PATCH", `${EVENTS}/${created()}_1`, { location: "Room 5" }]]);
    });

    it("a timed series Google gives without its end moved a day later leaves its changed day on the new weekday", async () => {
      const series = master({ iCalUID: UID, summary: "Meeting", end: undefined });
      const created = googleWith(series, [changedDay("2026-11-18", { location: "Room 5" })], [slot("2026-11-12").start, slot("2026-11-19").start]);
      const d = occurrence(series, "2026-11-11");
      await saveEvent({ ...d, baseline: bodyBaseline(d), startDate: "2026-11-12", endDate: "2026-11-12" }, "following");
      expect(writes().slice(1, -1).map(([method, path, , body]) => [method, path, body])).toEqual([["PATCH", `${EVENTS}/${created()}_1`, { location: "Room 5" }]]);
    });

    it("an all-day series Google gives without its end, a day of one: a day stretched to two keeps its length", async () => {
      const series = master({ iCalUID: UID, summary: "Meeting", start: { date: "2026-11-04" }, end: undefined });
      const created = googleWith(series, [{ ...changedDay("2026-11-18"), originalStartTime: { date: "2026-11-18" }, start: { date: "2026-11-18" }, end: { date: "2026-11-20" } }], [{ date: "2026-11-18" }]);
      await saveEvent(renamed(series, "2026-11-11", { allDay: true, originalStart: { date: "2026-11-11" } }), "following");
      expect(writes().slice(1, -1).map(([method, path, , body]) => [method, path, body])).toEqual([
        ["PATCH", `${EVENTS}/${created()}_0`, { start: { date: "2026-11-18" }, end: { date: "2026-11-20" } }],
      ]);
    });

    it("a save again after the old series' shortening was not confirmed carries nothing more: the days went over before it", async () => {
      const trimmed = master({ iCalUID: UID, summary: "Meeting", recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE;UNTIL=20261110T235959Z"] });
      googleWith(trimmed, [cancelled("2026-11-25")], [slot("2026-11-11").start, slot("2026-11-18").start, slot("2026-11-25").start]);
      const again = { ...renamed(master()), creation: { id: "made", calendarId: PRIMARY, tried: [] }, splitSeries: ["RRULE:FREQ=WEEKLY;BYDAY=WE"] };
      await saveEvent(again, "following");
      expect(requests().map(([method, path]) => [method, path])).toEqual([
        ["GET", `${EVENTS}/s`],
        ["POST", EVENTS],
        ["PATCH", `${EVENTS}/s`],
      ]);
    });

    it("a date added to the series keeps its own date in the new series, wherever the start moves", async () => {
      const series = master({ iCalUID: UID, summary: "Meeting", recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE", "RDATE:20261120T000000Z"] });
      const created = googleWith(series, [changedDay("2026-11-20", { location: "Room 5" })], ["2026-11-12", "2026-11-19", "2026-11-20", "2026-11-26"].map((day) => slot(day).start));
      const d = occurrence(series, "2026-11-11");
      await saveEvent({ ...d, baseline: bodyBaseline(d), startDate: "2026-11-12", endDate: "2026-11-12" }, "following");
      expect(writes()[1].slice(0, 2)).toEqual(["PATCH", `${EVENTS}/${created()}_2`]);
    });

    it("from a date added to the series, the days after it keep their place", async () => {
      const series = master({ iCalUID: UID, summary: "Meeting", recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE", "RDATE:20261126T000000Z"] });
      googleWith(series, [cancelled("2026-12-02")]);
      await saveEvent(renamed(series, "2026-11-26"), "following");
      expect(madeWithout()).toEqual([midnight("2026-12-02")]);
    });

    it("from a date added to a series whose rule does not fit that date, a changed day moves as many days as the start", async () => {
      const series = master({ iCalUID: UID, summary: "Meeting", ...slot("2026-11-10"), recurrence: ["RRULE:FREQ=MONTHLY;BYDAY=2TU", "RDATE:20261126T000000Z"] });
      googleWith(series, [cancelled("2027-01-12")]);
      await saveEvent(renamed(series, "2026-11-26"), "following");
      expect(madeWithout()).toEqual([midnight("2027-01-12")]);
    });

    it("a day past the end of the new series is not carried", async () => {
      const series = master({ iCalUID: UID, summary: "Meeting", recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE;COUNT=4"] });
      const before = ["2026-11-04", "2026-11-10", "2026-11-11"].map((day) => ({ id: day, originalStartTime: slot(day).start }));
      googleWith(series, [changedDay("2026-11-25", { location: "Room 5" })], [slot("2026-11-18").start, slot("2026-11-25").start]);
      const base = googleRequest.getMockImplementation()!;
      googleRequest.mockImplementation(async (...args: unknown[]) =>
        args[1] === "GET" && args[2] === `${EVENTS}/s/instances` ? { items: before } : base(...args));
      await saveEvent(renamed(series, "2026-11-18"), "following");
      expect(writes().map(([method, path]) => [method, path])).toEqual([["POST", EVENTS], ["PATCH", `${EVENTS}/s`]]);
    });

    it("a day without the series' reminders or hidden fields, which Google may leave out, keeps them", async () => {
      const series = master({ iCalUID: UID, summary: "Meeting", reminders: { useDefault: false }, extendedProperties: { private: { other: "1" } } });
      googleWith(series, [changedDay("2026-11-25", { location: "Room 5" })], [slot("2026-11-25").start]);
      await saveEvent(renamed(series), "following");
      expect(writes()[1][3]).toStrictEqual({ location: "Room 5" });
    });

    it("a day the new series does not have is left out", async () => {
      const series = master({ iCalUID: UID, summary: "Meeting" });
      googleWith(series, [changedDay("2026-11-25", { location: "Room 5" })]);
      await saveEvent(renamed(series), "following");
      expect(writes().map(([method]) => method)).toEqual(["POST", "PATCH"]);
    });

    it("a day of another series is ignored", async () => {
      const series = master({ iCalUID: UID, summary: "Meeting" });
      googleWith(series, [changedDay("2026-12-02", { recurringEventId: "other", location: "Room 7" })], [slot("2026-12-02").start]);
      await saveEvent(renamed(series), "following");
      expect(writes().map(([method]) => method)).toEqual(["POST", "PATCH"]);
    });

    it("if a day cannot be carried, the new series is taken back and the old one is left whole", async () => {
      const series = master({ iCalUID: UID, summary: "Meeting" });
      const failure = { kind: "google", message: "500" };
      const created = googleWith(series, [changedDay("2026-11-25", { location: "Room 5" })], [slot("2026-11-25").start]);
      const base = googleRequest.getMockImplementation()!;
      googleRequest.mockImplementation(async (...args: unknown[]) => {
        if (args[1] === "PATCH" && String(args[2]).endsWith("_0")) throw failure;
        return base(...args);
      });
      await expect(saveEvent(renamed(series), "following")).rejects.toMatchObject({ ...failure, draft: { creation: undefined } });
      expect(writes().map(([method, path]) => [method, path])).toEqual([
        ["POST", EVENTS],
        ["PATCH", `${EVENTS}/${created()}_0`],
        ["DELETE", `${EVENTS}/${created()}`],
      ]);
    });

    describe("a day Google refuses for a while", () => {
      const rateLimit = { kind: "google", status: 403, message: "403: Rate Limit Exceeded", reason: "rateLimitExceeded" };
      const refusing = (times: number) => {
        const series = master({ iCalUID: UID, summary: "Meeting" });
        const created = googleWith(series, [cancelled("2026-11-18"), changedDay("2026-11-25", { location: "Room 5" })], [slot("2026-11-18").start, slot("2026-11-25").start]);
        const base = googleRequest.getMockImplementation()!;
        let refused = 0;
        googleRequest.mockImplementation(async (...args: unknown[]) => {
          if (args[1] === "PATCH" && String(args[2]).endsWith("_1") && refused++ < times) throw rateLimit;
          return base(...args);
        });
        return { series, created };
      };
      const saved = async (series: RawEvent) => {
        vi.useFakeTimers({ toFake: ["setTimeout"] });
        const saving = saveEvent(renamed(series), "following").catch((e: unknown) => e);
        await vi.runAllTimersAsync();
        vi.useRealTimers();
        return saving;
      };

      it("is tried again, and the split goes on", async () => {
        const { series, created } = refusing(2);
        expect(await saved(series)).toBeUndefined();
        expect(madeWithout()).toEqual([midnight("2026-11-18")]);
        expect(writes().map(([method, path]) => [method, path])).toEqual([
          ["POST", EVENTS],
          ...Array(3).fill(["PATCH", `${EVENTS}/${created()}_1`]),
          ["PATCH", `${EVENTS}/s`],
        ]);
      });

      it("waits a second before it tries again", async () => {
        const { series, created } = refusing(1);
        vi.useFakeTimers({ toFake: ["setTimeout"] });
        const saving = saveEvent(renamed(series), "following");
        await vi.advanceTimersByTimeAsync(999);
        const tries = () => writes().filter(([, path]) => path === `${EVENTS}/${created()}_1`).length;
        expect(tries()).toBe(1);
        await vi.advanceTimersByTimeAsync(1);
        vi.useRealTimers();
        await saving;
        expect(tries()).toBe(2);
      });

      it("is given up after a few tries: the new series is taken back", async () => {
        const { series, created } = refusing(Infinity);
        expect(await saved(series)).toMatchObject({ ...rateLimit, draft: { creation: undefined } });
        expect(writes().filter(([, path]) => String(path).endsWith("_1"))).toHaveLength(5);
        expect(writes().at(-1)?.slice(0, 2)).toEqual(["DELETE", `${EVENTS}/${created()}`]);
      });
    });

    it("if the new series cannot be taken back either, the form says that events may show twice and the next save reuses it", async () => {
      const series = master({ iCalUID: UID, summary: "Meeting" });
      const created = googleWith(series, [changedDay("2026-11-25", { location: "Room 5" })], [slot("2026-11-25").start]);
      const base = googleRequest.getMockImplementation()!;
      googleRequest.mockImplementation(async (...args: unknown[]) => {
        if (args[1] === "PATCH" && String(args[2]).endsWith("_0")) throw { kind: "google", message: "500" };
        if (args[1] === "DELETE") throw { kind: "google", message: "503" };
        return base(...args);
      });
      const error = await saveEvent(renamed(series), "following").catch((e: AppError) => e);
      expect(error).toMatchObject({ message: t.errors.seriesNotTakenBack, draft: { creation: { id: created(), calendarId: PRIMARY } } });
      expect(writes().map(([method]) => method)).toEqual(["POST", "PATCH", "DELETE"]);
    });
  });

  it("from the last day of an all-day series counted in a zone west of the computer's, the old series ends the day before", () => {
    const counted = master({
      start: { date: "2026-11-04", timeZone: "Pacific/Pago_Pago" },
      end: { date: "2026-11-05", timeZone: "Pacific/Pago_Pago" },
      recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE;COUNT=3"],
    });
    const last = occurrence(counted, "2026-11-18", { allDay: true, originalStart: { date: "2026-11-18" } });
    expect(planFollowing(last, counted, 2)).toMatchObject({ kind: "split", truncate: { recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE;UNTIL=20261117"] } });
  });

  const splitWithDeletion = async (scope: Scope, trimAnswerLost = false) => {
    let series = master({ iCalUID: "uid@google.com" });
    googleRequest.mockImplementation(async (_account, method: string, path: string, _query: unknown, body?: RawEvent) => {
      if (method === "GET" && path === EVENTS) return { items: [series] };
      if (method === "GET" && path.endsWith("/instances")) return {};
      if (method === "GET") return series;
      if (method === "PATCH" && path === `${EVENTS}/s`) {
        series = { ...series, ...body };
        if (trimAnswerLost) throw { kind: "network", message: "offline" };
      }
      return { id: "created" };
    });
    const saving = saveEvent({ ...occurrence(series, "2026-11-11"), title: "Renamed" }, "following");
    const deleting = deleteOccurrence(occurrence(series, "2026-11-25"), scope).catch((e: AppError) => e);
    await saving;
    return deleting;
  };

  it.each<[string, Scope]>([
    ["a later day", "this"],
    ["a later day and the following ones", "following"],
  ])("a deletion of %s that comes during a split waits for it and is told the split was here", async (_, scope) => {
    expect(await splitWithDeletion(scope)).toMatchObject({ kind: "series_changed", splitHere: true });
    expect(requests().filter(([method]) => method !== "GET").map(([method, path]) => [method, path])).toEqual([["POST", EVENTS], ["PATCH", `${EVENTS}/s`]]);
  });

  it("a deletion that waited for a split whose trim reached Google but lost its answer is told the split was here", async () => {
    expect(await splitWithDeletion("this", true)).toMatchObject({ kind: "series_changed", splitHere: true });
    expect(requests().filter(([method]) => method === "DELETE")).toEqual([]);
  });

  it("from a date added after a rule ended by a count, the old series keeps its count", () => {
    const series = master({ recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE;COUNT=2", "RDATE:20261202T000000Z"] });
    expect(planFollowing(occurrence(series, "2026-12-02"), series, 2)).toMatchObject({
      kind: "split",
      truncate: { recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE;COUNT=2"] },
    });
  });

  describe("the new series asks its guests again: it takes none of their answers, only the account's own", () => {
    const me = { email: ME, self: true, responseStatus: "accepted" as const };
    const ann = { email: "ann@x", responseStatus: "declined" as const, comment: "Away", additionalGuests: 1 };
    const created = () => requests().find(([method]) => method === "POST")?.[3] as { attendees?: unknown };

    it("with the guests of the series", async () => {
      const series = master({ attendees: [me, ann] });
      google(series);
      const d = occurrence(series, "2026-11-11");
      await saveEvent({ ...d, baseline: bodyBaseline(d), title: "Renamed" }, "following");
      expect(created().attendees).toEqual([me, { email: "ann@x" }]);
    });

    it("with guests changed in the form", async () => {
      const series = master({ attendees: [me, ann] });
      google(series);
      const d = occurrence(series, "2026-11-11", { guests: [me, ann] });
      await saveEvent({ ...d, baseline: bodyBaseline(d), guests: [me, ann, { email: "bob@x" }] }, "following");
      expect(created().attendees).toEqual([{ email: ME, responseStatus: "accepted" }, { email: "ann@x" }, { email: "bob@x" }]);
    });

    const split = (plan: FollowingPlan) => plan as Extract<FollowingPlan, { kind: "split" }>;
    const day = (date: string, attendees: Attendee[]) => {
      const at = { dateTime: `${date}T00:00:00Z`, timeZone: "UTC" };
      return { id: `s_${date}`, recurringEventId: "s", status: "confirmed", originalStartTime: at, start: at, end: { dateTime: `${date}T01:00:00Z`, timeZone: "UTC" }, attendees };
    };

    it("with guests changed in the form on a day the account answered otherwise, the new series takes the series' answer and each such day keeps its own", () => {
      const declined = { ...me, responseStatus: "declined" as const };
      const series = master({ attendees: [me, ann] });
      const d = occurrence(series, "2026-11-11", { guests: [declined, ann] });
      const days = [day("2026-11-11", [declined, ann]), day("2026-11-18", [declined, ann]), day("2026-11-25", [me, { ...ann, responseStatus: "accepted" }])];
      const plan = split(planFollowing({ ...d, baseline: bodyBaseline(d), guests: [declined, ann, { email: "bob@x" }] }, series, 0, days));
      expect(plan.create.attendees).toEqual([{ email: ME, responseStatus: "accepted" }, { email: "ann@x" }, { email: "bob@x" }]);
      const withNewGuests = { attendees: [{ email: ME, responseStatus: "declined" }, { email: "ann@x" }, { email: "bob@x" }] };
      expect(plan.days.map((carried) => carried.patch)).toEqual([withNewGuests, withNewGuests]);
    });

    it.each([
      ["a note", { comment: "Late" }],
      ["a number of extra guests", { additionalGuests: 2 }],
    ])("with guests changed in the form, a day where the account added %s to the series' answer keeps it", (_, added) => {
      const series = master({ attendees: [me, ann] });
      const d = occurrence(series, "2026-11-11", { guests: [me, ann] });
      const days = [day("2026-11-18", [{ ...me, ...added }, ann])];
      const plan = split(planFollowing({ ...d, baseline: bodyBaseline(d), guests: [me, ann, { email: "bob@x" }] }, series, 0, days));
      expect(plan.days.map((carried) => carried.patch)).toEqual([
        { attendees: [{ email: ME, responseStatus: "accepted", ...added }, { email: "ann@x" }, { email: "bob@x" }] },
      ]);
    });

    it("with guests changed in the form, a day the account was no guest of is not carried", () => {
      const series = master({ attendees: [me, ann] });
      const d = occurrence(series, "2026-11-11", { guests: [me, ann] });
      const days = [day("2026-11-18", [ann])];
      expect(split(planFollowing({ ...d, baseline: bodyBaseline(d), guests: [me, ann, { email: "bob@x" }] }, series, 0, days)).days).toEqual([]);
    });

    it("with the guests of the series, a day with a guest of its own that the account declined keeps that guest", () => {
      const series = master({ attendees: [me, ann] });
      const d = occurrence(series, "2026-11-11");
      const declined = { ...me, responseStatus: "declined" as const };
      const days = [day("2026-11-18", [declined, ann, { email: "carl@x" }])];
      const plan = split(planFollowing({ ...d, baseline: bodyBaseline(d), title: "Renamed" }, series, 0, days));
      expect(plan.days.map((carried) => carried.patch)).toEqual([{ attendees: [declined, { email: "ann@x" }, { email: "carl@x" }] }]);
    });

    describe("in a calendar of another person shared with the account, that person and the account each keep their own answer", () => {
      const bob = { email: "bob@x", self: true, responseStatus: "declined" as const };
      const mine = { email: ME, responseStatus: "accepted" as const };
      const series = master({ attendees: [bob, mine, ann] });
      const inBobs = (over: Partial<EventDraft> = {}) => occurrence(series, "2026-11-11", { calendarId: calendarRef(ME, "bob@x"), ...over });

      it("with the guests of the series", () => {
        const d = inBobs();
        expect(split(planFollowing({ ...d, baseline: bodyBaseline(d), title: "Renamed" }, series, 0)).create.attendees).toEqual([bob, mine, { email: "ann@x" }]);
      });

      it("with guests changed in the form, and a day only the account declined keeps that", () => {
        const d = inBobs({ guests: [bob, mine, ann] });
        const days = [day("2026-11-18", [bob, { ...mine, responseStatus: "declined" }, ann])];
        const plan = split(planFollowing({ ...d, baseline: bodyBaseline(d), guests: [bob, mine, ann, { email: "carl@x" }] }, series, 0, days));
        const guests = (answer: string) => [{ email: "bob@x", responseStatus: "declined" }, { email: ME, responseStatus: answer }, { email: "ann@x" }, { email: "carl@x" }];
        expect(plan.create.attendees).toEqual(guests("accepted"));
        expect(plan.days.map((carried) => carried.patch)).toEqual([{ attendees: guests("declined") }]);
      });
    });

    it("guests added in the form to a series that had none keep what the form sent", () => {
      const series = master();
      const d = occurrence(series, "2026-11-11", { guests: [] });
      const plan = split(planFollowing({ ...d, baseline: bodyBaseline(d), guests: [{ email: ME, responseStatus: "accepted" }, { email: "ann@x" }] }, series, 0));
      expect(plan.create.attendees).toEqual([{ email: ME, responseStatus: "accepted" }, { email: "ann@x" }]);
    });

    describe("with guests changed in the form, the organizer, a guest of the opened day only, has accepted the new series, as Google answers a new meeting for its organizer", () => {
      const organizedBy = (organizer: string, email: string, responseStatus: Attendee["responseStatus"], calendarId = "primary") => {
        const series = master({ organizer: { email: organizer, self: true } });
        const answered = { email, responseStatus };
        const d = occurrence(series, "2026-11-11", { calendarId: calendarRef(ME, calendarId), guests: [answered, ann] });
        const days = [day("2026-11-11", [{ ...answered, organizer: true, self: true }, ann])];
        return split(planFollowing({ ...d, baseline: bodyBaseline(d), guests: [answered, ann, { email: "carl@x" }] }, series, 0, days));
      };

      it.each([
        ["the account", ME, ME, "primary"],
        ["the account written in another case", ME, "Me@X", "primary"],
        ["another person in their calendar shared with the account", "bob@x", "Bob@X", "bob@x"],
      ])("%s", (_, organizer, email, calendarId) => {
        const plan = organizedBy(organizer, email, "accepted", calendarId);
        expect(plan.create.attendees).toEqual([{ email, responseStatus: "accepted" }, { email: "ann@x" }, { email: "carl@x" }]);
        expect(plan.days).toEqual([]);
      });

      it("and the opened day it declined keeps that answer", () => {
        const plan = organizedBy(ME, ME, "declined");
        expect(plan.create.attendees).toEqual([{ email: ME, responseStatus: "accepted" }, { email: "ann@x" }, { email: "carl@x" }]);
        expect(plan.days.map((carried) => carried.patch)).toEqual([
          { attendees: [{ email: ME, responseStatus: "declined" }, { email: "ann@x" }, { email: "carl@x" }] },
        ]);
      });
    });

    it("with guests changed in the form, a later day Google gives without guests takes the new series' guests", () => {
      const series = master({ attendees: [me, ann] });
      const d = occurrence(series, "2026-11-11", { guests: [me, ann] });
      const days = [{ ...day("2026-11-18", []), attendees: undefined }];
      expect(split(planFollowing({ ...d, baseline: bodyBaseline(d), guests: [me] }, series, 0, days)).days).toEqual([]);
    });

    describe("with guests changed in the form, the opened day gets the guests a save of that day alone gives it", () => {
      const bob = { email: "bob@x", responseStatus: "accepted" as const };
      const carl = { email: "carl@x" };
      const planned = (seriesGuests: Attendee[], openedGuests: Attendee[], dayGuests: Attendee[], formGuests: Attendee[]) => {
        const series = master({ attendees: seriesGuests });
        const d = occurrence(series, "2026-11-11", { guests: openedGuests });
        return split(planFollowing({ ...d, baseline: bodyBaseline(d), guests: formGuests }, series, 0, [day("2026-11-11", dayGuests)]));
      };

      it("a guest of the series removed from that day only stays in the new series and stays off that day", () => {
        const plan = planned([me, ann, bob], [me, ann], [me, ann], [me, ann, carl]);
        expect(plan.create.attendees).toEqual([{ email: ME, responseStatus: "accepted" }, { email: "ann@x" }, carl, { email: "bob@x" }]);
        expect(plan.days.map((carried) => carried.patch)).toEqual([{ attendees: [{ email: ME, responseStatus: "accepted" }, { email: "ann@x" }, carl] }]);
      });

      it("a guest added to that day in Google while the form was open stays on that day", () => {
        const plan = planned([me, ann], [me, ann], [me, ann, bob], [me, ann, carl]);
        expect(plan.create.attendees).toEqual([{ email: ME, responseStatus: "accepted" }, { email: "ann@x" }, carl]);
        expect(plan.days.map((carried) => carried.patch)).toEqual([
          { attendees: [{ email: ME, responseStatus: "accepted" }, { email: "ann@x" }, carl, { email: "bob@x" }] },
        ]);
      });

      it("a guest removed from that day in Google while the form was open stays off that day", () => {
        const plan = planned([me, ann], [me, ann], [me], [me, ann, carl]);
        expect(plan.create.attendees).toEqual([{ email: ME, responseStatus: "accepted" }, { email: "ann@x" }, carl]);
        expect(plan.days.map((carried) => carried.patch)).toEqual([{ attendees: [{ email: ME, responseStatus: "accepted" }, carl] }]);
      });

      it("a day with the same guests as the new series is not carried", () => {
        expect(planned([me, ann], [me, ann], [me, ann], [me, ann, carl]).days).toEqual([]);
      });
    });

    it("a day the account declined is not carried when the form took the account off the guests", () => {
      const series = master({ attendees: [me, ann] });
      const d = occurrence(series, "2026-11-11", { guests: [me, ann] });
      const days = [day("2026-11-18", [{ ...me, responseStatus: "declined" }, ann])];
      expect(split(planFollowing({ ...d, baseline: bodyBaseline(d), guests: [ann] }, series, 0, days)).days).toEqual([]);
    });

    it("the account added to the guests in the form keeps its answer there, and a day it declined before keeps that", () => {
      const series = master({ attendees: [ann] });
      const d = occurrence(series, "2026-11-11", { guests: [ann] });
      const days = [day("2026-11-18", [{ email: ME, responseStatus: "declined" }, ann])];
      const plan = split(planFollowing({ ...d, baseline: bodyBaseline(d), guests: [ann, { email: ME, responseStatus: "accepted" }] }, series, 0, days));
      expect(plan.create.attendees).toEqual([{ email: "ann@x" }, { email: ME, responseStatus: "accepted" }]);
      expect(plan.days.map((carried) => carried.patch)).toEqual([{ attendees: [{ email: "ann@x" }, { email: ME, responseStatus: "declined" }] }]);
    });

    describe("in a team calendar, where the calendar organizes and the account is a guest without Google's mark", () => {
      const TEAM = "team@group.calendar.google.com";
      const inTeam = (attendees: Attendee[], account = ME) => {
        const series = master({ organizer: { email: TEAM, self: true }, attendees });
        const d = occurrence(series, "2026-11-11", { calendarId: calendarRef(account, TEAM) });
        return { series, renamed: { ...d, baseline: bodyBaseline(d), title: "Renamed" } };
      };

      it.each([
        [ME, ME],
        [ME, "Me@X"],
        ["Me@X", ME],
      ])("the new series keeps the answer of the account %s written as %s", (account, email) => {
        const { series, renamed } = inTeam([{ email, responseStatus: "declined", comment: "Away" }, ann], account);
        expect(split(planFollowing(renamed, series, 0)).create.attendees).toEqual([{ email, responseStatus: "declined", comment: "Away" }, { email: "ann@x" }]);
      });

      it("a day the account declined is carried with that answer", () => {
        const { series, renamed } = inTeam([{ email: ME, responseStatus: "accepted" }, ann]);
        const days = [day("2026-11-25", [{ email: ME, responseStatus: "declined" }, ann])];
        expect(split(planFollowing(renamed, series, 0, days)).days.map((carried) => carried.patch)).toEqual([
          { attendees: [{ email: ME, responseStatus: "declined" }, { email: "ann@x" }] },
        ]);
      });

      const onTheOpenedDayOnly = (email: string, responseStatus: Attendee["responseStatus"]) => {
        const series = master({ organizer: { email: TEAM, self: true }, attendees: [ann] });
        const answered = { email, responseStatus };
        const d = occurrence(series, "2026-11-11", { calendarId: calendarRef(ME, TEAM), guests: [ann, answered] });
        const days = [day("2026-11-11", [ann, answered])];
        return { answered, plan: split(planFollowing({ ...d, baseline: bodyBaseline(d), guests: [ann, answered, { email: "bob@x" }] }, series, 0, days)) };
      };

      it.each([ME, "Me@X"])("with guests changed in the form, an account that is a guest of the opened day only, as %s, has no answer in the new series, and that day keeps its own", (email) => {
        const { answered, plan } = onTheOpenedDayOnly(email, "declined");
        expect(plan.create.attendees).toEqual([{ email: "ann@x" }, { email }, { email: "bob@x" }]);
        expect(plan.days.map((carried) => carried.patch)).toEqual([{ attendees: [{ email: "ann@x" }, answered, { email: "bob@x" }] }]);
      });

      it("with guests changed in the form, the opened day is not carried when the account, a guest of that day only, has not answered it", () => {
        expect(onTheOpenedDayOnly(ME, "needsAction").plan.days).toEqual([]);
      });
    });
  });

  it("from the middle a new series is created and the old one is trimmed, with an email to guests outside Google", async () => {
    const series = master();
    google(series);
    await saveEvent(occurrence(series, "2026-11-11", { originalCalendarId: PRIMARY, calendarId: calendarRef(ME, "sport") }), "following");
    expect(requests().map(([method, path, query]) => [method, path, query])).toEqual([
      ["GET", `${EVENTS}/s`, undefined],
      ["POST", EVENTS, { conferenceDataVersion: "1", supportsAttachments: "true" }],
      ["PATCH", `${EVENTS}/s`, { sendUpdates: "externalOnly" }],
    ]);
    expect(requests()[2][3]).toEqual({ recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE;UNTIL=20261110T235959Z"] });
  });

  it("if the old series can't be trimmed and still goes on, the new one is removed and the error is shown", async () => {
    const series = master();
    const failure = { kind: "google", message: "500" };
    googleRequest.mockImplementation(async (_account, method: string) => {
      if (method === "GET") return series;
      if (method === "POST") return { id: "created" };
      if (method === "PATCH") throw failure;
      return null;
    });
    await expect(saveEvent(occurrence(series), "following")).rejects.toMatchObject(failure);
    const { id } = requests().find(([method]) => method === "POST")?.[3] as { id: string };
    expect(requests().slice(-2).map(([method, path]) => [method, path])).toEqual([["GET", `${EVENTS}/s`], ["DELETE", `${EVENTS}/${id}`]]);
  });

  it("a counted series asks Google how many occurrences already passed, deleted ones too", async () => {
    const series = master({ start: { dateTime: "2026-11-04T09:00:00" }, recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE;COUNT=12"] });
    google(series, {
      timeZone: "Asia/Tokyo",
      items: [
        { id: "1", start: { dateTime: "2026-11-04T09:00:00" } },
        { id: "broken" },
        { id: "moved-earlier", start: { dateTime: "2026-11-11T05:00:00" } },
        { id: "2", start: { dateTime: "2026-11-11T09:00:00" } },
      ],
    });
    await saveEvent(occurrence(series, "2026-11-11", { originalStart: { dateTime: "2026-11-11T00:00:00Z" } }), "following");
    expect(requests()[1].slice(0, 3)).toEqual(["GET", `${EVENTS}/s/instances`, { showDeleted: "true", maxResults: "2500" }]);
    expect(requests().find(([method]) => method === "POST")?.[3]).toMatchObject({
      recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE;COUNT=10"],
    });
  });

  it.each([
    ["in UTC", "RDATE:20261106T000000Z"],
    ["with its zone", "RDATE;TZID=Europe/Warsaw:20261106T010000"],
  ])("a date added to a counted series %s is not one of its count", async (_, rdate) => {
    const series = master({ recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE;COUNT=4", rdate] });
    const day = (date: string) => ({ id: date, originalStartTime: { dateTime: `${date}T00:00:00Z` }, start: { dateTime: `${date}T00:00:00Z` } });
    google(series, { items: ["2026-11-04", "2026-11-06", "2026-11-11", "2026-11-18", "2026-11-25"].map(day) });
    await saveEvent(occurrence(series, "2026-11-11"), "following");
    expect(requests().find(([method]) => method === "POST")?.[3]).toMatchObject({ recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE;COUNT=3"] });
  });

  it("from a date added after a counted rule the form cannot edit ended, the old series keeps its count", async () => {
    const rule = "RRULE:FREQ=WEEKLY;BYDAY=WE;BYSETPOS=1;COUNT=2";
    const series = master({ recurrence: [rule, "RDATE:20261202T000000Z"] });
    const day = (date: string) => ({ id: date, originalStartTime: { dateTime: `${date}T00:00:00Z` } });
    google(series, { items: ["2026-11-04", "2026-11-11", "2026-12-02"].map(day) });
    await saveEvent(occurrence(series, "2026-12-02", { recurrence: ["RRULE:FREQ=DAILY;COUNT=2"] }), "following");
    expect(requests().filter(([method]) => method === "PATCH").map(([, , , body]) => body)).toEqual([{ recurrence: [rule] }]);
  });

  it("saved again after the trim that took the added date off went unconfirmed, a counted rule the form cannot edit keeps its count", async () => {
    const rule = "RRULE:FREQ=WEEKLY;BYDAY=WE;BYSETPOS=1;COUNT=2";
    const before = [rule, "RDATE:20261202T000000Z"];
    const day = (date: string) => ({ id: date, originalStartTime: { dateTime: `${date}T00:00:00Z` } });
    google(master({ recurrence: [rule] }), { items: ["2026-11-04", "2026-11-11"].map(day) });
    const again = { ...occurrence(master({ recurrence: before }), "2026-12-02", { recurrence: ["RRULE:FREQ=DAILY;COUNT=2"] }), creation: { id: "made", calendarId: PRIMARY, tried: [] }, splitSeries: before };
    await saveEvent(again, "following");
    expect(requests().filter(([method]) => method === "PATCH").map(([, , , body]) => body)).toEqual([{ recurrence: [rule] }]);
  });

  it("saved again after the trim of a counted rule the form cannot edit went unconfirmed, the old series is not made longer again", async () => {
    const rule = "RRULE:FREQ=WEEKLY;BYDAY=WE;BYSETPOS=1;COUNT=5";
    const trimmed = master({ recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE;BYSETPOS=1;UNTIL=20261110T235959Z"] });
    const day = (date: string) => ({ id: date, originalStartTime: { dateTime: `${date}T00:00:00Z` } });
    google(trimmed, { items: [day("2026-11-04")] });
    await saveEvent({ ...occurrence(master({ recurrence: [rule] }), "2026-11-11"), creation: { id: "made", calendarId: PRIMARY, tried: [] }, splitSeries: [rule] }, "following");
    expect(requests().filter(([method]) => method === "PATCH").map(([, , , body]) => body)).toEqual([
      { recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE;BYSETPOS=1;UNTIL=20261110T235959Z"] },
    ]);
  });

  it("a counted rule the form cannot edit still loses the occurrences before the split", async () => {
    const rule = "RRULE:FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=3;COUNT=4";
    const series = master({ start: { dateTime: "2027-01-05T00:00:00Z", timeZone: "UTC" }, end: { dateTime: "2027-01-05T01:00:00Z", timeZone: "UTC" }, recurrence: [rule] });
    const day = (date: string) => ({ id: date, originalStartTime: { dateTime: `${date}T00:00:00Z` } });
    google(series, { items: ["2027-01-05", "2027-02-03", "2027-03-03", "2027-04-05"].map(day) });
    await saveEvent(occurrence(series, "2027-02-03"), "following");
    expect(requests().find(([method]) => method === "POST")?.[3]).toMatchObject({
      recurrence: ["RRULE:FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=3;COUNT=3"],
    });
  });

  it("an edited rule or an endless rule needs no count", async () => {
    const series = master();
    google(series);
    await saveEvent(occurrence(series, "2026-11-11", { recurrence: ["RRULE:FREQ=DAILY;COUNT=5"] }), "following");
    forgetMovesOfOthers([]);
    await saveEvent(occurrence(series), "following");
    expect(requests().some(([, path]) => String(path).endsWith("/instances"))).toBe(false);
  });

  it("a counted series is not counted from its first occurrence, with an edited rule, or with two rules, which keep their counts", async () => {
    const counted = "RRULE:FREQ=WEEKLY;BYDAY=WE;COUNT=12";
    const series = master({ recurrence: [counted] });
    google(series);
    await saveEvent(occurrence(series, "2026-11-04"), "following");
    await saveEvent(occurrence(series, "2026-11-11", { recurrence: ["RRULE:FREQ=DAILY;COUNT=5"] }), "following");
    const twoRules = master({ recurrence: [counted, "RRULE:FREQ=MONTHLY"] });
    google(twoRules);
    forgetMovesOfOthers([]);
    await saveEvent(occurrence(twoRules), "following");
    expect(requests().some(([, path]) => String(path).endsWith("/instances"))).toBe(false);
    expect(requests().filter(([method]) => method === "POST").at(-1)?.[3]).toMatchObject({ recurrence: [counted, "RRULE:FREQ=MONTHLY"] });
  });

  it("the new series copies the master's sharing settings and keeps its other hidden fields", () => {
    const shared = {
      summary: "Работа",
      description: "d",
      location: "l",
      colorId: "2",
      attachments: [{ fileUrl: "https://drive/1", title: "План" }],
      attendees: [GUEST],
      reminders: { useDefault: false },
      conferenceData: { conferenceSolution: { name: "Google Meet" } },
      visibility: "private",
      transparency: "transparent",
      guestsCanInviteOthers: false,
      guestsCanModify: true,
      guestsCanSeeOtherGuests: false,
      anyoneCanAddSelf: true,
      source: { url: "https://x" },
    };
    const series = master({ ...shared, extendedProperties: { private: { other: "1" }, shared: { s: "2" } } });
    const plan = planFollowing(occurrence(series, "2026-11-11", { travelMinutes: 10 }), series, 0);
    expect(plan.kind).toBe("split");
    if (plan.kind !== "split") return;
    const { summary: _title, description: _d, location: _l, colorId: _c, attachments: _a, attendees: _g, ...settings } = shared;
    expect(plan.create).toMatchObject(settings);
    expect(plan.create.extendedProperties).toEqual({ private: { other: "1", calmTravelMinutes: "10" }, shared: { s: "2" } });

    const untouched = planFollowing(occurrence(series), series, 0);
    expect(untouched.kind === "split" && untouched.create).toMatchObject({
      colorId: "2",
      attachments: shared.attachments,
      attendees: shared.attendees,
      extendedProperties: { private: { other: "1" }, shared: { s: "2" } },
    });

    const bare = master();
    const plain = planFollowing(occurrence(bare, "2026-11-11", { travelMinutes: 10 }), bare, 0);
    expect(plain.kind === "split" && plain.create.extendedProperties).toEqual({ private: { calmTravelMinutes: "10" } });
  });

  it("the split point is read in the series zone, not the form's", () => {
    const series = master({ start: { dateTime: "2026-11-04T09:00:00", timeZone: "Asia/Tokyo" } });
    const edited = occurrence(series, "2026-11-11", { timeZone: "Europe/London", originalStart: { dateTime: "2026-11-11T09:00:00" } });
    expect(planFollowing(edited, series, 0)).toMatchObject({
      kind: "split",
      truncate: { recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE;UNTIL=20261110T235959Z"] },
    });
  });

  it("a series with only extra dates and no rule keeps its lines", () => {
    const series = master({ recurrence: ["RDATE:20261111T000000Z"] });
    expect(followingRecurrence(occurrence(series), series, 0)).toEqual(["RDATE:20261111T000000Z"]);
    const none = master({ recurrence: undefined });
    expect(followingRecurrence(occurrence(none, "2026-11-11", { originalRecurrence: [] }), none, 0)).toEqual([]);
  });
});

describe("deleting", () => {
  it("an event Google has already removed (410) counts as deleted; one it does not find (404) or another refusal is still an error", async () => {
    googleRequest.mockRejectedValue({ kind: "google", message: "410: Gone", status: 410 });
    await expect(deleteOccurrence(draft({ id: "e" }), "this")).resolves.toBeUndefined();
    for (const refused of [{ kind: "google", message: "404: Not Found", status: 404 }, { kind: "google", message: "403: Forbidden", status: 403 }]) {
      googleRequest.mockRejectedValue(refused);
      await expect(deleteOccurrence(draft({ id: "e" }), "this")).rejects.toEqual(refused);
    }
  });

  it("a regular event or one occurrence is deleted by itself, guests get a cancellation", async () => {
    await deleteOccurrence(draft({ id: "e", guests: [GUEST], originalCalendarId: calendarRef(ME, "old") }), "following");
    await deleteOccurrence(draft({ id: "s_1", recurringEventId: "s" }), "this");
    expect(requests().filter(([method]) => method === "DELETE")).toEqual([
      ["DELETE", "/calendar/v3/calendars/old/events/e", { sendUpdates: "all" }, undefined],
      ["DELETE", `${EVENTS}/s_1`, undefined, undefined],
    ]);
  });

  it("from the first occurrence on, the whole series is deleted, guests get a cancellation", async () => {
    const series = master();
    google(series);
    await deleteOccurrence(occurrence(series, "2026-11-04"), "following");
    await deleteOccurrence(occurrence(series, "2026-11-04", { guests: [GUEST] }), "following");
    expect(requests().filter(([method]) => method === "DELETE")).toEqual([
      ["DELETE", `${EVENTS}/s`, undefined, undefined],
      ["DELETE", `${EVENTS}/s`, { sendUpdates: "all" }, undefined],
    ]);
  });

  it("a series that cannot be read is left alone: the error comes back", async () => {
    const offline = { kind: "network", message: "Can't reach Google" };
    googleRequest.mockRejectedValue(offline);
    await expect(deleteOccurrence(occurrence(master(), "2026-11-11"), "following")).rejects.toEqual(offline);
    expect(requests().map(([method]) => method)).toEqual(["GET"]);
  });

  it("from a later occurrence on, the series is trimmed, guests are told", async () => {
    const series = master();
    google(series);
    await deleteOccurrence(occurrence(series, "2026-11-11"), "following");
    await deleteOccurrence(occurrence(series, "2026-11-11", { guests: [GUEST] }), "following");
    const trimmed = { recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE;UNTIL=20261110T235959Z"] };
    expect(requests().filter(([method]) => method === "PATCH")).toEqual([
      ["PATCH", `${EVENTS}/s`, undefined, trimmed],
      ["PATCH", `${EVENTS}/s`, { sendUpdates: "all" }, trimmed],
    ]);
  });

  it("an all-day series is trimmed to the day before, also from an occurrence moved to a time", async () => {
    const series = master({ start: { date: "2026-11-04" }, end: { date: "2026-11-05" } });
    google(series);
    const allDay = { allDay: true, originalStart: { date: "2026-11-11" } };
    await deleteOccurrence(occurrence(series, "2026-11-11", allDay), "following");
    await deleteOccurrence(occurrence(series, "2026-11-11", { ...allDay, allDay: false }), "following");
    const trimmed = { recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE;UNTIL=20261110"] };
    expect(requests().filter(([method]) => method === "PATCH")).toEqual([
      ["PATCH", `${EVENTS}/s`, undefined, trimmed],
      ["PATCH", `${EVENTS}/s`, undefined, trimmed],
    ]);
  });

  describe("a series changed elsewhere from an earlier day", () => {
    const elsewhere = (scope: Scope) => ({
      kind: "series_changed",
      message: (scope === "following" ? t.errors.deleteDroppedBySplit : t.errors.occurrenceDeleteDroppedBySplit)("Встреча"),
    });

    it.each(["following", "this"] as const)("no longer has the occurrence: the %s deletion sends nothing and says so", async (scope) => {
      const series = master({ recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE;UNTIL=20261110T235959Z"] });
      google(series);
      await expect(deleteOccurrence(occurrence(series, "2026-11-18", { guests: [GUEST] }), scope)).rejects.toEqual(elsewhere(scope));
      expect(requests()).toEqual([["GET", `${EVENTS}/s`, undefined, undefined]]);
    });

    it("from a later day keeps the deletion of the days before it: the part edited there stays", async () => {
      const series = master({ recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE;UNTIL=20261124T235959Z"] });
      google(series);
      await deleteOccurrence(occurrence(series, "2026-11-04", { originalRecurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE"] }), "following");
      await deleteOccurrence(occurrence(series, "2026-11-11", { originalRecurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE"] }), "following");
      await deleteOccurrence(occurrence(series, "2026-11-18"), "this");
      expect(requests().filter(([method]) => method !== "GET")).toEqual([
        ["DELETE", `${EVENTS}/s`, undefined, undefined],
        ["PATCH", `${EVENTS}/s`, undefined, { recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE;UNTIL=20261110T235959Z"] }],
        ["DELETE", `${EVENTS}/s_2026-11-18`, undefined, undefined],
      ]);
    });

    it("tells when the series it went to was changed since the deletion was chosen", async () => {
      const chosen = { originalRecurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE"] };
      const changed = master({ recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE;UNTIL=20261124T235959Z"] });
      google(changed);
      await expect(deleteOccurrence(occurrence(changed, "2026-11-04", chosen), "following")).resolves.toEqual({ seriesChanged: true });
      await expect(deleteOccurrence(occurrence(changed, "2026-11-11", chosen), "following")).resolves.toEqual({ seriesChanged: true });
      await expect(deleteOccurrence(occurrence(changed, "2026-11-11", { originalRecurrence: undefined }), "following")).resolves.toBeUndefined();
      await expect(deleteOccurrence(occurrence(changed, "2026-11-11"), "following")).resolves.toBeUndefined();
      await expect(deleteOccurrence(occurrence(changed, "2026-11-18", chosen), "this")).resolves.toBeUndefined();
      google(master({ recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE;UNTIL=20261110T235959Z"] }));
      await expect(deleteOccurrence(occurrence(master(), "2026-11-11", chosen), "following")).resolves.toBeUndefined();
      google(master({ recurrence: undefined }));
      await expect(deleteOccurrence(occurrence(master(), "2026-11-04", { originalRecurrence: [] }), "following")).resolves.toBeUndefined();
    });

    it("is told from an all-day series this app trimmed before, by the day", async () => {
      const allDay = { allDay: true, originalStart: { date: "2026-11-18" } };
      const trimmedHere = master({ start: { date: "2026-11-04" }, end: { date: "2026-11-05" }, recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE;UNTIL=20261117"] });
      google(trimmedHere);
      await deleteOccurrence(occurrence(trimmedHere, "2026-11-18", allDay), "following");
      const trimmedElsewhere = { ...trimmedHere, recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE;UNTIL=20261116"] };
      google(trimmedElsewhere);
      await expect(deleteOccurrence(occurrence(trimmedElsewhere, "2026-11-18", allDay), "following")).rejects.toEqual(elsewhere("following"));
      expect(requests().map(([method]) => method)).toEqual(["GET", "GET"]);
    });

    it("ended by a count before the deleted days is not made longer", async () => {
      const counted = master({ recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE;COUNT=2"] });
      google(counted);
      await expect(deleteOccurrence(occurrence(counted, "2026-11-25"), "following")).rejects.toEqual(elsewhere("following"));
      await expect(deleteOccurrence(occurrence(counted, "2026-11-25"), "this")).rejects.toEqual(elsewhere("this"));
      expect(requests().map(([method]) => method)).toEqual(["GET", "GET"]);
    });

    it("ended by a count and followed by an added date loses only that date: no new days appear", async () => {
      const counted = master({ recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE;COUNT=2", "RDATE:20261202T000000Z"] });
      google(counted);
      await expect(deleteOccurrence(occurrence(counted, "2026-12-02"), "following")).resolves.toBeUndefined();
      expect(requests().filter(([method]) => method === "PATCH")).toEqual([
        ["PATCH", `${EVENTS}/s`, undefined, { recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE;COUNT=2"] }],
      ]);
    });

    it("an all-day series counted in a zone west of the computer's still has its last day", async () => {
      const counted = master({
        start: { date: "2026-11-04", timeZone: "Pacific/Pago_Pago" },
        end: { date: "2026-11-05", timeZone: "Pacific/Pago_Pago" },
        recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE;COUNT=3"],
      });
      google(counted);
      const last = occurrence(counted, "2026-11-18", { allDay: true, originalStart: { date: "2026-11-18" } });
      await deleteOccurrence(last, "this");
      await deleteOccurrence(last, "following");
      expect(requests().filter(([method]) => method !== "GET")).toEqual([
        ["DELETE", `${EVENTS}/s_2026-11-18`, undefined, undefined],
        ["PATCH", `${EVENTS}/s`, undefined, { recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE;UNTIL=20261117"] }],
      ]);
    });

    describe("with a counted rule the form cannot edit, asks Google where it ends", () => {
      const rule = "RRULE:FREQ=WEEKLY;BYDAY=WE;BYSETPOS=1;COUNT=2";
      const counted = master({ recurrence: [rule] });
      const day = (date: string) => ({ id: `s_${date}`, originalStartTime: { dateTime: `${date}T00:00:00Z` } });
      const instances = { items: [day("2026-11-04"), { id: "broken" }, { ...day("2026-11-11"), status: "cancelled" }] };

      it.each(["following", "this"] as const)("ended before the deleted day: the %s deletion sends nothing and says so", async (scope) => {
        google(counted, instances);
        await expect(deleteOccurrence(occurrence(counted, "2026-11-25"), scope)).rejects.toEqual(elsewhere(scope));
        expect(requests().map(([method, path, query]) => [method, path, query])).toEqual([
          ["GET", `${EVENTS}/s`, undefined],
          ["GET", `${EVENTS}/s/instances`, { showDeleted: "true", maxResults: "2500" }],
        ]);
      });

      it("going on to the deleted day: the series is trimmed before it", async () => {
        google(counted, instances);
        await deleteOccurrence(occurrence(counted, "2026-11-11"), "following");
        expect(requests().filter(([method]) => method === "PATCH")).toEqual([
          ["PATCH", `${EVENTS}/s`, undefined, { recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE;BYSETPOS=1;UNTIL=20261110T235959Z"] }],
        ]);
      });

      it("a rule Google gives no occurrences of, every day excluded, stays as it is; the added dates from the deleted day go", async () => {
        const series = master({ recurrence: [rule, "EXDATE:20261104T000000Z,20261111T000000Z", "RDATE:20261125T000000Z"] });
        google(series, {});
        await deleteOccurrence(occurrence(series, "2026-11-25"), "following");
        expect(requests().filter(([method]) => method === "PATCH").map(([, , , body]) => body)).toEqual([
          { recurrence: [rule, "EXDATE:20261104T000000Z,20261111T000000Z"] },
        ]);
      });
    });

    it("ended by a count after the deleted day is trimmed before it", async () => {
      const counted = master({ recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE;COUNT=10"] });
      google(counted);
      await deleteOccurrence(occurrence(counted, "2026-11-25"), "following");
      expect(requests().filter(([method]) => method === "PATCH")).toEqual([
        ["PATCH", `${EVENTS}/s`, undefined, { recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE;UNTIL=20261124T235959Z"] }],
      ]);
    });

    it("is told for one day of an all-day series cut before it, by the day", async () => {
      const allDay = { allDay: true, originalStart: { date: "2026-11-18" } };
      const cutTo = (until: string) => master({ start: { date: "2026-11-04" }, end: { date: "2026-11-05" }, recurrence: [`RRULE:FREQ=WEEKLY;BYDAY=WE;UNTIL=${until}`] });
      google(cutTo("20261116"));
      await expect(deleteOccurrence(occurrence(cutTo("20261116"), "2026-11-18", allDay), "this")).rejects.toEqual(elsewhere("this"));
      expect(requests()).toEqual([["GET", `${EVENTS}/s`, undefined, undefined]]);
      google(cutTo("20261118"));
      await deleteOccurrence(occurrence(cutTo("20261118"), "2026-11-18", allDay), "this");
      expect(requests().at(-1)).toEqual(["DELETE", `${EVENTS}/s_2026-11-18`, undefined, undefined]);
    });

    it("is told from a timed series this app trimmed before, by the second", async () => {
      google(master({ recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE;UNTIL=20261117T235958Z"] }));
      await expect(deleteOccurrence(occurrence(master(), "2026-11-18"), "following")).rejects.toEqual(elsewhere("following"));
      google(master({ recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE;UNTIL=20261117T235959Z"] }));
      await expect(deleteOccurrence(occurrence(master(), "2026-11-18"), "following")).resolves.toBeUndefined();
    });
  });

  describe("a deletion waiting behind this app's own trim of its series", () => {
    const trimmedOnPatch = () => {
      let series = master();
      googleRequest.mockImplementation(async (_account, method: string, _path: string, _query: unknown, body?: RawEvent) => {
        if (method === "GET") return series;
        if (method === "PATCH") series = { ...series, ...body };
        return {};
      });
    };

    it.each([
      ["2026-11-18", "this"],
      ["2026-11-18", "following"],
      ["2026-11-11", "this"],
    ] as const)("on %s, the day of the trim or later, counts as done: the %s deletion sends nothing more", async (day, scope) => {
      trimmedOnPatch();
      const first = deleteOccurrence(occurrence(master(), "2026-11-11"), "following");
      const later = deleteOccurrence(occurrence(master(), day), scope);
      await first;
      await expect(later).resolves.toBeUndefined();
      expect(requests().map(([method]) => method)).toEqual(["GET", "PATCH", "GET"]);
    });

    it("of an earlier day is still deleted", async () => {
      trimmedOnPatch();
      const first = deleteOccurrence(occurrence(master(), "2026-11-18"), "following");
      const earlier = deleteOccurrence(occurrence(master(), "2026-11-11"), "this");
      await first;
      await earlier;
      expect(requests().filter(([method]) => method !== "GET").map(([method, path]) => [method, path])).toEqual([
        ["PATCH", `${EVENTS}/s`],
        ["DELETE", `${EVENTS}/s_2026-11-11`],
      ]);
    });

    it("is not forgotten when a write of another event ends meanwhile", async () => {
      trimmedOnPatch();
      const series = googleRequest.getMockImplementation() as (...args: unknown[]) => Promise<unknown>;
      let read!: () => void;
      const late = new Promise<void>((done) => (read = done));
      googleRequest.mockImplementation(async (...args: unknown[]) => {
        const answer = await series(...args);
        if (args[1] !== "PATCH" && requests().length === 3) await late;
        return answer;
      });
      const first = deleteOccurrence(occurrence(master(), "2026-11-11"), "following");
      const later = deleteOccurrence(occurrence(master(), "2026-11-18"), "this");
      await first;
      await vi.waitFor(() => expect(requests()).toHaveLength(3));
      await moveEvent({ ...draft(), id: "other" });
      read();
      await expect(later).resolves.toBeUndefined();
    });

    it("is forgotten once no write of the series waits behind it", async () => {
      trimmedOnPatch();
      await deleteOccurrence(occurrence(master(), "2026-11-11"), "following");
      await expect(deleteOccurrence(occurrence(master(), "2026-11-18"), "this")).rejects.toMatchObject({ kind: "series_changed" });
    });
  });

  it("one occurrence still in its series is deleted after a look at the series", async () => {
    google(master({ recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE;UNTIL=20261118T000000Z"] }));
    await deleteOccurrence(occurrence(master(), "2026-11-18"), "this");
    expect(requests()).toEqual([
      ["GET", `${EVENTS}/s`, undefined, undefined],
      ["DELETE", `${EVENTS}/s_2026-11-18`, undefined, undefined],
    ]);
  });

  it("one occurrence of a series without a rule, gone or with an unreadable day is deleted without a judgment", async () => {
    for (const recurrence of [[], undefined]) {
      google(master({ recurrence }));
      await deleteOccurrence(occurrence(master(), "2026-11-18"), "this");
    }
    google(master({ recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE;UNTIL=20261110T235959Z"] }));
    await deleteOccurrence(occurrence(master(), "2026-11-18", { originalStart: { dateTime: "unreadable" } }), "this");
    googleRequest.mockImplementation(async (_account, method: string) => {
      if (method === "GET") throw { kind: "google", message: "404: Not Found", status: 404 };
      return {};
    });
    await deleteOccurrence(occurrence(master(), "2026-11-18"), "this");
    expect(requests().filter(([method]) => method === "DELETE")).toHaveLength(4);
  });

  it("one occurrence whose series cannot be read is left alone: the error comes back", async () => {
    const offline = { kind: "network", message: "Can't reach Google" };
    googleRequest.mockRejectedValue(offline);
    await expect(deleteOccurrence(occurrence(master(), "2026-11-18"), "this")).rejects.toEqual(offline);
    expect(requests().map(([method]) => method)).toEqual(["GET"]);
  });

  it("a series with no rule to trim sends nothing", async () => {
    const series = master({ recurrence: undefined });
    google(series);
    await deleteOccurrence(occurrence(series, "2026-11-11"), "following");
    expect(requests().map(([method]) => method)).toEqual(["GET"]);
  });

  it("a retry of a trim that already went through sends nothing, so guests get no second email", async () => {
    const series = master({ recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE;UNTIL=20261110T235959Z"] });
    google(series);
    await deleteOccurrence(occurrence(series, "2026-11-11", { guests: [GUEST] }), "following");
    expect(requests().map(([method]) => method)).toEqual(["GET"]);
  });
});

describe("deleting a meeting two accounts are invited to", () => {
  const WORK = "work@x";
  const copy = { calendarId: calendarRef(WORK, "primary"), id: "ws_1", recurringEventId: "ws", own: true as const, notifiesGuests: false };
  const gone = { kind: "google", message: "410: Gone", status: 410 };
  const offline = { kind: "network", message: "Can't reach Google" };
  /** [account, method, path, query] of every request */
  const sent = () => googleRequest.mock.calls.map(([account, method, path, query]) => [account, method, path, query]);
  /** Google where each account has its own copy of the weekly series */
  const twoSeries = () =>
    googleRequest.mockImplementation(async (account: string, method: string) =>
      method === "GET" ? master({ id: account === WORK ? "ws" : "s" }) : {},
    );
  const failing = (byAccount: Record<string, unknown>) =>
    googleRequest.mockImplementation(async (account: string) => {
      if (byAccount[account]) throw byAccount[account];
      return { id: "there" };
    });

  it("every copy in a calendar its account owns is deleted; one it can only read or in someone else's calendar is left alone", async () => {
    const readOnly = { calendarId: calendarRef(WORK, "team"), id: "t1", readOnly: true as const };
    const someoneElses = { calendarId: calendarRef(WORK, "kate@x"), id: "k1" };
    await deleteOccurrence(draft({ id: "e", recurringEventId: "s", alsoIn: [copy, readOnly, someoneElses] }), "this");
    expect(sent().filter(([, method]) => method === "DELETE")).toEqual([
      [ME, "DELETE", `${EVENTS}/e`, undefined],
      [WORK, "DELETE", `${EVENTS}/ws_1`, undefined],
    ]);
  });

  describe("a guest added in Google, whom the app has not seen", () => {
    const changes = () => sent().filter(([, method]) => method !== "GET").map(([account, method, , query]) => [account, method, (query as { sendUpdates?: string } | undefined)?.sendUpdates]);
    const single = (over: Partial<EventDraft>) => draft({ id: "e", ...over });
    const CASES: [string, (over: Partial<EventDraft>) => EventDraft, Scope, string][] = [
      ["one event", single, "this", "DELETE"],
      ["one day of a series", (over) => occurrence(master(), "2026-11-11", over), "this", "DELETE"],
      ["\"This and following\"", (over) => occurrence(master(), "2026-11-11", over), "following", "PATCH"],
      ["a whole series", (over) => occurrence(master(), "2026-11-04", over), "following", "DELETE"],
    ];

    it.each(CASES)("%s: gets the email when the meeting is one's own", async (_, chosen, scope, method) => {
      twoSeries();
      await deleteOccurrence(chosen({ guests: [] }), scope);
      expect(changes()).toEqual([[ME, method, "all"]]);
    });

    it.each(CASES)("%s: someone else's meeting taken off one's own calendar emails no one", async (_, chosen, scope, method) => {
      twoSeries();
      await deleteOccurrence(chosen({ guests: undefined }), scope);
      expect(changes()).toEqual([[ME, method, undefined]]);
    });

    it.each(CASES)("%s: chosen in an older version, Google is asked who organizes the copy of the other account", async (_, chosen, scope, method) => {
      const old = { ...copy, notifiesGuests: undefined };
      const organizedBy = (organizer: RawEvent["organizer"]) =>
        googleRequest.mockReset().mockImplementation(async (account: string, asked: string) =>
          asked === "GET" ? { ...master({ id: account === WORK ? "ws" : "s" }), organizer } : {});
      for (const [organizer, email] of [[{ email: WORK, self: true }, "all"], [{ email: ME }, undefined]] as const) {
        organizedBy(organizer);
        await deleteOccurrence(chosen({ guests: undefined, alsoIn: [old] }), scope);
        expect(changes().sort()).toEqual([[ME, method, undefined], [WORK, method, email]]);
      }
    });

    it("chosen in an older version, one day of a series the other account does not see: that day tells who organizes it", async () => {
      googleRequest.mockImplementation(async (account: string, method: string, path: string) => {
        if (account === WORK && path.endsWith("/ws")) throw { kind: "google", message: "404: Not Found", status: 404 };
        return method === "GET" ? { ...master(), organizer: { email: account, self: true } } : {};
      });
      await deleteOccurrence(occurrence(master(), "2026-11-11", { guests: undefined, alsoIn: [{ ...copy, notifiesGuests: undefined }] }), "this");
      expect(changes().sort()).toEqual([[ME, "DELETE", undefined], [WORK, "DELETE", "all"]]);
    });

    it.each([["not found", undefined], ["cancelled", { id: "ws_1", status: "cancelled" }]])("chosen in an older version, with the copy %s since: it counts as deleted", async (_, left) => {
      googleRequest.mockImplementation(async (account: string, method: string) => {
        if (account === WORK && !(left && method === "GET")) throw gone;
        return left ?? {};
      });
      await expect(deleteOccurrence(draft({ id: "e", alsoIn: [{ ...copy, recurringEventId: undefined, notifiesGuests: undefined }] }), "this")).resolves.toBeUndefined();
      expect(changes()).toEqual([[ME, "DELETE", undefined], [WORK, "DELETE", left ? "all" : undefined]]);
    });

    it("chosen in an older version, and Google does not tell who organizes the copy: it waits for another try", async () => {
      failing({ [WORK]: offline });
      await expect(deleteOccurrence(draft({ id: "e", alsoIn: [{ ...copy, notifiesGuests: undefined }] }), "this")).rejects.toEqual({ ...offline, account: WORK, notDeletedIn: [calendarRef(WORK, "primary")] });
      expect(changes()).toEqual([[ME, "DELETE", undefined]]);
    });

    it.each([
      ["nothing", null], ["an empty event", {}], ["an event without an id", { organizer: { self: true } }],
    ])("chosen in an older version, and Google answers with %s: it waits for another try, no copy is deleted without the emails", async (_, answer) => {
      googleRequest.mockImplementation(async (account: string, method: string) => (account === WORK && method === "GET" ? answer : {}));
      const old = { ...copy, recurringEventId: undefined, notifiesGuests: undefined };
      const error = await deleteOccurrence(draft({ id: "e", alsoIn: [old] }), "this").catch((e: unknown) => e);
      expect(error).toEqual({ kind: "other", internal: true, message: t.errors.network, account: WORK, notDeletedIn: [calendarRef(WORK, "primary")] });
      expect(logError.mock.calls).toEqual([["Google did not tell what the event to delete is"]]);
      logError.mockReset();
      expect(triedAgainLater(error as AppError)).toBe(true);
      expect(changes()).toEqual([[ME, "DELETE", undefined]]);
    });

    it("an empty answer about the series: it waits for another try, no single day is deleted in its place", async () => {
      googleRequest.mockImplementation(async (account: string, method: string, path: string) => (method === "GET" && path.endsWith("/ws") ? null : { ...master({ id: "s" }), organizer: { email: account, self: true } }));
      const error = await deleteOccurrence(occurrence(master(), "2026-11-11", { guests: undefined, alsoIn: [{ ...copy, notifiesGuests: undefined }] }), "following").catch((e: unknown) => e);
      expect(triedAgainLater(error as AppError)).toBe(true);
      expect(changes()).toEqual([[ME, "PATCH", undefined]]);
    });

    it.each([["organizes it", { email: WORK, self: true }, "all"], ["is invited", { email: ME }, undefined]])("chosen in an older version, Google gives the copy without its time and the account %s: that tells enough", async (_, organizer, email) => {
      googleRequest.mockImplementation(async (_a: string, method: string) => (method === "GET" ? { id: "ws_1", organizer } : {}));
      await deleteOccurrence(draft({ id: "e", alsoIn: [{ ...copy, recurringEventId: undefined, notifiesGuests: undefined }] }), "this");
      expect(changes()).toEqual([[ME, "DELETE", undefined], [WORK, "DELETE", email]]);
    });

    it("chosen in an older version, a day of a series: the series is asked for once, and it tells who organizes it", async () => {
      googleRequest.mockImplementation(async (account: string, method: string, path: string) => {
        if (method !== "GET") return {};
        if (path !== `${EVENTS}/${account === WORK ? "ws" : "s"}`) throw new Error(`unexpected ${account} ${path}`);
        return { ...master({ id: account === WORK ? "ws" : "s" }), organizer: { email: account, self: true } };
      });
      await deleteOccurrence(occurrence(master(), "2026-11-11", { guests: undefined, alsoIn: [{ ...copy, notifiesGuests: undefined }] }), "following");
      expect(sent().filter(([account]) => account === WORK).map(([, method, path, query]) => [method, path, query])).toEqual([
        ["GET", `${EVENTS}/ws`, undefined], ["PATCH", `${EVENTS}/ws`, { sendUpdates: "all" }],
      ]);
    });

    it("a deletion sent again after its answer was lost ends without a second one", async () => {
      googleRequest.mockRejectedValue(gone);
      await expect(deleteOccurrence(draft({ id: "e", guests: [] }), "this")).resolves.toBeUndefined();
      expect(changes()).toEqual([[ME, "DELETE", "all"]]);
    });
  });

  it("the copy of the account that organizes the meeting tells its guests, an invited copy does not, whichever is shown", async () => {
    const organized = { ...copy, notifiesGuests: true };
    await deleteOccurrence(draft({ id: "e", alsoIn: [organized] }), "this");
    await deleteOccurrence(draft({ id: "e", guests: [GUEST], alsoIn: [copy] }), "this");
    expect(sent().filter(([, method]) => method === "DELETE")).toEqual([
      [ME, "DELETE", `${EVENTS}/e`, undefined],
      [WORK, "DELETE", `${EVENTS}/ws_1`, { sendUpdates: "all" }],
      [ME, "DELETE", `${EVENTS}/e`, { sendUpdates: "all" }],
      [WORK, "DELETE", `${EVENTS}/ws_1`, undefined],
    ]);
  });

  it("from the first occurrence on, the whole series of every copy is deleted; the organizer's copy tells its guests", async () => {
    twoSeries();
    await deleteOccurrence(occurrence(master(), "2026-11-04", { alsoIn: [{ ...copy, notifiesGuests: true }] }), "following");
    expect(sent().filter(([, method]) => method === "DELETE")).toEqual([
      [ME, "DELETE", `${EVENTS}/s`, undefined],
      [WORK, "DELETE", `${EVENTS}/ws`, { sendUpdates: "all" }],
    ]);
  });

  it("from a later occurrence on, the organizer's copy tells its guests about the trim", async () => {
    twoSeries();
    await deleteOccurrence(occurrence(master(), "2026-11-11", { alsoIn: [{ ...copy, notifiesGuests: true }] }), "following");
    expect(sent().filter(([, method]) => method === "PATCH")).toEqual([
      [ME, "PATCH", `${EVENTS}/s`, undefined],
      [WORK, "PATCH", `${EVENTS}/ws`, { sendUpdates: "all" }],
    ]);
  });

  it("from a later occurrence on, the series of every copy is trimmed; a copy of that occurrence alone is deleted", async () => {
    twoSeries();
    const single = { calendarId: calendarRef("home@x", "primary"), id: "single", own: true as const, notifiesGuests: false };
    await deleteOccurrence(occurrence(master(), "2026-11-11", { alsoIn: [copy, single] }), "following");
    const trimmed = { recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE;UNTIL=20261110T235959Z"] };
    expect(googleRequest.mock.calls.filter(([, method]) => method !== "GET").map(([account, method, path, , body]) => [account, method, path, body])).toEqual([
      ["home@x", "DELETE", `${EVENTS}/single`, undefined],
      [ME, "PATCH", `${EVENTS}/s`, trimmed],
      [WORK, "PATCH", `${EVENTS}/ws`, trimmed],
    ]);
    expect(sent().filter(([account]) => account === "home@x").map(([, method]) => method)).toEqual(["DELETE"]);
  });

  it("a copy whose series Google does not give is deleted as that occurrence", async () => {
    googleRequest.mockImplementation(async (account: string, method: string) => {
      if (account === WORK && method === "GET") throw { kind: "google", message: "404: Not Found", status: 404 };
      return method === "GET" ? master() : {};
    });
    await deleteOccurrence(occurrence(master(), "2026-11-11", { alsoIn: [copy] }), "following");
    expect(sent().filter(([account]) => account === WORK).map((r) => r.slice(1, 3))).toEqual([
      ["GET", `${EVENTS}/ws`],
      ["DELETE", `${EVENTS}/ws_1`],
    ]);
  });

  it("a copy Google has already removed (the organizer's cancellation reached it) or no longer finds counts as deleted", async () => {
    for (const already of [gone, { kind: "google", message: "404: Not Found", status: 404 }]) {
      failing({ [WORK]: already });
      await expect(deleteOccurrence(draft({ id: "e", alsoIn: [copy] }), "this")).resolves.toBeUndefined();
    }
  });

  it("a copy in an account signed out meanwhile does not fail the deletion, one whose sign-in expired does", async () => {
    const expired: AppError = { kind: "not_signed_in", message: "sign in" };
    failing({ [WORK]: expired });
    const known = (...emails: string[]) => setCurrent({ clientSource: "file", accounts: emails.map((email) => ({ email, signedIn: true, features: [] })) });
    try {
      known(ME, WORK);
      await expect(deleteOccurrence(draft({ id: "e", alsoIn: [copy] }), "this")).rejects.toEqual({ ...expired, account: WORK, notDeletedIn: [calendarRef(WORK, "primary")] });
      known(ME);
      await expect(deleteOccurrence(draft({ id: "e", alsoIn: [copy] }), "this")).resolves.toBeUndefined();
    } finally {
      setCurrent(null);
    }
  });

  it("a retry after the shown copy is gone still deletes the other copies", async () => {
    failing({ [ME]: gone });
    await expect(deleteOccurrence(draft({ id: "e", alsoIn: [copy] }), "this")).resolves.toBeUndefined();
    expect(sent()).toContainEqual([WORK, "DELETE", `${EVENTS}/ws_1`, undefined]);
  });

  it("a copy that fails does not stop the others; its error names its account", async () => {
    const home = { calendarId: calendarRef("home@x", "primary"), id: "h1", own: true as const, notifiesGuests: false };
    failing({ [WORK]: offline });
    await expect(deleteOccurrence(draft({ id: "e", alsoIn: [copy, home] }), "this")).rejects.toEqual({ ...offline, account: WORK, notDeletedIn: [calendarRef(WORK, "primary")] });
    expect(sent()).toContainEqual(["home@x", "DELETE", `${EVENTS}/h1`, undefined]);
    expect(sent()).toContainEqual([ME, "DELETE", `${EVENTS}/e`, undefined]);
  });

  const BOTH = [ME, WORK].map((account) => calendarRef(account, "primary"));

  it("asked for again before Google answered it goes once, and again when the first one failed", async () => {
    const again = () => Promise.allSettled([deleteOccurrence(draft({ id: "e" }), "this"), deleteOccurrence(draft({ id: "e" }), "this")]);
    failing({});
    expect(await again()).toEqual([{ status: "fulfilled", value: undefined }, { status: "fulfilled", value: { joined: true } }]);
    expect(sent()).toHaveLength(1);
    await deleteOccurrence(draft({ id: "e" }), "this");
    expect(sent()).toHaveLength(2);
    failing({ [ME]: offline });
    expect(await again()).toEqual([offline, offline].map((reason) => ({ status: "rejected", reason })));
    expect(sent()).toHaveLength(4);
  });

  it("of several failures, one that will be tried again comes back, with every calendar that still has the event, so the deletion stays in the log", async () => {
    const refused = { kind: "google", message: "403: Forbidden", status: 403 };
    const expired = { kind: "not_signed_in", message: "expired" };
    failing({ [ME]: refused, [WORK]: offline });
    await expect(deleteOccurrence(draft({ id: "e", alsoIn: [copy] }), "this")).rejects.toEqual({ ...offline, account: WORK, notDeletedIn: BOTH });
    failing({ [ME]: offline, [WORK]: refused });
    await expect(deleteOccurrence(draft({ id: "e", alsoIn: [copy] }), "this")).rejects.toEqual({ ...offline, notDeletedIn: BOTH });
    failing({ [ME]: refused, [WORK]: expired });
    await expect(deleteOccurrence(draft({ id: "e", alsoIn: [copy] }), "this")).rejects.toEqual({ ...expired, account: WORK, notDeletedIn: BOTH });
    failing({ [ME]: refused, [WORK]: { kind: "google", message: "500", status: 500 } });
    await expect(deleteOccurrence(draft({ id: "e", alsoIn: [copy] }), "this")).rejects.toMatchObject({ status: 500 });
  });

  it("tells a deletion that removed the event and failed for good only in a copy, so it will not be tried again", async () => {
    const refused = { kind: "google", message: "403: Forbidden", status: 403 };
    const failure = (byAccount: Record<string, unknown>) => {
      failing(byAccount);
      return deleteOccurrence(draft({ id: "e", alsoIn: [copy] }), "this").catch((e: AppError) => e);
    };
    expect(onlyCopiesFailed((await failure({ [WORK]: refused })) as AppError)).toBe(true);
    expect(onlyCopiesFailed((await failure({ [ME]: gone, [WORK]: refused })) as AppError)).toBe(true);
    for (const notRemoved of [{ [ME]: refused, [WORK]: refused }, { [ME]: offline, [WORK]: refused }, { [ME]: refused }]) {
      expect(onlyCopiesFailed((await failure(notRemoved)) as AppError)).toBe(false);
    }
    expect(onlyCopiesFailed((await failure({ [WORK]: offline })) as AppError)).toBe(false);
  });

  it("a failure of the app itself that does not come back is logged", async () => {
    const bug = { kind: "other", message: "bug" };
    failing({ [ME]: offline, [WORK]: bug });
    await expect(deleteOccurrence(draft({ id: "e", alsoIn: [copy] }), "this")).rejects.toEqual({ ...offline, notDeletedIn: BOTH });
    expect(logError).toHaveBeenCalledWith("delete of a meeting copy failed", { ...bug, account: WORK });
    logError.mockReset();
    failing({ [ME]: bug, [WORK]: { kind: "google", message: "403", status: 403 } });
    await expect(deleteOccurrence(draft({ id: "e", alsoIn: [copy] }), "this")).rejects.toEqual({ ...bug, notDeletedIn: BOTH });
    expect(logError).not.toHaveBeenCalled();
  });

});

describe("occurrence start", () => {
  it("a regular event starts at its start", () => {
    const start = new Date(Date.UTC(2026, 10, 4, 9));
    expect(occurrenceStart({ start })).toBe(start);
  });
});

describe("invitations", () => {
  const invite = (attendees?: CalendarEvent["attendees"]): CalendarEvent => ({
    key: "k",
    id: "e",
    calendarId: PRIMARY,
    account: ME,
    title: "Созвон",
    start: new Date(),
    end: new Date(),
    allDay: false,
    recurring: false,
    organizerSelf: false,
    attendees,
  });

  it("our answer is 'not yet' until we answer", () => {
    expect(myResponse(invite([GUEST, { email: ME, self: true }]))).toBe("needsAction");
  });

  it("only our own answer goes to Google, and the guests are told", async () => {
    await respondToEvent(invite([GUEST, { email: ME, self: true, responseStatus: "needsAction" }]), "accepted");
    expect(requests()).toEqual([
      ["PATCH", `${EVENTS}/e`, { sendUpdates: "all" }, { attendeesOmitted: true, attendees: [{ email: ME, responseStatus: "accepted" }] }],
    ]);
  });

  it("without us in the guest list there is nothing to answer", async () => {
    await expect(respondToEvent(invite(), "accepted")).rejects.toEqual({ kind: "other", message: "not invited" });
    await expect(respondToEvent(invite([GUEST]), "accepted")).rejects.toEqual({ kind: "other", message: "not invited" });
    expect(googleRequest).not.toHaveBeenCalled();
    expect(withResponse(invite(), "accepted").attendees).toBeUndefined();
  });

  it.each([
    ["declined", "declined"],
    ["accepted", "possible"],
    ["tentative", "possible"],
  ] as const)("%s in a calendar open to two accounts is the answer of its other copy, not of other calendars, events and colleagues", (status, attendance) => {
    const copy = (googleId: string, id: string, over: Partial<MeetingCopy> = {}): MeetingCopy =>
      ({ calendarId: calendarRef("work@x", googleId), id, own: true, attendance: "possible", ...over });
    const event = { ...invite([{ email: ME, self: true }]), calendarId: calendarRef(ME, "work@x") };
    const others = [copy("other@x", "e", { attendance: "declined" }), copy("work@x", "e2", { attendance: "declined" }), copy("work@x", "e", { own: undefined, attendance: undefined })];
    expect(withResponse({ ...event, alsoIn: [copy("work@x", "e"), ...others] }, status).alsoIn).toEqual([copy("work@x", "e", { attendance }), ...others]);
  });
});

describe("the Do not disturb mark of a meeting two accounts are invited to", () => {
  const alsoIn = [{ calendarId: calendarRef("work@x", "primary"), id: "w1", recurringEventId: "ws" }];
  const mark = (value: string) => ({ extendedProperties: { private: { calmRemindInQuiet: value } } });
  const quietly = { sendUpdates: "none" };
  const saved = (over: Partial<EventDraft> = {}): EventDraft => {
    const d = draft({ id: "e", alsoIn, ...over });
    return { ...d, baseline: bodyBaseline(d) };
  };
  /** [method, path, query, body] of the requests to the other account */
  const toCopies = () =>
    googleRequest.mock.calls.filter(([account]) => account === "work@x").map(([, method, path, query, body]) => [method, path, query, body]);

  it("marking writes the mark to every copy, without emails to guests", async () => {
    await expect(saveEditedEvent({ ...saved(), remindInQuiet: true })).resolves.toBeUndefined();
    expect(toCopies()).toEqual([["PATCH", `${EVENTS}/w1`, quietly, mark("1")]]);
  });

  it("unmarking takes it off every copy", async () => {
    await saveEditedEvent({ ...saved({ remindInQuiet: true }), remindInQuiet: false });
    expect(toCopies()).toEqual([["PATCH", `${EVENTS}/w1`, quietly, mark("0")]]);
  });

  it("a copy in a calendar the account can only read is left alone", async () => {
    await saveEditedEvent({ ...saved({ alsoIn: [...alsoIn, { calendarId: calendarRef("work@x", "team"), id: "t1", readOnly: true }] }), remindInQuiet: true });
    expect(toCopies()).toEqual([["PATCH", `${EVENTS}/w1`, quietly, mark("1")]]);
  });

  it("a save that leaves the mark as it was does not touch the copies", async () => {
    await saveEditedEvent({ ...saved({ remindInQuiet: true }), title: "Другая" });
    await saveEditedEvent({ ...saved(), title: "Другая" });
    expect(toCopies()).toEqual([]);
  });

  it("a copy that could not be marked does not undo the save: its account and error come back, the event was saved once", async () => {
    googleRequest.mockImplementation(async (account: string) => {
      if (account === "work@x") throw { kind: "network", message: "Can't reach Google" };
      return {};
    });
    await expect(saveEditedEvent({ ...saved(), remindInQuiet: true })).resolves.toEqual({
      notMarked: [{ account: "work@x", error: { kind: "network", message: "Can't reach Google" } }],
    });
    expect(googleRequest.mock.calls.filter(([account]) => account === ME).map(([, method]) => method)).toEqual(["PATCH"]);
  });

  it("every copy that failed comes back with its account and error, while the other copies are marked", async () => {
    const copies = [
      ...alsoIn,
      { calendarId: calendarRef("work@x", "team"), id: "t1" },
      { calendarId: calendarRef("home@x", "primary"), id: "h1" },
      { calendarId: calendarRef("club@x", "primary"), id: "c1" },
    ];
    const offline = { kind: "network", message: "Can't reach Google" };
    const expired = { kind: "not_signed_in", message: "expired" };
    googleRequest.mockImplementation(async (account: string) => {
      if (account === "work@x") throw offline;
      if (account === "club@x") throw expired;
      return {};
    });
    await expect(saveEditedEvent({ ...saved({ alsoIn: copies }), remindInQuiet: true })).resolves.toEqual({
      notMarked: [
        { account: "work@x", error: offline },
        { account: "work@x", error: offline },
        { account: "club@x", error: expired },
      ],
    });
    expect(googleRequest.mock.calls.filter(([account]) => account === "home@x").map(([, method, path]) => [method, path])).toEqual([["PATCH", `${EVENTS}/h1`]]);
  });

  it("'this and following' from the first occurrence marks the whole series of every copy", async () => {
    const series = master();
    google(series);
    const d = occurrence(series, "2026-11-04", { alsoIn: [...alsoIn, { calendarId: calendarRef("work@x", "primary"), id: "single" }] });
    await expect(saveEditedEvent({ ...d, baseline: bodyBaseline(d), remindInQuiet: true }, "following")).resolves.toBeUndefined();
    expect(toCopies()).toEqual([
      ["PATCH", `${EVENTS}/ws`, quietly, mark("1")],
      ["PATCH", `${EVENTS}/single`, quietly, mark("1")],
    ]);
  });

  it("'this and following' from a later occurrence starts a new series of this copy only: the other copies are left alone", async () => {
    const series = master();
    google(series);
    const d = occurrence(series, "2026-11-11", { alsoIn });
    await expect(saveEditedEvent({ ...d, baseline: bodyBaseline(d), remindInQuiet: true }, "following")).resolves.toEqual({ newSeries: true });
    expect(toCopies()).toEqual([]);
  });
});

describe("consecutive drags", () => {
  it("keeps the third drag behind the second and releases the queue after the last write", async () => {
    const gates: (() => void)[] = [];
    const hold = () => new Promise<void>((done) => gates.push(done));
    googleRequest.mockImplementationOnce(hold).mockImplementationOnce(hold);
    const drag = () => moveEvent({ ...draft(), id: "drag" });
    const first = drag();
    const second = moveEvent({ ...draft({ originalCalendarId: PRIMARY, calendarId: calendarRef(ME, "other") }), id: "drag" });
    await vi.waitFor(() => expect(gates).toHaveLength(1));
    gates[0]();
    await first;
    await vi.waitFor(() => expect(gates).toHaveLength(2));
    const third = drag();
    await moveEvent({ ...draft(), id: "other" });
    expect(requests().map(([, path]) => path)).toEqual([EVENTS + "/drag", EVENTS + "/drag", EVENTS + "/other"]);
    gates[1]();
    await Promise.all([second, third]);
    const next = drag();
    await vi.waitFor(() => expect(requests()).toHaveLength(5));
    await next;
  });

  it.each([true, false])("waits for the previous move of this event only, even on failure (%s)", async (fail) => {
    let finish!: () => void;
    const offline = { kind: "network", message: "offline" };
    googleRequest.mockImplementationOnce(() => new Promise<void>((resolve, reject) => {
      finish = () => fail ? reject(offline) : resolve();
    }));
    const drag = (id: string, startTime: string, endTime: string) => moveEvent({ ...draft({ startTime, endTime }), id });
    const first = drag("e", "10:00", "11:00");
    const second = drag("e", "11:00", "12:00");
    await drag("other", "12:00", "13:00");
    const sent = () => requests().map(([, path, , body]) => [path, (body as { start: { dateTime: string } }).start.dateTime]);
    const before = sent();
    finish();
    if (fail) await expect(first).rejects.toEqual(offline);
    else await first;
    await second;
    expect(before).toEqual([
      [EVENTS + "/e", "2026-11-04T10:00:00.000Z"],
      [EVENTS + "/other", "2026-11-04T12:00:00.000Z"],
    ]);
    expect(sent().at(-1)).toEqual([EVENTS + "/e", "2026-11-04T11:00:00.000Z"]);
  });
});

describe("a guest-list change keeps the answers guests gave in Google while the form was open", () => {
  const me = { email: ME, self: true, responseStatus: "accepted" as const };
  const opened = { email: "guest@x", responseStatus: "needsAction" as const, comment: "note one" };
  const answeredSince = { email: "Guest@X", responseStatus: "accepted" as const, comment: "note three", additionalGuests: 2 };
  const patched = () => requests().find(([method]) => method === "PATCH")?.[3] as { attendees?: Attendee[] };
  const onGoogle = (event: RawEvent) =>
    googleRequest.mockImplementation(async (_account, method: string) => (method === "GET" ? event : { id: "created" }));
  const withGuests = (d: EventDraft, guests: Attendee[]): EventDraft => ({ ...d, baseline: bodyBaseline(d), guests });

  it("adding a guest sends each guest's answer, note and extra guests as Google has them now", async () => {
    onGoogle({ id: "e", attendees: [{ ...me, organizer: true }, answeredSince, { email: "gone@x", responseStatus: "declined" }] });
    const d = draft({ id: "e", guests: [me, opened, { email: "gone@x", responseStatus: "declined" }] });
    await saveEvent(withGuests(d, [me, opened, { email: "new@x" }]));
    expect(requests().map(([method, path]) => [method, path])).toEqual([["GET", `${EVENTS}/e`], ["PATCH", `${EVENTS}/e`]]);
    expect(patched().attendees).toEqual([
      { email: ME, responseStatus: "accepted" },
      { email: "guest@x", responseStatus: "accepted", comment: "note three", additionalGuests: 2 },
      { email: "new@x" },
    ]);
  });

  it("a note the guest cleared in Google is not sent back", async () => {
    onGoogle({ id: "e", attendees: [{ email: "guest@x", responseStatus: "tentative" }] });
    const d = draft({ id: "e", guests: [opened, { email: "b@x" }] });
    await saveEvent(withGuests(d, [opened]));
    expect(patched().attendees).toEqual([{ email: "guest@x", responseStatus: "tentative" }]);
  });

  it("one occurrence of a series reads that occurrence", async () => {
    onGoogle({ id: "s_1", attendees: [answeredSince] });
    const d = draft({ id: "s_1", recurringEventId: "s", guests: [opened] });
    await saveEvent(withGuests(d, [opened, { email: "new@x" }]), "this");
    expect(requests()[0].slice(0, 2)).toEqual(["GET", `${EVENTS}/s_1`]);
    expect(patched().attendees?.[0]).toEqual({ email: "guest@x", responseStatus: "accepted", comment: "note three", additionalGuests: 2 });
  });

  it("an event moved to another calendar is read there", async () => {
    onGoogle({ id: "e", attendees: [answeredSince] });
    const d = draft({ id: "e", guests: [opened] });
    await saveEvent({ ...withGuests(d, [opened, { email: "new@x" }]), originalCalendarId: PRIMARY, calendarId: calendarRef(ME, "work") });
    expect(requests().map(([method, path]) => [method, path])).toEqual([
      ["POST", `${EVENTS}/e/move`],
      ["GET", "/calendar/v3/calendars/work/events/e"],
      ["PATCH", "/calendar/v3/calendars/work/events/e"],
    ]);
  });

  it("a failed read after the move says where the event is now", async () => {
    googleRequest.mockImplementation(async (_account, method: string) => {
      if (method === "GET") throw { kind: "network", message: "offline" };
      return {};
    });
    const d = draft({ id: "e", guests: [opened] });
    const work = calendarRef(ME, "work");
    const saving = saveEvent({ ...withGuests(d, [opened, { email: "new@x" }]), originalCalendarId: PRIMARY, calendarId: work });
    await expect(saving).rejects.toMatchObject({ kind: "network", draft: { originalCalendarId: work, movingTo: undefined } });
    expect(requests().map(([method]) => method)).toEqual(["POST", "GET"]);
  });

  it("a change that leaves the guests alone does not read the event", async () => {
    const d = draft({ id: "e", guests: [opened] });
    await saveEvent({ ...d, baseline: bodyBaseline(d), location: "Room 2" });
    expect(requests().map(([method]) => method)).toEqual(["PATCH"]);
  });

  it("'this and following' from the first occurrence takes the answers the series has now", async () => {
    const series = master({ attendees: [me, answeredSince] });
    google(series);
    const d = occurrence(series, "2026-11-04", { guests: [me, opened] });
    await saveEvent(withGuests(d, [me, opened, { email: "new@x" }]), "following");
    expect(patched().attendees).toEqual([
      { email: ME, responseStatus: "accepted" },
      { email: "guest@x", responseStatus: "accepted", comment: "note three", additionalGuests: 2 },
      { email: "new@x" },
    ]);
  });
});

describe("a guest-list change keeps the guests added in Google while the form was open", () => {
  const me = { email: ME, self: true, responseStatus: "accepted" as const };
  const ann = { email: "ann@x", responseStatus: "accepted" as const };
  const addedSince = { email: "Zoe@X", responseStatus: "tentative" as const, comment: "maybe", id: "google-id", organizer: false };
  const patched = () => requests().find(([method]) => method === "PATCH")?.[3] as { attendees?: Attendee[] };
  const created = () => requests().find(([method]) => method === "POST")?.[3] as { attendees?: Attendee[] };
  const onGoogle = (event: RawEvent) =>
    googleRequest.mockImplementation(async (_account, method: string) => (method === "GET" ? event : { id: "created" }));
  const withGuests = (d: EventDraft, guests: Attendee[]): EventDraft => ({ ...d, baseline: bodyBaseline(d), guests });

  it("a guest added in Google stays, after the form's guests, with the answer Google has", async () => {
    onGoogle({ id: "e", attendees: [me, ann, addedSince] });
    const d = draft({ id: "e", guests: [me, ann] });
    await saveEvent(withGuests(d, [me, ann, { email: "new@x" }]));
    expect(patched().attendees).toEqual([
      { email: ME, responseStatus: "accepted" },
      ann,
      { email: "new@x" },
      { email: "Zoe@X", responseStatus: "tentative", comment: "maybe" },
    ]);
  });

  it("a guest removed in the form stays removed even if Google still has it", async () => {
    onGoogle({ id: "e", attendees: [me, ann, addedSince] });
    const d = draft({ id: "e", guests: [me, ann, { email: "zoe@x" }] });
    await saveEvent(withGuests(d, [me]));
    expect(patched().attendees).toEqual([{ email: ME, responseStatus: "accepted" }]);
  });

  it("a guest added both in the form and in Google meanwhile is sent once", async () => {
    onGoogle({ id: "e", attendees: [me, addedSince] });
    const d = draft({ id: "e", guests: [me] });
    await saveEvent(withGuests(d, [me, { email: "zoe@x" }]));
    expect(patched().attendees).toEqual([
      { email: ME, responseStatus: "accepted" },
      { email: "zoe@x", responseStatus: "tentative", comment: "maybe" },
    ]);
  });

  it("one occurrence of a series keeps a guest added to that occurrence", async () => {
    onGoogle({ id: "s_1", attendees: [ann, addedSince] });
    const d = draft({ id: "s_1", recurringEventId: "s", guests: [ann] });
    await saveEvent(withGuests(d, []), "this");
    expect(patched().attendees).toEqual([{ email: "Zoe@X", responseStatus: "tentative", comment: "maybe" }]);
  });

  it("'this and following' from the first occurrence keeps a guest added to the series", async () => {
    const series = master({ attendees: [me, ann, addedSince] });
    google(series);
    const d = occurrence(series, "2026-11-04", { guests: [me, ann] });
    await saveEvent(withGuests(d, [me]), "following");
    expect(patched().attendees).toEqual([
      { email: ME, responseStatus: "accepted" },
      { email: "Zoe@X", responseStatus: "tentative", comment: "maybe" },
    ]);
  });

  const patchQuery = () => requests().find(([method]) => method === "PATCH")?.[2];

  it("a guest added in Google gets Google's email about the change even when the organizer removed all the others", async () => {
    onGoogle({ id: "e", attendees: [{ ...me, organizer: true }, ann, addedSince] });
    const d = draft({ id: "e", guests: [me, ann] });
    await saveEvent(withGuests(d, [me]));
    expect(patchQuery()).toEqual({ sendUpdates: "all" });
  });

  it("'this and following' from the first occurrence emails a guest added to the series", async () => {
    const series = master({ attendees: [me, ann, addedSince] });
    google(series);
    const d = occurrence(series, "2026-11-04", { guests: [me, ann] });
    await saveEvent(withGuests(d, [me]), "following");
    expect(patchQuery()).toEqual({ conferenceDataVersion: "1", supportsAttachments: "true", sendUpdates: "all" });
  });

  it("'this and following' from a later occurrence gives the new series a guest added to the series, asked again", async () => {
    const series = master({ attendees: [me, ann, addedSince] });
    google(series);
    const d = occurrence(series, "2026-11-11", { guests: [me, ann] });
    await saveEvent(withGuests(d, [me, { email: "new@x" }]), "following");
    expect(created().attendees).toEqual([{ email: ME, responseStatus: "accepted" }, { email: "new@x" }, { email: "Zoe@X" }]);
  });
});

describe("a change of one's own meeting asks Google to email its guests, whoever the form shows", () => {
  const me = { email: ME, self: true, organizer: true, responseStatus: "accepted" as const };
  const ann = { email: "ann@x", responseStatus: "accepted" as const };
  const zoe = { email: "zoe@x", responseStatus: "needsAction" as const };
  const ALL = { sendUpdates: "all" };
  const SERIES = { conferenceDataVersion: "1", supportsAttachments: "true" };
  const patchQuery = () => requests().find(([method]) => method === "PATCH")?.[2];
  const onGoogle = (event: RawEvent) =>
    googleRequest.mockImplementation(async (_account, method: string) => (method === "GET" ? event : { id: "created" }));
  const opened = (d: EventDraft, over: Partial<EventDraft>): EventDraft => ({ ...d, baseline: bodyBaseline(d), ...over });

  it("the guests the organizer removed, all of them, get the cancellation", async () => {
    onGoogle({ id: "e", attendees: [me, ann] });
    const d = draft({ id: "e", guests: [ann] });
    await saveEvent(opened(d, { guests: [] }));
    expect(patchQuery()).toEqual(ALL);
  });

  it("a guest added in Google while the form showed none hears of a new time, with no read first", async () => {
    onGoogle({ id: "e", attendees: [me, zoe] });
    const d = draft({ id: "e", guests: [] });
    await saveEvent(opened(d, { startTime: "11:00", endTime: "12:00" }));
    expect(requests().map(([method, , query]) => [method, query])).toEqual([["PATCH", ALL]]);
  });

  it("someone else's meeting: a change of one's own reminder emails no one", async () => {
    onGoogle({ id: "e", attendees: [{ email: "bob@x", organizer: true }, { email: ME, self: true }, ann] });
    const d = draft({ id: "e", reminders: [10] });
    await saveEvent(opened(d, { reminders: [30] }));
    expect(requests().map(([method, , query]) => [method, query])).toEqual([["PATCH", undefined]]);
  });

  type Moved = EventDraft & { id: string };
  /** the query beside the emails, and the fields sent: never the guests, whom the app may not know */
  const QUICK: [string, (d: Moved) => Promise<unknown>, object, string[]][] = [
    ["dragged, moved from Ctrl+K or taken back by Undo", moveEvent, {}, ["end", "start"]],
    ["given a video call from Ctrl+K", (d) => patchEvent({ ...d, addMeet: true }, ["addMeet"]), { conferenceDataVersion: "1" }, ["conferenceData"]],
    ["given a color from Ctrl+K", (d) => patchEvent({ ...d, colorId: "5" }, ["colorId"]), {}, ["colorId"]],
  ];
  const DAYS: [string, Partial<EventDraft>][] = [
    ["a single event", {}],
    ["an all-day event", { allDay: true }],
    ["a day of a series", { recurringEventId: "s", originalStart: { dateTime: "2026-11-04T01:00:00Z" } }],
  ];
  describe.each(QUICK)("%s without the form", (_, change, query, fields) => {
    const sent = () => requests().map(([method, path, asked, body]) => [method, path, asked, Object.keys(body as object).sort()]);

    it.each(DAYS)("%s: a guest added in Google hears of it though the screen shows none, with no read first", async (_, over) => {
      onGoogle({ id: "e", attendees: [me, zoe] });
      await change({ ...draft({ ...over, guests: [] }), id: "e" });
      expect(sent()).toEqual([["PATCH", `${EVENTS}/e`, { ...query, ...ALL }, fields]]);
    });

    it("someone else's meeting: no one gets an email", async () => {
      onGoogle({ id: "e", attendees: [{ email: "bob@x", organizer: true }, { email: ME, self: true }, ann] });
      await change({ ...draft({ guests: undefined }), id: "e" });
      expect(sent()).toEqual([["PATCH", `${EVENTS}/e`, Object.keys(query).length ? query : undefined, fields]]);
    });
  });

  it("'this and following' from the first occurrence: the guests removed from the series get the cancellation", async () => {
    const series = master({ attendees: [me, ann] });
    google(series);
    const d = occurrence(series, "2026-11-04", { guests: [ann] });
    await saveEvent(opened(d, { guests: [] }), "following");
    expect(patchQuery()).toEqual({ ...SERIES, ...ALL });
  });

  it("'this and following' from the first occurrence: a guest added to the series hears of a new time", async () => {
    const series = master({ attendees: [me, zoe] });
    google(series);
    const d = occurrence(series, "2026-11-04", { guests: [] });
    await saveEvent(opened(d, { startTime: "02:00", endTime: "03:00" }), "following");
    expect(patchQuery()).toEqual({ ...SERIES, ...ALL });
  });

  it("'this and following' from the first occurrence of someone else's series emails no one", async () => {
    const series = master({ attendees: [{ email: "bob@x", organizer: true }, { email: ME, self: true }, ann] });
    google(series);
    const d = occurrence(series, "2026-11-04", { reminders: [10] });
    await saveEvent(opened(d, { reminders: [30] }), "following");
    expect(patchQuery()).toEqual(SERIES);
  });
});

describe("a guest-list change keeps out the guests removed in Google while the form was open", () => {
  const me = { email: ME, self: true, organizer: true, responseStatus: "accepted" as const };
  const ann = { email: "ann@x", responseStatus: "accepted" as const };
  const patched = () => requests().find(([method]) => method === "PATCH")?.[3] as { attendees?: Attendee[] };
  const onGoogle = (event: RawEvent) =>
    googleRequest.mockImplementation(async (_account, method: string) => (method === "GET" ? event : { id: "created" }));
  const withGuests = (d: EventDraft, guests: Attendee[]): EventDraft => ({ ...d, baseline: bodyBaseline(d), guests });

  it("a guest removed in Google stays removed, a guest added in the form is sent", async () => {
    onGoogle({ id: "e", attendees: [me] });
    const d = draft({ id: "e", guests: [me, { email: "Ann@X" }] });
    await saveEvent(withGuests(d, [me, { email: "Ann@X" }, { email: "new@x" }]));
    expect(patched().attendees).toEqual([{ email: ME, responseStatus: "accepted" }, { email: "new@x" }]);
  });

  it("removing the last guest elsewhere leaves only the ones added in the form", async () => {
    onGoogle({ id: "e" });
    const d = draft({ id: "e", guests: [ann] });
    await saveEvent(withGuests(d, [ann, { email: "new@x" }]));
    expect(patched().attendees).toEqual([{ email: "new@x" }]);
  });

  it("one occurrence of a series keeps out a guest removed from that occurrence", async () => {
    onGoogle({ id: "s_1", attendees: [me] });
    const d = draft({ id: "s_1", recurringEventId: "s", guests: [me, ann] });
    await saveEvent(withGuests(d, [me, ann, { email: "new@x" }]), "this");
    expect(patched().attendees).toEqual([{ email: ME, responseStatus: "accepted" }, { email: "new@x" }]);
  });

  it("a guest removed in Google and added again in the form is sent", async () => {
    const yan = { email: "yan@x", responseStatus: "accepted" as const, comment: "fine" };
    onGoogle({ id: "e", attendees: [me, ann] });
    const d = draft({ id: "e", guests: [me, yan, ann] });
    await saveEvent(withGuests(d, [me, ann, { email: "yan@x" }, { email: "new@x" }]));
    expect(patched().attendees).toEqual([{ email: ME, responseStatus: "accepted" }, ann, { email: "yan@x" }, { email: "new@x" }]);
  });

  it("'this and following' from the first occurrence keeps a guest of that day the series lacks, asked again", async () => {
    const series = master({ attendees: [me] });
    google(series);
    const d = occurrence(series, "2026-11-04", { guests: [me, ann] });
    await saveEvent(withGuests(d, [me, ann, { email: "new@x" }]), "following");
    expect(patched().attendees).toEqual([{ email: ME, responseStatus: "accepted" }, { email: "ann@x" }, { email: "new@x" }]);
  });

  it("'this and following' from the first occurrence: its organizer, a guest of that day only, has accepted the series", async () => {
    const series = master({ organizer: { email: ME, self: true }, attendees: [ann] });
    google(series);
    const d = occurrence(series, "2026-11-04", { guests: [{ email: ME, responseStatus: "declined" }, { ...ann, responseStatus: "declined" }] });
    await saveEvent(withGuests(d, [...(d.guests as Attendee[]), { email: "new@x" }]), "following");
    expect(patched().attendees).toEqual([{ email: ME, responseStatus: "accepted" }, ann, { email: "new@x" }]);
  });
});

describe("'this and following' from the first occurrence with guests edited gives each day a guest answered otherwise its answers back, as Google gives every day a guest added to the series with its answer", () => {
  const UID = "uid@google.com";
  const ann = { email: "ann@x", responseStatus: "accepted" as const };
  const at = (date: string) => ({ dateTime: `${date}T00:00:00Z`, timeZone: "UTC" });
  const day = (date: string, attendees: Attendee[], status = "confirmed"): RawEvent =>
    ({ id: `s_${date}`, recurringEventId: "s", status, originalStartTime: at(date), start: at(date), end: { dateTime: `${date}T01:00:00Z`, timeZone: "UTC" }, attendees });
  const declined = { email: ME, responseStatus: "declined" as const, comment: "away", organizer: true, self: true };
  const accepted = { email: ME, responseStatus: "accepted" as const, organizer: true, self: true };
  const series = master({ iCalUID: UID, organizer: { email: ME, self: true }, attendees: [ann] });
  const first = (guests: Attendee[]) => occurrence(series, "2026-11-04", { guests });
  const seriesPlan = (plan: FollowingPlan) => plan as Extract<FollowingPlan, { kind: "series" }>;
  const carl = { email: "carl@x" };

  const meBack: DayAnswers = { id: "s_2026-11-04", guests: [{ email: ME, responseStatus: "declined", comment: "away" }], series: [{ email: ME, responseStatus: "accepted" }] };

  it("a day a guest answered otherwise than the series is given is read again; a guest the series keeps as it was, a day without guests and a cancelled day are not", () => {
    const d = first([declined, ann]);
    const annDeclined = { ...ann, responseStatus: "declined" as const };
    const days = [
      day("2026-11-04", [declined, ann]),
      day("2026-11-11", [accepted, ann]),
      day("2026-11-18", [accepted, annDeclined]),
      { ...day("2026-11-25", []), attendees: undefined },
      day("2026-12-02", [declined, ann], "cancelled"),
    ];
    const plan = seriesPlan(planFollowing({ ...d, baseline: bodyBaseline(d), guests: [declined, ann, carl] }, series, 0, days));
    expect(plan.patch.attendees).toEqual([{ email: ME, responseStatus: "accepted" }, ann, carl]);
    expect(plan.days).toEqual([meBack]);
  });

  it("a guest of that day only, who declined it, is given that answer back on that day", async () => {
    const dan = { email: "dan@x", responseStatus: "declined" as const, comment: "not that day" };
    const opened = day("2026-11-04", [accepted, ann, dan]);
    googleRequest.mockImplementation(async (_account, method: string, path: string) => {
      if (method === "GET" && path === EVENTS) return { items: [series, opened] };
      if (method === "GET" && path === `${EVENTS}/s_2026-11-04`) return day("2026-11-04", [accepted, ann, { email: "dan@x", responseStatus: "needsAction" }, carl]);
      if (method === "GET") return series;
      return {};
    });
    const d = first([accepted, ann, dan]);
    await saveEvent({ ...d, baseline: bodyBaseline(d), guests: [accepted, ann, dan, carl] }, "following");
    expect(requests().filter(([method]) => method === "PATCH").map(([, path, , body]) => [path, body])).toEqual([
      [`${EVENTS}/s`, { attendees: [{ email: ME, responseStatus: "accepted" }, ann, { email: "dan@x" }, carl] }],
      [`${EVENTS}/s_2026-11-04`, { attendees: [{ email: ME, responseStatus: "accepted" }, ann, dan, carl] }],
    ]);
  });

  it("a change that leaves the guests alone reads no day again", () => {
    const d = first([declined, ann]);
    expect(seriesPlan(planFollowing({ ...d, baseline: bodyBaseline(d), title: "Renamed" }, series, 0, [day("2026-11-04", [declined, ann])])).days).toEqual([]);
  });

  const onGoogle = (dayAfter: RawEvent) =>
    googleRequest.mockImplementation(async (_account, method: string, path: string) => {
      if (method === "GET" && path === EVENTS) return { items: [series, day("2026-11-04", [declined, ann])] };
      if (method === "GET" && path === `${EVENTS}/s_2026-11-04`) return dayAfter;
      if (method === "GET") return series;
      return {};
    });
  const save = (over: Partial<EventDraft> = {}) => {
    const d = first([declined, ann]);
    return saveEvent({ ...d, baseline: bodyBaseline(d), guests: [declined, ann, carl], ...over }, "following");
  };
  const writes = () => requests().filter(([method]) => method !== "GET");

  it("after the series, the day gets its answer back on the guests Google gives it, with no email", async () => {
    onGoogle(day("2026-11-04", [accepted, { email: "Bob@X", responseStatus: "tentative" }, carl]));
    await save();
    expect(writes().map(([method, path, query, body]) => [method, path, query, body])).toEqual([
      ["PATCH", `${EVENTS}/s`, { conferenceDataVersion: "1", supportsAttachments: "true", sendUpdates: "all" }, { attendees: [{ email: ME, responseStatus: "accepted" }, ann, carl] }],
      ["PATCH", `${EVENTS}/s_2026-11-04`, { sendUpdates: "none" }, { attendees: [{ email: ME, responseStatus: "declined", comment: "away" }, { email: "Bob@X", responseStatus: "tentative" }, carl] }],
    ]);
  });

  it("a day that cannot be read after the series changed is left to the next save, which gives its answers back", async () => {
    const after = day("2026-11-04", [accepted, ann, carl]);
    let dayRead = 0;
    googleRequest.mockImplementation(async (_account, method: string, path: string) => {
      if (method === "GET" && path === EVENTS) return { items: [series, dayRead ? after : day("2026-11-04", [declined, ann])] };
      if (method === "GET" && path === `${EVENTS}/s_2026-11-04`) {
        if (!dayRead++) throw { kind: "google", status: 403, message: "forbidden" };
        return after;
      }
      if (method === "GET") return series;
      return {};
    });
    const d = first([declined, ann]);
    const edited = { ...d, baseline: bodyBaseline(d), guests: [declined, ann, carl] };
    const failed = await saveEvent(edited, "following").then(() => undefined, (e: AppError) => e);
    expect(failed).toMatchObject({ status: 403, message: t.errors.answersNotBack, draft: { answersBack: [meBack], baseline: bodyBaseline(edited) } });
    googleRequest.mockClear();
    await saveEvent({ ...edited, ...failed?.draft }, "following");
    expect(writes().map(([method, path, , body]) => [method, path, body])).toEqual([
      ["PATCH", `${EVENTS}/s_2026-11-04`, { attendees: [{ email: ME, responseStatus: "declined", comment: "away" }, ann, carl] }],
    ]);
  });

  it("a series whose rule changed with the guests counts as having it: the next save sends the series nothing again", async () => {
    const rule = ["RRULE:FREQ=WEEKLY;BYDAY=WE;COUNT=5"];
    googleRequest.mockImplementation(async (_account, method: string, path: string) => {
      if (method === "GET" && path === EVENTS) return { items: [series, day("2026-11-04", [declined, ann])] };
      if (method === "GET" && path === `${EVENTS}/s_2026-11-04`) throw { kind: "google", status: 403, message: "forbidden" };
      if (method === "GET") return series;
      return {};
    });
    const d = first([declined, ann]);
    const edited = { ...d, baseline: bodyBaseline(d), guests: [declined, ann, carl], recurrence: rule };
    const failed = await saveEvent(edited, "following").then(() => undefined, (e: AppError) => e);
    expect(failed?.draft).toMatchObject({ recurrence: rule, originalRecurrence: rule, recurrenceChosen: false });
    googleRequest.mockClear();
    await saveEvent({ ...edited, ...failed?.draft }, "following").catch(() => undefined);
    expect(writes()).toEqual([]);
  });

  it("a series change whose answer was lost keeps the days to give back; the next save sends the series nothing Google already has", async () => {
    let seriesNow: RawEvent = series;
    googleRequest.mockImplementation(async (_account, method: string, path: string) => {
      if (method === "GET" && path === EVENTS) return { items: [seriesNow, day("2026-11-04", seriesNow === series ? [declined, ann] : [accepted, ann, carl])] };
      if (method === "GET" && path === `${EVENTS}/s_2026-11-04`) return day("2026-11-04", [accepted, ann, carl]);
      if (method === "GET") return seriesNow;
      if (method === "PATCH" && path === `${EVENTS}/s`) {
        seriesNow = { ...series, attendees: [{ ...carl, responseStatus: "needsAction" }, { ...ann, displayName: "Ann" }, accepted] };
        throw { kind: "network", message: "offline" };
      }
      return {};
    });
    const d = first([declined, ann]);
    const edited = { ...d, baseline: bodyBaseline(d), guests: [declined, ann, carl] };
    const failed = await saveEvent(edited, "following").then(() => undefined, (e: AppError) => e);
    expect(failed).toMatchObject({ kind: "network", draft: { answersBack: [meBack] } });
    googleRequest.mockClear();
    await saveEvent({ ...edited, ...failed?.draft }, "following");
    expect(writes().map(([method, path, , body]) => [method, path, body])).toEqual([
      ["PATCH", `${EVENTS}/s_2026-11-04`, { attendees: [{ email: ME, responseStatus: "declined", comment: "away" }, ann, carl] }],
    ]);
  });

  it.each([
    ["another guest in place of one sent", [accepted, ann, { email: "dan@x", responseStatus: "needsAction" as const }]],
    ["a guest the series has as optional", [accepted, ann, { ...carl, responseStatus: "needsAction" as const, optional: true }]],
    ["no guests", undefined],
  ])("a series with %s is sent the guests", async (_, attendees) => {
    onGoogle(day("2026-11-04", [accepted, ann, carl]));
    const seriesNow = { ...series, attendees };
    googleRequest.mockImplementation(async (_account, method: string, path: string) => {
      if (method === "GET" && path === EVENTS) return { items: [seriesNow] };
      if (method === "GET") return seriesNow;
      return {};
    });
    await save({ answersBack: [] });
    expect(writes().map(([method, path]) => [method, path])).toEqual([["PATCH", `${EVENTS}/s`]]);
  });

  it("a guest removed in the form whom the series still has is removed by the next save", async () => {
    google({ ...series, attendees: [accepted, ann] });
    await save({ guests: [declined], answersBack: [] });
    expect(writes().map(([method, path, , body]) => [method, path, body])).toEqual([["PATCH", `${EVENTS}/s`, { attendees: [{ email: ME, responseStatus: "accepted" }] }]]);
  });

  it("a field the series already has is not sent again", async () => {
    google({ ...series, summary: "Renamed" });
    const d = first([declined, ann]);
    await saveEvent({ ...d, baseline: bodyBaseline(d), title: "Renamed", location: "Room 2", answersBack: [] }, "following");
    expect(writes().map(([method, path, , body]) => [method, path, body])).toEqual([["PATCH", `${EVENTS}/s`, { location: "Room 2" }]]);
  });

  it("a series change Google refused keeps no days to give back", async () => {
    googleRequest.mockImplementation(async (_account, method: string, path: string) => {
      if (method === "GET" && path === EVENTS) return { items: [series, day("2026-11-04", [declined, ann])] };
      if (method === "GET") return series;
      throw { kind: "google", status: 403, message: "forbidden" };
    });
    const failed = await save().then(() => undefined, (e: AppError) => e);
    expect(failed).toMatchObject({ status: 403 });
    expect(failed?.draft).toBeUndefined();
  });

  it("a save of this event alone gives the answers waiting from an earlier save back first", async () => {
    onGoogle(day("2026-11-04", [accepted, ann, carl]));
    const d = first([declined, ann]);
    await saveEvent({ ...d, baseline: bodyBaseline(d), answersBack: [meBack], title: "Renamed" }, "this");
    expect(writes().map(([method, path, , body]) => [method, path, body])).toEqual([
      ["PATCH", `${EVENTS}/s_2026-11-04`, { attendees: [{ email: ME, responseStatus: "declined", comment: "away" }, ann, carl] }],
      ["PATCH", `${EVENTS}/s_2026-11-04`, { summary: "Renamed" }],
    ]);
  });

  it("a save of this event alone after Cancel, with nothing changed, only gives the answers back", async () => {
    onGoogle(day("2026-11-04", [accepted, ann, carl]));
    const d = first([declined, ann]);
    const opened = { ...d, baseline: bodyBaseline(d), answersBack: [meBack] };
    expect(sendsNothing(opened, "this")).toBe(false);
    await saveEvent(opened, "this");
    expect(writes().map(([method, path]) => [method, path])).toEqual([["PATCH", `${EVENTS}/s_2026-11-04`]]);
  });

  it("a save of this event alone whose answers cannot go back keeps them waiting and changes nothing", async () => {
    googleRequest.mockImplementation(async (_account, method: string) => {
      if (method === "GET") throw { kind: "google", status: 403, message: "forbidden" };
      return {};
    });
    const d = first([declined, ann]);
    const failed = await saveEvent({ ...d, baseline: bodyBaseline(d), answersBack: [meBack], title: "Renamed" }, "this").then(() => undefined, (e: AppError) => e);
    expect(failed).toMatchObject({ status: 403, message: t.errors.answersNotBack, draft: { answersBack: [meBack] } });
    expect(writes()).toEqual([]);
  });

  it("a day that cannot be read after the ones before it were given back is left to the next save alone", async () => {
    googleRequest.mockImplementation(async (_account, method: string, path: string) => {
      if (method === "GET" && path === EVENTS) return { items: [series, day("2026-11-04", [declined, ann]), day("2026-11-11", [declined, ann])] };
      if (method === "GET" && path === `${EVENTS}/s_2026-11-11`) throw { kind: "google", status: 403, message: "forbidden" };
      if (method === "GET" && path.startsWith(`${EVENTS}/s_`)) return day("2026-11-04", [accepted, ann, carl]);
      if (method === "GET") return series;
      return {};
    });
    const d = first([declined, ann]);
    const edited = { ...d, baseline: bodyBaseline(d), guests: [declined, ann, carl] };
    const failed = await saveEvent(edited, "following").then(() => undefined, (e: AppError) => e);
    expect(failed?.draft).toMatchObject({ answersBack: [{ ...meBack, id: "s_2026-11-11" }], baseline: bodyBaseline(edited) });
    expect(writes().map(([method, path]) => [method, path])).toEqual([["PATCH", `${EVENTS}/s`], ["PATCH", `${EVENTS}/s_2026-11-04`]]);
  });

  it("a save after Cancel, with nothing changed in the form, only gives the answers back", async () => {
    onGoogle(day("2026-11-04", [accepted, ann, carl]));
    const d = first([declined, ann]);
    const opened = { ...d, baseline: bodyBaseline(d), answersBack: [meBack] };
    expect(sendsNothing(opened, "following")).toBe(false);
    await saveEvent(opened, "following");
    expect(writes().map(([method, path, , body]) => [method, path, body])).toEqual([
      ["PATCH", `${EVENTS}/s_2026-11-04`, { attendees: [{ email: ME, responseStatus: "declined", comment: "away" }, ann, carl] }],
    ]);
  });

  it("a guest who answered again in Google before the answers went back keeps that answer", async () => {
    onGoogle(day("2026-11-04", [{ ...accepted, responseStatus: "tentative" }, ann, carl]));
    const d = first([declined, ann]);
    await saveEvent({ ...d, baseline: bodyBaseline(d), answersBack: [meBack] }, "following");
    expect(writes()).toEqual([]);
  });

  it.each([404, 410])("a day Google no longer has (%i) has no answers to give back: the save is done", async (status) => {
    googleRequest.mockImplementation(async (_account, method: string, path: string) => {
      if (method === "GET" && path === EVENTS) return { items: [series, day("2026-11-04", [declined, ann])] };
      if (method === "GET" && path === `${EVENTS}/s_2026-11-04`) throw { kind: "google", status, message: "gone" };
      if (method === "GET") return series;
      return {};
    });
    await expect(save()).resolves.toBeUndefined();
    expect(writes().map(([method, path]) => [method, path])).toEqual([["PATCH", `${EVENTS}/s`]]);
  });

  it("a day Google cancelled with the series' change, as it does when the series' time changes, is not written", async () => {
    onGoogle(day("2026-11-04", [accepted, ann, carl], "cancelled"));
    await save();
    expect(writes().map(([method, path]) => [method, path])).toEqual([["PATCH", `${EVENTS}/s`]]);
  });

  it("a day Google gives without guests is not written", async () => {
    onGoogle({ ...day("2026-11-04", []), attendees: undefined });
    await save();
    expect(writes().map(([method, path]) => [method, path])).toEqual([["PATCH", `${EVENTS}/s`]]);
  });

  it("a day Google left with its answer is not written", async () => {
    onGoogle(day("2026-11-04", [declined, ann, carl]));
    await save();
    expect(writes().map(([method, path]) => [method, path])).toEqual([["PATCH", `${EVENTS}/s`]]);
  });

  it("a series without guest changes reads no days", async () => {
    google(series);
    const d = first([declined, ann]);
    await saveEvent({ ...d, baseline: bodyBaseline(d), title: "Renamed" }, "following");
    expect(requests().map(([method, path]) => [method, path])).toEqual([["GET", `${EVENTS}/s`], ["PATCH", `${EVENTS}/s`]]);
  });
});

describe("a save of the whole series repeated after a failure sends the series only what it lacks", () => {
  const at = (date: string, time: string) => ({ dateTime: `${date}T${time}:00Z`, timeZone: "UTC" });
  const accepted = { email: ME, responseStatus: "accepted" as const, organizer: true, self: true };
  const declined = { ...accepted, responseStatus: "declined" as const };
  const carl = { email: "carl@x" };
  const weekly = (over: Record<string, unknown> = {}) =>
    master({ iCalUID: "uid@google.com", organizer: { email: ME, self: true }, start: at("2026-11-04", "10:00"), end: at("2026-11-04", "11:00"), ...over });
  const firstOf = (series: RawEvent, over: Partial<EventDraft> = {}): EventDraft => {
    const d = occurrence(series, "2026-11-04", { startTime: "10:00", endTime: "11:00", originalStart: at("2026-11-04", "10:00"), guests: [declined], ...over });
    return { ...d, baseline: bodyBaseline(d) };
  };

  /** Google that remembers the series. "day": the first day cannot be read once; "answer": the answer to the first change of the series is lost */
  const failing = (series: RawEvent & Record<string, unknown>, fails: "day" | "answer", asKept: (body: Record<string, unknown>) => Record<string, unknown> = (body) => body) => {
    let now = series;
    let failed = false;
    const once = (e: unknown) => {
      if (failed) return;
      failed = true;
      throw e;
    };
    const firstDay = () => ({
      id: "s_2026-11-04", recurringEventId: "s", originalStartTime: at("2026-11-04", "10:00"), start: at("2026-11-04", "10:00"), end: at("2026-11-04", "11:00"),
      attendees: now === series ? [declined] : [accepted, carl],
    });
    googleRequest.mockImplementation(async (_account, method: string, path: string, _query: unknown, body: Record<string, unknown>) => {
      if (method === "GET" && path === EVENTS) return { items: [now, firstDay()] };
      if (method === "GET" && path === `${EVENTS}/s_2026-11-04`) {
        if (fails === "day") once({ kind: "google", status: 403, message: "forbidden" });
        return firstDay();
      }
      if (method === "GET" && path.endsWith("/instances")) return { items: [] };
      if (method === "GET") return now;
      if (method === "PATCH" && path === `${EVENTS}/s`) {
        now = { ...now, ...asKept(body) };
        if (fails === "answer") once({ kind: "network", message: "offline" });
      }
      return { id: "created" };
    });
  };
  const failedSave = async (draft: EventDraft): Promise<EventDraft> => {
    const { draft: left } = await saveEditedEvent(draft, "following").then(() => ({}) as AppError, (e: AppError) => e);
    expect(left?.answersBack).toBeDefined();
    googleRequest.mockClear();
    return { ...draft, ...left };
  };
  const writes = () => requests().filter(([method]) => method !== "GET");
  const seriesWrites = () => writes().filter(([, path]) => path !== `${EVENTS}/s_2026-11-04`);

  const asGoogleKeeps = (body: Record<string, unknown>) => {
    const kept = ({ date, dateTime, timeZone }: Record<string, string | null>) =>
      date ? { date } : { dateTime: dateTime?.replace(".000Z", "Z"), timeZone };
    return body.start ? { ...body, start: kept(body.start as Record<string, string>), end: kept(body.end as Record<string, string>) } : body;
  };

  describe("moved to an earlier time", () => {
    const earlier = { startTime: "09:00", endTime: "10:00" };

    it.each(["day", "answer"] as const)("with a guest added, the first day stays the first: no second series (the %s failed)", async (fails) => {
      const series = weekly();
      failing(series, fails, asGoogleKeeps);
      const again = await failedSave({ ...firstOf(series), ...earlier, guests: [declined, carl] });
      await saveEditedEvent(again, "following");
      expect(seriesWrites()).toEqual([]);
      expect(writes().map(([method, path]) => [method, path])).toEqual([["PATCH", `${EVENTS}/s_2026-11-04`]]);
    });

    it("with the time alone and its answer lost, nothing is written again", async () => {
      const series = weekly();
      failing(series, "answer", asGoogleKeeps);
      await saveEditedEvent(await failedSave({ ...firstOf(series), ...earlier }), "following");
      expect(writes()).toEqual([]);
    });

    it("after Cancel, with nothing changed, the answers alone go back", async () => {
      const series = weekly();
      failing(series, "day", asGoogleKeeps);
      const { answersBack } = await failedSave({ ...firstOf(series), ...earlier, guests: [declined, carl] });
      await saveEditedEvent({ ...firstOf(series), answersBack }, "following");
      expect(writes().map(([method, path]) => [method, path])).toEqual([["PATCH", `${EVENTS}/s_2026-11-04`]]);
    });

    it("a deletion of this and the following events deletes the whole series", async () => {
      const series = weekly();
      failing(series, "day", asGoogleKeeps);
      const again = await failedSave({ ...firstOf(series), ...earlier, guests: [declined, carl] });
      await deleteOccurrence(again, "following");
      expect(writes().map(([method, path]) => [method, path])).toEqual([["DELETE", `${EVENTS}/s`]]);
    });

    it("the opened day does not become a later one", () => {
      const moved = at("2026-11-04", "09:00");
      expect(laterOccurrence(firstOf(weekly()), moved)).toBe(true);
      expect(laterOccurrence({ ...firstOf(weekly()), answersBack: [] }, moved)).toBe(false);
    });
  });

  it.each([
    ["on", true, "1"],
    ["off", false, "0"],
  ])("a Do not disturb mark turned %s still goes to the copies of the meeting in other accounts, and not to the series again", async (_, remindInQuiet, mark) => {
    const series = weekly({ extendedProperties: { private: { other: "app" } } });
    failing(series, "day", (body) => ({ ...body, extendedProperties: { private: { other: "app", calmRemindInQuiet: mark } } }));
    const copy = { calendarId: calendarRef("home@x", "home@x"), id: "c_1", recurringEventId: "c" } as NonNullable<EventDraft["alsoIn"]>[number];
    const again = await failedSave({ ...firstOf(series, { alsoIn: [copy], ...(remindInQuiet ? {} : { remindInQuiet: true }) }), remindInQuiet, guests: [declined, carl] });
    await saveEditedEvent(again, "following");
    expect(seriesWrites().map(([method, path, , body]) => [method, path, body])).toEqual([
      ["PATCH", expect.stringMatching(/home.*\/c$/), { extendedProperties: { private: { calmRemindInQuiet: mark } } }],
    ]);
  });

  it.each(["day", "answer"] as const)("a video meeting is asked for once (the %s failed)", async (fails) => {
    const series = weekly();
    failing(series, fails, (body) => ({ ...body, conferenceData: { conferenceId: "abc" } }));
    const again = await failedSave({ ...firstOf(series, { addMeet: false }), addMeet: true, guests: [declined, carl] });
    await saveEditedEvent(again, "following");
    expect(seriesWrites()).toEqual([]);
  });

  it("the form shows the video meeting the series got as there, and one not asked for as still offered", async () => {
    const series = weekly();
    failing(series, "day");
    expect((await failedSave({ ...firstOf(series, { addMeet: false }), addMeet: true, guests: [declined, carl] })).addMeet).toBeUndefined();
    failing(series, "day");
    expect((await failedSave({ ...firstOf(series, { addMeet: false }), guests: [declined, carl] })).addMeet).toBe(false);
  });

  it("a whole-day series whose days changed is not written again after a lost answer", async () => {
    const series = weekly({ start: { date: "2026-11-04" }, end: { date: "2026-11-05" } });
    failing(series, "answer", asGoogleKeeps);
    const opened = firstOf(series, { allDay: true, originalStart: { date: "2026-11-04" } });
    await saveEditedEvent(await failedSave({ ...opened, endDate: "2026-11-05" }), "following");
    expect(writes()).toEqual([]);
  });

  it.each([
    ["starts at another time", { start: at("2026-11-04", "12:30") }],
    ["ends at another time", { end: at("2026-11-04", "13:30") }],
    ["is in another time zone", { start: { dateTime: "2026-11-04T12:00:00Z", timeZone: "Europe/London" } }],
    ["has no end", { end: undefined }],
    ["is all-day", { start: { date: "2026-11-04" }, end: { date: "2026-11-05" } }],
  ])("a series that %s is sent the start and the end together", async (_, now) => {
    google(weekly({ start: at("2026-11-04", "12:00"), end: at("2026-11-04", "13:00"), ...now }));
    await saveEvent({ ...firstOf(weekly()), startTime: "12:00", endTime: "13:00", answersBack: [] }, "following");
    expect(writes()).toEqual([["PATCH", `${EVENTS}/s`, expect.anything(), expect.objectContaining({ start: expect.anything(), end: expect.anything() })]]);
  });

  it("a rule Google keeps in its own order, of its lines and of the parts of a line, is not sent again with a new time", async () => {
    const series = weekly({ recurrence: ["EXDATE;TZID=UTC:20261111T120000", "RRULE:FREQ=WEEKLY;COUNT=3;BYDAY=WE"] });
    google({ ...series, start: at("2026-11-04", "12:00"), end: at("2026-11-04", "13:00") });
    await saveEvent({ ...firstOf(series), startTime: "12:00", endTime: "13:00", answersBack: [] }, "following");
    expect(writes()).toEqual([]);
  });

  it("a series without reminders and hidden fields is sent them", async () => {
    google(weekly());
    await saveEvent({ ...firstOf(weekly(), { reminders: [10] }), reminders: [30], travelMinutes: 15, answersBack: [] }, "following");
    expect(writes().map(([method, path, , body]) => [method, path, Object.keys(body as object).sort()])).toEqual([["PATCH", `${EVENTS}/s`, ["extendedProperties", "reminders"]]]);
  });

  it("the days of a rule Google keeps in another order are not sent again", async () => {
    google(weekly({ recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=FR,MO,WE"] }));
    await saveEvent({ ...firstOf(weekly()), recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR"], answersBack: [] }, "following");
    expect(writes()).toEqual([]);
  });

  it("a rule with the same numbers in other places is sent", async () => {
    google(weekly({ recurrence: ["RRULE:FREQ=WEEKLY;INTERVAL=3;BYDAY=WE;COUNT=2"] }));
    await saveEvent({ ...firstOf(weekly()), originalRecurrence: ["RRULE:FREQ=WEEKLY;INTERVAL=3;BYDAY=WE;COUNT=2"], recurrence: ["RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=WE;COUNT=3"], answersBack: [] }, "following");
    expect(writes()).toHaveLength(1);
  });

  it.each([
    ["another rule", { recurrence: ["RRULE:FREQ=WEEKLY;COUNT=4;BYDAY=WE"] }],
    ["no rule", { recurrence: undefined }],
  ])("a series that got %s from someone else meanwhile is not sent the rule chosen in the form", async (_, now) => {
    const series = weekly({ recurrence: ["RRULE:FREQ=WEEKLY;COUNT=3;BYDAY=WE"] });
    google({ ...series, ...now });
    const recurrence = ["RRULE:FREQ=WEEKLY;BYDAY=WE;COUNT=5"];
    await expect(saveEvent({ ...firstOf(series), recurrence, answersBack: [] }, "following")).rejects.toMatchObject({ kind: "series_changed" });
    expect(writes()).toEqual([]);
  });

  it.each<[string, Record<string, unknown>, Partial<EventDraft>, Partial<EventDraft>, string[]]>([
    ["title", { summary: "Standup" }, { title: "Party" }, { title: "Standup" }, ["summary"]],
    ["time", {}, { startTime: "12:00", endTime: "13:00" }, { startTime: "10:00", endTime: "11:00" }, ["start", "end", "recurrence"]],
    ["video meeting", { conferenceData: { conferenceId: "abc" } }, { addMeet: false }, { addMeet: true }, ["conferenceData"]],
  ])("a first save that gives a day changed alone the %s of its series is sent to the series", async (_, now, ofDay, edit, sent) => {
    google(weekly(now));
    await saveEvent({ ...firstOf(weekly(now), ofDay), ...edit }, "following");
    expect(writes().map(([method, path, , body]) => [method, path, Object.keys(body as object).sort()])).toEqual([["PATCH", `${EVENTS}/s`, [...sent].sort()]]);
  });

  it("a meeting whose repeat was removed already is not sent that again", async () => {
    google(weekly({ recurrence: undefined }));
    await saveEvent({ ...firstOf(weekly()), recurrence: [], answersBack: [] }, "following");
    expect(writes()).toEqual([]);
  });

  it.each([
    ["on another day", { end: { date: "2026-11-05" } }],
    ["without an end", { start: { date: "2026-11-05" }, end: undefined }],
  ])("a whole-day series %s is sent its day", async (_, now) => {
    google(weekly({ start: { date: "2026-11-04" }, ...now }));
    const opened = firstOf(weekly(), { allDay: true, originalStart: { date: "2026-11-04" } });
    await saveEvent({ ...opened, startDate: "2026-11-05", endDate: "2026-11-05", answersBack: [] }, "following");
    expect(writes()).toEqual([["PATCH", `${EVENTS}/s`, expect.anything(), expect.objectContaining({ start: { date: "2026-11-05", dateTime: null, timeZone: null } })]]);
  });

  it("fields Google keeps in its own form are not sent again: an emptied place, no color, no reminders, a file with its icon", async () => {
    const file = { fileUrl: "https://drive.google.com/f", title: "Plan" };
    google(weekly({ reminders: { useDefault: false }, attachments: [{ ...file, iconLink: "https://icon" }] }));
    const opened = firstOf(weekly(), { location: "Room 1", colorId: "5", reminders: [10] });
    await saveEvent({ ...opened, location: "", colorId: "", reminders: [], attachments: [file], attachmentsChanged: true, answersBack: [] }, "following");
    expect(writes()).toEqual([]);
  });

  it("reminders and files Google keeps in another order are not sent again", async () => {
    const [plan, notes] = ["plan", "notes"].map((title) => ({ fileUrl: `https://${title}`, title }));
    const overrides = [{ method: "email", minutes: 60 }, { method: "popup", minutes: 30 }, { method: "popup", minutes: 10 }];
    google(weekly({ reminders: { useDefault: false, overrides }, attachments: [notes, plan] }));
    const opened = firstOf(weekly(), { reminders: [10], emailReminders: [60] });
    await saveEvent({ ...opened, reminders: [10, 30], attachments: [plan, notes], attachmentsChanged: true, answersBack: [] }, "following");
    expect(writes()).toEqual([]);
  });

  it.each([
    ["another time", [{ method: "popup", minutes: 10 }, { method: "popup", minutes: 45 }]],
    ["another kind", [{ method: "popup", minutes: 10 }, { method: "email", minutes: 30 }]],
    ["one more", [{ method: "popup", minutes: 10 }, { method: "popup", minutes: 30 }, { method: "popup", minutes: 45 }]],
  ])("a series with a reminder of %s is sent the reminders", async (_, overrides) => {
    google(weekly({ reminders: { useDefault: false, overrides } }));
    await saveEvent({ ...firstOf(weekly(), { reminders: [10] }), reminders: [10, 30], answersBack: [] }, "following");
    expect(writes().map(([method, path, , body]) => [method, path, Object.keys(body as object)])).toEqual([["PATCH", `${EVENTS}/s`, ["reminders"]]]);
  });

  it.each([
    ["one file more", { attachments: [{ fileUrl: "https://a", title: "a" }, { fileUrl: "https://b", title: "b" }] }],
    ["another file", { attachments: [{ fileUrl: "https://b", title: "a" }] }],
    ["no files", {}],
  ])("a series with %s is sent the files", async (_, now) => {
    google(weekly(now));
    await saveEvent({ ...firstOf(weekly()), attachments: [{ fileUrl: "https://a", title: "a" }], attachmentsChanged: true, answersBack: [] }, "following");
    expect(writes()).toEqual([["PATCH", `${EVENTS}/s`, expect.anything(), { attachments: [{ fileUrl: "https://a", title: "a" }] }]]);
  });
});

describe("'this event' after a save of the whole series that failed or had its answer lost goes to the opened day as Google has it now", () => {
  const at = (time: string) => ({ dateTime: `2026-11-04T${time}:00Z`, timeZone: "UTC" });
  const accepted = { email: ME, responseStatus: "accepted" as const, organizer: true, self: true };
  const carl = { email: "carl@x" };
  const seriesAt = (start: string, end: string, over: Record<string, unknown> = {}) => master({ start: at(start), end: at(end), ...over });
  const newDay = { id: "s_new", recurringEventId: "s", originalStartTime: at("09:00"), start: at("09:00"), end: at("10:00") };
  const opened = (over: Partial<EventDraft> = {}): EventDraft => {
    const d = occurrence(master(), "2026-11-04", { startTime: "10:00", endTime: "11:00", originalStart: at("10:00"), ...over });
    return { ...d, baseline: bodyBaseline(d), answersBack: [] };
  };
  const earlier = { startTime: "09:00", endTime: "10:00" };
  const writes = () => requests().filter(([method]) => method !== "GET").map(([method, path, , body]) => [method, path, body]);

  /** Google after the series moved to 09:00: the opened day has a new id, the old one takes no change */
  const movedSeries = (day: Record<string, unknown> = {}, status = 400) =>
    googleRequest.mockImplementation(async (_account, method: string, path: string) => {
      if (method === "GET" && path.endsWith("/instances")) {
        const later = { ...newDay, id: "s_later", originalStartTime: { dateTime: "2026-11-05T09:00:00Z", timeZone: "UTC" } };
        return { items: [later, { ...newDay, ...day }] };
      }
      if (path.endsWith("/s_2026-11-04")) {
        if (method === "GET") return { id: "s_2026-11-04", status: "cancelled" };
        throw { kind: "google", status, message: "Bad Request" };
      }
      if (method === "GET" && path.endsWith("/s_new")) return { ...newDay, ...day };
      return method === "GET" ? seriesAt("09:00", "10:00") : {};
    });

  it.each([400, 404, 410])("the time the series already has is not sent, whatever the old id answers (%i)", async (status) => {
    movedSeries({}, status);
    await expect(saveEditedEvent({ ...opened(), ...earlier }, "this")).resolves.toBeUndefined();
    expect(writes()).toEqual([]);
  });

  it("what the day lacks goes to its new id", async () => {
    movedSeries();
    await saveEditedEvent({ ...opened(), ...earlier, location: "Room 2" }, "this");
    expect(writes()).toEqual([["PATCH", `${EVENTS}/s_new`, { location: "Room 2" }]]);
  });

  it("the guests the day already has are not sent again, a guest it lacks is", async () => {
    const edited = { ...opened({ guests: [accepted] }), ...earlier, guests: [accepted, carl] };
    movedSeries({ attendees: [{ ...carl, responseStatus: "needsAction" }, accepted] });
    await saveEditedEvent(edited, "this");
    expect(writes()).toEqual([]);
    movedSeries({ attendees: [accepted] });
    await saveEditedEvent(edited, "this");
    expect(writes()).toEqual([["PATCH", `${EVENTS}/s_new`, { attendees: [{ email: ME, responseStatus: "accepted" }, carl] }]]);
  });

  it("the guests are compared as they would be sent: a guest added or removed elsewhere since does not send the list again", async () => {
    const ann = { email: "ann@x", responseStatus: "accepted" as const };
    const edited = { ...opened({ guests: [accepted, ann] }), ...earlier, guests: [accepted, ann, carl] };
    movedSeries({ attendees: [accepted, ann, carl, { email: "dan@x", responseStatus: "needsAction" }] });
    await saveEditedEvent(edited, "this");
    movedSeries({ attendees: [accepted, carl] });
    await saveEditedEvent(edited, "this");
    expect(writes()).toEqual([]);
  });

  it("answers of a day Google cancelled with the move are dropped, and the change goes to the new day", async () => {
    movedSeries();
    const answersBack = [{ id: "s_2026-11-04", guests: [{ email: ME, responseStatus: "declined" as const }], series: [{ email: ME, responseStatus: "accepted" as const }] }];
    await saveEditedEvent({ ...opened(), ...earlier, location: "Room 2", answersBack }, "this");
    expect(writes()).toEqual([["PATCH", `${EVENTS}/s_new`, { location: "Room 2" }]]);
  });

  it("a series Google did not change leaves the day its id and gets the whole change there", async () => {
    const day = { ...newDay, id: "s_2026-11-04", originalStartTime: at("10:00"), start: at("10:00"), end: at("11:00") };
    googleRequest.mockImplementation(async (_account, method: string, path: string) =>
      path.endsWith("/instances") ? { items: [day] } : method === "GET" ? seriesAt("10:00", "11:00") : {});
    await saveEditedEvent({ ...opened(), ...earlier }, "this");
    expect(writes()).toEqual([["PATCH", `${EVENTS}/s_2026-11-04`, expect.objectContaining({ start: expect.anything(), end: expect.anything() })]]);
  });

  it("a day Google does not show at the start of the series keeps its id", async () => {
    google(seriesAt("10:00", "11:00"));
    await saveEditedEvent({ ...opened(), location: "Room 2" }, "this");
    expect(writes()).toEqual([["PATCH", `${EVENTS}/s_2026-11-04`, { location: "Room 2" }]]);
  });

  it("the day is looked for around the start of the series, a deleted one too", async () => {
    movedSeries();
    await saveEditedEvent({ ...opened(), ...earlier }, "this");
    expect(requests().find(([, path]) => path.endsWith("/instances"))?.slice(1, 3)).toEqual([
      `${EVENTS}/s/instances`, { timeMin: "2026-11-02T09:00:00.000Z", timeMax: "2026-11-06T09:00:00.000Z", showDeleted: "true" },
    ]);
  });

  const copy: MeetingCopy = { calendarId: calendarRef("home@x", "primary"), id: "s_2026-11-04", recurringEventId: "s", own: true, notifiesGuests: false } as MeetingCopy;
  const accounts = (method: string) => googleRequest.mock.calls.filter((c) => c[1] === method).map((c) => [c[0], c[2]]);

  it("a deletion deletes the day at its new id, in the copies of the meeting too", async () => {
    movedSeries();
    await deleteOccurrence({ ...opened(), ...earlier, alsoIn: [copy] }, "this");
    expect(accounts("DELETE").sort()).toEqual([["home@x", `${EVENTS}/s_new`], [ME, `${EVENTS}/s_new`]]);
  });

  it("a deletion finds the day also when the moved series ends before the day's old date, in the copies of the meeting too", async () => {
    const start = { dateTime: "2026-10-28T10:00:00Z", timeZone: "UTC" };
    googleRequest.mockImplementation(async (_account, method: string, path: string) => {
      if (path.endsWith("/instances")) return { items: [{ ...newDay, originalStartTime: start, start }] };
      return method === "GET" ? seriesAt("10:00", "11:00", { start, end: { ...start, dateTime: "2026-10-28T11:00:00Z" }, recurrence: ["RRULE:FREQ=DAILY;COUNT=3"] }) : undefined;
    });
    await expect(deleteOccurrence({ ...opened(), startDate: "2026-10-28", endDate: "2026-10-28", alsoIn: [copy] }, "this")).resolves.toBeUndefined();
    expect(accounts("DELETE").sort()).toEqual([["home@x", `${EVENTS}/s_new`], [ME, `${EVENTS}/s_new`]]);
  });

  it("a series moved to another weekday, then to a third one by the next save of the whole series, follows it", async () => {
    const thursday = (time: string) => ({ dateTime: `2026-11-05T${time}:00Z`, timeZone: "UTC" });
    google(master({ start: thursday("10:00"), end: thursday("11:00"), recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=TH"] }));
    await saveEditedEvent({ ...opened(), startDate: "2026-11-06", endDate: "2026-11-06" }, "following");
    expect(writes()).toEqual([["PATCH", `${EVENTS}/s`, expect.objectContaining({ recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=FR"] })]]);
  });

  it("a changed Do not disturb mark reaches the day at its new id in the copies of the meeting", async () => {
    movedSeries({ extendedProperties: { private: { calmRemindInQuiet: "1" } } });
    await expect(saveEditedEvent({ ...opened({ alsoIn: [copy] }), ...earlier, remindInQuiet: true }, "this")).resolves.toBeUndefined();
    expect(accounts("PATCH")).toEqual([["home@x", `${EVENTS}/s_new`]]);
  });

  it.each([404, 410])("a copy invited to the opened day alone, whose account does not see the series (%i), is marked at its own id", async (status) => {
    googleRequest.mockImplementation(async (account: string, method: string, path: string) => {
      if (method === "PATCH") return {};
      if (account === "home@x") throw { kind: "google", status, message: "Not Found" };
      return path.endsWith("/instances") ? { items: [{ ...newDay, extendedProperties: { private: { calmRemindInQuiet: "1" } } }] } : seriesAt("09:00", "10:00");
    });
    await expect(saveEditedEvent({ ...opened({ alsoIn: [copy] }), ...earlier, remindInQuiet: true }, "this")).resolves.toBeUndefined();
    expect(accounts("PATCH")).toEqual([["home@x", `${EVENTS}/s_2026-11-04`]]);
  });

  it("a series that cannot be read now stops the save: the old id may be gone", async () => {
    googleRequest.mockRejectedValue({ kind: "google", status: 403, message: "forbidden" });
    await expect(saveEditedEvent({ ...opened(), ...earlier }, "this")).rejects.toMatchObject({ status: 403 });
    expect(writes()).toEqual([]);
  });

  it("with nothing changed, as after Cancel, Google is not asked", async () => {
    await expect(saveEditedEvent(opened(), "this")).resolves.toBeUndefined();
    expect(googleRequest).not.toHaveBeenCalled();
  });

  it("a copy that is a single invitation keeps its id", async () => {
    movedSeries();
    await deleteOccurrence({ ...opened(), alsoIn: [{ ...copy, id: "single", recurringEventId: undefined }] }, "this");
    expect(accounts("DELETE")).toContainEqual(["home@x", `${EVENTS}/single`]);
  });
});

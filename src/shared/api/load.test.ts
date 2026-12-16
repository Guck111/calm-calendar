import { afterEach, describe, expect, it, vi } from "vitest";
import { listEvents } from "./calendar";
import { composeCalendars, loadEvents } from "./load";
import type { AppError, Calendar, CalendarEvent } from "./types";

vi.mock("./calendar", async (original) => ({
  ...(await original<typeof import("./calendar")>()),
  listEvents: vi.fn(),
}));

const events = vi.mocked(listEvents);
afterEach(() => vi.clearAllMocks());

const range = { start: new Date(2026, 10, 9), end: new Date(2026, 10, 16) };
const cal = (id: string, account: string, over: Partial<Calendar> = {}): Calendar => ({
  id, googleId: id, account, name: id, color: "#000", textColor: "#fff", accessRole: "owner", primary: false,
  selected: true, defaultReminders: [], ...over,
});
const ev = (key: string, calendarId: string, account: string, over: Partial<CalendarEvent> = {}): CalendarEvent => ({
  key, id: key, calendarId, account, title: key, start: new Date(2026, 10, 10, 9), end: new Date(2026, 10, 10, 10),
  allDay: false, recurring: false, ...over,
});
const error = (kind: AppError["kind"], message: string = kind): AppError => ({ kind, message });

describe("events of several calendars", () => {
  it("come from every calendar for the same range, in calendar order", async () => {
    events.mockImplementation(async (id) => [ev(`from ${id}`, id, "me@x")]);
    const loaded = await loadEvents([cal("work", "me@x"), cal("home", "me@x")], range);
    expect(events.mock.calls).toEqual([["work", range, expect.any(Function)], ["home", range, expect.any(Function)]]);
    expect(loaded).toEqual({ events: [ev("from work", "work", "me@x"), ev("from home", "home", "me@x")], failed: [], lost: false });
  });

  it.each(["owner", "writer"] as const)(
    "show a meeting both accounts were invited to once, the copy that can be edited (%s)",
    async (accessRole) => {
      events.mockImplementation(async (id) =>
        id === "guest"
          ? [ev("guest copy", "guest", "a@x", { iCalUID: "meeting" })]
          : [ev("own copy", "own", "b@x", { iCalUID: "meeting" }), ev("alone", "own", "b@x")],
      );
      const loaded = await loadEvents([cal("guest", "a@x", { accessRole: "reader" }), cal("own", "b@x", { accessRole })], range);
      expect(loaded.events).toEqual([ev("own copy", "own", "b@x", { iCalUID: "meeting", alsoIn: [{ calendarId: "guest", id: "guest copy", readOnly: true }] }), ev("alone", "own", "b@x")]);
    },
  );

  it("mark the copy in a calendar its account owns", async () => {
    events.mockImplementation(async (id) => [ev(`${id} copy`, id, id === "shown" ? "a@x" : "b@x", { iCalUID: "meeting" })]);
    const loaded = await loadEvents([cal("shown", "a@x"), cal("own", "b@x", { owned: true })], range);
    expect(loaded.events[0].alsoIn).toEqual([{ calendarId: "own", id: "own copy", own: true, attendance: "possible" }]);
  });

  it("don't take a colleague's calendar I can write to for mine", async () => {
    events.mockImplementation(async (id) => [ev(`${id} copy`, id, id === "mine" ? "a@x" : "b@x", { iCalUID: "meeting" })]);
    const loaded = await loadEvents([cal("mine", "a@x", { owned: true }), cal("kate", "b@x", { accessRole: "writer" })], range);
    expect(loaded.events[0].alsoIn).toEqual([{ calendarId: "kate", id: "kate copy" }]);
  });

  it("leave out the copy of a calendar that did not answer: deleting the meeting does not reach it", async () => {
    events.mockImplementation(async (id) => {
      if (id === "own") throw error("network");
      return [ev("shown copy", id, "a@x", { iCalUID: "meeting" })];
    });
    const loaded = await loadEvents([cal("shown", "a@x"), cal("own", "b@x", { owned: true })], range);
    expect(loaded.events).toEqual([ev("shown copy", "shown", "a@x", { iCalUID: "meeting" })]);
  });

  it("keep the calendars that answered and name the ones that did not, telling temporary failures apart", async () => {
    events.mockImplementation(async (id) => {
      if (id === "team") throw error("network");
      if (id === "shared") throw { ...error("google"), status: 403 };
      return [ev("kept", id, "me@x")];
    });
    const loaded = await loadEvents(
      [cal("work", "me@x"), cal("team", "me@x", { name: "Team" }), cal("shared", "me@x", { name: "Shared" })], range,
    );
    expect(loaded).toEqual({
      events: [ev("kept", "work", "me@x")], failed: ["Team", "Shared"], temporarilyFailed: ["Team"], lost: false,
    });
  });

  it("tell when a calendar failed because its account is no longer signed in", async () => {
    events.mockImplementation(async (id) => {
      if (id === "old") throw error("not_signed_in");
      return [];
    });
    expect((await loadEvents([cal("work", "me@x"), cal("old", "old@x")], range)).lost).toBe(true);
  });

  it("fail with the first error when no calendar answered", async () => {
    events.mockImplementation(async (id) => {
      throw error(id === "work" ? "network" : "google", `${id} failed`);
    });
    await expect(loadEvents([cal("work", "me@x"), cal("team", "me@x")], range)).rejects.toEqual(error("network", "work failed"));
  });

  it("fail with the first error marked for a retry when another calendar failed only for a while", async () => {
    events.mockImplementation(async (id) => {
      throw id === "shared" ? { ...error("google"), status: 403 } : { ...error("google"), status: 503 };
    });
    await expect(loadEvents([cal("shared", "me@x"), cal("work", "me@x")], range)).rejects.toEqual({
      ...error("google"), status: 403, retry: true,
    });
  });

  it("fail with the first error unmarked when every calendar was refused for good", async () => {
    events.mockImplementation(async () => {
      throw { ...error("google"), status: 403 };
    });
    await expect(loadEvents([cal("shared", "me@x"), cal("work", "me@x")], range)).rejects.toEqual({ ...error("google"), status: 403 });
  });

  it("turn a failure that is not an app error into one", async () => {
    events.mockRejectedValue(new Error("boom"));
    await expect(loadEvents([cal("work", "me@x")], range)).rejects.toMatchObject({ kind: "other", message: "boom" });
  });

  it("are an empty list without calendars", async () => {
    expect(await loadEvents([], range)).toEqual({ events: [], failed: [], lost: false });
    expect(events).not.toHaveBeenCalled();
  });
});

describe("calendars of a window", () => {
  const feed = { id: "feed", url: "https://a.test/a.ics", name: "Sport", color: "#123456" };

  it("are Google's, then the holiday calendar, then the subscriptions", () => {
    const google = [cal("work", "me@x")];
    const holiday = cal("holidays", "me@x", { holiday: true });
    const list = composeCalendars(google, holiday, [feed]);
    expect(list.map((c) => c.googleId)).toEqual(["work", "holidays", "feed"]);
    expect(list[2]).toMatchObject({ feed: true, name: "Sport", color: "#123456", account: "ics" });
  });

  it("have no holiday calendar when there is none", () => {
    expect(composeCalendars([cal("work", "me@x")], null, []).map((c) => c.googleId)).toEqual(["work"]);
  });
});

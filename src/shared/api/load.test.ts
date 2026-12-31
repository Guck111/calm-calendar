import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { clearCache } from "./cache";
import { asRead, googleToRead } from "./google.test-utils";
import { composeCalendars, hasEventsFor, loadEvents, type CalendarAnswers, type CalendarRange } from "./load";
import { calendarRef, splitRef } from "./ref";
import type { DateRange } from "@/shared/lib/date";
import { FEED_ACCOUNT, FEEDS_KEY } from "@/shared/lib/feeds";
import type { AppError, Calendar, CalendarEvent } from "./types";

const bridge = vi.hoisted(() => ({ googleRequest: vi.fn(), fetchFeed: vi.fn() }));
vi.mock("./bridge", async (original) => ({ ...(await original<typeof import("./bridge")>()), ...bridge }));

/** what Google, or the site of a subscription, answers for a calendar; a call is a request it got */
const events = vi.fn<(id: string, asked?: DateRange) => Promise<CalendarEvent[]>>();
const google = googleToRead();
beforeEach(() => {
  clearCache();
  events.mockReset();
  google.listEvents.mockImplementation((calendarId, asked) => events(splitRef(calendarId).googleId, asked));
  bridge.googleRequest.mockImplementation(google.request);
  bridge.fetchFeed.mockImplementation(() => events("feed"));
});

const range = { start: new Date(2026, 10, 9), end: new Date(2026, 10, 16) };
const cal = (id: string, account: string, over: Partial<Calendar> = {}): Calendar => ({
  id: calendarRef(account, id), googleId: id, account, name: id, color: "#000", textColor: "#fff", accessRole: "owner", primary: false,
  selected: true, defaultReminders: [], ...over,
});
const ev = (id: string, calendarId: string, account: string, over: Partial<CalendarEvent> = {}): CalendarEvent => ({
  ...asRead({
    key: id, id, calendarId: calendarRef(account, calendarId), account, title: id, start: new Date(2026, 10, 10, 9), end: new Date(2026, 10, 10, 10),
    allDay: false, recurring: false, ...over,
  }),
  ...over,
});
/** by the id a calendar has at Google */
const byCalendar = (answers: CalendarAnswers | undefined) => Object.fromEntries(Object.entries(answers ?? {}).map(([id, answer]) => [splitRef(id).googleId, answer]));
const error = (kind: AppError["kind"], message: string = kind): AppError => ({ kind, message });

describe("events of several calendars", () => {
  it("come from every calendar for the same range, in calendar order", async () => {
    events.mockImplementation(async (id) => [ev(`from ${id}`, id, "me@x")]);
    const loaded = await loadEvents([cal("work", "me@x"), cal("home", "me@x")], range);
    expect(events.mock.calls).toEqual([["work", range], ["home", range]]);
    expect(loaded).toMatchObject({ events: [ev("from work", "work", "me@x"), ev("from home", "home", "me@x")], failed: [], lost: false });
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
      expect(loaded.events).toEqual([ev("own copy", "own", "b@x", { iCalUID: "meeting", alsoIn: [{ calendarId: calendarRef("a@x", "guest"), id: "guest copy", readOnly: true, notifiesGuests: true }] }), ev("alone", "own", "b@x")]);
    },
  );

  it("mark the copy in a calendar its account owns", async () => {
    // of a meeting of its own account that copy would be the one shown
    const invited = { iCalUID: "meeting", organizerSelf: false, attendees: [{ email: "b@x", self: true, responseStatus: "accepted" as const }] };
    events.mockImplementation(async (id) => [ev(`${id} copy`, id, id === "shown" ? "a@x" : "b@x", invited)]);
    const loaded = await loadEvents([cal("shown", "a@x"), cal("own", "b@x", { owned: true })], range);
    expect(loaded.events[0].alsoIn).toEqual([{ calendarId: calendarRef("b@x", "own"), id: "own copy", own: true, attendance: "possible", notifiesGuests: false }]);
  });

  it("don't take a colleague's calendar I can write to for mine", async () => {
    events.mockImplementation(async (id) => [ev(`${id} copy`, id, id === "mine" ? "a@x" : "b@x", { iCalUID: "meeting" })]);
    const loaded = await loadEvents([cal("mine", "a@x", { owned: true }), cal("kate", "b@x", { accessRole: "writer" })], range);
    expect(loaded.events[0].alsoIn).toEqual([{ calendarId: calendarRef("b@x", "kate"), id: "kate copy", notifiesGuests: true }]);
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
    expect(loaded).toMatchObject({
      events: [ev("kept", "work", "me@x")], failed: ["Team", "Shared"], temporarilyFailed: ["Team"], lost: false,
    });
  });

  describe("asked for together with the days around", () => {
    const around = { start: new Date(2026, 10, 1), end: new Date(2026, 11, 1) };
    const at = (key: string, start: Date, end: Date) => ev(key, "work", "me@x", { start, end });
    const { start, end } = range;
    const list = [
      at("ended", new Date(2026, 10, 8, 23), start), at("over the start", new Date(2026, 10, 8, 23), new Date(2026, 10, 9, 1)),
      at("no length", start, start), at("inside", new Date(2026, 10, 10), new Date(2026, 10, 11)),
      at("over the end", new Date(2026, 10, 15, 23), new Date(2026, 10, 16, 1)), at("later", end, new Date(2026, 10, 16, 1)),
    ];

    it("are only those of the range, all of them are kept", async () => {
      events.mockResolvedValue(list);
      const loaded = await loadEvents([cal("work", "me@x")], range, {}, { read: around });
      expect(events.mock.calls).toEqual([["work", around]]);
      expect(loaded.events.map((e) => e.id)).toEqual(["over the start", "no length", "inside", "over the end"]);
      expect(byCalendar(loaded.answers)).toMatchObject({ work: { range: around, events: list, at: expect.any(Number) as number } });
    });

    it("are looked for alone after a lost network or a locked sign-in, and only in the calendar that failed", async () => {
      const [work, home] = [cal("work", "me@x"), cal("home", "me@x")];
      vi.useFakeTimers({ toFake: ["Date"] });
      onTestFinished(() => void vi.useRealTimers());
      // both periods were read before, the range itself later
      for (const [known, period] of [[list, around], [[list[3]], range]] as const) {
        events.mockResolvedValue([...known]);
        await loadEvents([work], period);
        vi.setSystemTime(Date.now() + 60_000);
      }
      for (const kind of ["network", "unavailable"] as const) {
        events.mockReset();
        events.mockImplementation(async (id) => {
          if (id === "work") throw error(kind);
          return [ev("at home", "home", "me@x")];
        });
        const loaded = await loadEvents([work, home], range, {}, { read: around });
        expect(loaded.failed).toEqual([]);
        expect(loaded.events.map((e) => e.id)).toEqual(["inside", "at home"]);
        expect(byCalendar(loaded.answers)).toMatchObject({ work: { range }, home: { range: around } });
        expect(events.mock.calls).toEqual([["work", around], ["home", around]]);
      }
    });

    it.each([
      ["Google is busy", cal("work", "me@x"), { ...error("google"), status: 503 }, around],
      ["the site of a subscription does not answer", cal("feed", FEED_ACCOUNT), error("network"), around],
      ["the range itself was asked for", cal("work", "me@x"), error("network"), range],
    ])("are asked for once when %s", async (_, calendar, failure, read) => {
      const stored = JSON.stringify([{ id: "feed", url: "https://a.test/a.ics", name: "Sport", color: "#123456" }]);
      vi.stubGlobal("localStorage", { getItem: (key: string) => (key === FEEDS_KEY ? stored : null) });
      onTestFinished(() => void vi.unstubAllGlobals());
      events.mockRejectedValue(failure);
      await expect(loadEvents([calendar], range, {}, { read })).rejects.toMatchObject({ kind: failure.kind });
      expect(events).toHaveBeenCalledTimes(1);
    });

    it("are not asked for in a calendar whose answer is new enough; its refusal is still told", async () => {
      const denied = { ...error("google", "closed"), status: 403 };
      const [work, closed, home, added] = ["work", "closed", "home", "new"].map((id) => cal(id, "me@x"));
      events.mockResolvedValue([]);
      const known: CalendarAnswers = {
        [work.id]: { range: around, events: list, at: 5 },
        [closed.id]: { range: around, events: [], at: 5, refused: denied },
      };
      const loaded = await loadEvents([work, closed, home], range, known, { read: around, fresh: [work.id, closed.id] });
      expect(events.mock.calls.map(([id]) => id)).toEqual(["home"]);
      expect(loaded.events).toHaveLength(4);
      expect(loaded.failed).toEqual(["closed"]);
      expect(loaded.answers).toMatchObject(known);
      expect(loaded.answers?.[closed.id]).toBe(known[closed.id]);
      events.mockClear();
      await loadEvents([added], range, {}, { fresh: [added.id] });
      expect(events).toHaveBeenCalledTimes(1);
    });
  });

  it("name the calendars that wait and when to ask again, if all of them only wait for a pause", async () => {
    const answers: Record<string, () => Promise<CalendarEvent[]>> = {
      fine: async () => [],
      paused: async () => { throw { ...error("paused"), retryIn: 60_000 }; },
      closed: async () => { throw { ...error("google"), status: 404 }; },
      offline: async () => { throw error("network"); },
    };
    events.mockImplementation((id) => answers[id]());
    const load = (...ids: string[]) => loadEvents(ids.map((id) => cal(id, "me@x", { name: `${id} name` })), range);
    expect(await load("fine", "paused", "closed")).toMatchObject({ failed: ["paused name", "closed name"], temporarilyFailed: ["paused name"], waiting: [calendarRef("me@x", "paused")], retryIn: 60_000 });
    expect((await load("fine", "paused", "offline")).retryIn).toBeUndefined();
    expect(await load("fine", "closed")).not.toHaveProperty("waiting");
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
    expect(await loadEvents([], range)).toEqual({ answers: {}, events: [], failed: [], lost: false });
    expect(events).not.toHaveBeenCalled();
  });
});

it("a calendar gave its events for a period only if it answered, was not closed and the answer covers the period", () => {
  const answer = { range, events: [] };
  expect(hasEventsFor(answer, range)).toBe(true);
  expect(hasEventsFor(undefined, range)).toBe(false);
  expect(hasEventsFor({ ...answer, refused: error("google") }, range)).toBe(false);
  expect(hasEventsFor(answer, { ...range, end: new Date(2026, 10, 17) })).toBe(false);
});

describe("a calendar Google refuses for a while", () => {
  const work = cal("work", "a@x");
  const home = cal("home", "b@x");
  const busy = { ...error("google"), status: 429 };
  const wider = { start: new Date(2026, 10, 1), end: new Date(2026, 11, 1) };
  const earlier: CalendarAnswers = { [work.id]: { range: wider, events: [ev("standup", "work", "a@x")] } };
  const refuse = (id: string, e: AppError) =>
    events.mockImplementation(async (calendarId) => {
      if (calendarId === id) throw e;
      return [ev(`from ${calendarId}`, calendarId, "b@x")];
    });

  it("keeps the events it gave before, and is still named as failed", async () => {
    refuse("work", busy);
    const loaded = await loadEvents([work, home], range, earlier);
    expect(loaded.events.map((e) => e.id)).toEqual(["standup", "from home"]);
    expect(loaded).toMatchObject({ failed: ["work"], temporarilyFailed: ["work"] });
    expect(loaded.error).toBeUndefined();
    expect(loaded.answers).toEqual({ ...earlier, [home.id]: { range, events: [ev("from home", "home", "b@x")], at: expect.any(Number) as number, asked: expect.any(Number) as number } });
  });

  it.each([
    ["starts later", { start: new Date(2026, 10, 10), end: wider.end }],
    ["ends earlier", { start: wider.start, end: new Date(2026, 10, 15) }],
  ])("shows none of them for a period they do not cover (%s), but does not forget them", async (_, loadedRange) => {
    refuse("work", busy);
    const partly = { [work.id]: { range: loadedRange, events: [ev("standup", "work", "a@x")] } };
    const loaded = await loadEvents([work, home], range, partly);
    expect(loaded.events.map((e) => e.id)).toEqual(["from home"]);
    expect(loaded.answers?.[work.id]).toEqual(partly[work.id]);
  });

  it("its earlier answer is no longer new: the calendar is asked again", async () => {
    refuse("work", busy);
    const known = { ...(earlier[work.id] as CalendarRange), at: 5 };
    expect((await loadEvents([work, home], range, { [work.id]: known })).answers?.[work.id]).toEqual({ ...known, at: undefined });
    expect((await loadEvents([work, home], range)).answers).not.toHaveProperty([work.id]);
  });

  it("shows them for exactly the same period", async () => {
    refuse("work", busy);
    const same = { [work.id]: { range, events: [ev("standup", "work", "a@x")] } };
    expect((await loadEvents([work, home], range, same)).events.map((e) => e.id)).toEqual(["standup", "from home"]);
  });

  it.each([["closed for good", { ...error("google"), status: 403 }], ["signed out", error("not_signed_in")]])(
    "is no such calendar when %s: its events go", async (_, e) => {
      refuse("work", e);
      const loaded = await loadEvents([work, home], range, earlier);
      expect(loaded.events.map((x) => x.id)).toEqual(["from home"]);
      expect(loaded.answers?.[work.id]?.events ?? []).toEqual([]);
    },
  );

  it("its refusal for good is remembered, not taken for an empty calendar; an expired sign-in is not: it may be renewed any time", async () => {
    const denied = { ...error("google"), status: 403 };
    refuse("work", denied);
    const { answers } = await loadEvents([work, home], range, earlier);
    expect(answers?.[work.id]).toEqual({ range, events: [], at: expect.any(Number) as number, refused: denied });
    events.mockRejectedValue(busy);
    await expect(loadEvents([work], range, answers)).rejects.toEqual(busy);
    refuse("work", error("not_signed_in"));
    expect((await loadEvents([work, home], range, earlier)).answers).not.toHaveProperty([work.id]);
  });

  it("is not shown once it is hidden", async () => {
    refuse("work", busy);
    expect((await loadEvents([home], range, earlier)).events.map((e) => e.id)).toEqual(["from home"]);
  });

  it("keeps its copy of a meeting, so the copy in another account is still shown once", async () => {
    const meeting = { iCalUID: "meeting" };
    events.mockImplementation(async (id) => {
      if (id === "work") throw busy;
      return [ev("home copy", "home", "b@x", meeting)];
    });
    const before = { [work.id]: { range, events: [ev("work copy", "work", "a@x", meeting)] } };
    const loaded = await loadEvents([work, home], range, before);
    expect(loaded.events.map((e) => [e.id, e.alsoIn?.map((c) => c.id)])).toEqual([["work copy", ["home copy"]]]);
  });

  it("does not empty the screen when no calendar answers, and the reason is told", async () => {
    events.mockRejectedValue(busy);
    const loaded = await loadEvents([work, home], range, earlier);
    expect(loaded.events.map((e) => e.id)).toEqual(["standup"]);
    expect(loaded).toMatchObject({ error: busy, failed: ["work", "home"] });
    await expect(loadEvents([home], range, earlier)).rejects.toEqual(busy);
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

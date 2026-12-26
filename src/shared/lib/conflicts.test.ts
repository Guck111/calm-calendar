import { describe, expect, it } from "vitest";
import type { Attendee, CalendarEvent } from "@/shared/api/types";
import { findConflicts } from "./conflicts";
import { mergeSharedMeetings } from "./shared-meetings";

const ev = (key: string, account: string, from: number, to: number, over: Partial<CalendarEvent> = {}): CalendarEvent => ({
  key,
  id: key,
  calendarId: `${account}\u0000primary`,
  account,
  title: key,
  start: new Date(2026, 10, 9, from),
  end: new Date(2026, 10, 9, to),
  allDay: false,
  recurring: false,
  ...over,
});

const keys = (m: Map<string, CalendarEvent[]>) =>
  Object.fromEntries([...m].map(([k, list]) => [k, list.map((e) => e.key)]));

describe("overlaps between accounts", () => {
  it("finds a work meeting at the same time as a personal one", () => {
    const found = findConflicts([ev("gym", "me", 9, 11), ev("standup", "work", 10, 12), ev("lunch", "me", 13, 14)]);
    expect(keys(found)).toEqual({ gym: ["standup"], standup: ["gym"] });
  });

  it("events of one account and adjacent in time are not an overlap", () => {
    expect(findConflicts([ev("a", "me", 9, 10), ev("b", "me", 9, 10), ev("c", "work", 10, 11)]).size).toBe(0);
  });

  it("events come in any order", () => {
    const found = findConflicts([ev("morning", "me", 9, 11), ev("evening", "me", 18, 19), ev("call", "work", 10, 12), ev("early", "work", 8, 10)]);
    expect(keys(found)).toEqual({ morning: ["early", "call"], early: ["morning"], call: ["morning"] });
  });

  it("an event without a length overlaps what is under way, not what starts at the same minute", () => {
    const meeting = ev("meeting", "me", 9, 11);
    expect(findConflicts([meeting, ev("ping", "work", 9, 9)]).size).toBe(0);
    expect(keys(findConflicts([meeting, ev("ping", "work", 10, 10)]))).toEqual({ meeting: ["ping"], ping: ["meeting"] });
  });

  it("one meeting in two accounts, all-day and 'free' are not counted", () => {
    const found = findConflicts([
      ev("invite-me", "me", 9, 10, { iCalUID: "x@google.com" }),
      ev("invite-work", "work", 9, 10, { iCalUID: "x@google.com" }),
      ev("holiday", "work", 0, 23, { allDay: true }),
      ev("focus", "work", 9, 10, { free: true }),
    ]);
    expect(found.size).toBe(0);
  });

  it("two days of a series at one time overlap; a copy that may be of the same day does not", () => {
    const day = (key: string, account: string, planned?: number) =>
      ev(key, account, 9, 10, { iCalUID: "s@google.com", ...(planned !== undefined ? { originalStart: { dateTime: `2026-11-0${planned}T09:00:00Z` } } : {}) });
    expect(keys(findConflicts([day("4th", "me", 4), day("5th", "work", 5)]))).toEqual({ "4th": ["5th"], "5th": ["4th"] });
    expect(findConflicts([day("5th", "me", 5), day("a 5th", "work", 5), day("unknown", "home")]).size).toBe(0);
    // the whole series moved by half an hour, and one account does not have it yet
    expect(findConflicts([day("moved", "me", 4), { ...day("not yet", "work", 5), start: new Date(2026, 10, 9, 9, 30) }]).size).toBe(0);
  });

  it("a long event overlaps several", () => {
    const found = findConflicts([ev("trip", "me", 8, 18), ev("a", "work", 9, 10), ev("b", "work", 15, 16)]);
    expect(keys(found).trip).toEqual(["a", "b"]);
  });

  it("a meeting I declined is not counted, one I haven't answered or answered maybe is", () => {
    const invite = (responseStatus?: "declined" | "tentative") => ({
      organizerSelf: false,
      attendees: [{ email: "boss@work.com" }, { email: "me@work.com", self: true, responseStatus }],
    });
    const found = findConflicts([
      ev("gym", "me", 9, 12),
      ev("declined", "work", 9, 10, invite("declined")),
      ev("maybe", "work", 10, 11, invite("tentative")),
      ev("unanswered", "work", 11, 12, invite()),
    ]);
    expect(keys(found)).toEqual({ gym: ["maybe", "unanswered"], maybe: ["gym"], unanswered: ["gym"] });
  });

  describe("one meeting in several of my accounts", () => {
    type Answer = Attendee["responseStatus"];
    const copy = (account: string, responseStatus: Answer, over: Partial<CalendarEvent> = {}) =>
      ev(`meeting-${account}`, account, 9, 10, {
        iCalUID: "meeting",
        organizerSelf: false,
        attendees: [{ email: "boss@work.com" }, { email: `${account}@x.com`, self: true, responseStatus }],
        ...over,
      });
    const mine = new Set(["me", "work", "home"].map((account) => `${account}\u0000primary`));
    const kate = { calendarId: "work\u0000kate@x.com" };
    const onlySees = { attendees: [{ email: "boss@work.com" }] };
    const overlaps = (events: CalendarEvent[], writable = mine) =>
      Object.fromEntries(
        [...findConflicts(mergeSharedMeetings(events, writable, mine))].map(([key, list]) => [key, list.map((e) => [e.key, e.account])]),
      );

    it.each<Answer>(["accepted", "tentative", "needsAction"])("declined in one and %s in another: counts for the other one", (answer) => {
      const found = overlaps([copy("me", "declined"), copy("work", answer), ev("gym", "me", 9, 10), ev("standup", "work", 9, 10)]);
      expect(found).toEqual({
        "meeting-me": [["gym", "me"]],
        gym: [["meeting-me", "work"], ["standup", "work"]],
        standup: [["gym", "me"]],
      });
    });

    it("accepted in both: counts for the account that organizes it, also when the guest is higher in the list", () => {
      const hosted = copy("work", "accepted", { organizerSelf: true });
      const own = { gym: ev("gym", "me", 9, 10), standup: ev("standup", "work", 9, 10) };
      expect(overlaps([copy("me", "accepted"), hosted, own.standup])).toEqual({});
      expect(overlaps([copy("me", "accepted"), hosted, own.gym])).toEqual({ "meeting-work": [["gym", "me"]], gym: [["meeting-work", "work"]] });
    });

    it("accepted in both: counts for the account on screen", () => {
      expect(overlaps([copy("me", "accepted"), copy("work", "accepted"), ev("gym", "me", 9, 10)])).toEqual({});
    });

    it("declined in two of three: counts for the third", () => {
      const found = overlaps([copy("me", "declined"), copy("work", "declined"), copy("home", "accepted"), ev("standup", "work", 9, 10)]);
      expect(found.standup).toEqual([["meeting-me", "home"]]);
    });

    it("declined in one, the other only sees it: no overlap whichever copy is shown", () => {
      const [me, work, gym, standup] = [copy("me", "declined"), copy("work", undefined, onlySees), ev("gym", "me", 9, 10), ev("standup", "work", 9, 10)];
      for (const events of [[me, work], [work, me]]) {
        expect(overlaps([...events, gym, standup])).toEqual({ gym: [["standup", "work"]], standup: [["gym", "me"]] });
      }
    });

    it("a colleague's meeting in one calendar, I am not a guest: counts for the account it is in", () => {
      const found = overlaps([copy("work", undefined, { ...kate, ...onlySees }), ev("gym", "me", 9, 10)]);
      expect(found).toEqual({ "meeting-work": [["gym", "me"]], gym: [["meeting-work", "work"]] });
    });

    it("an account that only sees it: counts for the one that may go", () => {
      const standup = ev("standup", "work", 9, 10);
      const shown = overlaps([copy("work", undefined, onlySees), copy("home", "accepted"), standup]);
      expect(shown.standup).toEqual([["meeting-work", "home"]]);
      const hidden = overlaps([copy("me", "declined"), copy("work", undefined, onlySees), copy("home", "accepted"), standup]);
      expect(hidden.standup).toEqual([["meeting-me", "home"]]);
    });

    it("an account that only sees it: neither its travel nor its busy copy counts next to the one that goes", () => {
      const sees = copy("work", undefined, { ...onlySees, travelMinutes: 60 });
      const call = ev("call", "me", 8, 9);
      const gym = ev("gym", "me", 9, 10);
      for (const free of [false, true]) {
        const goes = copy("home", "accepted", { free });
        const found = [[sees, goes], [goes, sees]].map((events) => Object.keys(overlaps([...events, call, gym])).includes("gym"));
        expect(found).toEqual([!free, !free]);
        expect([[sees, goes], [goes, sees]].map((events) => overlaps([...events, call, gym]).call)).toEqual([undefined, undefined]);
      }
    });

    it("marked free in the account on screen, busy in the other: counts for the busy one", () => {
      const found = overlaps([copy("me", "accepted", { free: true }), copy("work", "accepted"), ev("gym", "me", 9, 10)]);
      expect(found).toEqual({ "meeting-me": [["gym", "me"]], gym: [["meeting-me", "work"]] });
    });

    it("travel set in the other account counts", () => {
      const found = overlaps([copy("me", "accepted"), copy("work", "accepted", { travelMinutes: 60 }), ev("call", "home", 8, 9)]);
      expect(found.call).toEqual([["meeting-me", "me"]]);
    });

    it("declined, but a colleague's calendar in the same account has it: no overlap", () => {
      const found = overlaps([copy("me", "declined"), copy("me", "accepted", { key: "kate", calendarId: "me\u0000kate@x.com" }), ev("standup", "work", 9, 10)]);
      expect(found).toEqual({});
    });

    it("a copy in someone else's calendar is not taken for mine", () => {
      const found = overlaps([copy("me", "declined"), copy("work", "accepted", kate), copy("home", "accepted"), ev("gym", "me", 9, 10)]);
      expect(found.gym).toEqual([["meeting-me", "home"]]);
    });

    it("someone else's copy on screen: counts for my account", () => {
      const found = overlaps(
        [copy("work", "accepted", kate), copy("me", "accepted"), ev("gym", "me", 9, 10), ev("standup", "work", 9, 10)],
        new Set([...mine, kate.calendarId]),
      );
      expect(found["meeting-work"]).toEqual([["standup", "work"]]);
      expect(found.standup).toEqual([["meeting-work", "me"], ["gym", "me"]]);
    });
  });
});

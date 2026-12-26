import { describe, expect, it } from "vitest";
import { isDeclined } from "@/shared/api/attendance";
import type { Attendee, CalendarEvent } from "@/shared/api/types";
import { t } from "@/shared/i18n";
import { parseDriveLink } from "./attachments";
import { placeBeside } from "./beside";
import { buildCommands, commandLabel } from "./commands";
import { placeLink } from "./maps";
import { mergeSharedMeetings } from "./shared-meetings";

const at = (d: number, h: number) => new Date(2026, 10, d, h);
const ev = (key: string, account: string, calendar: string, start: Date, iCalUID?: string): CalendarEvent => ({
  key, id: key, calendarId: `${account}\u0000${calendar}`, account, title: key, start, end: new Date(start.getTime() + 3_600_000),
  allDay: false, recurring: false, ...(iCalUID ? { iCalUID } : {}),
});

describe("one meeting in several accounts", () => {
  it("occurrences of a series are merged one by one, not into one", () => {
    const events = [ev("m1", "me", "primary", at(4, 9), "s"), ev("m2", "me", "primary", at(5, 9), "s"),
      ev("w1", "work", "primary", at(4, 9), "s"), ev("w2", "work", "primary", at(5, 9), "s")];
    expect(mergeSharedMeetings(events, new Set()).map((e) => e.key)).toEqual(["m1", "m2"]);
  });

  it("a day moved to the time of another day of its series: each stands for its own copy in the other account", () => {
    const day = (key: string, account: string, planned: string) => ({ ...ev(key, account, "primary", at(5, 9), "s"), originalStart: { dateTime: planned } });
    // each calendar gives the time in its own zone
    const events = [day("m4", "me", "2026-11-04T09:00:00+01:00"), day("m5", "me", "2026-11-05T09:00:00+01:00"), day("w5", "work", "2026-11-05T08:00:00Z"), day("w4", "work", "2026-11-04T08:00:00Z")];
    expect(mergeSharedMeetings(events, new Set()).map((e) => [e.key, e.alsoIn?.map(({ id }) => id)])).toEqual([["m4", ["w4"]], ["m5", ["w5"]]]);
  });

  it("two days of a series at one time are two meetings though each account has only one of them; a copy that names no day is apart from both", () => {
    const [m4, w5] = [["m4", "me", 4], ["w5", "work", 5]].map(([key, account, planned]) => ({ ...ev(String(key), String(account), "primary", at(5, 9), "s"), originalStart: { dateTime: at(Number(planned), 9).toISOString() } }));
    const shown = (...events: CalendarEvent[]) => mergeSharedMeetings(events, new Set()).map((e) => [e.key, e.alsoIn]);
    expect(shown(m4, w5)).toEqual([["m4", undefined], ["w5", undefined]]);
    expect(shown(m4, w5, ev("x", "third", "primary", at(5, 9), "s"))).toEqual([["m4", undefined], ["w5", undefined], ["x", undefined]]);
  });

  it("a copy that names no day, next to a day of the series in one calendar, does not stand for the copy of that day", () => {
    const planned = { originalStart: { dateTime: at(5, 9).toISOString() } };
    const events = [ev("x", "me", "primary", at(5, 9), "s"), { ...ev("m", "me", "primary", at(5, 9), "s"), ...planned }, { ...ev("w", "work", "primary", at(5, 9), "s"), ...planned }];
    expect(mergeSharedMeetings(events, new Set()).map((e) => [e.key, e.alsoIn?.map(({ id }) => id)])).toEqual([["x", undefined], ["m", ["w"]]]);
  });

  it.each([
    ["the time names its zone", (dateTime: string) => ({ originalStart: { dateTime, timeZone: "Asia/Tokyo" } })],
    ["the event names it", (dateTime: string) => ({ originalStart: { dateTime }, timeZone: "Asia/Tokyo" })],
  ])("a day whose planned time comes without an offset is one with its copy in another account: %s", (_, planned) => {
    const days = [4, 5].flatMap((d) => [
      { ...ev(`m${d}`, "me", "primary", at(5, 9), "s"), ...planned(`2026-11-0${d}T17:45:00`) },
      { ...ev(`w${d}`, "work", "primary", at(5, 9), "s"), originalStart: { dateTime: `2026-11-0${d}T08:45:00Z` } },
    ]);
    expect(mergeSharedMeetings(days, new Set()).map((e) => [e.key, e.alsoIn?.map(({ id }) => id)])).toEqual([["m4", ["w4"]], ["m5", ["w5"]]]);
  });

  it("two days of a series at one time in a team calendar each have the answers of their own copies", () => {
    const TEAM = "t@group.calendar.google.com";
    const day = (key: string, account: string, calendar: string, planned: number, answer: "declined" | "accepted") => ({
      ...ev(key, account, calendar, at(5, 9), "s"), originalStart: { dateTime: at(planned, 9).toISOString() },
      organizerSelf: calendar === TEAM, attendees: [{ email: "me", self: calendar !== TEAM, responseStatus: answer }],
    });
    const events = [day("m4", "me", "primary", 4, "declined"), day("m5", "me", "primary", 5, "accepted"), day("t4", "me", TEAM, 4, "declined"), day("t5", "me", TEAM, 5, "accepted")];
    const merged = mergeSharedMeetings(events, new Set(), new Set(["me\u0000primary"]));
    expect(merged.filter((e) => e.calendarId.endsWith(TEAM)).map((e) => [e.key, [...new Set(e.answersInCopies?.map((c) => c.attendance))]])).toEqual([["t4", ["declined"]], ["t5", ["possible"]]]);
  });

  it("a day the other account does not have as one of a series is still the same meeting", () => {
    const events = [{ ...ev("m", "me", "primary", at(5, 9), "s"), originalStart: { dateTime: "2026-11-05T08:00:00Z" } }, ev("w", "work", "primary", at(5, 9), "s")];
    expect(mergeSharedMeetings(events, new Set()).map((e) => e.key)).toEqual(["m"]);
  });

  it("events without an iCalUID are never merged", () => {
    const events = [ev("a", "me", "primary", at(4, 9)), ev("b", "work", "primary", at(4, 9)), ev("t", "me", "t@group.calendar.google.com", at(4, 9))];
    expect(mergeSharedMeetings(events, new Set())).toEqual(events);
    const mine = ev("mine", "me", "primary", at(5, 9), "x");
    expect(mergeSharedMeetings([...events, mine], new Set(), new Set([mine.calendarId]))).toEqual([...events, mine]);
  });

  it("the writable copy stays, other accounts go to alsoIn, a copy in another calendar of the same account stays as is", () => {
    const events = [ev("mine", "me", "primary", at(4, 9), "x"), ev("team", "me", "team", at(4, 9), "x"), ev("work", "work", "primary", at(4, 9), "x")];
    const merged = mergeSharedMeetings(events, new Set(["me\u0000primary"]));
    expect(merged.map((e) => [e.key, e.alsoIn])).toEqual([["mine", [{ calendarId: "work\u0000primary", id: "work", readOnly: true }]], ["team", undefined]]);
  });

  it("the copy that stays is marked to remind in Do not disturb when a copy that can be edited is, and knows the series of the others", () => {
    const work = { ...ev("work", "work", "primary", at(4, 9), "x"), remindInQuiet: true, recurringEventId: "ws" };
    const [kept] = mergeSharedMeetings([ev("mine", "me", "primary", at(4, 9), "x"), work], new Set(["me\u0000primary", "work\u0000primary"]));
    expect(kept).toMatchObject({ remindInQuiet: true, alsoIn: [{ calendarId: "work\u0000primary", id: "work", recurringEventId: "ws" }] });
    expect(kept.alsoIn?.[0]).not.toHaveProperty("readOnly");
    const [readOnly] = mergeSharedMeetings([ev("mine", "me", "primary", at(4, 9), "x"), work], new Set(["me\u0000primary"]));
    expect(readOnly).not.toHaveProperty("remindInQuiet");
    const [plain] = mergeSharedMeetings([ev("mine", "me", "primary", at(4, 9), "x"), ev("work", "work", "primary", at(4, 9), "x")], new Set());
    expect(plain).not.toHaveProperty("remindInQuiet");
  });

  it("a copy in a calendar its account owns is marked own; a copy of its own meeting with guests tells them when deleted", () => {
    const anna = { email: "anna@x" };
    const organized = { ...ev("work", "work", "primary", at(4, 9), "x"), attendees: [{ email: "work", self: true }, anna] };
    const invited = { ...ev("home", "home", "primary", at(4, 9), "x"), organizerSelf: false, attendees: [{ email: "home", self: true }, anna] };
    const alone = { ...ev("solo", "solo", "primary", at(4, 9), "x"), attendees: [{ email: "solo", self: true }] };
    const foreign = ev("kate", "kate", "kate@x", at(4, 9), "x");
    const own = new Set(["work\u0000primary", "home\u0000primary", "solo\u0000primary"]);
    const [kept] = mergeSharedMeetings([ev("mine", "me", "primary", at(4, 9), "x"), organized, invited, alone, foreign], new Set(), own);
    expect(kept.alsoIn?.map(({ id, own, notifiesGuests }) => ({ id, own, notifiesGuests }))).toEqual([
      { id: "work", own: true, notifiesGuests: true },
      { id: "home", own: true, notifiesGuests: undefined },
      { id: "solo", own: true, notifiesGuests: undefined },
      { id: "kate", own: undefined, notifiesGuests: undefined },
    ]);
  });

  describe("a meeting one account declined", () => {
    type Answer = Attendee["responseStatus"];
    const primary = (account: string) => `${account}\u0000primary`;
    const asked = (account: string, responseStatus: Answer, over: Partial<CalendarEvent> = {}): CalendarEvent => ({
      ...ev(account, account, "primary", at(4, 9), "x"),
      organizerSelf: false,
      attendees: [{ email: "boss@x" }, { email: account, self: true, responseStatus }],
      ...over,
    });

    const outside: Partial<CalendarEvent> = { attendees: [{ email: "boss@x" }] };
    it.each<[string, Answer, Partial<CalendarEvent>, boolean]>([
      ["accepted", "accepted", {}, false],
      ["maybe", "tentative", {}, false],
      ["no answer yet", "needsAction", {}, false],
      ["organizes it", "accepted", { organizerSelf: true }, false],
      ["not among the guests", undefined, outside, true],
      ["declined too", "declined", {}, true],
    ])("the other account: %s; the same whichever copy is on screen", (_, answer, over, declined) => {
      const me = asked("me", "declined");
      const work = asked("work", answer, over);
      const both = new Set([primary("me"), primary("work")]);
      const shown = [[me, work], [work, me]].map((copies) => mergeSharedMeetings(copies, both, both));
      expect(shown.map((events) => events.map((e) => [e.key, isDeclined(e)]))).toEqual([[[over.organizerSelf ? "work" : "me", declined]], [["work", declined]]]);
    });

    it.each<[Answer, Answer, boolean]>([
      ["declined", "accepted", true],
      ["accepted", "declined", false],
      ["needsAction", "declined", false],
      ["declined", "declined", true],
    ])("my answer %s, %s in someone else's calendar I can edit: mine decides whichever copy is on screen", (mine, theirs, declined) => {
      const me = asked("me", mine);
      const kate = asked("kate", theirs);
      const both = new Set([primary("me"), primary("kate")]);
      const shown = [[me, kate], [kate, me]].map((copies) => mergeSharedMeetings(copies, both, new Set([primary("me")])));
      expect(shown.map((events) => events.map((e) => [e.key, isDeclined(e)]))).toEqual([[["me", declined]], [["kate", declined]]]);
    });

    it("a colleague's calendar in the same account listed first: my copy still knows the answer of the other account", () => {
      const kate = asked("me", "accepted", { key: "kate", calendarId: "me\u0000kate@x" });
      const all = new Set([primary("me"), primary("work"), kate.calendarId]);
      const merged = mergeSharedMeetings([kate, asked("me", "declined"), asked("work", "accepted")], all, new Set([primary("me"), primary("work")]));
      expect(merged.map((e) => [e.key, isDeclined(e)])).toEqual([["kate", false], ["me", false]]);
    });

    it("none of my accounts is among the guests: not declined, also next to someone else's copy that is", () => {
      const me = asked("me", undefined, outside);
      const work = asked("work", undefined, outside);
      const kate = asked("kate", "declined");
      const all = new Set([primary("me"), primary("work"), primary("kate")]);
      const mine = new Set([primary("me"), primary("work")]);
      const shown = [[me, work], [work, me], [me, kate], [kate, me]].map((copies) => mergeSharedMeetings(copies, all, mine).map(isDeclined));
      expect(shown).toEqual([[false], [false], [false], [false]]);
    });

    it.each<[Answer, boolean]>([
      ["declined", true],
      ["needsAction", false],
      ["accepted", false],
    ])("three accounts, one outside the guests, one declined, one %s: declined is %s in any order", (answer, declined) => {
      const me = asked("me", undefined, outside);
      const work = asked("work", "declined");
      const team = asked("team", answer);
      const all = new Set([primary("me"), primary("work"), primary("team")]);
      const orders = [[me, work, team], [work, team, me], [team, me, work]];
      expect(orders.map((copies) => mergeSharedMeetings(copies, all, all).map(isDeclined))).toEqual([[declined], [declined], [declined]]);
    });

    it("someone else's copy on screen doesn't count, though another hidden copy is not mine either", () => {
      const copies = [asked("kate", "accepted"), asked("me", "declined"), asked("ann", "accepted")];
      const all = new Set([primary("kate"), primary("me"), primary("ann")]);
      expect(mergeSharedMeetings(copies, all, new Set([primary("me")])).map((e) => [e.key, isDeclined(e)])).toEqual([["kate", true]]);
    });

    it("no copy in a calendar of mine: the one on screen decides", () => {
      const copies = [asked("kate", "declined"), asked("ann", "accepted")];
      const isShownDeclined = (events: CalendarEvent[]) => mergeSharedMeetings(events, new Set()).map(isDeclined);
      expect([isShownDeclined(copies), isShownDeclined([...copies].reverse())]).toEqual([[true], [false]]);
    });
  });

  it("one marked copy among several marks the copy that stays", () => {
    const team = { ...ev("team", "team", "primary", at(4, 9), "x"), remindInQuiet: true };
    const all = ["me", "work", "team"].map((account) => `${account}\u0000primary`);
    const [kept] = mergeSharedMeetings([ev("mine", "me", "primary", at(4, 9), "x"), ev("work", "work", "primary", at(4, 9), "x"), team], new Set(all));
    expect(kept.remindInQuiet).toBe(true);
  });
});

describe("event card beside its block", () => {
  const card = { width: 300, height: 200 };
  const viewport = { width: 1000, height: 800 };
  const block = (x: number, y: number, width: number, height: number) => ({ x, y, width, height });

  it("a side or edge exactly at the margin still fits", () => {
    expect(placeBeside(block(380, 100, 300, 50), card, viewport)?.left).toBe(688);
    expect(placeBeside(block(320, 100, 600, 50), card, viewport)?.left).toBe(12);
    expect(placeBeside(block(0, 380, 1000, 200), card, viewport)?.top).toBe(588);
    expect(placeBeside(block(0, 220, 1000, 500), card, viewport)?.top).toBe(12);
  });

  it("a card that would cross the right margin goes to the left", () => {
    expect(placeBeside(block(400, 100, 300, 50), card, viewport)?.left).toBe(92);
  });

  it("a window just big enough for the card and its margins still places it", () => {
    expect(placeBeside(block(0, 0, 4, 10), card, { width: 324, height: 224 })).toEqual({ left: 12, top: 12 });
  });
});

describe("Google Drive links", () => {
  it("Sheets, Slides and Forms links become attachments of their type", () => {
    expect(parseDriveLink("https://docs.google.com/spreadsheets/d/abc/edit")?.mimeType).toBe("application/vnd.google-apps.spreadsheet");
    expect(parseDriveLink("https://docs.google.com/presentation/d/abc")?.mimeType).toBe("application/vnd.google-apps.presentation");
    expect(parseDriveLink("https://docs.google.com/forms/d/abc")?.mimeType).toBe("application/vnd.google-apps.form");
    expect(parseDriveLink("https://drive.google.com/file/d/abc/view")?.title).toBe("Google Drive");
  });
});

describe("map links", () => {
  it("only a whole http or https link is opened as is", () => {
    expect(placeLink("http://example.com/room")).toBe("http://example.com/room");
    expect(placeLink("see https://example.com")).toBe("https://www.google.com/maps/search/?api=1&query=see%20https%3A%2F%2Fexample.com");
    expect(placeLink("https://example.com here")).toBe("https://www.google.com/maps/search/?api=1&query=https%3A%2F%2Fexample.com%20here");
  });
});

describe("command menu", () => {
  const now = new Date(2026, 10, 4, 18);

  it("labels of 'new event' and the shortcuts list", () => {
    expect(commandLabel({ kind: "new" })).toBe(t.common.newEvent);
    expect(commandLabel({ kind: "shortcuts" })).toBe(t.shortcuts.title);
  });

  it("an all-day event with a call has only 'to tomorrow', spaces are no text", () => {
    expect(buildCommands("   ", now, { title: "x", allDay: true, hasMeet: true })[0]).toEqual({ kind: "tomorrow" });
    expect(buildCommands("   ", now, { title: "x", allDay: true, hasMeet: true })[1]).toEqual({ kind: "new" });
  });
});

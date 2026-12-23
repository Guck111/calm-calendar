import { afterEach, describe, expect, it } from "vitest";
import type { Attendee, CalendarEvent } from "@/shared/api/types";
import { setLang } from "@/shared/i18n";
import { freeSlots, isWeekend, type FreeOptions } from "./free";
import { mergeSharedMeetings } from "./shared-meetings";

afterEach(() => setLang("ru"));

const monday = new Date(2026, 10, 9);
const early = new Date(2026, 10, 9, 7);
const at = (h: number, m = 0) => new Date(2026, 10, 9, h, m);
const event = (key: string, start: Date, end: Date): CalendarEvent => ({
  key, id: key, calendarId: "me\u0000primary", account: "me", title: key, start, end, allDay: false, recurring: false,
});
const hours = (events: CalendarEvent[], o: FreeOptions) =>
  freeSlots(events, [monday], o, early).flatMap((d) => d.slots.map((s) => `${s.start.getHours()}:${s.start.getMinutes()}-${s.end.getHours()}:${s.end.getMinutes()}`));
type Answer = Attendee["responseStatus"];
const workday: FreeOptions = { from: 9 * 60, to: 18 * 60, minLength: 30, weekends: false };

describe("free time gaps", () => {
  it("events listed out of order give the same gaps", () => {
    expect(hours([event("late", at(14), at(15)), event("early", at(10), at(11))], workday))
      .toEqual(["9:0-10:0", "11:0-14:0", "15:0-18:0"]);
  });

  it("gaps shorter than the minimum are dropped, one exactly as long stays", () => {
    const o = { ...workday, minLength: 60 };
    expect(hours([event("a", at(10), at(16, 15)), event("b", at(16, 30), at(17))], o)).toEqual(["9:0-10:0", "17:0-18:0"]);
  });

  it("no empty gaps at the edges of the day, even without a minimum length", () => {
    const o = { ...workday, minLength: 0 };
    expect(hours([event("a", at(9), at(10)), event("b", at(17), at(18))], o)).toEqual(["10:0-17:0"]);
  });

  it("a meeting I declined leaves its time free, one I haven't answered or answered maybe takes it", () => {
    const invite = (key: string, start: Date, end: Date, responseStatus?: "declined" | "tentative"): CalendarEvent => ({
      ...event(key, start, end),
      organizerSelf: false,
      attendees: [{ email: "boss@work.com" }, { email: "me@work.com", self: true, responseStatus }],
    });
    const events = [
      invite("declined", at(10), at(11), "declined"),
      invite("maybe", at(12), at(13), "tentative"),
      invite("unanswered", at(15), at(16)),
    ];
    expect(hours(events, workday)).toEqual(["9:0-12:0", "13:0-15:0", "16:0-18:0"]);
  });

  describe("a meeting two of my accounts were invited to", () => {
    const copy = (account: string, responseStatus: Answer, over: Partial<CalendarEvent> = {}): CalendarEvent => ({
      ...event(account, at(10), at(11)),
      calendarId: `${account}\u0000primary`,
      account,
      iCalUID: "meeting",
      organizerSelf: false,
      attendees: [{ email: "boss@work.com" }, { email: `${account}@x.com`, self: true, responseStatus }],
      ...over,
    });
    const mine = new Set(["me\u0000primary", "work\u0000primary"]);
    const merged = (...copies: CalendarEvent[]) => hours(mergeSharedMeetings(copies, mine, mine), workday);
    const bothOrders = (a: CalendarEvent, b: CalendarEvent) => [merged(a, b), merged(b, a)];
    const same = (free: string[]) => [free, free];

    it.each<[Answer, string[]]>([
      ["accepted", ["9:0-10:0", "11:0-18:0"]],
      ["tentative", ["9:0-10:0", "11:0-18:0"]],
      ["needsAction", ["9:0-10:0", "11:0-18:0"]],
      ["declined", ["9:0-18:0"]],
    ])("declined in one, %s in the other: the same whichever copy is shown", (answer, free) => {
      expect(merged(copy("me", "declined"), copy("work", answer))).toEqual(free);
      expect(merged(copy("work", answer), copy("me", "declined"))).toEqual(free);
    });

    it.each<[Answer, string[]]>([
      ["declined", ["9:0-18:0"]],
      ["accepted", ["9:0-10:0", "11:0-18:0"]],
    ])("%s in one, the other only sees it: the answer decides whichever copy is shown", (answer, free) => {
      const [me, work] = [copy("me", answer), copy("work", undefined, { attendees: [{ email: "boss@work.com" }] })];
      expect(merged(me, work)).toEqual(free);
      expect(merged(work, me)).toEqual(free);
    });

    it.each<[string, Partial<CalendarEvent>, Answer, Partial<CalendarEvent>, string[]]>([
      ["marked free in one, busy in the other", { free: true }, "accepted", {}, ["9:0-10:0", "11:0-18:0"]],
      ["marked free in both", { free: true }, "accepted", { free: true }, ["9:0-18:0"]],
      ["marked free where I go, busy where I declined", { free: true }, "declined", {}, ["9:0-18:0"]],
      ["travel set in the other one", {}, "accepted", { travelMinutes: 30 }, ["9:0-9:30", "11:0-18:0"]],
      ["travel set in both: the longer one", { travelMinutes: 15 }, "accepted", { travelMinutes: 30 }, ["9:0-9:30", "11:0-18:0"]],
      ["travel set where I declined", {}, "declined", { travelMinutes: 30 }, ["9:0-10:0", "11:0-18:0"]],
      ["travel set where it is marked free", {}, "accepted", { free: true, travelMinutes: 30 }, ["9:0-10:0", "11:0-18:0"]],
    ])("%s: the same whichever copy is shown", (_, going, answer, other, free) => {
      expect(bothOrders(copy("me", "accepted", going), copy("work", answer, other))).toEqual(same(free));
    });

    it("declined in my calendar, a copy without me among the guests in another calendar of the same account keeps the time", () => {
      const second = copy("me", undefined, { key: "second", calendarId: "me\u0000second", attendees: [{ email: "boss@work.com" }] });
      const own = new Set([...mine, "me\u0000second"]);
      const orders = [[copy("me", "declined"), second], [second, copy("me", "declined")]];
      expect(orders.map((copies) => hours(mergeSharedMeetings(copies, own, own), workday))).toEqual([["9:0-10:0", "11:0-18:0"], ["9:0-10:0", "11:0-18:0"]]);
    });

    it("none of my accounts is a guest: my calendars decide, not a colleague's, whichever copy is shown", () => {
      const seen = (account: string, over: Partial<CalendarEvent> = {}) => copy(account, undefined, { attendees: [{ email: "boss@work.com" }], ...over });
      expect(bothOrders(seen("me", { free: true }), seen("work"))).toEqual(same(["9:0-10:0", "11:0-18:0"]));
      const kate = copy("work", "accepted", { calendarId: "work\u0000kate@x.com" });
      const writable = new Set([...mine, kate.calendarId]);
      const shown = [[seen("me", { free: true }), kate], [kate, seen("me", { free: true })]];
      expect(shown.map((copies) => hours(mergeSharedMeetings(copies, writable, mine), workday))).toEqual(same(["9:0-18:0"]));
    });

    it.each<[Answer, string[]]>([
      ["declined", ["9:0-18:0"]],
      ["accepted", ["9:0-10:0", "11:0-18:0"]],
    ])("%s, a colleague's calendar has it too: my answer decides whichever account of mine shows that calendar", (answer, free) => {
      const mineCopy = copy("me", answer);
      for (const account of ["me", "work"]) {
        const kate = copy(account, "accepted", { key: "kate", calendarId: `${account}\u0000kate@x.com`, travelMinutes: 30 });
        expect(bothOrders(mineCopy, kate)).toEqual(same(free));
      }
    });

    it("a colleague's meeting marked free leaves its time free", () => {
      expect(merged(copy("me", undefined, { calendarId: "me\u0000kate@x.com", attendees: undefined, free: true }))).toEqual(["9:0-18:0"]);
    });

    it("a colleague's calendar with a meeting I am not invited to keeps its time, also next to other events without a shared id", () => {
      const kate = copy("me", "accepted", { calendarId: "me\u0000kate@x.com" });
      expect(merged(kate)).toEqual(["9:0-10:0", "11:0-18:0"]);
      expect(merged({ ...kate, iCalUID: undefined }, { ...event("own", at(10), at(11)), free: true })).toEqual(["9:0-10:0", "11:0-18:0"]);
    });

    it("leaves its time free when the other copy is in someone else's calendar", () => {
      expect(merged(copy("me", "declined"), copy("work", "accepted", { calendarId: "work\u0000kate@x.com" }))).toEqual(["9:0-18:0"]);
    });
  });
});

describe("weekend of the region", () => {
  const friday = new Date(2026, 10, 6);
  const sunday = new Date(2026, 10, 8);

  it("Saturday and Sunday in Britain, Friday and Saturday in Saudi Arabia", () => {
    setLang("en", "en-GB");
    expect([isWeekend(friday), isWeekend(sunday)]).toEqual([false, true]);
    setLang("ar", "ar-SA");
    expect([isWeekend(friday), isWeekend(sunday)]).toEqual([true, false]);
  });
});

// The record of a deletion: which events it takes, and which records read from the disk are whole
import { describe, expect, it } from "vitest";
import { toCalendarEvent } from "@/shared/api/google-events";
import type { CalendarEvent, EventDraft, Scope } from "@/shared/api/types";
import { afterSending, type Deletion, deletionOf, isDeletion, takes, withoutAccounts } from "./deletion";
import { fromEvent } from "./event-draft";

type Address = Deletion["copies"][number];
const [MINE, WORK] = ["me@x\u0000me@x", "work@x\u0000work@x"];
type Json = Record<string, unknown>;
const at = (day: number, hour = 9, timeZone = "Europe/Warsaw") => ({ dateTime: new Date(Date.UTC(2027, 0, day, hour - 1)).toISOString(), timeZone });
const event = (id: string, start: object, more: Json = {}, calendar = MINE) =>
  toCalendarEvent(calendar, { id, summary: "Planning", start, end: start, ...more } as never) as CalendarEvent;
/** a Monday of the series at 9:00 */
const monday = (day: number, more: Json = {}, calendar = MINE) =>
  event(`s_202701${String(day).padStart(2, "0")}T080000Z`, at(day), { recurringEventId: "s", originalStartTime: at(day), ...more }, calendar);

const deletion = (chosen: CalendarEvent, scope: Scope = "this", more: Partial<EventDraft> = {}): Deletion =>
  deletionOf({ draft: { ...fromEvent(chosen), ...more }, scope }, "made-up");
/** as it comes back from the disk */
const read = (written: Deletion): unknown => JSON.parse(JSON.stringify(written));

describe("a deletion takes", () => {
  it("a single event, wherever in time it was moved and whatever it is called now, and no other", () => {
    const chosen = deletion(event("e", at(11)));
    expect(takes(chosen, event("e", at(13, 17), { summary: "Dentist" }))).toBe(true);
    expect(takes(chosen, event("other", at(11)))).toBe(false);
    // an invitation has the same id in the calendars of everyone
    expect(takes(chosen, event("e", at(11), {}, WORK))).toBe(false);
  });

  it("not the days of the series a single event was made", () => {
    expect(takes(deletion(event("s", at(11))), monday(11))).toBe(false);
  });

  it("one day of a series, moved on its own too", () => {
    const chosen = deletion(monday(18));
    expect(takes(chosen, monday(18, { start: at(25, 15), end: at(25, 16) }))).toBe(true);
    expect([11, 25].map((day) => takes(chosen, monday(day)))).toEqual([false, false]);
  });

  it.each(["this", "following"] as const)("no day of another series at the same time: %s", (scope) => {
    expect(takes(deletion(monday(18), scope), monday(18, { recurringEventId: "other" }))).toBe(false);
  });

  it("no day of a series moved to another time or made all-day, as it is another one now", () => {
    const moved = event("s_new", at(18, 10), { recurringEventId: "s", originalStartTime: at(18, 10) });
    const wholeDay = event("s_20270118", { date: "2027-01-18" }, { recurringEventId: "s", originalStartTime: { date: "2027-01-18" } });
    for (const now of [moved, wholeDay]) expect(takes(deletion(monday(18)), now)).toBe(false);
  });

  it("this and following: the day and the later ones by their place in the series", () => {
    const chosen = deletion(monday(11), "following");
    expect([4, 11, 18].map((day) => takes(chosen, monday(day)))).toEqual([false, true, true]);
    expect(takes(chosen, monday(4, { start: at(20), end: at(20) }))).toBe(false);
    expect(takes(chosen, monday(18, { start: at(5), end: at(5) }))).toBe(true);
  });

  it("an all-day one by its day, in every time zone of the computer", () => {
    const day = (n: number) => event(`s_202701${n}`, { date: `2027-01-${n}` }, { recurringEventId: "s", originalStartTime: { date: `2027-01-${n}` } });
    expect([11, 18, 25].map((n) => takes(deletion(day(18)), day(n)))).toEqual([false, true, false]);
    expect([11, 18, 25].map((n) => takes(deletion(day(18), "following"), day(n)))).toEqual([false, true, true]);
  });

  it("the copies deleted along with it, and none that is only seen", () => {
    const alsoIn = [
      { calendarId: WORK, id: "w_1", recurringEventId: "w", own: true as const, notifiesGuests: true },
      { calendarId: "work@x\u0000team", id: "s_t", recurringEventId: "s" },
    ];
    const chosen = deletion(monday(18), "this", { alsoIn });
    const theirs = (calendar: string, series: string) => event("any", at(18), { recurringEventId: series, originalStartTime: at(18) }, calendar);
    expect(takes(chosen, theirs(WORK, "w"))).toBe(true);
    expect(takes(chosen, theirs("work@x\u0000team", "s"))).toBe(false);
    expect(chosen.copies.map(({ organizes }) => organizes)).toEqual([true, true]);
  });
});

describe("what is left of a deletion after Google was asked", () => {
  const forbidden = { kind: "google" as const, status: 403, message: "403" };
  const alsoIn = [{ calendarId: WORK, id: "e", own: true as const, notifiesGuests: false }];
  /** of the event and its copy: ok, no (refused), - (waits), ? (not told) */
  const after = (what: string, before: Deletion = deletion(event("e", at(11)), "this", { alsoIn })) => {
    const asked = before.copies.filter(({ state }) => state === "waiting");
    const those = (sign: string) => asked.filter((_, i) => what[i] === sign);
    return afterSending(before, { done: those("+"), refused: those("x").map((address) => ({ address, error: forbidden })), waits: those("-") });
  };
  /** of one that may still go or be taken back */
  const states = ({ left }: ReturnType<typeof after>) => (left?.over ? undefined : left?.copies.map(({ state }) => state));

  it.each<[string, string, string[] | undefined, boolean]>([
    ["deleted in both accounts: nothing", "++", undefined, false],
    ["no answer from one: it waits for that one alone", "+-", ["done", "waiting"], false],
    ["no answer at all: it waits as before", "--", ["waiting", "waiting"], false],
    ["refused by both: it stays, hidden, and goes no more", "xx", ["needs_you", "needs_you"], true],
    ["refused by the organizer's: the copy is not deleted later either", "x?", ["needs_you", "needs_you"], true],
    ["deleted in one, refused by the other: it is over, and the copy is seen", "+x", undefined, true],
    ["refused by one, no answer from the other: it waits for the other", "x-", ["needs_you", "waiting"], true],
  ])("%s", (_, what, left, isTold) => {
    const now = after(what);
    expect(states(now)).toEqual(left);
    expect(now.refused).toEqual(isTold ? forbidden : undefined);
  });

  it("what one account has deleted is not asked of it again, however long the other is silent", () => {
    expect(states(after("-", after("+-").left))).toEqual(["done", "waiting"]);
  });

  it("the last one that waited is deleted after another was refused: it is over", () => {
    expect(after("+", after("x-").left).left?.over).toMatchObject({ why: "partly" });
  });

  it("another event stands there: it is over, with the reason", () => {
    const other = { why: "series" as const };
    expect(afterSending(deletion(event("e", at(11))), { ends: { other }, done: [], refused: [], waits: [] })).toMatchObject({ left: { over: { why: "series", at: expect.any(Number) } } });
  });
});

describe("what is written of a deletion", () => {
  it("is the address at the press: the calendar the event is in, not the one chosen in the form", () => {
    expect(deletion(event("e", at(11)), "this", { calendarId: WORK, originalCalendarId: MINE, movingTo: WORK }).copies).toMatchObject([{ calendarId: MINE, id: "e" }]);
  });

  it("holds the moment of an event in another zone than the computer's", () => {
    expect(deletion(event("e", at(11, 9, "Asia/Kolkata"))).before.from).toEqual({ at: Date.UTC(2027, 0, 11, 8) });
  });

  it("holds the time zone of a day at a time, as an all-day series has none to tell its date by", () => {
    const tokyo = deletion(monday(18, { start: at(18, 9, "Asia/Tokyo"), originalStartTime: at(18, 9, "Asia/Tokyo") }));
    expect(tokyo.copies[0].day).toEqual({ series: "s", from: { at: Date.UTC(2027, 0, 18, 8) }, zone: "Asia/Tokyo" });
    const allDay = event("s_20270118", { date: "2027-01-18" }, { recurringEventId: "s", originalStartTime: { date: "2027-01-18" } });
    expect(deletion(allDay).copies[0].day).toEqual({ series: "s", from: { day: "2027-01-18" } });
  });

  it("holds when the event ends, to write to no one about a meeting that is over", () => {
    const lesson = event("e", at(11), { end: at(11, 10) });
    const party = event("e", { date: "2027-01-11" }, { end: { date: "2027-01-13" } });
    expect([lesson, party].map((chosen) => deletion(chosen).before.until)).toEqual([Date.UTC(2027, 0, 11, 9), new Date(2027, 0, 13).getTime()]);
    const typed = { endTime: "20:00" };
    expect(deletion(lesson, "this", typed).before.until).toBe(Date.UTC(2027, 0, 11, 9));
    expect(deletion(lesson, "this", { ...typed, originalTimes: undefined }).before.until).toBe(Date.UTC(2027, 0, 11, 19));
    expect(deletion(lesson, "this", { endDate: "", originalTimes: undefined }).before).not.toHaveProperty("until");
  });

  it("tells whether the account organizes the meeting, and leaves it open where only Google knows", () => {
    const alsoIn = [undefined, true, false].map((notifiesGuests, i) => ({ calendarId: WORK, id: `w${i}`, own: true as const, notifiesGuests }));
    const organizes = (guests: EventDraft["guests"]) => deletion(event("e", at(11)), "this", { guests, alsoIn }).copies.map((copy) => copy.organizes);
    expect(organizes([])).toEqual([true, undefined, true, false]);
    expect(organizes(undefined)).toEqual([false, undefined, true, false]);
  });

  it("names a day for a day of a series only", () => {
    expect([event("e", at(11)), monday(18)].map((chosen) => "day" in deletion(chosen).copies[0])).toEqual([false, true]);
  });

  it("has neither guests nor a description", () => {
    const chosen = event("e", at(11), { description: "secret", attendees: [{ email: "ann@x" }] });
    expect(JSON.stringify(deletion(chosen))).not.toMatch(/secret|ann@x/);
  });

  it("comes back from the disk as it was", () => {
    const allDay = event("s_20270118", { date: "2027-01-18" }, { recurringEventId: "s", originalStartTime: { date: "2027-01-18" } });
    for (const chosen of [deletion(event("e", at(11))), deletion(monday(18), "following"), deletion(allDay)]) {
      const back = read(chosen);
      expect(isDeletion(back)).toBe(true);
      expect(back).toEqual(chosen);
    }
  });

  const whole = read(deletion(monday(18))) as Json & { copies: Json[] };
  const copy = whole.copies[0];
  const withCopy = (more: Json) => ({ ...whole, copies: [{ ...copy, ...more }] });
  it.each(["waiting", "needs_you", "done"])("of an address that is %s is whole", (state) => expect(isDeletion(withCopy({ state }))).toBe(true));

  it.each(["series", "single", "changed", "calendar", "moved", "partly", "rescheduled"])("that is over is whole: %s", (why) =>
    expect([isDeletion({ ...whole, over: { at: 1, why } }), isDeletion({ ...whole, over: { at: 1, why, to: { at: "x" } } })]).toEqual([true, false]));

  it.each<[string, unknown]>([
    ["nothing", null],
    ["a text", "delete"],
    ["another kind", { ...whole, kind: "edit" }],
    ["no id", { ...whole, id: "" }],
    ["another word for how much", { ...whole, scope: "all" }],
    ["a damaged end", { ...whole, before: { ...(whole.before as Json), until: "2027" } }],
    ["an end nobody knows", { ...whole, over: { at: 1, why: "eaten" } }],
    ["an end without its time", { ...whole, over: { why: "series" } }],
    ["no title", { ...whole, before: { from: { at: 1 } } }],
    ["no address", { ...whole, copies: [] }],
    ["an address without its event", withCopy({ id: undefined })],
    ["an address without its calendar", withCopy({ calendarId: 5 })],
    ["a day without its moment", withCopy({ day: { series: "s" } })],
    ["a day without its series", withCopy({ day: { from: { at: 1 } } })],
    ["a damaged moment", withCopy({ day: { series: "s", from: { at: null } } })],
    ["a moment that is no date", withCopy({ day: { series: "s", from: { at: 1e300 } } })],
    ["a damaged time zone", withCopy({ day: { series: "s", from: { at: 1 }, zone: 5 } })],
    ["a day that is none", withCopy({ day: { series: "s", from: { day: "2027-02-31" } } })],
    ["an unknown state", withCopy({ state: "sent" })],
    ["a damaged mark of the organizer", withCopy({ organizes: "yes" })],
    ["one damaged address of two", { ...whole, copies: [copy, { ...copy, id: "" }] }],
  ])("with %s is not whole", (_, damaged) => expect(isDeletion(damaged)).toBe(false));
});

describe("signed out of an account, a deletion", () => {
  const copy = (account: string, state: Address["state"], organizes?: true): Address => ({ calendarId: `${account}\u0000${account}`, id: "m", state, ...(organizes ? { organizes } : {}) });
  const left = (...copies: Address[]) =>
    withoutAccounts({ ...deletion(event("m", at(11))), copies: copies as Deletion["copies"] }, (account) => account === "me@x")?.copies.map(({ calendarId, state }) => `${calendarId.split("\u0000")[1]} ${state}`);

  it("goes on in the others while one of them has something to send, also one that was refused", () => {
    expect(left(copy("me@x", "waiting"), copy("work@x", "done"), copy("home@x", "waiting"))).toEqual(["work@x done", "home@x waiting"]);
    expect(left(copy("me@x", "waiting"), copy("work@x", "needs_you"))).toEqual(["work@x needs_you"]);
  });

  it("is over with nothing left to send", () => {
    expect(left(copy("me@x", "waiting"), copy("work@x", "done"))).toBeUndefined();
    expect(left(copy("me@x", "waiting"))).toBeUndefined();
  });

  it("goes on after the organizer's only when that one is gone from Google", () => {
    expect(left(copy("me@x", "done", true), copy("work@x", "waiting"))).toEqual(["work@x waiting"]);
    expect(left(copy("me@x", "waiting", true), copy("work@x", "waiting"))).toBeUndefined();
    expect(left(copy("me@x", "waiting"), copy("work@x", "waiting", true))).toEqual(["work@x waiting"]);
  });
});

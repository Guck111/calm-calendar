import { describe, expect, it } from "vitest";
import { fenced, type Scope } from "./fence";

const scope: Scope = {
  account: "a@test",
  calendars: new Set(["a@test", "team@group.calendar.google.com"]),
  guests: new Set(["group@test"]),
  events: new Set(["abc"]),
};
const events = (calendar: string, rest = "") => `/calendar/v3/calendars/${encodeURIComponent(calendar)}/events${rest}`;

describe("the fence of live Google checks", () => {
  it("lets any read of the test account through unchanged", () => {
    const call = { account: "a@test", method: "GET", path: "/calendar/v3/users/me/calendarList" };
    expect(fenced(call, scope)).toEqual(call);
  });

  it("refuses any other account, reads included", () => {
    expect(() => fenced({ account: "b@test", method: "GET", path: events("b@test") }, scope)).toThrow(/only as a@test/);
  });

  it("takes a method in any letter case and passes it on in capitals, so a read stays a read and a write a write", () => {
    expect(fenced({ account: "a@test", method: "get", path: events("b@test") }, scope).method).toBe("GET");
    expect(fenced({ account: "a@test", method: "post", path: events("a@test") }, scope).method).toBe("POST");
  });

  it("takes the account in any letter case", () => {
    expect(fenced({ account: "A@Test", method: "GET", path: events("a@test") }, scope).account).toBe("A@Test");
  });

  it.each([
    ["another calendar", "POST", events("family@group.calendar.google.com")],
    ["the calendar list", "POST", "/calendar/v3/users/me/calendarList"],
    ["a task list", "POST", "/tasks/v1/lists/x/tasks"],
    ["a calendar that only starts like a test one", "DELETE", "/calendar/v3/calendars/a%40test.evil/events/1"],
    ["a calendar behind dots the URL parser joins after the fence looked", "POST", events("a@test", "/abc/.\t./.\t./.\t./family%40group.calendar.google.com/events")],
  ])("refuses a write to %s", (_, method, path) => {
    expect(() => fenced({ account: "a@test", method, path }, scope)).toThrow(/only to the test calendars/);
  });

  it.each([
    ["the primary calendar", "PATCH", events("a@test", "/abc")],
    ["the team calendar", "POST", events("team@group.calendar.google.com")],
    ["an occurrence", "DELETE", events("a@test", "/abc_20270106T140000Z")],
  ])("lets a write to %s through", (_, method, path) => {
    expect(fenced({ account: "a@test", method, path }, scope).path).toBe(path);
  });

  it("lets a move to the other test calendar through", () => {
    const call = { account: "a@test", method: "POST", path: events("a@test", "/abc/move"), query: [["destination", "team@group.calendar.google.com"]] as [string, string][] };
    expect(fenced(call, scope).path).toBe(call.path);
  });

  it.each([
    ["another calendar", [["destination", "shared-by-b@group.calendar.google.com"]]],
    ["no calendar named", []],
  ] as [string, [string, string][]][])("refuses a move to %s", (_, query) => {
    expect(() => fenced({ account: "a@test", method: "POST", path: events("a@test", "/abc/move"), query }, scope)).toThrow(/only to the test calendars/);
  });

  it.each([
    ["a trailing slash", "/abc/move/"],
    ["a trailing dot", "/abc/move/."],
    ["an escaped letter", "/abc/mov%65"],
  ])("refuses a write past an event's own path, as a move with %s", (_, rest) => {
    expect(() => fenced({ account: "a@test", method: "POST", path: events("a@test", rest) }, scope)).toThrow(/only to the test calendars/);
  });

  it("refuses a move that names a second destination", () => {
    const query: [string, string][] = [["destination", "team@group.calendar.google.com"], ["destination", "family@group.calendar.google.com"]];
    expect(() => fenced({ account: "a@test", method: "POST", path: events("a@test", "/abc/move"), query }, scope)).toThrow(/move events only to the test calendars/);
  });

  it("refuses a path that the URL parser takes for another host", () => {
    expect(() => fenced({ account: "a@test", method: "POST", path: `//evil.example${events("a@test")}` }, scope)).toThrow(/only to the test calendars/);
  });

  it("refuses a move the URL parser finds only after the fence looked", () => {
    expect(() => fenced({ account: "a@test", method: "POST", path: events("a@test", "/abc/move#x") }, scope)).toThrow(/only to the test calendars/);
  });

  it.each([
    ["a change", "PATCH", events("a@test", "/kept")],
    ["a deletion", "DELETE", events("a@test", "/kept")],
    ["a deletion of an occurrence", "DELETE", events("a@test", "/kept_20270106T140000Z")],
    ["a move", "POST", events("a@test", "/kept/move")],
    ["an event whose id only starts like an own one", "DELETE", events("a@test", "/abcd")],
    ["an event behind dots the URL parser joins after the fence looked", "DELETE", events("a@test", "/abc/.\t./kept")],
  ])("leaves events of earlier runs and of anyone else alone: %s", (_, method, path) => {
    expect(() => fenced({ account: "a@test", method, path }, scope)).toThrow(/only events this run created/);
  });

  it("refuses a guest outside the allowed ones", () => {
    const body = { attendees: [{ email: "a@test" }, { email: "Group@Test" }, { email: "stranger@test" }] };
    expect(() => fenced({ account: "a@test", method: "PATCH", path: events("a@test", "/abc"), body }, scope)).toThrow(/stranger@test/);
  });

  it("lets the account itself and the allowed guests through", () => {
    const body = { attendees: [{ email: "a@test" }, { email: "group@test" }] };
    expect(fenced({ account: "a@test", method: "PATCH", path: events("a@test", "/abc"), body }, scope).body).toEqual(body);
  });

  it("sends no email to guests, whatever the app asked", () => {
    const call = { account: "a@test", method: "PATCH", path: events("a@test", "/abc"), query: [["sendUpdates", "all"], ["conferenceDataVersion", "1"]] as [string, string][] };
    expect(fenced(call, scope).query).toEqual([["conferenceDataVersion", "1"], ["sendUpdates", "none"]]);
  });

  it("sends no email on a write that asked nothing", () => {
    expect(fenced({ account: "a@test", method: "DELETE", path: events("a@test", "/abc") }, scope).query).toEqual([["sendUpdates", "none"]]);
  });

  it.each([
    ["the whole calendar", "DELETE", events("a@test")],
    ["the whole calendar", "PATCH", events("a@test")],
    ["an event behind an encoded slash", "DELETE", events("a@test", "/abc_%2Fold")],
    ["an event behind encoded dots", "DELETE", events("a@test", "/abc_%2F..%2Fold")],
    ["an event with a query in its path", "DELETE", events("a@test", "/abc?sendUpdates=all")],
    ["an event with a space", "DELETE", events("a@test", "/abc_%20old")],
    ["an event whose id begins with an underscore", "POST", events("a@test", "/_60q30c1g/move")],
    ["an event whose id begins with an underscore", "DELETE", events("a@test", "/_60q30c1g")],
  ])("refuses a write to %s by %s %s", (_, method, path) => {
    expect(() => fenced({ account: "a@test", method, path, query: [["destination", "team@group.calendar.google.com"]] }, scope)).toThrow(/^live checks/);
  });

  describe("in a check of two accounts", () => {
    const HOLIDAYS = "pl.polish#holiday@group.v.calendar.google.com";
    const both: Scope = { ...scope, guests: new Set(["c@test"]), others: new Map([["c@test", new Set(["c@test"])]]), readOnly: new Set([HOLIDAYS, "shared@group.calendar.google.com"]) };
    const ask = (account: string, method: string, path: string, more: object = {}) => () => fenced({ account, method, path, ...more }, both);

    it("lets the second account read, and write to its own calendar events of this run", () => {
      expect(ask("C@test", "GET", "/calendar/v3/users/me/calendarList")().method).toBe("GET");
      expect(ask("c@test", "DELETE", events("c@test", "/abc"))().query).toEqual([["sendUpdates", "none"]]);
    });

    it("refuses each account the calendars of the other one, a move there too", () => {
      expect(ask("c@test", "DELETE", events("a@test", "/abc"))).toThrow(/only to the test calendars/);
      expect(ask("a@test", "DELETE", events("c@test", "/abc"))).toThrow(/only to the test calendars/);
      expect(ask("c@test", "POST", events("c@test", "/abc/move"), { query: [["destination", "a@test"]] })).toThrow(/only to the test calendars/);
    });

    it("refuses the second account events of other runs, strangers as guests, and any third account", () => {
      expect(ask("c@test", "DELETE", events("c@test", "/old"))).toThrow(/only events this run created/);
      expect(ask("c@test", "POST", events("c@test"), { body: { attendees: [{ email: "me@home.test" }] } })).toThrow(/only allowed guests/);
      expect(ask("b@test", "GET", events("b@test"))).toThrow(/only as a@test, c@test/);
    });

    it("lets a deletion of a public holiday go, to be refused by Google, and nothing else in a calendar it may only read", () => {
      expect(ask("a@test", "DELETE", events(HOLIDAYS, "/day"))().query).toEqual([["sendUpdates", "none"]]);
      expect(ask("a@test", "PATCH", events(HOLIDAYS, "/day"))).toThrow(/only to the test calendars/);
      expect(ask("a@test", "POST", events(HOLIDAYS))).toThrow(/only to the test calendars/);
      expect(ask("a@test", "DELETE", events("shared@group.calendar.google.com", "/day"))).toThrow(/only to the test calendars/);
      expect(() => fenced({ account: "a@test", method: "DELETE", path: events(HOLIDAYS, "/day") }, scope)).toThrow(/only to the test calendars/);
    });
  });
});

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
    expect(() => fenced({ account: "a@test", method: "POST", path: events("a@test", "/abc/move#x") }, scope)).toThrow(/move events only to the test calendars/);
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
});

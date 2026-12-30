// Google did the request, but its answer never came: what is in Google after the next save of the same draft
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { t } from "@/shared/i18n";
import { setCurrent } from "./active-account";
import { applyChange, remindInQuietChange } from "@/model/event-draft";
import { bodyBaseline } from "./google-events";
import { calendarRef, splitRef } from "./ref";
import { respondToEvent } from "./attendance";
import { deleteOccurrence } from "./event-delete";
import { moveEvent, saveEditedEvent, saveEvent } from "./event-save";
import type { AppError, CalendarEvent, EventDraft, Scope } from "./types";
import { forgetMovesOfOthers } from "./write-queue";

type Stored = Record<string, unknown> & { id: string; status?: string; recurrence?: string[] };
type Fault = "lost" | "timed out" | "unreadable" | "never sent" | "refused" | "forbidden";
/** Google does the request, then the answer goes missing */
const DONE: Fault[] = ["lost", "timed out", "unreadable"];

const googleRequest = vi.hoisted(() => vi.fn());
vi.mock("./bridge", async (original) => ({ ...(await original<typeof import("./bridge")>()), googleRequest }));

const ME = "me@example.com";
const HOME = calendarRef(ME, "home");
const SPORT = calendarRef(ME, "sport");
const ELSEWHERE = calendarRef("work@example.com", "office");
const GUEST = { email: "anna@example.com" };

let calendars: Record<string, Map<string, Stored>>;
let log: string[];
let invitations: string[];
let instances: Stored[];
let faults: [request: string, fault: Fault][];

const missing = { kind: "google", status: 404, message: "404: Not Found" };
const deleted = { kind: "google", status: 410, message: "410: Resource has been deleted" };
const failures: Record<Fault, AppError> = {
  lost: { kind: "network", message: "offline" },
  "timed out": { kind: "timeout", message: "30 s" },
  unreadable: { kind: "other", message: "unexpected end of the answer" },
  "never sent": { kind: "network", message: "offline" },
  refused: { kind: "google", status: 503, message: "503: Backend Error" },
  forbidden: { kind: "google", status: 403, message: "403: Forbidden" },
};

type Hidden = Record<string, Record<string, string | null>>;
/** Google changes the hidden fields one by one, and a null takes one off:
 *  https://developers.google.com/workspace/calendar/api/guides/extended-properties. Of a null for all of them it says nothing */
const hiddenAfter = (was: Hidden = {}, patch: Hidden | null = {}): Hidden =>
  Object.fromEntries([...new Set([...Object.keys(was), ...Object.keys(patch ?? {})])].map((scope) =>
    [scope, Object.fromEntries(Object.entries({ ...was[scope], ...patch?.[scope] }).filter(([, value]) => value !== null))]));

const perform = (calendar: string, method: string, id: string | undefined, action: string | undefined, query: Record<string, string>, body: Record<string, unknown>) => {
  const events = (calendars[calendar] ??= new Map());
  if (method === "POST" && !id) {
    const created = { id: "made by Google", ...body } as Stored;
    if (events.has(created.id)) throw { kind: "google", status: 409, message: "409: The requested identifier already exists." };
    events.set(created.id, created);
    if (query.sendUpdates === "all") invitations.push(`new ${created.id}`);
    return created;
  }
  const event = events.get(id as string);
  if (!event) throw missing;
  if (event.status === "cancelled" && method !== "GET") throw deleted;
  if (method === "GET") return structuredClone(event);
  if (action === "move") {
    events.delete(event.id);
    (calendars[query.destination] ??= new Map()).set(event.id, event);
    // seen live: the answer is of the calendar left
    return { ...event, status: "cancelled" };
  }
  if (method === "DELETE") return void events.set(event.id, { id: event.id, status: "cancelled" });
  if (query.sendUpdates === "all") invitations.push(`changed ${event.id}`);
  const hidden = "extendedProperties" in body ? { extendedProperties: hiddenAfter(event.extendedProperties as Hidden, body.extendedProperties as Hidden) } : {};
  const next = Object.entries({ ...event, ...body, ...hidden }).filter(([, value]) => value !== null);
  return void events.set(event.id, Object.fromEntries(next) as Stored);
};

beforeEach(() => {
  calendars = { home: new Map(), sport: new Map(), office: new Map() };
  [log, invitations, faults, instances] = [[], [], [], []];
  forgetMovesOfOthers([]);
  googleRequest.mockReset();
  googleRequest.mockImplementation(async (_account, method: string, path: string, query = {}, body = {}) => {
    const [, calendar, id, action] = /calendars\/([^/]+)\/events(?:\/([^/]+))?(?:\/(\w+))?$/.exec(path) as RegExpExecArray;
    if (action === "instances") return { items: instances };
    const request = [method, calendar, action].filter(Boolean).join(" ");
    log.push(request);
    const at = faults.findIndex(([wanted]) => wanted === request);
    const fault = at < 0 ? undefined : faults.splice(at, 1)[0][1];
    if (fault && !DONE.includes(fault)) throw failures[fault];
    const answer = perform(calendar, method, id, action, query, body);
    if (fault) throw failures[fault];
    return answer;
  });
});

const draft = (over: Partial<EventDraft> = {}): EventDraft => ({
  calendarId: HOME,
  title: "Dinner",
  allDay: false,
  startDate: "2026-11-11",
  startTime: "10:00",
  endDate: "2026-11-11",
  endTime: "11:00",
  timeZone: "UTC",
  location: "",
  description: "",
  recurrence: [],
  guests: [GUEST],
  addMeet: false,
  reminders: "default",
  ...over,
});

const failed = async (d: EventDraft, scope?: Scope): Promise<AppError> => {
  const error = await saveEvent(d, scope).then(() => null, (e: AppError) => e);
  expect(error).not.toBeNull();
  return error as AppError;
};
/** the draft in the form after a failed save */
const left = async (d: EventDraft, scope?: Scope): Promise<EventDraft> => ({ ...d, ...(await failed(d, scope)).draft });
const live = (calendar: string) => [...(calendars[calendar] as Map<string, Stored>).values()].filter((e) => e.status !== "cancelled");
const titles = (calendar: string) => live(calendar).map((e) => e.summary);

describe("a new event whose answer is lost", () => {
  it("nothing fails: one request with an id Google accepts, another draft has another id", async () => {
    await saveEvent(draft());
    await saveEvent(draft());
    expect(log).toEqual(["POST home", "POST home"]);
    const ids = live("home").map((e) => e.id);
    expect(new Set(ids).size).toBe(2);
    for (const id of ids) expect(id).toMatch(/^[0-9a-v]{5,1024}$/);
  });

  it.each<Fault>([...DONE, "never sent", "refused"])("saved again after the first answer was %s: one event, one invitation", async (fault) => {
    faults = [["POST home", fault]];
    await saveEvent(await left(draft()));
    expect(titles("home")).toEqual(["Dinner"]);
    expect(invitations).toHaveLength(1);
  });

  it("Meet is asked for once, though every request has its own number", async () => {
    faults = [["POST home", "lost"]];
    await saveEvent(await left(draft({ addMeet: true })));
    expect(log).toEqual(["POST home", "POST home", "GET home"]);
  });

  it("changed before the second save: the event has the new fields, those taken out are cleared", async () => {
    faults = [["POST home", "lost"]];
    const first = await left(draft({ colorId: "5", recurrence: ["RRULE:FREQ=DAILY"] }));
    await saveEvent({ ...first, title: "Supper", startTime: "09:30", colorId: "", recurrence: [] });
    const [event] = live("home");
    expect(live("home")).toHaveLength(1);
    expect(event).toMatchObject({ summary: "Supper", start: { dateTime: "2026-11-11T09:30:00.000Z" }, end: { dateTime: "2026-11-11T11:00:00.000Z" } });
    // no repeat goes as an empty list, as when it is taken off a series
    expect([event.colorId, event.recurrence]).toEqual([undefined, []]);
    const patch = googleRequest.mock.calls.at(-1) as unknown[];
    expect(Object.keys(patch[4] as object).sort()).toEqual(["colorId", "end", "recurrence", "start", "summary"]);
    expect(patch[3]).toEqual({ sendUpdates: "all" });
  });

  it.each<[string, Partial<EventDraft>, Partial<EventDraft>]>([
    ["title, place and description", { title: "Supper", location: "Room 1", description: "Bring wine" }, { title: "", location: "", description: "" }],
    ["time", { startTime: "09:00", endTime: "10:00", timeZone: "Asia/Tokyo" }, { startTime: "10:00", endTime: "11:00", timeZone: "UTC" }],
    ["an all-day event", { allDay: true }, { allDay: false }],
    ["guests", { guests: [GUEST, { email: "ivan@example.com" }] }, { guests: [] }],
    ["the color", { colorId: "5" }, { colorId: "" }],
    ["attachments", { attachments: [{ fileUrl: "https://drive.google.com/a", title: "a" }], attachmentsChanged: true }, { attachments: [], attachmentsChanged: true }],
    ["reminders", { reminders: [5] }, { reminders: "default" }],
    ["travel time", { travelMinutes: 15 }, { travelMinutes: 0 }],
  ])("%s given and taken back before the second save: the event is as if made at once", async (_, given, back) => {
    faults = [["POST home", "lost"]];
    await saveEvent({ ...(await left(draft(given))), ...back });
    await saveEvent(draft({ ...back, calendarId: SPORT }));
    const [[retried], [plain]] = [live("home"), live("sport")];
    expect({ ...retried, id: "", colorId: undefined, reminders: undefined }).toEqual({ ...plain, id: "", colorId: undefined, reminders: undefined });
    expect([retried.colorId, retried.reminders ?? { useDefault: true, overrides: null }]).toEqual([undefined, { useDefault: true, overrides: null }]);
  });

  it.each<[string, Partial<EventDraft>, Record<string, string>]>([
    ["alone", {}, {}],
    ["with a travel time", { travelMinutes: 15 }, { calmTravelMinutes: "15" }],
  ])("the Do not disturb mark %s taken off before the second save is taken off the event", async (_, over, kept) => {
    faults = [["POST home", "lost"], ["PATCH home", "lost"]];
    const marked = draft(over);
    const first = await left(applyChange(marked, remindInQuietChange(marked, true)));
    expect(live("home")[0].extendedProperties).toEqual({ private: { ...kept, calmRemindInQuiet: "1" } });
    const second = await left(applyChange(first, remindInQuietChange(first, false)));
    expect(live("home")[0].extendedProperties).toEqual({ private: kept });
    // the next save does not bring it back, one with the mark again does
    await saveEvent(second);
    expect(live("home")[0].extendedProperties).toEqual({ private: kept });
    await saveEvent(applyChange(second, remindInQuietChange(second, true)));
    expect(live("home")[0].extendedProperties).toEqual({ private: { ...kept, calmRemindInQuiet: "1" } });
  });

  it("a first save names no hidden field that is not set", async () => {
    await saveEvent(draft());
    expect(googleRequest.mock.calls[0][4]).not.toHaveProperty("extendedProperties");
    await saveEvent(draft({ remindInQuiet: true }));
    expect(googleRequest.mock.calls[1][4]).toMatchObject({ extendedProperties: { private: { calmRemindInQuiet: "1" } } });
    expect(googleRequest.mock.calls[1][4].extendedProperties.private).not.toHaveProperty("calmTravelMinutes");
  });

  it("only the end changed: the start goes with it, Google checks them as a pair", async () => {
    faults = [["POST home", "lost"]];
    await saveEvent({ ...(await left(draft())), endTime: "12:00" });
    expect(Object.keys(googleRequest.mock.calls.at(-1)?.[4]).sort()).toEqual(["end", "start"]);
  });

  it("own reminders given up before the second save: the event has those of the calendar", async () => {
    faults = [["POST home", "lost"]];
    await saveEvent({ ...(await left(draft({ reminders: [5] }))), reminders: "default" });
    expect(googleRequest.mock.calls.at(-1)?.[4]).toEqual({ reminders: { useDefault: true, overrides: null } });
  });

  it("a call taken out before the second save is taken out of the event", async () => {
    faults = [["POST home", "lost"]];
    await saveEvent({ ...(await left(draft({ addMeet: true }))), addMeet: false });
    expect(live("home")[0].conferenceData).toBeUndefined();
    expect(googleRequest.mock.calls.at(-1)?.[3]).toEqual({ conferenceDataVersion: "1", sendUpdates: "all" });
  });

  it("changed and changed back while every answer is lost: what the person sees at the end is saved", async () => {
    faults = [["POST home", "lost"], ["PATCH home", "lost"]];
    const second = await left({ ...(await left(draft())), title: "Supper" });
    expect(titles("home")).toEqual(["Supper"]);
    await saveEvent({ ...second, title: "Dinner" });
    expect(titles("home")).toEqual(["Dinner"]);
  });

  it("the check of the event that is there fails: the next save checks again", async () => {
    faults = [["POST home", "lost"], ["GET home", "never sent"]];
    await saveEvent(await left(await left(draft())));
    expect(titles("home")).toEqual(["Dinner"]);
  });

  it("deleted before the second save: it is created again, also when that answer is lost too", async () => {
    faults = [["POST home", "lost"]];
    const first = await left(draft());
    calendars.home.forEach((e) => calendars.home.set(e.id, { id: e.id, status: "cancelled" }));
    faults = [["POST home", "refused"]];
    const second = await left(first);
    googleRequest.mockClear();
    await saveEvent(second);
    await saveEvent(second);
    expect(titles("home")).toEqual(["Dinner"]);
    for (const e of live("home")) expect(e.id).toMatch(/^[0-9a-v]+$/);
  });

  it.each([
    ["of the same account", SPORT, "sport"],
    ["of another account", ELSEWHERE, "office"],
  ])("another calendar %s chosen before the second save: the first one does not keep the event", async (_, calendarId, name) => {
    faults = [["POST home", "lost"]];
    await saveEvent({ ...(await left(draft())), calendarId });
    expect([titles("home"), titles(name)]).toEqual([[], ["Dinner"]]);
  });

  it("deleted, created again and the calendar changed: nothing is left in the first one, guests hear about it", async () => {
    faults = [["POST home", "lost"]];
    const first = await left(draft());
    calendars.home.forEach((e) => calendars.home.set(e.id, { id: e.id, status: "cancelled" }));
    faults = [["GET home", "lost"]];
    const second = await left(first);
    await saveEvent(second);
    expect(titles("home")).toEqual(["Dinner"]);
    googleRequest.mockClear();
    await saveEvent({ ...second, calendarId: SPORT });
    expect([titles("home"), titles("sport")]).toEqual([[], ["Dinner"]]);
    expect(googleRequest.mock.calls[0][3]).toEqual({ sendUpdates: "all" });
  });

  it("another calendar chosen when the event never reached the first one", async () => {
    faults = [["POST home", "never sent"]];
    await saveEvent({ ...(await left(draft())), calendarId: SPORT });
    expect([titles("home"), titles("sport")]).toEqual([[], ["Dinner"]]);
  });

  it.each(["not_signed_in", "unavailable"] as const)("a save that never left the computer (%s) leaves nothing to take back, and the other account gets the event", async (kind) => {
    const office = splitRef(ELSEWHERE).account;
    const answer = googleRequest.getMockImplementation() as (...args: unknown[]) => Promise<unknown>;
    googleRequest.mockImplementation((...args: unknown[]) => (args[0] === office ? answer(...args) : Promise.reject({ kind, message: kind })));
    const first = draft();
    const refused = (await failed(first)) as AppError;
    expect(refused.kind).toBe(kind);
    const second = await saveEvent({ ...first, ...refused.draft, calendarId: ELSEWHERE }).then(() => "saved", (e: AppError) => e.kind);
    expect([second, titles("office")]).toEqual(["saved", ["Dinner"]]);
  });

  describe("the account of the first calendar does not answer any more", () => {
    const signedOut = { kind: "not_signed_in", message: "Please sign in" };
    const office = splitRef(ELSEWHERE).account;
    const listed = (...emails: string[]) =>
      setCurrent({ clientSource: "file", accounts: emails.map((email) => ({ email, signedIn: email === office, features: [] })) });
    const leftWithoutAccount = async () => {
      faults = [["POST home", "lost"]];
      const second = await left(draft());
      const answer = googleRequest.getMockImplementation() as (...args: unknown[]) => Promise<unknown>;
      googleRequest.mockImplementation((...args: unknown[]) => (args[0] === office ? answer(...args) : Promise.reject(signedOut)));
      return { second, signIn: () => googleRequest.mockImplementation(answer) };
    };
    afterEach(() => setCurrent(null));

    it("signed out: the event is made in the other account, not refused for good", async () => {
      const { second } = await leftWithoutAccount();
      listed(office);
      expect(await failed({ ...second, calendarId: SPORT })).toMatchObject(signedOut);
      await saveEvent({ ...second, calendarId: ELSEWHERE });
      expect(titles("office")).toEqual(["Dinner"]);
    });

    it.each([ME, ME.toUpperCase()])("its sign-in expired (%s): nothing is made in the other account until it is signed in again and the first event is taken back", async (email) => {
      const { second, signIn } = await leftWithoutAccount();
      listed(office, email);
      expect(await failed({ ...second, calendarId: ELSEWHERE })).toMatchObject({ ...signedOut, message: t.errors.copySeriesChanged(ME, signedOut.message) });
      expect([titles("home"), titles("office")]).toEqual([["Dinner"], []]);
      signIn();
      await saveEvent({ ...second, calendarId: ELSEWHERE });
      expect([titles("home"), titles("office")]).toEqual([[], ["Dinner"]]);
    });

    it("the accounts were never read: nothing is made in the other account", async () => {
      const { second } = await leftWithoutAccount();
      expect(await failed({ ...second, calendarId: ELSEWHERE })).toMatchObject({ kind: "not_signed_in" });
      expect(titles("office")).toEqual([]);
    });
  });

  it("the first calendar cannot be cleared without a network: the reason is said as it is", async () => {
    faults = [["POST home", "lost"], ["DELETE home", "never sent"]];
    expect(await failed({ ...(await left(draft())), calendarId: ELSEWHERE })).toMatchObject(failures["never sent"]);
  });

  it("the first calendar cannot be cleared: nothing is made in the other one until it is", async () => {
    faults = [["POST home", "lost"], ["DELETE home", "never sent"], ["POST sport", "lost"]];
    const second = await left({ ...(await left(draft())), calendarId: SPORT });
    expect([titles("home"), titles("sport")]).toEqual([["Dinner"], []]);
    await saveEvent(await left(second));
    expect([titles("home"), titles("sport")]).toEqual([[], ["Dinner"]]);
  });

  it("a refusal leaves nothing to check: another calendar takes one request", async () => {
    faults = [["POST home", "forbidden"]];
    const error = await failed(draft());
    expect(error).toEqual(failures.forbidden);
    await saveEvent(draft({ calendarId: SPORT }));
    expect(log).toEqual(["POST home", "POST sport"]);
  });

  it("the id is taken, but the event is not to be found: the next id is asked for", async () => {
    faults = [["POST home", "lost"]];
    const next = await left(draft());
    const answer = googleRequest.getMockImplementation() as (...args: unknown[]) => Promise<unknown>;
    googleRequest.mockImplementation((...args: unknown[]) => (args[1] === "GET" ? Promise.reject(missing) : answer(...args)));
    await saveEvent(next);
    expect(log).toEqual(["POST home", "POST home", "POST home"]);
  });

  it("two requests were tried, the event is under the next id: another calendar finds and takes it out", async () => {
    calendars.home.set("made0", { id: "made0", summary: "Dinner" });
    await saveEvent(draft({ calendarId: SPORT, creation: { id: "made", calendarId: HOME, tried: [{}, {}] } }));
    expect([titles("home"), titles("sport")]).toEqual([[], ["Dinner"]]);
  });

  it("Google finds every id taken and none of the events: an error, not endless requests", async () => {
    const taken = { kind: "google", status: 409, message: "409: Conflict" };
    faults = [["POST home", "lost"]];
    const next = await left(draft());
    googleRequest.mockReset();
    googleRequest.mockImplementation(async (_account, method: string) => {
      if (googleRequest.mock.calls.length > 20) throw new Error("endless");
      throw method === "POST" ? taken : missing;
    });
    expect(await failed(next)).toEqual(taken);
  });

  it("every id is said to be deleted: as many are taken out of the first calendar as were asked for", async () => {
    googleRequest.mockReset();
    googleRequest.mockImplementation(async (_account, method: string) => {
      if (googleRequest.mock.calls.length > 20) throw new Error("endless");
      if (method === "DELETE") throw deleted;
    });
    await saveEvent(draft({ calendarId: SPORT, creation: { id: "made", calendarId: HOME, tried: [{}, {}] } }));
    expect(googleRequest.mock.calls.map(([, method]) => method)).toEqual(["DELETE", "DELETE", "POST"]);
  });

  it("a taken id that cannot be read is an error, not a reason to make more events", async () => {
    faults = [["POST home", "lost"], ["GET home", "forbidden"]];
    expect(await failed(await left(draft()))).toMatchObject({ status: 403 });
    expect(titles("home")).toEqual(["Dinner"]);
  });
});

describe("'this and following' when an answer is lost", () => {
  const WEEKLY = "RRULE:FREQ=WEEKLY;BYDAY=WE";
  const ENDED = "RRULE:FREQ=WEEKLY;BYDAY=WE;UNTIL=20261111T095959Z";
  const series = (recurrence = [WEEKLY]): Stored => ({
    id: "s",
    summary: "Standup",
    start: { dateTime: "2026-11-04T10:00:00Z", timeZone: "UTC" },
    end: { dateTime: "2026-11-04T11:00:00Z", timeZone: "UTC" },
    recurrence,
  });
  const occurrence = (over: Partial<EventDraft> = {}): EventDraft =>
    draft({
      id: "s_20261111",
      originalCalendarId: HOME,
      title: "Short standup",
      recurringEventId: "s",
      originalStart: { dateTime: "2026-11-11T10:00:00Z" },
      recurrence: [WEEKLY],
      originalRecurrence: [WEEKLY],
      ...over,
    });
  const rules = () => live("home").map((e) => [e.summary, ...(e.recurrence ?? [])]);
  const UNTOUCHED = [["Standup", WEEKLY]];
  const SPLIT = [["Standup", ENDED], ["Short standup", WEEKLY]];
  const DOUBLED = [["Standup", WEEKLY], ["Short standup", WEEKLY]];
  const again = (d: EventDraft) => saveEvent(d, "following");
  const unconfirmed = { message: t.errors.seriesNotConfirmed };

  /** somebody changes the series between its first reading and the shortening */
  const beforeShortening = (change: () => void) => {
    const answer = googleRequest.getMockImplementation() as (...args: unknown[]) => Promise<unknown>;
    googleRequest.mockImplementation(async (...args: unknown[]) => {
      if (args[1] === "PATCH") change();
      return answer(...args);
    });
  };

  beforeEach(() => void calendars.home.set("s", series()));

  it("nothing fails: the series is read, the new one made, the old one shortened", async () => {
    await saveEvent(occurrence(), "following");
    expect(log).toEqual(["GET home", "POST home", "PATCH home"]);
    expect(rules()).toEqual(SPLIT);
  });

  it.each<Fault>(["lost", "never sent"])("the new series is %s: the old one is whole, the next save makes one new series", async (fault) => {
    faults = [["POST home", fault]];
    const next = await left(occurrence(), "following");
    expect(rules()[0]).toEqual(UNTOUCHED[0]);
    await again(next);
    expect(rules()).toEqual(SPLIT);
    expect(invitations).toHaveLength(1);
  });

  it("the old series was shortened and only the answer is lost: the save is done", async () => {
    faults = [["PATCH home", "lost"]];
    expect(await saveEditedEvent(occurrence(), "following")).toEqual({ newSeries: true });
    expect(rules()).toEqual(SPLIT);
  });

  it("then the new series is no longer the meeting of the other accounts: their copies are left alone", async () => {
    faults = [["PATCH home", "lost"]];
    const alsoIn = [{ calendarId: ELSEWHERE, id: "copy", recurringEventId: "s" }] as EventDraft["alsoIn"];
    await saveEditedEvent(occurrence({ remindInQuiet: true, alsoIn }), "following");
    expect(log.filter((request) => request.endsWith("office"))).toEqual([]);
  });

  it.each<[string, Partial<Stored>]>([
    ["deleted, and Google still shows its rule", { status: "cancelled", recurrence: [WEEKLY] }],
    ["made a single event", { recurrence: undefined }],
  ])("the old series was meanwhile %s: the new one stays", async (_, change) => {
    faults = [["PATCH home", "never sent"]];
    beforeShortening(() => void calendars.home.set("s", { ...series(), ...change }));
    await saveEvent(occurrence(), "following");
    expect(titles("home")).toContain("Short standup");
  });

  it("from a date added after a rule ended by a count, a lost answer of the shortening keeps the new series", async () => {
    const COUNTED = "RRULE:FREQ=WEEKLY;BYDAY=WE;COUNT=2";
    const added = [COUNTED, "RDATE:20261202T100000Z"];
    calendars.home.set("s", series(added));
    faults = [["PATCH home", "lost"]];
    const december = { id: "s_20261202", originalStart: { dateTime: "2026-12-02T10:00:00Z" }, startDate: "2026-12-02", endDate: "2026-12-02" };
    await saveEvent(occurrence({ ...december, recurrence: added, originalRecurrence: added }), "following");
    expect(log).not.toContain("DELETE home");
    expect(rules().map(([title, rule]) => [title, rule])).toEqual([["Standup", COUNTED], ["Short standup", expect.any(String)]]);
  });

  it("the old series was deleted meanwhile: the new one stays", async () => {
    faults = [["PATCH home", "lost"]];
    beforeShortening(() => void calendars.home.set("s", { id: "s", status: "cancelled" }));
    await saveEvent(occurrence(), "following");
    expect(titles("home")).toEqual(["Short standup"]);
  });

  it("the old series cannot be found any more: the new one stays", async () => {
    beforeShortening(() => void calendars.home.delete("s"));
    await saveEvent(occurrence(), "following");
    expect(titles("home")).toEqual(["Short standup"]);
  });

  it.each<Fault>(["never sent", "refused", "forbidden"])("the shortening is %s: the new series is taken back, the next save splits the series", async (fault) => {
    faults = [["PATCH home", fault]];
    const error = await failed(occurrence(), "following");
    expect(error).toMatchObject(failures[fault]);
    expect(rules()).toEqual(UNTOUCHED);
    await again({ ...occurrence(), ...error.draft });
    expect(rules()).toEqual(SPLIT);
  });

  it("the new series cannot be taken back: both stay, the person is told, the next save ends well", async () => {
    faults = [["PATCH home", "never sent"], ["DELETE home", "never sent"]];
    const error = await failed(occurrence(), "following");
    expect(error).toMatchObject({ kind: "network", ...unconfirmed });
    expect(rules()).toEqual(DOUBLED);
    await again({ ...occurrence(), ...error.draft });
    expect(rules()).toEqual(SPLIT);
  });

  it("the new series was taken back, but the answer is lost: the next save makes another", async () => {
    faults = [["PATCH home", "never sent"], ["DELETE home", "lost"]];
    const next = await left(occurrence(), "following");
    expect(rules()).toEqual(UNTOUCHED);
    await again(next);
    expect(rules()).toEqual(SPLIT);
  });

  describe("the old series cannot be read after the shortening failed", () => {
    const blind = (fault: Fault) => {
      faults = [["PATCH home", fault]];
      beforeShortening(() => faults.push(["GET home", "never sent"]));
    };

    it.each<[Fault, string[][]]>([
      ["lost", SPLIT],
      ["never sent", DOUBLED],
    ])("%s: the new one stays, the person is told, the next save ends well", async (fault, there) => {
      blind(fault);
      const error = await failed(occurrence(), "following");
      expect(error).toMatchObject({ kind: "network", ...unconfirmed });
      expect(rules()).toEqual(there);
      await again({ ...occurrence(), ...error.draft });
      expect(rules()).toEqual(SPLIT);
      expect(invitations).toHaveLength(1);
    });

    it("the shortened series still tells how many times the new one repeats", async () => {
      const COUNTED = `${WEEKLY};COUNT=5`;
      calendars.home.set("s", series([COUNTED]));
      instances = [{ id: "s_1", start: { dateTime: "2026-11-04T10:00:00Z" } }];
      const counted = occurrence({ recurrence: [COUNTED], originalRecurrence: [COUNTED] });
      blind("lost");
      const next = await left(counted, "following");
      const expected = [["Standup", ENDED], ["Short standup", `${WEEKLY};COUNT=4`]];
      expect(rules()).toEqual(expected);
      await again({ ...next, title: "Standup in short" });
      expect(rules()).toEqual([expected[0], ["Standup in short", expected[1][1]]]);
    });

    it("the second save is refused too and the old series turns out whole: the new one is taken back", async () => {
      blind("never sent");
      const next = await left(occurrence(), "following");
      faults = [["PATCH home", "forbidden"]];
      googleRequest.mockImplementation(async (_account, method: string, path: string, query = {}, body = {}) => {
        if (method === "PATCH") throw failures.forbidden;
        const [, calendar, id] = /calendars\/([^/]+)\/events(?:\/([^/]+))?$/.exec(path) as RegExpExecArray;
        return perform(calendar, method, id, undefined, query, body);
      });
      const error = await failed(next, "following");
      expect(error).toMatchObject(failures.forbidden);
      expect(rules()).toEqual(UNTOUCHED);
      expect({ ...next, ...error.draft }).toEqual(occurrence());
    });

    it("then only this event is chosen: the series that may be the only one left is not deleted", async () => {
      blind("lost");
      const next = await left(occurrence(), "following");
      await saveEvent(next, "this").catch(() => {});
      expect(rules()).toEqual(SPLIT);
    });
  });

  it("the new series may be there, then only this event is chosen: it is taken back first", async () => {
    calendars.home.set("s_20261111", { id: "s_20261111", summary: "Standup" });
    faults = [["POST home", "lost"]];
    await saveEvent(await left(occurrence(), "following"), "this");
    expect(titles("home")).toEqual(["Standup", "Short standup"]);
    expect(live("home").map((e) => e.id)).toEqual(["s", "s_20261111"]);
  });
});

describe("a move to another calendar when an answer is lost", () => {
  const MOVE = "POST home move";
  const TEAM = calendarRef(ME, "team");
  const opened = () => {
    const before = draft({ id: "e", originalCalendarId: HOME });
    return { ...before, baseline: bodyBaseline(before), calendarId: SPORT };
  };
  const renamed = () => ({ ...opened(), title: "Supper" });

  beforeEach(() => void calendars.home.set("e", { id: "e", summary: "Dinner" }));

  it("nothing fails: the move, then the changed fields", async () => {
    await saveEvent(renamed());
    expect(log).toEqual([MOVE, "PATCH sport"]);
    expect([titles("home"), titles("sport")]).toEqual([[], ["Supper"]]);
  });

  it("moved, the change of the fields failed: the next save does not ask for the move again", async () => {
    faults = [["PATCH sport", "forbidden"]];
    const error = await failed(renamed());
    expect(error).toMatchObject(failures.forbidden);
    log = [];
    await saveEvent({ ...renamed(), ...error.draft });
    expect(log).toEqual(["PATCH sport"]);
    expect(titles("sport")).toEqual(["Supper"]);
  });

  it("moved, then the first calendar is chosen again: the event goes back", async () => {
    faults = [["PATCH sport", "forbidden"]];
    await saveEvent({ ...(await left(renamed())), calendarId: HOME });
    expect([titles("home"), titles("sport")]).toEqual([["Supper"], []]);
  });

  it.each<[Fault, string[]]>([
    ["lost", ["GET sport", "PATCH sport"]],
    ["never sent", ["GET sport", MOVE, "PATCH sport"]],
  ])("the answer to the move is %s: the next save looks where the event is", async (fault, requests) => {
    faults = [[MOVE, fault]];
    const next = await left(renamed());
    log = [];
    await saveEvent(next);
    expect(log).toEqual(requests);
    expect([titles("home"), titles("sport")]).toEqual([[], ["Supper"]]);
  });

  it.each<[Fault, string]>([
    ["lost", "sport"],
    ["never sent", "home"],
  ])("the move is %s, then a third calendar is chosen: the event goes there from where it is", async (fault, from) => {
    faults = [[MOVE, fault]];
    const next = await left(renamed());
    log = [];
    await saveEvent({ ...next, calendarId: TEAM });
    expect(log).toEqual(["GET sport", `POST ${from} move`, "PATCH team"]);
    expect([titles("home"), titles("sport"), titles("team")]).toEqual([[], [], ["Supper"]]);
  });

  it("the place of the event cannot be read: the next save asks again", async () => {
    faults = [[MOVE, "lost"], ["GET sport", "never sent"]];
    await saveEvent(await left(await left(renamed())));
    expect([titles("home"), titles("sport")]).toEqual([[], ["Supper"]]);
  });

  it("it was in that calendar before and was moved out of it: it is still in the first one", async () => {
    calendars.sport.set("e", { id: "e", status: "cancelled" });
    faults = [[MOVE, "never sent"]];
    await saveEvent(await left(renamed()));
    expect([titles("home"), titles("sport")]).toEqual([[], ["Supper"]]);
  });

  it("a refused move leaves the event where it is known to be", async () => {
    faults = [[MOVE, "lost"]];
    const next = await left(renamed());
    faults = [["POST sport move", "forbidden"]];
    const after = await left({ ...next, calendarId: TEAM });
    log = [];
    await saveEvent(after);
    expect(log).toEqual(["POST sport move", "PATCH team"]);
  });

  it("an ordinary change that fails has nothing to remember", async () => {
    faults = [["PATCH home", "lost"]];
    expect(await failed({ ...renamed(), calendarId: HOME })).toEqual(failures.lost);
  });

  it.each<[Fault, string]>([
    ["lost", "sport"],
    ["never sent", "home"],
  ])("deleted after a move that was %s: it is deleted where it is, its copies where they are", async (fault, from) => {
    calendars.office.set("copy", { id: "copy", summary: "Dinner" });
    faults = [[MOVE, fault]];
    const next = await left(renamed());
    log = [];
    await deleteOccurrence({ ...next, alsoIn: [{ calendarId: ELSEWHERE, id: "copy", own: true, notifiesGuests: false }] as EventDraft["alsoIn"] }, "this");
    expect([...log].sort()).toEqual([`DELETE ${from}`, "DELETE office", "GET sport", `GET ${from}`, "GET office"].sort());
    expect([titles("home"), titles("sport"), titles("office")]).toEqual([[], [], []]);
  });

  describe("a change chosen while the event was still on screen in the first calendar", () => {
    const seen = (): EventDraft & { id: string } => {
      const before = draft({ id: "e", originalCalendarId: HOME });
      return { ...before, id: "e", baseline: bodyBaseline(before) };
    };

    it.each<[Fault | undefined, string]>([
      [undefined, "sport"],
      ["lost", "sport"],
      ["never sent", "home"],
    ])("a deletion during a save whose move is %s takes the event out of %s", async (fault, from) => {
      if (fault) faults = [[MOVE, fault]];
      const saving = saveEvent(renamed()).catch(() => undefined);
      await deleteOccurrence(seen(), "this");
      await saving;
      expect(log.at(-1)).toBe(`DELETE ${from}`);
      expect([titles("home"), titles("sport")]).toEqual([[], []]);
    });

    it("a deletion sent after the save ended, when \"Undo\" was over", async () => {
      await saveEvent(renamed());
      await deleteOccurrence(seen(), "this");
      expect([titles("home"), titles("sport")]).toEqual([[], []]);
    });

    it("a deletion while the new calendar cannot be read fails, to be sent again, and deletes nothing", async () => {
      await saveEvent(renamed());
      faults = [["GET sport", "never sent"]];
      await expect(deleteOccurrence(seen(), "this")).rejects.toEqual(failures["never sent"]);
      expect(titles("sport")).toEqual(["Supper"]);
      expect(log).not.toContain("DELETE home");
    });

    it("a drag", async () => {
      const saving = saveEvent(renamed());
      await moveEvent({ ...seen(), startTime: "16:00", endTime: "17:00" });
      await saving;
      expect(live("sport")).toMatchObject([{ summary: "Supper", start: { dateTime: "2026-11-11T16:00:00.000Z" } }]);
    });

    it("a save of the card opened then changes the event where it is now and does not take it back", async () => {
      await saveEvent(renamed());
      faults = [["PATCH sport", "forbidden"]];
      const error = await failed({ ...seen(), title: "Late supper" });
      expect(error).toEqual(failures.forbidden);
      await saveEvent({ ...seen(), title: "Late supper" });
      expect([titles("home"), titles("sport")]).toEqual([[], ["Late supper"]]);
    });

    it("a drag there waits for the earlier one, chosen by the first calendar", async () => {
      const drag = (calendarId: string, startTime: string, endTime: string) => moveEvent({ ...seen(), calendarId, originalCalendarId: calendarId, startTime, endTime });
      const saving = saveEvent(renamed());
      const real = googleRequest.getMockImplementation() as (...args: unknown[]) => Promise<unknown>;
      let release!: () => void;
      const late = new Promise<void>((done) => (release = done));
      googleRequest.mockImplementation(async (...args: unknown[]) => {
        if (JSON.stringify(args[4])?.includes("16:00")) await late;
        return real(...args);
      });
      const first = drag(HOME, "16:00", "17:00");
      await saving;
      const second = drag(SPORT, "17:00", "18:00");
      await new Promise((done) => setTimeout(done));
      release();
      await Promise.all([first, second]);
      expect(live("sport")).toMatchObject([{ start: { dateTime: "2026-11-11T17:00:00.000Z" } }]);
    });

    it.each<[Fault | undefined, string]>([
      [undefined, "team"],
      ["lost", "team"],
      ["never sent", "sport"],
    ])("a deletion after two moves, the second %s, takes the event out of %s", async (fault, from) => {
      await saveEvent(renamed());
      if (fault) faults = [["POST sport move", fault]];
      await saveEvent({ ...seen(), originalCalendarId: SPORT, calendarId: TEAM }).catch(() => undefined);
      await deleteOccurrence(seen(), "this");
      expect(log.at(-1)).toBe(`DELETE ${from}`);
      expect([titles("home"), titles("sport"), titles("team")]).toEqual([[], [], []]);
    });

    it("an answer to the invitation, and the Do not disturb mark for this copy of a meeting", async () => {
      await saveEvent(renamed());
      log = [];
      await respondToEvent({ ...seen(), attendees: [{ email: ME, self: true }] } as unknown as CalendarEvent, "accepted");
      expect(log).toEqual(["GET sport", "PATCH sport"]);
      calendars.office.set("meeting", { id: "meeting", summary: "Dinner" });
      const meeting = draft({ id: "meeting", calendarId: ELSEWHERE, originalCalendarId: ELSEWHERE, alsoIn: [{ calendarId: HOME, id: "e" }] as EventDraft["alsoIn"] });
      await expect(saveEditedEvent({ ...meeting, baseline: bodyBaseline(meeting), remindInQuiet: true })).resolves.toBeUndefined();
      expect(live("sport")[0].extendedProperties).toEqual({ private: { calmRemindInQuiet: "1" } });
    });

    it("moved back, the event is no longer looked for in the other calendar", async () => {
      await saveEvent(renamed());
      await saveEvent({ ...seen(), originalCalendarId: SPORT });
      log = [];
      await moveEvent({ ...seen(), startTime: "16:00", endTime: "17:00" });
      expect(log).toEqual(["PATCH home"]);
    });

    it("the answer to the move came after the sign-out: nothing is remembered", async () => {
      setCurrent({ clientSource: "file", accounts: [] });
      await saveEvent(renamed());
      setCurrent(null);
      log = [];
      await deleteOccurrence(seen(), "this").catch(() => undefined);
      expect(log).toEqual(["GET home", "DELETE home"]);
    });

    it("of an account signed out nothing is remembered", async () => {
      await saveEvent(renamed());
      forgetMovesOfOthers([ME]);
      log = [];
      await deleteOccurrence(seen(), "this");
      // looked for where the move took it, then read before it is deleted
      expect(log).toEqual(["GET sport", "GET sport", "DELETE sport"]);
      forgetMovesOfOthers([]);
      log = [];
      await deleteOccurrence(seen(), "this").catch(() => undefined);
      expect(log).toEqual(["GET home", "DELETE home"]);
    });
  });
});

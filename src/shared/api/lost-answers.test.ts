// Google did the request, but its answer never came: what is in Google after the next save of the same draft
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { t } from "@/shared/i18n";
import { setCurrent } from "./active-account";
import { applyChange, remindInQuietChange } from "@/model/event-draft";
import { bodyBaseline } from "./google-events";
import { calendarRef, splitRef } from "./ref";
import { respondToEvent } from "./attendance";
import { type EventsChanged, onEventsChanged } from "./changes";
import { moveEvent, patchEvent, saveEditedEvent, saveEvent } from "./event-save";
import type { AppError, Attendee, CalendarEvent, EventDraft, EventTime, Scope } from "./types";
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
    // seen live: the event gets the reminders of its new calendar, and the answer is of the one it left
    (calendars[query.destination] ??= new Map()).set(event.id, { ...event, reminders: { useDefault: true } });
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

  it("created again after a deletion with another title, that answer lost too, and the first title is back: Google gets it", async () => {
    faults = [["POST home", "lost"]];
    const first = await left(draft());
    calendars.home.forEach((e) => calendars.home.set(e.id, { id: e.id, status: "cancelled" }));
    // the first of the two requests meets the deleted event
    faults = [["POST home", "lost"], ["POST home", "lost"]];
    const second = await left({ ...first, title: "Supper" });
    expect(titles("home")).toEqual(["Supper"]);
    await saveEvent({ ...second, title: "Dinner" });
    expect(titles("home")).toEqual(["Dinner"]);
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
    expect(await failed(next)).toMatchObject({ ...taken, message: t.errors.mayBeAdded(taken.message) });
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

  it("the answer, the call and the guests' rights of the series changed before the second save: the new series takes them", async () => {
    const asked = (responseStatus: string, more: Partial<Stored>) => calendars.home.set("s", { ...series(), attendees: [GUEST, { email: ME, self: true, responseStatus }], ...more });
    const call = (conferenceId: string) => ({ conferenceData: { conferenceId, entryPoints: [{ uri: `https://meet.google.com/${conferenceId}` }] } });
    asked("needsAction", call("old"));
    faults = [["POST home", "lost"]];
    const next = await left(occurrence({ guests: undefined }), "following");
    asked("accepted", { ...call("new"), guestsCanInviteOthers: false });
    await again(next);
    const made = live("home").find(({ id }) => id !== "s") as Stored;
    expect(made).toMatchObject({ ...call("new"), guestsCanInviteOthers: false });
    expect((made.attendees as Attendee[]).find(({ email }) => email === ME)?.responseStatus).toBe("accepted");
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

  it("an ordinary change Google refused has nothing to remember", async () => {
    faults = [["PATCH home", "forbidden"]];
    expect(await failed({ ...renamed(), calendarId: HOME })).toEqual(failures.forbidden);
  });

  describe("the event has a reminder of its own", () => {
    const own = (...minutes: number[]) => ({ useDefault: false, overrides: minutes.map((m) => ({ method: "popup", minutes: m })) });
    const AS_IN_CALENDAR = { useDefault: true };
    const moved = (over: Partial<EventDraft> = {}, before: Partial<EventDraft> = {}): EventDraft => {
      const was = draft({ id: "e", originalCalendarId: HOME, reminders: [45], ...before });
      return { ...was, baseline: bodyBaseline(was), calendarId: SPORT, ...over };
    };
    const reminders = (calendar = "sport") => live(calendar)[0].reminders;
    const queries = () => googleRequest.mock.calls.filter(([, method]) => method === "PATCH").map((call) => (call as unknown[])[3]);

    beforeEach(() => void calendars.home.set("e", { id: "e", summary: "Dinner", reminders: own(45) }));
    /** Google has the reminders the form was opened with */
    const openedWith = (form: EventDraft) => {
      calendars.home.set("e", { id: "e", summary: "Dinner", reminders: JSON.parse(form.baseline?.reminders as string) });
      return form;
    };

    it.each<[string, Partial<EventDraft>, Partial<EventDraft>, object]>([
      ["only the calendar is changed: it stays", {}, {}, own(45)],
      ["another one is chosen with the calendar", { reminders: [30] }, {}, own(30)],
      ["no reminders at all stays so", {}, { reminders: [] }, own()],
      ["an email reminder stays beside it", {}, { emailReminders: [60] }, { useDefault: false, overrides: [{ method: "popup", minutes: 45 }, { method: "email", minutes: 60 }] }],
    ])("%s", async (_, over, before, expected) => {
      await saveEvent(openedWith(moved(over, before)));
      expect(log).toEqual([MOVE, "PATCH sport"]);
      expect(reminders()).toEqual(expected);
    });

    it.each<[string, Partial<EventDraft>, Partial<EventDraft>]>([
      ["it was as in the calendar", {}, { reminders: "default" }],
      ["as in the calendar is chosen with the calendar", { reminders: "default" }, {}],
    ])("%s: the new calendar has given it that, and nothing more is sent", async (_, over, before) => {
      await saveEvent(openedWith(moved(over, before)));
      expect(log).toEqual([MOVE]);
      expect(reminders()).toEqual(AS_IN_CALENDAR);
    });

    it.each<[string, Partial<EventDraft>, Partial<EventDraft>, object]>([
      ["it had another one in the form", {}, {}, own(20)],
      ["it was as in the calendar in the form", {}, { reminders: "default" }, own(20)],
      ["another one is chosen in the form: that one counts", { reminders: [30] }, {}, own(30)],
    ])("a reminder set on the phone right before the move, %s", async (_, over, before, expected) => {
      calendars.home.set("e", { id: "e", summary: "Dinner", reminders: own(20) });
      await saveEvent(moved(over, before));
      expect(reminders()).toEqual(expected);
    });

    it("Google's answer to the move tells no reminders: the one of the form goes", async () => {
      calendars.home.set("e", { id: "e", summary: "Dinner" });
      await saveEvent(moved());
      expect(reminders()).toEqual(own(45));
    });

    it("as in the calendar was chosen on the phone right before the move: it is so", async () => {
      calendars.home.set("e", { id: "e", summary: "Dinner", reminders: AS_IN_CALENDAR });
      await saveEvent(moved());
      expect([log, reminders()]).toEqual([[MOVE], AS_IN_CALENDAR]);
    });

    it("a reminder set on the phone right before the move, its request refused: the form has it, and the next save brings it", async () => {
      const both = { useDefault: false, overrides: [...own(20).overrides, { method: "email", minutes: 60 }] };
      for (const phone of [both, own(20)]) {
        calendars = { home: new Map([["e", { id: "e", summary: "Dinner", reminders: phone }]]), sport: new Map() };
        forgetMovesOfOthers([]);
        faults = [["PATCH sport", "forbidden"]];
        const next = await left(moved({}, { emailReminders: [5] }));
        expect([next.reminders, next.emailReminders]).toEqual([[20], phone === both ? [60] : undefined]);
        await saveEvent(next);
        expect(reminders()).toEqual(phone);
      }
    });

    it("the reminder alone emails nobody; with a new time the guests get one email, and both go in one request", async () => {
      await saveEvent(moved());
      expect([invitations, queries()]).toEqual([[], [{ sendUpdates: "none" }]]);
      calendars = { home: new Map([["e", { id: "e", summary: "Dinner", reminders: own(45) }]]), sport: new Map() };
      forgetMovesOfOthers([]);
      log = [];
      await saveEvent(moved({ startTime: "10:30" }));
      expect([log, invitations]).toEqual([[MOVE, "PATCH sport"], ["changed e"]]);
      expect(reminders()).toEqual(own(45));
    });

    it.each<[string, string]>([["in the same calendar", HOME], ["with a move", SPORT]])("a new time is there, its answer lost, then another reminder %s: one email, about the time", async (_, calendarId) => {
      faults = [[calendarId === HOME ? "PATCH home" : "PATCH sport", "lost"]];
      const next = await left(moved({ startTime: "10:30", calendarId }));
      await saveEvent({ ...next, reminders: [30] });
      expect(invitations).toEqual(["changed e"]);
      expect(reminders(calendarId === HOME ? "home" : "sport")).toEqual(own(30));
    });

    it.each<[Fault, string[]]>([
      ["never sent", ["GET sport", "PATCH sport"]],
      ["forbidden", ["PATCH sport"]],
      ["lost", ["GET sport"]],
    ])("the request with it is %s: the next save does not move again and sends what is missing", async (fault, requests) => {
      faults = [["PATCH sport", fault]];
      const next = await left(moved());
      log = [];
      await saveEvent(next);
      expect(log).toEqual(requests);
      expect([reminders(), invitations]).toEqual([own(45), []]);
    });

    it.each<Fault>(["lost", "never sent"])("the answer to the move is %s: the next save brings it all the same", async (fault) => {
      faults = [[MOVE, fault]];
      await saveEvent(await left(moved()));
      expect([titles("home"), reminders()]).toEqual([[], own(45)]);
    });

    it("the answer to the move is lost, then as in the calendar is chosen: it is so, wherever the event is", async () => {
      for (const [fault, calendarId, name] of [["lost", SPORT, "sport"], ["never sent", SPORT, "sport"], ["lost", HOME, "home"], ["never sent", HOME, "home"]] as const) {
        calendars = { home: new Map([["e", { id: "e", summary: "Dinner", reminders: own(45) }]]), sport: new Map() };
        forgetMovesOfOthers([]);
        faults = [[MOVE, fault]];
        await saveEvent({ ...(await left(moved())), calendarId, reminders: "default" });
        expect([fault, name, reminders(name)]).toMatchObject([fault, name, AS_IN_CALENDAR]);
      }
    });

    it("another save moved it with its reminder, and a form opened before that has as in the calendar chosen: it is so", async () => {
      await saveEvent(moved());
      await saveEvent(moved({ reminders: "default" }));
      expect(reminders()).toMatchObject(AS_IN_CALENDAR);
    });

    it("its move got no answer and the next one was refused, then it is to stay where it is: its reminder goes there", async () => {
      faults = [[MOVE, "lost"], ["POST sport move", "forbidden"]];
      const next = await left({ ...(await left(moved())), calendarId: TEAM });
      await saveEvent({ ...next, calendarId: SPORT });
      expect(reminders()).toEqual(own(45));
    });

    it("whatever is chosen and lost on the way: once saved, the event is in the chosen calendar with the chosen reminder, and the guests hear only of a new time", async () => {
      let seed = 7;
      const pick = <T,>(list: T[]): T => list[(seed = (seed * 48271) % 2147483647) % list.length];
      for (let run = 0; run < 1000; run++) {
        calendars = { home: new Map([["e", { id: "e", summary: "Dinner", reminders: own(45) }]]), sport: new Map(), team: new Map() };
        forgetMovesOfOthers([]);
        let form = moved();
        const timeNow = () => JSON.stringify(["home", "sport", "team"].flatMap(live)[0].start);
        const chain: unknown[] = [];
        for (let press = 0, isSaved = false; !isSaved; press++) {
          form = { ...form, calendarId: pick([HOME, SPORT, TEAM]), reminders: pick<EventDraft["reminders"]>([[45], [45], [30], "default"]), startTime: pick(["10:00", "10:00", "10:30"]) };
          const requests = ["home", "sport", "team"].flatMap((name) => [`POST ${name} move`, `PATCH ${name}`, `GET ${name}`]);
          faults = press < 5 ? [[pick(requests), pick<Fault>(["lost", "never sent", "forbidden"])], [pick(requests), pick<Fault>(["lost", "never sent"])]] : [];
          chain.push([splitRef(form.calendarId).googleId, form.reminders, form.startTime, [...faults]]);
          const [was, emails] = [timeNow(), invitations.length];
          const error = await saveEvent(form).then(() => null, (e: AppError) => e);
          if (timeNow() === was) expect(invitations, JSON.stringify(chain)).toHaveLength(emails);
          // a field put back after a lost answer: the person is asked to open the event again
          if (error?.kind === "series_changed") break;
          form = { ...form, ...error?.draft };
          isSaved = !error;
          if (!isSaved) continue;
          const held = ["home", "sport", "team"].filter((name) => live(name).length);
          expect(held, JSON.stringify(chain)).toEqual([splitRef(form.calendarId).googleId]);
          expect(reminders(held[0]), JSON.stringify(chain)).toMatchObject(form.reminders === "default" ? AS_IN_CALENDAR : own(...(form.reminders as number[])));
        }
      }
    });

    it("as in the calendar, the answer to the move is lost: the next save leaves alone a reminder set on the phone meanwhile", async () => {
      faults = [[MOVE, "lost"]];
      const next = await left(moved({}, { reminders: "default" }));
      calendars.sport.set("e", { ...live("sport")[0], reminders: own(20) });
      log = [];
      await saveEvent(next);
      expect(log).toEqual(["GET sport"]);
      expect(reminders()).toEqual(own(20));
    });

    it("the move is refused and the event is to stay: a new title goes alone", async () => {
      faults = [[MOVE, "forbidden"]];
      const next = await left(moved());
      await saveEvent({ ...next, calendarId: HOME, title: "Supper" });
      expect(Object.keys((googleRequest.mock.calls.at(-1) as unknown[])[4] as object)).toEqual(["summary"]);
    });

    it("a draft that does not know how the event was opened sends all its fields after the move", async () => {
      await saveEvent({ ...moved({ reminders: "default" }), baseline: undefined });
      expect((googleRequest.mock.calls.at(-1) as unknown[])[4]).toMatchObject({ summary: "Dinner", reminders: AS_IN_CALENDAR });
    });

    it("moved, its request refused, then the first calendar is chosen again: it is there with the reminder", async () => {
      faults = [["PATCH sport", "forbidden"]];
      await saveEvent({ ...(await left(moved())), calendarId: HOME });
      expect([titles("sport"), reminders("home")]).toEqual([[], own(45)]);
    });
  });

  describe("a change chosen while the event was still on screen in the first calendar", () => {
    const seen = (): EventDraft & { id: string } => {
      const before = draft({ id: "e", originalCalendarId: HOME });
      return { ...before, id: "e", baseline: bodyBaseline(before) };
    };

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

    it("an answer to the invitation, and the Do not disturb mark for this copy of a meeting", async () => {
      await saveEvent(renamed());
      log = [];
      await respondToEvent({ ...seen(), start: new Date("2026-11-11T10:00:00Z"), attendees: [{ email: ME, self: true }] } as unknown as CalendarEvent, "accepted");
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
      await moveEvent({ ...seen(), startTime: "16:00", endTime: "17:00" }).catch(() => undefined);
      expect(log).toEqual(["PATCH home"]);
    });

    it("of an account signed out nothing is remembered", async () => {
      await saveEvent(renamed());
      forgetMovesOfOthers([ME]);
      log = [];
      await moveEvent({ ...seen(), startTime: "16:00", endTime: "17:00" });
      expect(log).toEqual(["GET sport", "PATCH sport"]);
      forgetMovesOfOthers([]);
      log = [];
      await moveEvent({ ...seen(), startTime: "16:00", endTime: "17:00" }).catch(() => undefined);
      expect(log).toEqual(["PATCH home"]);
    });
  });
});

describe("a change of an event when its answer is lost", () => {
  const ANNA = { email: "anna@example.com" };
  const at = (hour: number) => ({ dateTime: new Date(Date.UTC(2027, 0, 11, hour)).toISOString(), timeZone: "UTC" });
  /** the event as the form opens it, at 15:00 */
  const opened = (): EventDraft & { id: string } => {
    const before = draft({ id: "e", originalCalendarId: HOME, title: "Dentist", startDate: "2027-01-11", startTime: "15:00", endDate: "2027-01-11", endTime: "16:00", guests: [ANNA], colorId: "" });
    return { ...before, id: "e", baseline: bodyBaseline(before) };
  };
  const later = () => ({ ...opened(), startTime: "17:00", endTime: "18:00" });
  const event = () => calendars.home.get("e") as Stored;

  beforeEach(() => void calendars.home.set("e", { id: "e", summary: "Dentist", start: at(15), end: at(16), attendees: [ANNA], reminders: { useDefault: true } }));

  it.each(DONE)("the form saved again after the answer was %s: no second change, no second email", async (fault) => {
    faults = [["PATCH home", fault]];
    await saveEvent(await left(later()));
    expect(log).toEqual(["PATCH home", "GET home"]);
    expect(event().start).toMatchObject(at(17));
    expect(invitations).toHaveLength(1);
  });

  it("never sent, the form saved again sends it", async () => {
    faults = [["PATCH home", "never sent"]];
    await saveEvent(await left(later()));
    expect(event().start).toMatchObject(at(17));
    expect(invitations).toHaveLength(1);
  });

  it("a place added before the second save: only the place is sent", async () => {
    faults = [["PATCH home", "lost"]];
    await saveEvent({ ...(await left(later())), location: "Room 1" });
    expect(Object.keys((googleRequest.mock.calls.at(-1) as unknown[])[4] as object)).toEqual(["location"]);
    expect(event()).toMatchObject({ location: "Room 1", start: at(17) });
  });

  it("a guest taken out, never sent: saved again, the guest is out and is not taken for one added elsewhere", async () => {
    faults = [["PATCH home", "never sent"]];
    await saveEvent(await left({ ...opened(), guests: [] }));
    expect(event().attendees).toEqual([]);
  });

  it("a guest Google has lost meanwhile is not invited again by the second save", async () => {
    faults = [["PATCH home", "never sent"]];
    const next = await left({ ...opened(), guests: [ANNA, { email: "boris@example.com" }] });
    calendars.home.set("e", { ...event(), attendees: [] });
    await saveEvent(next);
    expect(event().attendees).toEqual([{ email: "boris@example.com" }]);
  });

  it("the answer was lost to a sign-out: nothing is remembered", async () => {
    faults = [["PATCH home", "lost"]];
    setCurrent({ clientSource: "file", accounts: [] });
    await expect(moveEvent(later())).rejects.toEqual(failures.lost);
    setCurrent(null);
    await moveEvent(later());
    expect(log).toEqual(["PATCH home", "PATCH home"]);
  });

  it("the form closed and opened anew: no second change", async () => {
    faults = [["PATCH home", "lost"]];
    await failed(later());
    await saveEvent(later());
    expect(invitations).toHaveLength(1);
  });

  it("dragged again: no second change, and the window is told where the event is", async () => {
    faults = [["PATCH home", "lost"]];
    await expect(moveEvent(later())).rejects.toEqual(failures.lost);
    const told: EventsChanged[] = [];
    const off = onEventsChanged((change) => told.push(change));
    await moveEvent(later());
    off();
    expect(log).toEqual(["PATCH home", "GET home"]);
    expect(invitations).toHaveLength(1);
    expect(told.flatMap(({ comes }) => comes.map(({ raw }) => raw.start))).toMatchObject([at(17)]);
  });

  it.each<[string, Partial<EventDraft>]>([["a color", { colorId: "5" }], ["a call", { addMeet: true }]])("%s chosen again: no second change", async (_, patch) => {
    faults = [["PATCH home", "lost"]];
    const change = () => patchEvent({ ...opened(), ...patch }, Object.keys(patch) as (keyof EventDraft)[]);
    await expect(change()).rejects.toEqual(failures.lost);
    await change();
    expect(log).toEqual(["PATCH home", "GET home"]);
  });

  it("the call Google could not make is asked for again", async () => {
    faults = [["PATCH home", "lost"]];
    const change = () => patchEvent({ ...opened(), addMeet: true }, ["addMeet"]);
    await expect(change()).rejects.toEqual(failures.lost);
    calendars.home.set("e", { ...event(), conferenceData: { createRequest: { status: { statusCode: "failure" } } } });
    await change();
    expect(log).toEqual(["PATCH home", "GET home", "PATCH home"]);
  });

  it("no reminder is not taken for the reminders of the calendar, which Google may leave out", async () => {
    calendars.home.set("e", { ...event(), reminders: undefined });
    faults = [["PATCH home", "never sent"]];
    await saveEvent(await left({ ...opened(), reminders: [] }));
    expect(event().reminders).toEqual({ useDefault: false, overrides: [] });
  });

  it("dragged on to another time: the new time is sent", async () => {
    faults = [["PATCH home", "lost"]];
    await expect(moveEvent(later())).rejects.toEqual(failures.lost);
    await moveEvent({ ...opened(), startTime: "18:00", endTime: "19:00" });
    expect(event().start).toMatchObject(at(18));
  });

  it("only the event whose answer was lost is read first, and not after a sign-out", async () => {
    calendars.home.set("other", { ...event(), id: "other" });
    faults = [["PATCH home", "lost"]];
    await expect(moveEvent(later())).rejects.toEqual(failures.lost);
    log = [];
    await moveEvent({ ...later(), id: "other" });
    expect(log).toEqual(["PATCH home"]);
    forgetMovesOfOthers([]);
    await moveEvent(later());
    expect(log).toEqual(["PATCH home", "PATCH home"]);
  });

  it("moved to another calendar after the lost answer: what Google has is not sent there", async () => {
    faults = [["PATCH home", "lost"]];
    await saveEvent({ ...(await left(later())), calendarId: SPORT });
    expect(log).toEqual(["PATCH home", "POST home move", "GET sport"]);
    expect(invitations).toHaveLength(1);
  });

  it.each([["the form", (d: EventDraft) => saveEvent(d)], ["a drag", (d: EventDraft) => moveEvent(d as EventDraft & { id: string })]])(
    "cancelled in Google meanwhile, asked again by %s: nothing is sent, the person is told", async (_, ask) => {
      faults = [["PATCH home", "lost"]];
      await expect(moveEvent(later())).rejects.toEqual(failures.lost);
      calendars.home.set("e", { ...event(), status: "cancelled" });
      log = [];
      await expect(ask(later())).rejects.toEqual({ kind: "deleted", message: t.errors.notInCalendar });
      expect(log).toEqual(["GET home"]);
    });

  it("a day cancelled by then goes from the screen when the form asks again", async () => {
    faults = [["PATCH home", "lost"]];
    const next = await left({ ...later(), recurringEventId: "s", originalStart: at(15) });
    calendars.home.set("e", { ...event(), recurringEventId: "s", status: "cancelled" });
    const told: EventsChanged[] = [];
    const off = onEventsChanged((change) => told.push(change));
    expect(await failed(next)).toMatchObject({ kind: "series_changed" });
    off();
    expect(told.flatMap(({ goes }) => goes)).toMatchObject([{ calendarId: HOME, id: "e" }]);
  });

  it("a day of a series that was moved has another id since: the drag is refused as a change of the series, and the old day goes from the screen", async () => {
    faults = [["PATCH home", "lost"]];
    const day = { ...later(), recurringEventId: "s", originalStart: at(15) };
    await expect(moveEvent(day)).rejects.toEqual(failures.lost);
    calendars.home.set("e", { ...event(), recurringEventId: "s", status: "cancelled" });
    const told: EventsChanged[] = [];
    const off = onEventsChanged((change) => told.push(change));
    await expect(moveEvent(day)).rejects.toEqual({ kind: "series_changed", message: t.errors.seriesChanged });
    off();
    expect(told.flatMap(({ goes }) => goes)).toMatchObject([{ calendarId: HOME, id: "e" }]);
  });

  it("guests are read once, so nobody who came or answered meanwhile is lost between two reads", async () => {
    faults = [["PATCH home", "never sent"]];
    const next = await left({ ...opened(), guests: [ANNA, { email: "boris@example.com" }] });
    calendars.home.set("e", { ...event(), attendees: [{ ...ANNA, responseStatus: "accepted" }, { email: "vera@example.com" }] });
    log = [];
    await saveEvent(next);
    expect(log).toEqual(["GET home", "PATCH home"]);
    expect(event().attendees).toEqual([{ ...ANNA, responseStatus: "accepted" }, { email: "boris@example.com" }, { email: "vera@example.com" }]);
  });

  it("the other name of the zone is no reason to send the time again", async () => {
    faults = [["PATCH home", "lost"]];
    const inIndia = { ...later(), timeZone: "Asia/Kolkata" };
    await expect(moveEvent(inIndia)).rejects.toEqual(failures.lost);
    const start = event().start as EventTime;
    calendars.home.set("e", { ...event(), start: { ...start, timeZone: "Asia/Calcutta" } });
    await moveEvent(inIndia);
    expect(invitations).toHaveLength(1);
  });

  it("one address pasted twice is not taken for two guests", async () => {
    const boris = { email: "boris@example.com" };
    calendars.home.set("e", { ...event(), attendees: [ANNA, boris] });
    faults = [["PATCH home", "never sent"]];
    const both = { ...opened(), guests: [ANNA, boris] };
    const form = { ...both, baseline: bodyBaseline(both), guests: [{ email: "Boris@example.com" }, boris] };
    await saveEvent(await left(form));
    expect((event().attendees as Attendee[]).map(({ email }) => email.toLowerCase())).not.toContain(ANNA.email);
  });

  it("a calendar two accounts share: changed through the other account, the event is read first too", async () => {
    faults = [["PATCH home", "lost"]];
    await expect(moveEvent(later())).rejects.toEqual(failures.lost);
    const through = calendarRef("work@example.com", "home");
    await moveEvent({ ...later(), calendarId: through, originalCalendarId: through });
    expect(log).toEqual(["PATCH home", "GET home"]);
  });

  const ZONE = "Europe/Berlin";
  // the clocks go back at 01:00 UTC on 25 October 2026, and 02:30 comes twice
  const [first, second] = [0, 1].map((hour) => new Date(Date.UTC(2026, 9, 25, hour, 30)));
  const inZone = (date: Date) => ({ dateTime: date.toISOString(), timeZone: ZONE });
  const SPECIAL_DAYS: [string, Pick<Stored, "start" | "end">, Partial<EventDraft>, Partial<EventDraft>][] = [
    ["an all-day event", { start: { date: "2027-01-11" }, end: { date: "2027-01-12" } }, { allDay: true, startDate: "2027-01-11", endDate: "2027-01-11" }, { startDate: "2027-01-13", endDate: "2027-01-13" }],
    ["the second 2:30 of the night the clocks go back", { start: inZone(second), end: inZone(new Date(second.getTime() + 3_600_000)) },
      { timeZone: ZONE, startDate: "2026-10-25", startTime: "02:30", endDate: "2026-10-25", endTime: "03:30", originalTimes: { zone: ZONE, start: second, end: new Date(second.getTime() + 3_600_000) } },
      { startTime: "05:00", endTime: "06:00" }],
    ["the first 2:30 of that night", { start: inZone(first), end: inZone(new Date(first.getTime() + 3_600_000)) },
      { timeZone: ZONE, startDate: "2026-10-25", startTime: "02:30", endDate: "2026-10-25", endTime: "02:30", originalTimes: { zone: ZONE, start: first, end: new Date(first.getTime() + 3_600_000) } },
      { startTime: "05:00", endTime: "06:00" }],
  ];
  describe.each(SPECIAL_DAYS)("%s", (_, stored, shown, moved) => {
    const before = () => {
      const d = { ...opened(), ...shown };
      return { ...d, baseline: bodyBaseline(d) };
    };
    const back = () => Object.fromEntries(Object.keys(moved).map((field) => [field, before()[field as keyof EventDraft]]));
    beforeEach(() => void calendars.home.set("e", { ...event(), ...stored }));

    it("moved, the answer lost, saved again: one change, one email", async () => {
      faults = [["PATCH home", "lost"]];
      await saveEvent(await left({ ...before(), ...moved }));
      expect(log).toEqual(["PATCH home", "GET home"]);
      expect(invitations).toHaveLength(1);
    });

    it("moved and put back: nothing is sent when Google has the move, the rest is saved when it does not", async () => {
      faults = [["PATCH home", "lost"]];
      expect(await failed({ ...(await left({ ...before(), ...moved })), ...back(), description: "Typed since" })).toMatchObject({ message: t.errors.putBackUnsure });
      calendars.home.set("e", { ...event(), ...stored });
      faults = [["PATCH home", "never sent"]];
      await saveEvent({ ...(await left({ ...before(), ...moved })), ...back(), description: "Typed since" });
      expect(event()).toMatchObject({ ...stored, description: "Typed since" });
    });
  });

  describe("a field is put back before the second save", () => {
    const BORIS = { email: "boris@example.com" };
    const VERA = { email: "vera@example.com" };
    const FILE = { fileUrl: "https://drive.google.com/a", title: "a" };
    const unsure = { kind: "series_changed", message: t.errors.putBackUnsure };
    const marked = (on: boolean, d: EventDraft) => ({ ...d, ...remindInQuietChange(d, on) });
    /** what is asked for first, and the form after it was put back */
    const PUT_BACK: [string, Partial<EventDraft>, Partial<EventDraft>][] = [
      ["the time", { startTime: "17:00", endTime: "18:00" }, { startTime: "15:00", endTime: "16:00" }],
      ["the title", { title: "Doctor" }, { title: "Dentist" }],
      ["a place", { location: "Room 1" }, { location: "" }],
      ["the color", { colorId: "5" }, { colorId: "" }],
      ["the reminder", { reminders: [5] }, { reminders: "default" }],
      ["a guest added", { guests: [ANNA, BORIS] }, { guests: [ANNA] }],
      ["a guest added, and another one in their place", { guests: [ANNA, BORIS] }, { guests: [ANNA, VERA] }],
      ["a guest taken out", { guests: [] }, { guests: [ANNA] }],
      ["a call", { addMeet: true }, { addMeet: false }],
      ["a repeat", { recurrence: ["RRULE:FREQ=DAILY"] }, { recurrence: [] }],
      ["the Do not disturb mark", marked(true, opened()), marked(false, opened())],
      ["the mark beside a travel time", { remindInQuiet: true, travelMinutes: 15 }, { remindInQuiet: undefined, travelMinutes: 30 }],
      ["a file, by Cancel", { attachments: [FILE], attachmentsChanged: true }, { attachments: [], attachmentsChanged: undefined }],
    ];

    it.each<[Fault, boolean]>([["lost", false], ["never sent", true]])("a file taken out, then Cancel, and the change was %s: saved only when Google still has the file", async (fault, isSaved) => {
      calendars.home.set("e", { ...event(), attachments: [{ ...FILE, iconLink: "https://drive.google.com/icon" }] });
      const before = { ...opened(), attachments: [FILE] };
      faults = [["PATCH home", fault]];
      const next = { ...(await left({ ...before, attachments: [], attachmentsChanged: true })), attachments: [FILE], attachmentsChanged: undefined, title: "Doctor" };
      const error = await saveEvent(next).then(() => null, (e: AppError) => e);
      expect(error).toEqual(isSaved ? null : unsure);
      expect(event().summary).toBe(isSaved ? "Doctor" : "Dentist");
    });

    it("the first day of a series moved meanwhile by this form is read by the id it has now", async () => {
      calendars.home.set("s", { id: "s", start: at(15) });
      calendars.home.set("e_new", { ...event(), id: "e_new" });
      calendars.home.set("e", { ...event(), status: "cancelled" });
      instances = [{ id: "e_new", originalStartTime: at(15) }];
      await saveEvent({ ...opened(), recurringEventId: "s", originalStart: at(15), answersBack: [], unanswered: { summary: '"Doctor"' } });
      expect(log).toEqual(["GET home", "GET home"]);
    });

    it.each(PUT_BACK)("%s, and Google has the change: nothing is sent, nor what was typed since", async (name, asked, back) => {
      faults = [["PATCH home", "lost"]];
      const next = { ...(await left({ ...opened(), ...asked })), ...back, description: "Typed since", calendarId: SPORT };
      const before = structuredClone(event());
      log = [];
      expect(await failed(next)).toEqual(unsure);
      expect(log).toEqual(["GET home"]);
      expect(event()).toEqual(before);
      // a reminder is the person's own: nobody hears of it
      expect(invitations).toHaveLength(name === "the reminder" ? 0 : 1);
    });

    it.each(PUT_BACK)("%s, and the change never came to Google: the rest is saved", async (_, asked, back) => {
      faults = [["PATCH home", "never sent"]];
      await saveEvent({ ...(await left({ ...opened(), ...asked })), ...back, description: "Typed since" });
      expect(event()).toMatchObject({ summary: "Dentist", description: "Typed since", start: at(15) });
      expect(invitations).toHaveLength(1);
    });

    it("the only guest was never sent and is taken out: an event without guests is as it was opened", async () => {
      calendars.home.set("e", { ...event(), attendees: undefined });
      const before = { ...opened(), guests: [] };
      faults = [["PATCH home", "never sent"]];
      const next = await left({ ...before, baseline: bodyBaseline(before), guests: [BORIS] });
      await saveEvent({ ...next, guests: [], title: "Doctor" });
      expect(event()).toMatchObject({ summary: "Doctor" });
    });

    it("a guest added and taken back, whom a colleague made optional meanwhile, is still there: nothing is sent", async () => {
      faults = [["PATCH home", "lost"]];
      const next = await left({ ...opened(), guests: [ANNA, BORIS] });
      calendars.home.set("e", { ...event(), attendees: [ANNA, { ...BORIS, optional: true }] });
      expect(await failed({ ...next, guests: [ANNA], title: "Doctor" })).toEqual(unsure);
    });

    it("a guest made optional again, by Cancel: Google has them as required, and nothing is sent", async () => {
      const before = { ...opened(), guests: [{ ...ANNA, optional: true }] };
      calendars.home.set("e", { ...event(), attendees: before.guests });
      faults = [["PATCH home", "lost"]];
      const next = await left({ ...before, baseline: bodyBaseline(before), guests: [ANNA] });
      expect(await failed({ ...next, guests: before.guests, title: "Doctor" })).toEqual(unsure);
      expect(event().summary).toBe("Dentist");
    });

    it("a place typed for a save that could not even read the event was never sent: taken back, it is no doubt", async () => {
      faults = [["PATCH home", "lost"]];
      const next = { ...(await left({ ...opened(), title: "Doctor" })), location: "Room 1" };
      faults = [["GET home", "never sent"]];
      const again = { ...next, ...(await failed(next)).draft, location: "" };
      calendars.home.set("e", { ...event(), location: "Hall" });
      await saveEvent(again);
      expect(event()).toMatchObject({ summary: "Doctor", location: "Hall" });
      expect(invitations).toHaveLength(1);
    });

    it.each<[string, Fault, number]>([["came to Google", "lost", 17], ["never came", "never sent", 15]])("the start alone is put back, and the change %s: compared on its own, sent with the end", async (_, fault, hour) => {
      faults = [["PATCH home", fault]];
      const next = { ...(await left(later())), startTime: "15:00", endTime: "18:00" };
      const error = await saveEvent(next).then(() => null, (e: AppError) => e);
      expect(error).toEqual(fault === "lost" ? unsure : null);
      expect([event().start, event().end]).toMatchObject([at(hour), at(18)]);
    });

    it("everything is put back and nothing came to Google: no request but the read, and no email", async () => {
      faults = [["PATCH home", "never sent"]];
      const next = await left(later());
      log = [];
      await saveEvent({ ...next, startTime: "15:00", endTime: "16:00" });
      expect(log).toEqual(["GET home"]);
      expect(invitations).toEqual([]);
    });

    it("a colleague's change of that field stays, and the screen is told what Google has", async () => {
      faults = [["PATCH home", "never sent"]];
      const next = { ...(await left(later())), startTime: "15:00", endTime: "16:00" };
      calendars.home.set("e", { ...event(), start: at(12), end: at(13) });
      const told: EventsChanged[] = [];
      const off = onEventsChanged((change) => told.push(change));
      expect(await failed(next)).toEqual(unsure);
      off();
      expect(event().start).toEqual(at(12));
      expect(told.flatMap(({ comes }) => comes.map(({ raw }) => raw.start))).toEqual([at(12)]);
    });

    it("a colleague's guest and the spaces of a title are no difference", async () => {
      calendars.home.set("e", { ...event(), summary: " Dentist ", attendees: [ANNA, VERA] });
      faults = [["PATCH home", "never sent"]];
      const next = await left({ ...opened(), title: "Doctor", guests: [ANNA, BORIS] });
      await saveEvent({ ...next, title: "Dentist", guests: [ANNA] });
      expect(event().attendees).toEqual([ANNA, VERA]);
    });

    it.each<[string, Partial<Stored>, Partial<EventDraft>, Partial<EventDraft>]>([
      ["a guest a colleague took out", { attendees: [] }, { guests: [ANNA, BORIS] }, { guests: [ANNA] }],
      ["an event without a zone of its own", { start: { dateTime: at(15).dateTime }, end: { dateTime: at(16).dateTime } }, { startTime: "17:00", endTime: "18:00" }, { startTime: "15:00", endTime: "16:00" }],
      ["an event without a title", { summary: undefined }, { title: "Doctor" }, { title: "" }],
      ["spaces around a place", { location: " Hall " }, { location: "Yard" }, { location: "Hall" }],
      ["spaces around a description", { description: " Bring it \n" }, { description: "No" }, { description: "Bring it" }],
      ["a hidden field of another app", { extendedProperties: { private: { other: "1" } } }, marked(true, opened()), marked(false, opened())],
      ["a shared field of another app", { extendedProperties: { shared: { other: "1" } } }, marked(true, opened()), marked(false, opened())],
    ])("%s is no doubt either: the rest is saved", async (_, stored, asked, back) => {
      calendars.home.set("e", { ...event(), ...stored });
      faults = [["PATCH home", "never sent"]];
      const before = { ...opened(), title: stored.summary === undefined && "summary" in stored ? "" : "Dentist", location: String(stored.location ?? ""), description: String(stored.description ?? "") };
      const next = await left({ ...before, baseline: bodyBaseline(before), ...asked });
      await saveEvent({ ...next, ...back, colorId: "5" });
      expect(event().colorId).toBe("5");
    });

    it("a travel time the lost save did not touch is no field put back", async () => {
      const before = { ...opened(), travelMinutes: 30 };
      faults = [["PATCH home", "lost"]];
      await saveEvent(await left({ ...before, baseline: bodyBaseline(before), title: "Doctor" }));
      expect(log).toEqual(["PATCH home", "GET home"]);
    });

    it("the same mark asked for again is no field put back", async () => {
      faults = [["PATCH home", "lost"]];
      await saveEvent(await left(marked(true, opened())));
      expect(log).toEqual(["PATCH home", "GET home"]);
    });

    it("the read of the guests failed, so nothing was sent: put back, nothing is asked and nobody gets an email", async () => {
      faults = [["GET home", "never sent"]];
      const error = await failed({ ...later(), guests: [ANNA, BORIS] });
      expect(error.draft).toBeUndefined();
      log = [];
      await saveEvent(opened());
      expect(log).toEqual([]);
    });

    it("the check cannot read the event: nothing is sent, and the next save checks again", async () => {
      faults = [["PATCH home", "lost"]];
      const next = { ...(await left(later())), startTime: "15:00", endTime: "16:00" };
      faults = [["GET home", "never sent"]];
      const again = await left(next);
      expect(await failed(again)).toEqual(unsure);
    });

    it("a day of a series, then 'this and following' is chosen: the same check, before anything of the series is sent", async () => {
      const day = { recurringEventId: "s", originalStart: { dateTime: at(15).dateTime } };
      faults = [["PATCH home", "lost"]];
      const next = { ...(await left({ ...later(), ...day })), startTime: "15:00", endTime: "16:00", title: "Doctor" };
      log = [];
      expect(await failed(next, "following")).toEqual(unsure);
      expect(log).toEqual(["GET home"]);
    });

    it.each<[string, Partial<EventDraft>, string]>([["an event", {}, t.errors.notInCalendar], ["a day of a series", { recurringEventId: "s" }, t.errors.seriesChanged]])(
      "%s is cancelled by then: the person is told that, not to open it again", async (_, over, message) => {
        faults = [["PATCH home", "lost"]];
        const next = { ...(await left({ ...later(), ...over })), startTime: "15:00", endTime: "16:00" };
        calendars.home.set("e", { ...event(), ...over, status: "cancelled" });
        const told: EventsChanged[] = [];
        const off = onEventsChanged((change) => told.push(change));
        expect((await failed(next)).message).toBe(message);
        off();
        expect(told.flatMap(({ goes }) => goes)).toMatchObject([{ calendarId: HOME, id: "e" }]);
      });

    it("whatever is typed, lost, cancelled or changed by a colleague: what ends as saved is in Google, and no lost change stays in silence", async () => {
      let seed = 11;
      const pick = <T>(list: T[]): T => list[(seed = (seed * 48271) % 2147483647) % list.length];
      const before = { ...opened(), guests: [{ ...ANNA, responseStatus: "needsAction" as const }], baseline: undefined };
      const first: EventDraft = { ...before, baseline: bodyBaseline(before) };
      const ends = { saved: 0, unsure: 0 };
      const namesOf = (guests: unknown) => (guests as Attendee[] | undefined ?? []).map(({ email }) => email).sort();
      const shown = (d: EventDraft) => ({ summary: d.title, location: d.location, start: Number(d.startTime.slice(0, 2)), colorId: d.colorId, mark: d.remindInQuiet === true, guests: namesOf(d.guests) });
      const inGoogle = () => {
        const { summary, location, start, colorId, attendees, extendedProperties } = event();
        return {
          summary, location: location ?? "", start: new Date((start as EventTime).dateTime as string).getUTCHours(), colorId: colorId ?? "",
          mark: (extendedProperties as Hidden | undefined)?.private?.calmRemindInQuiet === "1", guests: namesOf(attendees),
        };
      };
      for (let run = 0; run < 1500; run++) {
        const chain: unknown[] = [];
        forgetMovesOfOthers([]);
        calendars.home.set("e", { id: "e", summary: "Dentist", start: at(15), end: at(16), attendees: first.guests });
        let form = first;
        const byColleague: Record<string, unknown> = {};
        let end: keyof typeof ends | undefined;
        for (let press = 0; press < 6 && !end; press++) {
          const hour = pick([15, 15, 17, 18]);
          form = pick([0, 1, 2, 3]) === 0
            ? { ...first, unanswered: form.unanswered }
            : {
                ...form, title: pick(["Dentist", "Doctor"]), location: pick(["", "Room 1"]), startTime: `${hour}:00`, endTime: `${hour + 1}:00`, colorId: pick(["", "5"]),
                guests: [...pick([[], first.guests as Attendee[]]), ...pick([[], [BORIS], [VERA]])], ...remindInQuietChange(form, pick([true, false])),
              };
          if (pick([0, 1, 2, 3]) === 0) {
            byColleague.location = pick(["Hall", "Yard"]);
            calendars.home.set("e", { ...event(), location: byColleague.location });
          }
          faults = press < 5 ? [pick<[string, Fault]>([["PATCH home", "lost"], ["PATCH home", "never sent"], ["GET home", "never sent"]])] : [];
          const [was, emails] = [JSON.stringify(event()), invitations.length];
          const error = await saveEvent(form).then(() => null, (e: AppError) => e);
          chain.push({ ...shown(form), fault: faults, error: error?.kind, google: inGoogle() });
          const isChanged = JSON.stringify(event()) !== was;
          expect(invitations.length > emails, JSON.stringify(chain)).toBe(isChanged);
          if (error?.kind === "series_changed") {
            expect(isChanged).toBe(false);
            end = "unsure";
          } else if (!error) end = "saved";
          form = { ...form, ...error?.draft };
        }
        ends[end as keyof typeof ends]++;
        if (end !== "saved") continue;
        // a place the person did not touch is the colleague's
        const expected = { ...shown(form), ...(form.location === "" && byColleague.location ? { location: byColleague.location } : {}) };
        expect(inGoogle(), JSON.stringify(chain)).toEqual(expected);
      }
      expect(Math.min(ends.saved, ends.unsure)).toBeGreaterThan(100);
    });
  });

  describe("an answer to an invitation", () => {
    const ME_IN = (responseStatus: string) => ({ email: ME, self: true, responseStatus });
    const invited = { id: "e", calendarId: HOME, title: "Dentist", start: new Date("2027-01-11T15:00:00Z"), attendees: [ME_IN("needsAction")] } as CalendarEvent;
    beforeEach(() => void calendars.home.set("e", { id: "e", attendees: [ME_IN("needsAction")] }));

    it("given again after the first one was lost: one email to the organizer", async () => {
      faults = [["PATCH home", "lost"]];
      await expect(respondToEvent(invited, "accepted")).rejects.toEqual(failures.lost);
      await respondToEvent(invited, "accepted");
      expect(log).toEqual(["PATCH home", "GET home"]);
      expect(invitations).toHaveLength(1);
    });

    it("never sent, given again: it goes, though the same guest is in the list", async () => {
      faults = [["PATCH home", "never sent"]];
      await expect(respondToEvent(invited, "declined")).rejects.toEqual(failures.lost);
      await respondToEvent(invited, "declined");
      expect(event().attendees).toMatchObject([{ email: ME, responseStatus: "declined" }]);
    });

    it("never sent, and another guest has answered the same: one's own answer goes", async () => {
      calendars.home.set("e", { id: "e", attendees: [{ ...ANNA, responseStatus: "accepted" }, ME_IN("needsAction")] });
      faults = [["PATCH home", "never sent"]];
      await expect(respondToEvent(invited, "accepted")).rejects.toEqual(failures.lost);
      await respondToEvent(invited, "accepted");
      expect(invitations).toHaveLength(1);
    });

    it("the own address is the same in any case of letters", async () => {
      faults = [["PATCH home", "lost"]];
      await expect(respondToEvent(invited, "accepted")).rejects.toEqual(failures.lost);
      calendars.home.set("e", { id: "e", attendees: [{ email: ME.toUpperCase(), responseStatus: "accepted" }] });
      await respondToEvent(invited, "accepted");
      expect(invitations).toHaveLength(1);
    });

    it("another guest's other answer does not hide that one's own is there", async () => {
      calendars.home.set("e", { id: "e", attendees: [{ ...ANNA, responseStatus: "declined" }, ME_IN("accepted")] });
      faults = [["PATCH home", "never sent"]];
      await expect(respondToEvent(invited, "accepted")).rejects.toEqual(failures.lost);
      await respondToEvent(invited, "accepted");
      expect(invitations).toHaveLength(0);
    });

    it("never sent, and Google shows no guests by then: the answer goes", async () => {
      faults = [["PATCH home", "never sent"]];
      await expect(respondToEvent(invited, "accepted")).rejects.toEqual(failures.lost);
      calendars.home.set("e", { id: "e" });
      await respondToEvent(invited, "accepted");
      expect(invitations).toHaveLength(1);
    });

    it("another answer after the lost one is sent", async () => {
      faults = [["PATCH home", "lost"]];
      await expect(respondToEvent(invited, "accepted")).rejects.toEqual(failures.lost);
      await respondToEvent(invited, "declined");
      expect(event().attendees).toMatchObject([{ responseStatus: "declined" }]);
    });
  });
});

describe("a new event saved again and again", () => {
  it("a correction whose answer is lost too is not sent a second time", async () => {
    faults = [["POST home", "lost"], ["PATCH home", "lost"]];
    const second = { ...(await left(draft())), title: "Doctor" };
    const third = { ...second, ...(await failed(second)).draft };
    log = [];
    const told: EventsChanged[] = [];
    const off = onEventsChanged((change) => told.push(change));
    await saveEvent(third);
    off();
    expect(log).toEqual(["POST home", "GET home"]);
    // no request brings the event to the screen then
    expect(told.flatMap(({ comes }) => comes.map(({ raw }) => raw.summary))).toEqual(["Doctor"]);
    expect(titles("home")).toEqual(["Doctor"]);
    expect(invitations).toHaveLength(2);
  });

  it("guests and hidden fields taken back: what Google no longer has is not taken back again", async () => {
    faults = [["POST home", "lost"], ["PATCH home", "lost"]];
    const second = { ...(await left(draft({ colorId: "5", remindInQuiet: true, addMeet: true }))), guests: [], colorId: "", remindInQuiet: undefined, addMeet: false };
    const third = { ...second, ...(await failed(second)).draft };
    log = [];
    await saveEvent(third);
    expect(log).toEqual(["POST home", "GET home"]);
  });

  it("the correction is lost, the form is closed, and the event on the screen is dragged to the same time: no second email", async () => {
    faults = [["POST home", "lost"], ["PATCH home", "lost"]];
    await failed({ ...(await left(draft())), startTime: "17:00", endTime: "18:00" });
    log = [];
    await moveEvent(draft({ id: live("home")[0].id, originalCalendarId: HOME, startTime: "17:00", endTime: "18:00" }) as EventDraft & { id: string });
    expect(log).toEqual(["GET home"]);
    expect(invitations).toHaveLength(2);
  });

  describe("created, saved again, closed, dragged and edited", () => {
    const at = (hour: number) => ({ startTime: `${hour}:00`, endTime: `${hour + 1}:00` });
    type Change = ReturnType<typeof at> & { title: string };
    type Asked = "save" | "close" | "drag" | "open" | "read";
    const inGoogle = (): (EventDraft & { id: string }) | undefined => {
      const [stored] = live("home");
      if (!stored) return undefined;
      const now = draft({ originalCalendarId: HOME, title: stored.summary as string, ...at(new Date((stored.start as EventTime).dateTime as string).getUTCHours()) });
      return { ...now, id: stored.id, baseline: bodyBaseline({ ...now, id: stored.id }) };
    };
    /** The person at the form and the calendar. seen: the event as the screen has it, behind Google after a lost answer */
    const person = () => {
      let form: EventDraft | undefined = draft(at(10));
      let seen: ReturnType<typeof inGoogle>;
      const save = async (change: Change) => {
        if (!form) return;
        form = { ...form, ...change };
        const error = await saveEvent(form).then(() => null, (e: AppError) => e);
        if (error) form = { ...form, ...error.draft };
        else [form, seen] = [undefined, inGoogle()];
      };
      const drag = async ({ startTime, endTime }: Change) => {
        // not under the open form of the same event: then the same time is asked for twice, and both are answered
        if (!seen || form?.id || seen.startTime === startTime) return;
        if (await moveEvent({ ...seen, startTime, endTime }).then(() => true, () => false)) seen = inGoogle();
      };
      return (asked: Asked, change: Change): Promise<void> | void => {
        if (asked === "save") return save(change);
        if (asked === "drag") return drag(change);
        if (asked === "close") form = undefined;
        if (asked === "open") form ??= seen;
        if (asked === "read") seen = inGoogle();
      };
    };

    it("whatever answers are lost: one event, and no email about what is there already", async () => {
      let seed = 23;
      const pick = <T>(list: T[]): T => list[(seed = (seed * 48271) % 2147483647) % list.length];
      let lost = 0;
      for (let run = 0; run < 1500; run++) {
        forgetMovesOfOthers([]);
        calendars.home = new Map();
        const act = person();
        const chain: unknown[] = [];
        for (let step = 0; step < 8; step++) {
          const [asked, change] = [pick<Asked>(["save", "save", "close", "drag", "open", "read"]), { ...at(pick([10, 12, 17])), title: pick(["Dinner", "Doctor"]) }];
          faults = [pick<[string, Fault]>([["POST home", "lost"], ["PATCH home", "lost"], ["PATCH home", "lost"], ["PATCH home", "never sent"], ["GET home", "never sent"], ["none", "lost"]])];
          const [was, emails] = [JSON.stringify(live("home")), invitations.length];
          chain.push([asked, change, ...faults]);
          await act(asked, change);
          if (!faults.length) lost++;
          expect(live("home").length, JSON.stringify(chain)).toBeLessThan(2);
          expect(invitations.length > emails, JSON.stringify(chain)).toBe(JSON.stringify(live("home")) !== was);
        }
      }
      expect(lost).toBeGreaterThan(500);
    });
  });

  it("what was changed on the phone meanwhile stays, when the form did not change it", async () => {
    faults = [["POST home", "lost"]];
    const next = await left(draft({ addMeet: true }));
    const [made] = live("home");
    const onPhone = { location: "Hall", start: { dateTime: "2026-11-11T12:00:00.000Z", timeZone: "UTC" }, end: { dateTime: "2026-11-11T13:00:00.000Z", timeZone: "UTC" } };
    calendars.home.set(made.id, { ...made, ...onPhone, conferenceData: undefined });
    await saveEvent({ ...next, title: "Doctor" });
    expect((googleRequest.mock.calls.at(-1) as unknown[])[4]).toEqual({ summary: "Doctor" });
    expect(live("home")).toMatchObject([{ summary: "Doctor", ...onPhone }]);
  });

  it("deleted in Google and made anew without an answer: the next save and a drag of the new one wait for each other", async () => {
    faults = [["POST home", "lost"]];
    const first = await left(draft());
    const [gone] = live("home");
    calendars.home.set(gone.id, { ...gone, status: "cancelled" });
    const real = googleRequest.getMockImplementation() as (...args: unknown[]) => Promise<unknown>;
    let posts = 0;
    let release!: () => void;
    const late = new Promise<void>((done) => (release = done));
    googleRequest.mockImplementation(async (...args: unknown[]) => {
      const isCorrection = args[1] === "PATCH" && JSON.stringify(args[4]).includes("17:00");
      if (isCorrection) await late;
      const answer = await real(...args);
      // the second event is made, and its answer is lost
      if (args[1] === "POST" && ++posts === 1) throw failures.lost;
      return answer;
    });
    const second = await left(first);
    const [made] = live("home");
    expect(made.id).not.toBe(gone.id);
    const saving = saveEvent({ ...second, startTime: "17:00", endTime: "18:00" });
    await new Promise((done) => setTimeout(done));
    const dragging = moveEvent(draft({ id: made.id, originalCalendarId: HOME, startTime: "19:00", endTime: "20:00" }) as EventDraft & { id: string });
    await new Promise((done) => setTimeout(done));
    release();
    await Promise.all([saving, dragging]);
    expect(live("home")).toMatchObject([{ start: { dateTime: "2026-11-11T19:00:00.000Z" } }]);
  });

  it("a drag of the event waits for a correction on its way: the later choice stays", async () => {
    faults = [["POST home", "lost"]];
    const first = await left(draft());
    const real = googleRequest.getMockImplementation() as (...args: unknown[]) => Promise<unknown>;
    let release!: () => void;
    const late = new Promise<void>((done) => (release = done));
    googleRequest.mockImplementation(async (...args: unknown[]) => {
      if (args[1] === "PATCH" && JSON.stringify(args[4]).includes("17:00")) await late;
      return real(...args);
    });
    const saving = saveEvent({ ...first, startTime: "17:00", endTime: "18:00" });
    await new Promise((done) => setTimeout(done));
    const shown = draft({ id: live("home")[0].id, originalCalendarId: HOME, startTime: "19:00", endTime: "20:00" }) as EventDraft & { id: string };
    const dragging = moveEvent(shown);
    await new Promise((done) => setTimeout(done));
    release();
    await Promise.all([saving, dragging]);
    expect(live("home")).toMatchObject([{ start: { dateTime: "2026-11-11T19:00:00.000Z" } }]);
  });
});

describe("what the person is told when a new event may be in Google", () => {
  it.each(DONE)("the answer was %s: it may have been added, look in the calendar", async (fault) => {
    faults = [["POST home", fault]];
    expect((await failed(draft())).message).toBe(t.errors.mayBeAdded(failures[fault].message));
  });

  it("a reason of Google that ends with a full stop: the two sentences have one between them", async () => {
    googleRequest.mockRejectedValueOnce({ kind: "google", status: 503, message: "Service unavailable." });
    expect((await failed(draft())).message).toBe(t.errors.mayBeAdded("Service unavailable"));
  });

  it("refused twice for too many requests, no answer was lost: only the reason, both times", async () => {
    const busy = { kind: "google", status: 429, message: "429: Too many" };
    googleRequest.mockRejectedValueOnce(busy).mockRejectedValueOnce(busy);
    expect((await failed(await left(draft()))).message).toBe("429: Too many");
  });

  it("refused after an earlier answer was lost: the event may still be there", async () => {
    faults = [["POST home", "lost"]];
    const next = await left(draft());
    googleRequest.mockRejectedValueOnce({ kind: "google", status: 429, message: "429: Too many" });
    expect((await failed(next)).message).toBe(t.errors.mayBeAdded("429: Too many"));
  });

  it.each<AppError>([failures.forbidden, { kind: "google", status: 429, message: "429: Too many" }, { kind: "unavailable", message: "locked" }])("Google or the computer refused it ($message): only the reason", async (refusal) => {
    googleRequest.mockRejectedValueOnce(refusal);
    expect((await failed(draft())).message).toBe(refusal.message);
  });
});

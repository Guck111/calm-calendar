// A meeting between two accounts of the person while the organizer's calendar is hidden in the app: the copy of the guest
// is on screen, and a change of it still goes to the organizer. Google passes on to the guests only what is changed there
import { allSettled, createWatch, fork } from "effector";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { setCurrent } from "@/shared/api/active-account";
import { saveEditedEvent } from "@/shared/api/event-save";
import { listAllCalendars } from "@/shared/api/calendar";
import type { EventsChanged } from "@/shared/api/changes";
import { onEventsChanged } from "@/shared/api/changes";
import type { RawEvent } from "@/shared/api/google-events";
import { loadEvents } from "@/shared/api/load";
import { memoryEvents } from "@/shared/api/memory";
import { forgetCalendarsOfOthers } from "@/shared/api/own-calendars";
import type { AppError, AuthStatus, Calendar, CalendarEvent, EventDraft, Scope } from "@/shared/api/types";
import { forgetMovesOfOthers } from "@/shared/api/write-queue";
import { addDays, addMinutes } from "@/shared/lib/date";
import { $draft, $editorError, draftChanged, eventMoved, eventOpened, eventPatched, moveFx, patchFx, saveClicked, saveFx, scopeChosen } from "./editor";
import { fromEvent } from "./event-draft";
import { undoClicked, undoTimerFx } from "./undo";

const googleRequest = vi.hoisted(() => vi.fn());
vi.mock("@/shared/api/bridge", async (original) => ({ ...(await original<typeof import("@/shared/api/bridge")>()), googleRequest }));

type Json = Record<string, unknown>;
const [HOST, GUEST, TEAM] = ["host@example.com", "guest@example.com", "team@group.calendar.google.com"];
const EVENTS = /^\/calendar\/v3\/calendars\/([^/]+)\/events(?:\/([^/?]+))?(\/instances|\/move)?$/;
const OFFLINE: AppError = { kind: "network", message: "offline" };

/** by calendar at Google */
let google: Record<string, Json[]>;
/** the calendars in the list of each account */
let lists: Record<string, Json[]>;
let organizer: string;
let refused: (method: string, calendar: string, path: string) => AppError | undefined;
/** Google does the request, and its answer is lost */
let isLost: (method: string, calendar: string) => boolean;
/** Google has not passed the changes of the organizer on yet */
let isSlow: boolean;
let made: number;

const OWN = ["colorId", "extendedProperties", "reminders"];
/** what Google does with a change of the organizer's copy: the guest gets it, and keeps its own color and reminders */
const passOn = (): void => {
  const mine = new Map(google[GUEST].map((e) => [e.id, e]));
  google[GUEST] = google[organizer].filter((e) => Array.isArray(e.attendees)).map((e) => {
    const { organizer: _, ...shared } = structuredClone(e);
    const kept = mine.get(e.id);
    return { ...shared, ...Object.fromEntries(OWN.map((k) => [k, kept?.[k]])), ...seenBy(GUEST) };
  });
};
const seenBy = (me: string) => ({
  organizer: { email: organizer, ...(me === organizer ? { self: true } : {}) },
  attendees: [HOST, GUEST].map((email) => ({ email, ...(email === me ? { self: true } : {}), responseStatus: "accepted" })),
});

const sent = () => googleRequest.mock.calls.filter(([, method]) => method !== "GET").map(([, method, path, query, body]) => {
  const [, calendar, id] = EVENTS.exec(path) as RegExpExecArray;
  return { method, calendar: decodeURIComponent(calendar), id, emails: query?.sendUpdates, body: body as Json };
});
const writes = () => sent().map(({ method, calendar }) => `${method} ${calendar}`);

beforeEach(() => {
  [organizer, isSlow, made] = [HOST, false, 0];
  refused = () => undefined;
  isLost = () => false;
  lists = {
    [HOST]: [{ id: HOST, primary: true, accessRole: "owner", selected: false }, { id: TEAM, dataOwner: HOST, accessRole: "owner", selected: false }],
    [GUEST]: [{ id: GUEST, primary: true, accessRole: "owner", selected: true }],
  };
  setCurrent({ clientSource: "file", accounts: [HOST, GUEST].map((email) => ({ email, signedIn: true, features: [] })) } as unknown as AuthStatus);
  forgetMovesOfOthers([]);
  forgetCalendarsOfOthers([]);
  googleRequest.mockReset().mockImplementation(async (account: string, method: string, path: string, query: Record<string, string> = {}, body?: Json) => {
    if (path.endsWith("/calendarList")) return { items: lists[account] };
    const match = EVENTS.exec(path) as RegExpExecArray;
    const calendar = decodeURIComponent(match[1]);
    const refusal = refused(method, calendar, path);
    if (refusal) throw refusal;
    try {
      const answer = memoryEvents(google, calendar, match, () => `made${++made}`, method, query, body);
      // Google gives the cancelled days of a series with it
      const cancelled = query.iCalUID ? google[calendar].filter((e) => e.iCalUID === query.iCalUID && e.recurringEventId && e.status === "cancelled") : [];
      if (cancelled.length) return { items: [...cancelled, ...(answer as { items: Json[] }).items] };
      if (method !== "GET" && calendar === organizer && !isSlow) passOn();
      if (isLost(method, calendar)) throw OFFLINE;
      return structuredClone(answer);
    } catch (e) {
      const status = Number(/^\d{3}/.exec((e as AppError).message)?.[0]);
      throw { ...(e as AppError), ...(status ? { status } : {}) };
    }
  });
});

const timed = (day: number, hour = 10) => ({
  start: { dateTime: new Date(2026, 10, day, hour).toISOString(), timeZone: "UTC" },
  end: { dateTime: new Date(2026, 10, day, hour + 1).toISOString(), timeZone: "UTC" },
});
/** the date in UTC of 10:00 of these days of November on the computer */
const utcDays = (...days: number[]) => days.map((day) => new Date(2026, 10, day, 10).getUTCDate());
const allDay = (day: number) => ({ start: { date: `2026-11-${day}` }, end: { date: `2026-11-${day + 1}` } });
const DAILY = { recurrence: ["RRULE:FREQ=DAILY;COUNT=5"] };

const meet = (...raws: Partial<RawEvent>[]): void => {
  const inCalendar = (me: string) => raws.map((raw) => ({ id: "m", iCalUID: "m@google.com", summary: "Planning", ...structuredClone(raw), ...seenBy(me) }));
  google = { [organizer]: inCalendar(organizer), [GUEST]: inCalendar(GUEST) };
};
const guestCalendar = { id: `${GUEST}\u0000${GUEST}`, googleId: GUEST, account: GUEST, name: GUEST, color: "#fff", accessRole: "owner", owned: true } as Calendar;
const shown = async () => (await loadEvents([guestCalendar], { start: new Date(2026, 10, 1), end: new Date(2026, 11, 31) })).events;
const timesIn = async (calendar: string) => {
  const events = await loadEvents([{ ...guestCalendar, id: `${HOST}\u0000${calendar}` }], { start: new Date(2026, 10, 1), end: new Date(2026, 11, 31) });
  return events.events.map(timeOf);
};
const timeOf = (e: CalendarEvent) => [+e.start, +e.end];
const app = () => fork({ handlers: [[undoTimerFx, () => -1]] });
type App = ReturnType<typeof app>;

const saveForm = async (scope: App, event: CalendarEvent, patch: Partial<EventDraft>, days: Scope = "this") => {
  await allSettled(eventOpened, { scope, params: event });
  await allSettled(draftChanged, { scope, params: patch });
  await allSettled(saveClicked, { scope });
  if (event.recurring) await allSettled(scopeChosen, { scope, params: days });
};
const drag = (scope: App, event: CalendarEvent, days = 1) =>
  allSettled(eventMoved, { scope, params: { event, start: addDays(event.start, days), end: addDays(event.end, days) } });

const planned = (at: ReturnType<typeof timed>) => ({ recurringEventId: "m", originalStartTime: at.start });
const idOf = (day: number, hour = 10) => `m_${new Date(2026, 10, day, hour).toISOString().replace(/[-:]|\.\d+/g, "")}`;
/** the event at this place on screen is the one changed */
const MEETINGS: Record<string, [number, Partial<RawEvent>[]]> = {
  "a single one": [0, [timed(11)]],
  "an all-day one": [0, [allDay(11)]],
  "the first day of a series": [0, [{ ...timed(11), ...DAILY }]],
  "a later day of a series": [2, [{ ...timed(11), ...DAILY }]],
  "a day of an all-day series": [2, [{ ...allDay(11), ...DAILY }]],
  "a day of a series moved before": [2, [{ ...timed(12, 11), id: idOf(12), ...planned(timed(12)) }, { ...timed(11), ...DAILY }, { ...timed(13, 14), id: idOf(13), ...planned(timed(13)) }]],
  "a day of a series moved far before": [4, [{ ...timed(11), ...DAILY }, { ...timed(25), id: idOf(13), ...planned(timed(13)) }]],
};
const CHANGES: Record<string, (event: CalendarEvent, scope: App) => Promise<unknown>> = {
  "dragged, or moved from Ctrl+K": (event, scope) => drag(scope, event, 9),
  "made longer by its edge": (event, scope) =>
    allSettled(eventMoved, { scope, params: { event, start: event.start, end: event.allDay ? addDays(event.end, 1) : addMinutes(event.end, 30) } }),
  "given another time in the form": (event, scope) => saveForm(scope, event, { startDate: "2026-11-20", endDate: "2026-11-20" }),
};

describe.each(Object.keys(MEETINGS))("%s", (kind) => {
  it.each(Object.keys(CHANGES))("%s: the organizer has the new time too, and one meeting is on screen", async (how) => {
    const [at, raws] = MEETINGS[kind];
    meet(...raws);
    isSlow = true;
    const before = await shown();
    await CHANGES[how](before[at], app());
    const [mine, theirs] = [(await shown()).map(timeOf), await timesIn(HOST)];
    expect(mine).toEqual(theirs);
    expect(mine).toHaveLength(before.length);
    expect(mine).not.toEqual(before.map(timeOf));
    expect(sent().map(({ method, calendar, emails }) => [method, calendar, emails])).toEqual([["PATCH", HOST, "all"], ["PATCH", GUEST, undefined]]);
    passOn();
    expect((await shown()).map(timeOf)).toEqual(mine);
  });
});

describe("what of the change goes where", () => {
  it("the title from the form goes to both, the color and the reminders to the copy on screen alone", async () => {
    meet(timed(11));
    const [event] = await shown();
    await saveForm(app(), event, { title: "Plans", colorId: "5", reminders: [15], travelMinutes: 30 });
    expect(sent().map(({ calendar, body }) => [calendar, Object.keys(body).sort()])).toEqual([[HOST, ["summary"]], [GUEST, ["colorId", "extendedProperties", "reminders", "summary"]]]);
  });

  it("a color alone asks nothing of the organizer's calendar", async () => {
    meet(timed(11));
    const [event] = await shown();
    refused = (_, calendar) => (calendar === HOST ? OFFLINE : undefined);
    await allSettled(eventPatched, { scope: app(), params: { event, patch: { colorId: "5" } } });
    await saveForm(app(), event, { colorId: "6" });
    expect(writes()).toEqual([`PATCH ${GUEST}`, `PATCH ${GUEST}`]);
  });

  it("a Google Meet call is asked for once, by the organizer", async () => {
    meet(timed(11));
    const [event] = await shown();
    const told: EventsChanged[] = [];
    const stop = onEventsChanged((change) => told.push(change));
    await allSettled(eventPatched, { scope: app(), params: { event, patch: { addMeet: true } } });
    stop();
    expect(writes()).toEqual([`PATCH ${HOST}`]);
    expect(googleRequest.mock.calls.at(-1)?.[3]).toEqual({ conferenceDataVersion: "1", sendUpdates: "all" });
    // the copy on screen is read again
    expect(told.flatMap(({ touched }) => touched.flatMap(({ calendarIds }) => calendarIds))).toEqual([guestCalendar.id]);
  });

  it("a rule given to a single meeting makes one series, of the organizer", async () => {
    meet(timed(11));
    const [event] = await shown();
    await saveForm(app(), event, { recurrence: ["RRULE:FREQ=DAILY;COUNT=3"] });
    expect(writes()).toEqual([`PATCH ${HOST}`]);
    expect(await shown()).toHaveLength(3);
  });

  it("a time the organizer has already is not sent again: no second email", async () => {
    meet(timed(11));
    const [event] = await shown();
    google[HOST][0] = { ...google[HOST][0], ...timed(12) };
    await drag(app(), event);
    expect(writes()).toEqual([`PATCH ${GUEST}`]);
  });
});

describe("this and following", () => {
  const series = async (at: number, patch: Partial<EventDraft>, scope = app()) => {
    meet({ ...timed(11), ...DAILY });
    const event = (await shown())[at];
    await saveForm(scope, event, patch, "following");
    return scope;
  };
  /** as the form shows an hour of the computer: by the clock of the event */
  const clock = (hour: number) => new Date(2026, 10, 13, hour).toISOString().slice(11, 16);
  const LATER = { startTime: "15:00", endTime: "16:00" };

  it("from a later day: one new series, made by the organizer, the same days for both", async () => {
    const told: EventsChanged[] = [];
    const stop = onEventsChanged((change) => told.push(change));
    await series(2, LATER);
    stop();
    // the copy on screen is read again
    expect(told.flatMap(({ touched }) => touched.flatMap(({ calendarIds }) => calendarIds))).toContain(guestCalendar.id);
    const days = (await shown()).map(({ start }) => [start.getUTCDate(), start.getUTCHours()]);
    expect(days.slice(2)).toEqual(utcDays(13, 14, 15).map((day) => [day, 15]));
    expect(await timesIn(HOST)).toEqual((await shown()).map(timeOf));
    expect(sent().map(({ method, calendar }) => `${method} ${calendar}`)).toEqual([`POST ${HOST}`, `PATCH ${HOST}`]);
    expect(sent()[0].emails).toBe("all");
    expect(sent()[0].body).not.toHaveProperty("reminders");
  });

  it.each([["later", LATER], ["earlier", { startTime: "05:00", endTime: "06:00" }]])("from the first day, to %s: the whole series in both, and no new one", async (_, time) => {
    await series(0, time);
    expect(await shown()).toHaveLength(5);
    expect(await timesIn(HOST)).toEqual((await shown()).map(timeOf));
    // Google has passed the change on already
    expect(writes()).toEqual([`PATCH ${HOST}`]);
  });

  it("from the first day before Google passes it on: both are changed", async () => {
    isSlow = true;
    await series(0, LATER);
    expect(writes()).toEqual([`PATCH ${HOST}`, `PATCH ${GUEST}`]);
    expect(await timesIn(HOST)).toEqual((await shown()).map(timeOf));
  });

  it("the copy on screen failed after the organizer's: the next save finishes it with no second email", async () => {
    isSlow = true;
    refused = (method, calendar) => (method === "PATCH" && calendar === GUEST ? OFFLINE : undefined);
    const scope = await series(0, { ...LATER, colorId: "5" });
    expect(scope.getState($editorError)).toBeTruthy();
    expect(scope.getState($draft)).not.toBeNull();
    refused = () => undefined;
    await allSettled(saveClicked, { scope });
    await allSettled(scopeChosen, { scope, params: "following" });
    expect(writes()).toEqual([`PATCH ${HOST}`, `PATCH ${GUEST}`, `PATCH ${GUEST}`]);
    expect(await timesIn(HOST)).toEqual((await shown()).map(timeOf));
  });

  it("another title alone sends nothing else", async () => {
    isSlow = true;
    await series(0, { title: "Plans" });
    expect(sent().map(({ calendar, body }) => [calendar, body])).toEqual([[HOST, { summary: "Plans" }], [GUEST, { summary: "Plans" }]]);
  });

  it("from a day still on screen from before the split: the new series is split, by the organizer again", async () => {
    meet({ ...timed(11), ...DAILY });
    const before = await shown();
    isSlow = true;
    const scope = app();
    await saveForm(scope, before[2], LATER, "following");
    googleRequest.mockClear();
    await saveForm(scope, before[3], { title: "Plans" }, "following");
    expect(writes()).toEqual([`POST ${HOST}`, `PATCH ${HOST}`]);
    expect(sent()[0].body.attendees).toHaveLength(2);
    expect(google[HOST]).toHaveLength(3);
  });

  it("a day still on screen from before the split is dragged and put back: to its time in the new series", async () => {
    meet({ ...timed(11), ...DAILY });
    const before = await shown();
    isSlow = true;
    const scope = app();
    await saveForm(scope, before[2], LATER, "following");
    const split = await timesIn(HOST);
    await drag(scope, before[3], 10);
    expect(await timesIn(HOST)).not.toEqual(split);
    await allSettled(undoClicked, { scope });
    expect(await timesIn(HOST)).toEqual(split);
  });

  it("a day still on screen from before the split is moved in the new series", async () => {
    meet({ ...timed(11), ...DAILY });
    const before = await shown();
    isSlow = true;
    const scope = app();
    await saveForm(scope, before[2], LATER, "following");
    googleRequest.mockClear();
    await drag(scope, before[3], 10);
    expect(writes()).toEqual([`PATCH ${HOST}`]);
    expect((await timesIn(HOST)).map(([start]) => new Date(start).getUTCDate())).toEqual(utcDays(11, 12, 13, 15, 24));
  });

  it("another rule alone goes to both", async () => {
    await series(0, { recurrence: ["RRULE:FREQ=DAILY;COUNT=3"] });
    expect(await shown()).toHaveLength(3);
    expect(await timesIn(HOST)).toEqual((await shown()).map(timeOf));
    expect(writes()).toEqual([`PATCH ${HOST}`]);
  });

  it("a mark on the days of a new series is not told to other copies: they are of the old one", async () => {
    meet({ ...timed(11), ...DAILY });
    const draft = fromEvent((await shown())[2], DAILY.recurrence);
    expect(await saveEditedEvent({ ...draft, title: "Plans" }, "following")).toEqual({ newSeries: true });
    const first = fromEvent((await shown())[0], google[GUEST][0].recurrence as string[]);
    expect(await saveEditedEvent({ ...first, title: "Talks" }, "following")).toBeUndefined();
  });

  it("the new series may have been made, and the next save is of that day alone: the organizer takes it back and tells the guests", async () => {
    isLost = (method) => method === "POST";
    const scope = await series(2, LATER);
    isLost = () => false;
    googleRequest.mockClear();
    await allSettled(draftChanged, { scope, params: { startTime: clock(10), endTime: clock(11), colorId: "5" } });
    await allSettled(saveClicked, { scope });
    await allSettled(scopeChosen, { scope, params: "this" });
    expect(sent().map(({ method, calendar, emails }) => [method, calendar, emails])).toEqual([["DELETE", HOST, "all"], ["PATCH", GUEST, undefined]]);
    expect(await timesIn(HOST)).toHaveLength(5);
  });

  it("the answers of a day an earlier save did not give back go to the organizer's copy", async () => {
    meet({ ...timed(11), ...DAILY });
    const draft = fromEvent((await shown())[0], DAILY.recurrence);
    const guest = (responseStatus: "accepted" | "declined") => [{ email: GUEST, responseStatus }];
    await saveEditedEvent({ ...draft, answersBack: [{ id: idOf(12), guests: guest("declined"), series: guest("accepted") }] });
    expect(sent().map(({ method, calendar, id, emails }) => [method, calendar, id, emails])).toEqual([["PATCH", HOST, idOf(12), "none"]]);
  });

  it("a color alone changes the series of the copy on screen", async () => {
    await series(0, { colorId: "5" });
    expect(writes()).toEqual([`PATCH ${GUEST}`]);
  });
});

describe("the organizer has the change, and the copy on screen fails", () => {
  const ALL: [string, Partial<RawEvent>, (scope: App, event: CalendarEvent) => Promise<unknown>][] = [
    ["a drag", {}, (scope, event) => drag(scope, event)],
    ["the form", {}, (scope, event) => saveForm(scope, event, { title: "Plans" })],
    ["\"This and following\" from the first day", DAILY, (scope, event) => saveForm(scope, event, { title: "Plans" }, "following")],
  ];
  const failing = async (raw: Partial<RawEvent>, change: (scope: App, event: CalendarEvent) => Promise<unknown>) => {
    meet({ ...timed(11), ...raw });
    isSlow = true;
    const [event] = await shown();
    refused = (method, calendar) => (method === "PATCH" && calendar === GUEST ? OFFLINE : undefined);
    const scope = app();
    const said = vi.fn();
    createWatch({ unit: moveFx.failData, fn: said, scope });
    createWatch({ unit: patchFx.failData, fn: said, scope });
    createWatch({ unit: saveFx.failData, fn: said, scope });
    await change(scope, event);
    expect(writes()).toEqual([`PATCH ${HOST}`, `PATCH ${GUEST}`]);
    return said;
  };

  it.each(ALL)("%s: no error, as the meeting is changed, and Google brings it", async (_, raw, change) => {
    expect(await failing(raw, change)).not.toHaveBeenCalled();
    passOn();
    expect((await shown()).map(timeOf)).toEqual(await timesIn(HOST));
    expect((await shown())[0].title).toBe(google[HOST][0].summary);
  });

  it.each([
    ["the form", {}, (scope: App, event: CalendarEvent) => saveForm(scope, event, { title: "Plans", colorId: "5" })],
    ["\"This and following\"", DAILY, (scope: App, event: CalendarEvent) => saveForm(scope, event, { title: "Plans", colorId: "5" }, "following")],
  ])("%s with a color, which Google does not bring: the error is shown", async (_, raw, change) => {
    expect(await failing(raw, change)).toHaveBeenCalledWith(expect.objectContaining(OFFLINE));
  });
});

describe("the organizer's calendar does not answer", () => {
  const failing = async (change: (scope: App, event: CalendarEvent) => Promise<unknown>) => {
    meet(timed(11));
    const [event] = await shown();
    refused = (_, calendar) => (calendar === HOST ? OFFLINE : undefined);
    const scope = app();
    await change(scope, event);
    expect(writes()).toEqual([]);
    expect((await shown()).map(timeOf)).toEqual([timeOf(event)]);
    return scope;
  };

  it("a drag changes nothing and says so", async () => {
    const said = vi.fn();
    await failing((scope, event) => {
      createWatch({ unit: moveFx.failData, fn: said, scope });
      return drag(scope, event);
    });
    expect(said).toHaveBeenCalledWith(expect.objectContaining(OFFLINE));
  });

  it("the form stays open with what was typed", async () => {
    const scope = await failing((s, event) => saveForm(s, event, { title: "Plans" }));
    expect(scope.getState($draft)?.title).toBe("Plans");
    expect(scope.getState($editorError)).toBe(OFFLINE.message);
  });

  it("nor when the change itself is refused", async () => {
    meet(timed(11));
    const [event] = await shown();
    refused = (method, calendar) => (method === "PATCH" && calendar === HOST ? OFFLINE : undefined);
    await drag(app(), event);
    expect(writes()).toEqual([`PATCH ${HOST}`]);
  });

  it("its account has not given its calendars since the start: it is still known to be the organizer", async () => {
    meet(timed(11));
    const [event] = await shown();
    await drag(app(), event);
    expect(writes()).toEqual([`PATCH ${HOST}`, `PATCH ${GUEST}`]);
  });
});

describe("a team calendar of the other account organizes the meeting", () => {
  beforeEach(() => void (organizer = TEAM));
  const dragged = async () => {
    meet(timed(11));
    await listAllCalendars([HOST, GUEST]);
    forgetCalendarsOfOthers([HOST, GUEST]);
    googleRequest.mockClear();
    const [event] = await shown();
    await drag(app(), event);
    return writes();
  };

  it("the change goes there, hidden in Google's list too", async () => {
    lists[HOST][1].hidden = true;
    expect(await dragged()).toEqual([`PATCH ${TEAM}`, `PATCH ${GUEST}`]);
  });

  it.each([["read only", { accessRole: "reader" }], ["a colleague's", { dataOwner: "boss@example.com" }]])("%s: the copy on screen alone", async (_, over) => {
    Object.assign(lists[HOST][1], over);
    expect(await dragged()).toEqual([`PATCH ${GUEST}`]);
  });

  it("its account signed out: nothing is known of it", async () => {
    await listAllCalendars([HOST, GUEST]);
    forgetCalendarsOfOthers([GUEST]);
    meet(timed(11));
    const [event] = await shown();
    await drag(app(), event);
    expect(writes()).toEqual([`PATCH ${GUEST}`]);
  });
});

describe("the copy on screen is changed alone", () => {
  const alone = async (event?: CalendarEvent) => {
    await drag(app(), event ?? (await shown())[0]);
    expect(writes()).toEqual([`PATCH ${GUEST}`]);
    expect(sent()[0].emails).toBeUndefined();
  };

  it("someone else organizes the meeting: their calendar is not asked for", async () => {
    organizer = "boss@example.com";
    meet(timed(11));
    await alone();
    expect(googleRequest.mock.calls.every(([account]) => account === GUEST)).toBe(true);
  });

  it("the organizer has the meeting no more", async () => {
    meet(timed(11));
    google[HOST] = [];
    await alone();
  });

  it.each([["organized by someone else since", { organizer: { email: "boss@example.com" } }], ["with no organizer", { organizer: undefined }]])("the event there is %s", async (_, over) => {
    meet(timed(11));
    Object.assign(google[HOST][0], over);
    await alone();
  });

  it("the organizer's meeting does not repeat any more: there is no day to look for", async () => {
    meet({ ...timed(11), ...DAILY });
    delete google[HOST][0].recurrence;
    await alone((await shown())[1]);
    expect(googleRequest.mock.calls.some(([, , path]) => path.endsWith("/instances"))).toBe(false);
  });

  it("the accounts are not known yet", async () => {
    setCurrent(null);
    meet(timed(11));
    await alone();
  });

  it("Google does not name the organizer", async () => {
    meet(timed(11));
    google[GUEST][0].organizer = {};
    await alone();
  });

  it("\"This and following\" from a day the organizer has cancelled", async () => {
    meet({ ...timed(11), ...DAILY });
    google[HOST].push({ ...google[HOST][0], recurrence: undefined, id: idOf(12), ...planned(timed(12)), status: "cancelled" });
    await saveForm(app(), (await shown())[1], { title: "Plans" }, "following");
    expect(writes()).toEqual([`POST ${GUEST}`, `PATCH ${GUEST}`]);
  });

  it("the organizer has cancelled that day", async () => {
    meet({ ...timed(11), ...DAILY });
    google[HOST].push({ ...google[HOST][0], recurrence: undefined, id: idOf(12), ...planned(timed(12)), status: "cancelled" });
    await alone((await shown())[1]);
  });

  it("the organizer's event in another calendar of the same account", async () => {
    meet(timed(11));
    google[GUEST][0].organizer = { email: GUEST };
    await alone();
    expect(googleRequest.mock.calls.filter(([, method]) => method === "GET")).toHaveLength(1);
  });
});

it("the copies have different ids: the organizer's is found by the one they share", async () => {
  meet(timed(11));
  google[GUEST][0].id = "g";
  isSlow = true;
  await drag(app(), (await shown())[0]);
  expect(sent().map(({ calendar, id }) => [calendar, id])).toEqual([[HOST, "m"], [GUEST, "g"]]);
});

it("a guest invited to one day of a series alone: that day moves in both", async () => {
  meet({ ...timed(11), ...DAILY });
  const day = { ...timed(12), id: idOf(12), iCalUID: "m@google.com", summary: "Planning" };
  google[HOST].push({ ...day, ...planned(timed(12)), ...seenBy(HOST) });
  google[GUEST] = [{ ...day, ...seenBy(GUEST) }];
  isSlow = true;
  const [event] = await shown();
  await drag(app(), event, 9);
  expect((await shown()).map(timeOf)).toEqual([timeOf({ ...event, start: addDays(event.start, 9), end: addDays(event.end, 9) })]);
  expect((await timesIn(HOST)).map(([start]) => new Date(start).getUTCDate())).toEqual(utcDays(11, 13, 14, 15, 21));
});

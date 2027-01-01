// Event card and form edge cases: real request handlers, drafts, validation and what follows each action
import { allSettled, createWatch, fork, scopeBind, type Scope as EffectorScope } from "effector";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type RawEvent, toCalendarEvent } from "@/shared/api/google-events";
import { memoryEvents } from "@/shared/api/memory";
import type { SeriesInfo } from "@/shared/api/series/read";
import { splitRef } from "@/shared/api/ref";
import type { AppError, Calendar, CalendarEvent, EventDraft, MeetingCopy } from "@/shared/api/types";
import { t } from "@/shared/i18n";
import { addDays, formatDayMonth, formatDayMonthYear, localTimeZone, toDateKey } from "@/shared/lib/date";
import { logError } from "@/shared/lib/log";
import { utcStamp } from "@/shared/lib/rrule";
import { $accounts, fetchStatusFx, sessionLost, signInFx } from "./auth";
import { calendarsRequested, fetchCalendarsFx } from "./calendars";
import {
  $askScope,
  $busy,
  $draft,
  $editorError,
  $mode,
  $onlyThisOccurrence,
  $opened,
  $recurrenceEdited,
  $series,
  $sharedOccurrence,
  createClicked,
  deleteClicked,
  deleteRequested,
  draftChanged,
  draftOpened,
  duplicateClicked,
  editCancelled,
  editClicked,
  editorClosed,
  eventOpened,
  loadSeriesFx,
  moveFx,
  patchFx,
  rsvpClicked,
  rsvpFx,
  saveClicked,
  saveFx,
  scopeChosen,
  slotClicked,
} from "./editor";
import { applyChange, duplicateDraft, fromEvent, validate } from "./event-draft";
import { $actionError, actionErrorClosed, actionFailed, fetchEventsFx, rereadRequested } from "./events";

const googleRequest = vi.hoisted(() => vi.fn());
vi.mock("@/shared/api/bridge", async (original) => ({ ...(await original<typeof import("@/shared/api/bridge")>()), googleRequest }));
vi.mock("@/shared/lib/log", async (original) => ({ ...(await original<typeof import("@/shared/lib/log")>()), logError: vi.fn() }));
afterEach(() => {
  vi.clearAllMocks();
  vi.useRealTimers();
});

type Json = Record<string, unknown>;
const EVENTS = /^\/calendar\/v3\/calendars\/([^/]+)\/events(?:\/([^/?]+))?(\/instances|\/move)?$/;
type Asked = [account: string, method: string, path: string, query?: Record<string, string>, body?: Json];
/** a thrown error is what the request gets instead of the answer, a promise holds it */
type Trouble = (account: string, method: string) => unknown;
/** what Google has: one account with one calendar */
let google: { primary: Json[] };
/** on the way to Google: it does not get the request */
let onTheWay: Trouble | undefined;
/** Google does what it is asked, its answer does not come back */
let isAnswerLost: boolean;
beforeEach(() => {
  google = { primary: [] };
  onTheWay = undefined;
  isAnswerLost = false;
  googleRequest.mockImplementation(async (...[account, method, path, query, body]: Asked) => {
    await onTheWay?.(account, method);
    const event = EVENTS.exec(path);
    // the list of calendars, read again after a change
    if (!event) return { items: [] };
    if (account !== "me@x" || event[1] !== "primary") throw { kind: "google", status: 404, message: "404: Not Found" };
    try {
      return JSON.parse(JSON.stringify(memoryEvents(google, "primary", event, () => "made", method, query ?? {}, body))) as unknown;
    } catch (e) {
      throw { ...(e as AppError), status: Number((e as AppError).message.slice(0, 3)) };
    } finally {
      if (isAnswerLost) throw OFFLINE;
    }
  });
});
const requests = () => googleRequest.mock.calls as Asked[];
const OFFLINE: AppError = { kind: "network", message: "offline" };

const CAL = "me@x\u0000primary";
const ev = (over: Partial<CalendarEvent> = {}): CalendarEvent => ({
  key: "k", id: "e1", calendarId: CAL, account: "me@x", title: "Dentist",
  start: new Date(2026, 10, 4, 9), end: new Date(2026, 10, 4, 10), allDay: false, recurring: false, timeZone: "Europe/Warsaw", ...over,
});
const occurrence = ev({ key: "o", id: "s_1", recurringEventId: "s", recurring: true });
const base: EventDraft = {
  calendarId: CAL, title: "x", allDay: false, startDate: "2026-11-04", startTime: "09:00", endDate: "2026-11-04", endTime: "10:00",
  location: "", description: "", recurrence: [],
};
const watch = (scope: EffectorScope, unit: Parameters<typeof createWatch>[0]["unit"]) => {
  const fn = vi.fn();
  createWatch({ unit, fn, scope });
  return fn;
};

describe("real request handlers", () => {
  it("save, answer and series loading go to the calendar API", async () => {
    const path = "/calendar/v3/calendars/primary/events";
    const at = (hour: number) => ({ dateTime: new Date(2026, 10, 4, hour).toISOString(), timeZone: localTimeZone() });
    const attendees = [{ email: "me@x", self: true }];
    google.primary = [{ id: "e1", start: at(9), end: at(10), attendees }, { id: "s", start: at(9), end: at(10), recurrence: ["RRULE:FREQ=DAILY"] }];
    const scope = fork();
    await allSettled(saveFx, { scope, params: { draft: base, scope: "this" } });
    await allSettled(rsvpFx, { scope, params: { event: ev({ attendees }), status: "accepted" } });
    await allSettled(loadSeriesFx, { scope, params: { calendarId: CAL, id: "s", day: occurrence } });
    expect(requests()).toEqual([
      ["me@x", "POST", path, undefined, expect.objectContaining({ summary: "x", start: { ...at(9), date: null }, end: { ...at(10), date: null } })],
      ["me@x", "PATCH", `${path}/e1`, { sendUpdates: "all" }, { attendeesOmitted: true, attendees: [{ email: "me@x", responseStatus: "accepted" }] }],
      ["me@x", "GET", `${path}/s`, undefined, undefined],
    ]);
    expect(scope.getState($series)).toMatchObject({ lines: ["RRULE:FREQ=DAILY"], start: at(9) });
  });

  let accountsNow: string[];
  const signedIn = async (email: string) => {
    accountsNow = [email, "third@x"];
    const scope = fork({ handlers: [[fetchStatusFx, async () => ({ clientSource: "file" as const, accounts: accountsNow.map((one) => ({ email: one, signedIn: true, features: [] })) })]] });
    await allSettled(fetchStatusFx, { scope });
    return scope;
  };
  const inWords = (day: Date) =>
    (day.getFullYear() === new Date().getFullYear() ? formatDayMonth(day) : formatDayMonthYear(day));
  const day = (n: number, hour = 0) => addDays(new Date(new Date().setHours(hour, 0, 0, 0)), n);

  let made = 0;
  /** A daily yoga from ten days ago, all day or twice on the days deleted from it, and the form of its first day. Google
   *  makes the days of a series moved to another day anew, the deleted ones too */
  const openYoga = async (scope: EffectorScope, deleted: number[], { allDay = false, ...over }: Partial<EventDraft> = {}) => {
    const id = `yoga${++made}`;
    const at = (n: number, hour: number) => (allDay ? { date: toDateKey(day(n)) } : { dateTime: day(n, hour).toISOString(), timeZone: localTimeZone() });
    // Google names a day of a series by its time
    const idOf = (time: { date?: string; dateTime?: string }) => `${id}_${time.date?.replaceAll("-", "") ?? utcStamp(new Date(String(time.dateTime)))}`;
    const planned = deleted.flatMap((n) => (allDay ? [at(n, 0)] : [at(n, 9), at(n, 18)]));
    const yoga = { id, iCalUID: id, summary: "Yoga", start: at(-10, 9), end: allDay ? at(-9, 0) : at(-10, 10) };
    google.primary = [
      { ...yoga, recurrence: ["RRULE:FREQ=DAILY", ...(allDay ? [] : deleted.map((n) => `RDATE:${utcStamp(day(n, 18))}`))] },
      ...planned.map((originalStartTime) => ({ id: idOf(originalStartTime), iCalUID: id, recurringEventId: id, status: "cancelled", originalStartTime })),
    ];
    const first = { ...yoga, id: idOf(yoga.start), recurringEventId: id, originalStartTime: yoga.start } as RawEvent;
    await allSettled(eventOpened, { scope, params: toCalendarEvent(CAL, first) as CalendarEvent });
    await allSettled(draftChanged, { scope, params: { startDate: toDateKey(day(-11)), ...over } });
  };
  const saveSeries = async (scope: EffectorScope) => {
    await allSettled(saveClicked, { scope });
    await allSettled(scopeChosen, { scope, params: "following" });
  };
  const offline: Trouble = (_, method) => {
    if (method === "PATCH") throw OFFLINE;
  };
  /** the change waits on its way to Google until it fails; @returns fails it */
  const held = () => {
    let fail = () => {};
    onTheWay = (_, method) => (method === "PATCH" ? new Promise((_done, reject) => (fail = () => reject(OFFLINE))) : undefined);
    return () => fail();
  };

  it.each([
    ["past ones are not named", [-9, -1], undefined, false],
    ["the nearest ahead first, up to three", [-1, 8, 3, 5], [3, 5, 8], false],
    ["today counts, of many the first three are named, and how many more there are", [0, 4, 1, 3, 2], [0, 1, 2], true],
  ])("days deleted from a series that a save may have brought back are named in the bar: %s", async (_, days, named, allDay) => {
    const scope = await signedIn(splitRef(base.calendarId).account);
    await openYoga(scope, days, { allDay });
    await saveSeries(scope);
    const dates = named?.map((n) => (inWords(day(n)))).join(", ");
    const more = new Set(days.filter((n) => n >= 0)).size - 3;
    expect(scope.getState($draft)).toBeNull();
    expect(scope.getState($actionError)).toBe(dates ? t.errors.deletedMayBeBack("Yoga", dates + (more > 0 ? ` +${more}` : "")) : null);
  });

  it("signed out while the save was on its way: its days are named no longer than the list of accounts has that one", async () => {
    const account = splitRef(base.calendarId).account;
    const scope = await signedIn(account);
    await openYoga(scope, [3]);
    await saveSeries(scope);
    expect(scope.getState($actionError)).toContain("Yoga");
    accountsNow = [account, "fourth@x"];
    await allSettled(fetchStatusFx, { scope });
    expect(scope.getState($actionError)).toContain("Yoga");
    accountsNow = ["fourth@x"];
    await allSettled(fetchStatusFx, { scope });
    expect(scope.getState($actionError)).toBeNull();
  });

  it.each([
    ["closed while the save was on its way", true],
    ["closed after the save failed", false],
  ])("the days a failed save may have brought back are named once its form is gone: %s", async (_, isClosedBefore) => {
    const fail = held();
    const scope = await signedIn(splitRef(base.calendarId).account);
    await openYoga(scope, [3]);
    const saving = saveSeries(scope);
    await vi.waitFor(() => expect(requests().at(-1)?.[1]).toBe("PATCH"));
    if (isClosedBefore) void allSettled(editorClosed, { scope });
    fail();
    await saving;
    const expected = t.errors.deletedMayBeBack("Yoga", inWords(day(3)));
    if (!isClosedBefore) {
      expect(scope.getState($actionError)).toBeNull();
      await allSettled(editorClosed, { scope });
    }
    expect(scope.getState($actionError)).toContain(expected);
    // said once: not again with every form closed later
    await allSettled(actionErrorClosed, { scope });
    await allSettled(draftOpened, { scope, params: base });
    await allSettled(editorClosed, { scope });
    expect(scope.getState($actionError)).toBeNull();
  });

  it.each([
    ["are forgotten with its account, and not told when it is signed in again", "third@x", false],
    ["stay when another account signs out", splitRef(base.calendarId).account, true],
  ])("the days of a failed save %s", async (_, left, isTold) => {
    const account = splitRef(base.calendarId).account;
    onTheWay = offline;
    const scope = await signedIn(account);
    await openYoga(scope, [3]);
    await saveSeries(scope);
    for (const now of [[left, "fourth@x"], [account, "third@x"]]) {
      accountsNow = now;
      await allSettled(fetchStatusFx, { scope });
    }
    await allSettled(editorClosed, { scope });
    expect(scope.getState($actionError) !== null).toBe(isTold);
  });

  it("a save that fails after its account has signed out tells no days, then or later", async () => {
    const account = splitRef(base.calendarId).account;
    const fail = held();
    const scope = await signedIn(account);
    await openYoga(scope, [3]);
    const saving = saveSeries(scope);
    await vi.waitFor(() => expect(requests().at(-1)?.[1]).toBe("PATCH"));
    void allSettled(editorClosed, { scope });
    accountsNow = ["third@x"];
    void allSettled(fetchStatusFx, { scope });
    await vi.waitFor(() => expect(scope.getState($accounts)).toHaveLength(1));
    fail();
    await saving;
    accountsNow = [account];
    await allSettled(fetchStatusFx, { scope });
    await allSettled(actionErrorClosed, { scope });
    await allSettled(draftOpened, { scope, params: base });
    expect(scope.getState($actionError)).toBeNull();
  });

  it("sent again and refused, the save still tells the days of the first try once its form is gone", async () => {
    onTheWay = offline;
    const scope = await signedIn(splitRef(base.calendarId).account);
    await openYoga(scope, [3], { recurrence: ["RRULE:FREQ=DAILY;COUNT=100"] });
    await saveSeries(scope);
    onTheWay = undefined;
    // another device gave the series another repeat meanwhile
    google.primary[0].recurrence = ["RRULE:FREQ=WEEKLY"];
    await saveSeries(scope);
    expect(scope.getState($editorError)).toBe(t.errors.seriesChanged);
    await allSettled(editorClosed, { scope });
    expect(scope.getState($actionError)).toBe(t.errors.deletedMayBeBack("Yoga", inWords(day(3))));
  });

  it("such days of another year are named with it, and none once the account has signed out", async () => {
    for (const email of [splitRef(base.calendarId).account, "other@x"]) {
      const scope = await signedIn(email);
      await openYoga(scope, [400]);
      await saveSeries(scope);
      const expected = t.errors.deletedMayBeBack("Yoga", formatDayMonthYear(day(400)));
      expect(scope.getState($draft)).toBeNull();
      expect(scope.getState($actionError)).toBe(email === "other@x" ? null : expected);
    }
  });

  /** marks a meeting that is also in other accounts to remind in quiet, where these accounts fail */
  const markMeeting = async (scope: EffectorScope, alsoIn: MeetingCopy[], errors: Record<string, AppError>) => {
    google.primary = [{ id: "e1", start: { dateTime: ev().start.toISOString() }, end: { dateTime: ev().end.toISOString() } }];
    onTheWay = (account) => {
      if (errors[account]) throw errors[account];
    };
    await allSettled(eventOpened, { scope, params: ev({ alsoIn }) });
    await allSettled(draftChanged, { scope, params: { remindInQuiet: true } });
    await allSettled(saveClicked, { scope });
    expect(google.primary[0].extendedProperties).toEqual({ private: { calmRemindInQuiet: "1" } });
  };
  const copyIn = (account: string, calendar = "primary"): MeetingCopy => ({ calendarId: `${account}\u0000${calendar}`, id: "e1" });
  const unreachable: AppError = { kind: "network", message: "Can't reach Google" };

  it("a copy of the meeting the save could not mark comes from the calendar API to the bar and, when unexpected, to the log", async () => {
    const scope = fork();
    const session = watch(scope, sessionLost);
    await markMeeting(scope, [copyIn("work@x")], { "work@x": unreachable });
    expect(scope.getState($actionError)).toBe(t.errors.markNotCopied(["work@x"], "Can't reach Google", 1));
    expect(vi.mocked(logError)).not.toHaveBeenCalled();

    const odd: AppError = { kind: "other", message: "Bad body" };
    const expired: AppError = { kind: "not_signed_in", message: "expired" };
    const both = [copyIn("work@x"), copyIn("team@x")];
    await markMeeting(scope, both, { "work@x": unreachable, "team@x": odd });
    expect(scope.getState($actionError)?.split(" · ")).toEqual([
      t.errors.markNotCopied(["work@x"], "Can't reach Google", 1),
      t.errors.markNotCopied(["team@x"], "Bad body", 1),
    ]);
    expect(vi.mocked(logError).mock.calls).toEqual([["mark of a meeting copy failed", odd]]);
    expect(session).not.toHaveBeenCalled();

    // an expired sign-in behind another error still asks to sign in again
    const bar = watch(scope, actionFailed);
    await markMeeting(scope, both, { "work@x": unreachable, "team@x": expired });
    expect(session).toHaveBeenCalledTimes(1);
    expect(bar).toHaveBeenCalledWith(
      `${t.errors.markNotCopied(["team@x"], "expired", 1)} · ${t.errors.markNotCopied(["work@x"], "Can't reach Google", 1)}`,
    );
  });

  it("two copies in one account that kept the old mark are named as copies, the account once", async () => {
    const scope = fork();
    await markMeeting(scope, [copyIn("work@x"), copyIn("work@x", "team")], { "work@x": unreachable });
    expect(scope.getState($actionError)).toBe(t.errors.markNotCopied(["work@x"], "Can't reach Google", 2));
  });
});

describe("series rule of the open occurrence", () => {
  it("is empty while loading, filled or failed only for its own series", async () => {
    let answer!: (series: SeriesInfo) => void;
    let fail!: () => void;
    const scope = fork({ handlers: [[loadSeriesFx, ({ id }: { id: string }) =>
      new Promise<SeriesInfo>((ok, no) => (id === "s" ? (answer = ok) : (fail = () => no({ kind: "network", message: "x" }))))]] });
    const own = allSettled(loadSeriesFx, { scope, params: { calendarId: CAL, id: "s", day: occurrence } });
    expect(scope.getState($series)).toEqual({ calendarId: CAL, id: "s", lines: null, start: null, failed: false });
    answer({ recurrence: ["RRULE:FREQ=WEEKLY"], start: { dateTime: "2026-11-04T09:00:00+01:00" } });
    await own;
    expect(scope.getState($series)).toMatchObject({ lines: ["RRULE:FREQ=WEEKLY"], start: { dateTime: "2026-11-04T09:00:00+01:00" } });
    const other = allSettled(loadSeriesFx, { scope, params: { calendarId: CAL, id: "other", day: occurrence } });
    fail();
    await other;
    expect(scope.getState($series)).toEqual({ calendarId: CAL, id: "other", lines: null, start: null, failed: true });
  });

  it("a late answer for another series or another calendar's copy changes nothing", async () => {
    const waiting = new Map<string, { ok: (l: SeriesInfo) => void; no: (e: unknown) => void }>();
    const scope = fork({ handlers: [[loadSeriesFx, ({ calendarId, id }: { calendarId: string; id: string }) =>
      new Promise<SeriesInfo>((ok, no) => waiting.set(`${calendarId}|${id}`, { ok, no }))]] });
    const load = (calendarId: string, id: string) => allSettled(loadSeriesFx, { scope, params: { calendarId, id, day: occurrence } });
    const first = load(CAL, "s");
    const failing = load(CAL, "u");
    const current = load("other", "s");
    waiting.get(`${CAL}|s`)?.ok({ recurrence: ["x"], start: null });
    waiting.get(`${CAL}|u`)?.no({ kind: "network", message: "x" });
    waiting.get("other|s")?.ok({ recurrence: ["RRULE:FREQ=DAILY"], start: null });
    await Promise.all([first, failing, current]);
    expect(scope.getState($series)).toEqual({ calendarId: "other", id: "s", lines: ["RRULE:FREQ=DAILY"], start: null, failed: false });
  });

  it("a late failure for another day of the same series does not mark the open one", async () => {
    const waiting: { ok: (l: SeriesInfo) => void; no: (e: unknown) => void }[] = [];
    const scope = fork({ handlers: [[loadSeriesFx, () => new Promise<SeriesInfo>((ok, no) => waiting.push({ ok, no }))]] });
    const opened = [occurrence, { ...occurrence, key: "later", id: "s_later" }].map((day) => allSettled(eventOpened, { scope, params: day }));
    waiting[0].no({ kind: "network", message: "x" });
    waiting[1].ok({ recurrence: ["RRULE:FREQ=WEEKLY"], start: null });
    await Promise.all(opened);
    expect(scope.getState($series)).toMatchObject({ lines: ["RRULE:FREQ=WEEKLY"], failed: false });
  });
});

describe("draft from an event", () => {
  it("an untitled event has an empty title, missing text fields are empty; a title written as the placeholder is kept", () => {
    expect(fromEvent(ev({ title: "" }))).toMatchObject({ title: "", location: "", description: "" });
    expect(fromEvent(ev({ title: t.common.untitled })).title).toBe(t.common.untitled);
  });

  it("an event that says nothing of its reminders has the calendar's", () => {
    expect(fromEvent(ev()).reminders).toBe("default");
  });

  it("an all-day event ends on its last day in the form", () => {
    expect(fromEvent(ev({ allDay: true, start: new Date(2026, 10, 4), end: new Date(2026, 10, 7) }))).toMatchObject({ startDate: "2026-11-04", endDate: "2026-11-06" });
  });

  it("an occurrence's rule is unknown until loaded, a single event's rule is known to be empty", () => {
    expect(fromEvent(occurrence)).toMatchObject({ recurrence: [] });
    expect(fromEvent(occurrence).originalRecurrence).toBeUndefined();
    expect(fromEvent(occurrence, ["RRULE:FREQ=DAILY"])).toMatchObject({ recurrence: ["RRULE:FREQ=DAILY"], originalRecurrence: ["RRULE:FREQ=DAILY"] });
    expect(fromEvent(ev())).toMatchObject({ recurrence: [], originalRecurrence: [] });
  });

  it("guests and attachments only for one's own meeting", () => {
    expect(fromEvent(ev())).toMatchObject({ guests: [], attachments: [] });
    const theirs = fromEvent(ev({ organizerSelf: false }));
    expect(theirs).not.toHaveProperty("guests");
    expect(theirs).not.toHaveProperty("attachments");
  });

  it("a copy without guests or attachments has empty lists and nothing to upload", () => {
    expect(duplicateDraft(ev(), [CAL])).toMatchObject({ guests: [], attachments: [], attachmentsChanged: false });
  });
});

describe("new event drafts", () => {
  it("a clicked slot gives an hour in the first writable calendar, all-day ends the same day", async () => {
    const scope = fork({ handlers: [[fetchCalendarsFx, async () => ({ calendars: [{ id: CAL, accessRole: "owner", selected: true } as never], failed: [], lost: [] })]] });
    await allSettled(fetchCalendarsFx, { scope, params: { accounts: ["me@x"], id: 0 } });
    await allSettled(slotClicked, { scope, params: { start: new Date(2026, 10, 4, 14) } });
    expect(scope.getState($draft)).toEqual({
      calendarId: CAL, title: "", allDay: false, startDate: "2026-11-04", startTime: "14:00", endDate: "2026-11-04", endTime: "15:00",
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, location: "", description: "", recurrence: [], guests: [], addMeet: false, attachments: [], reminders: "default",
    });
    await allSettled(slotClicked, { scope, params: { start: new Date(2026, 10, 4), allDay: true } });
    expect(scope.getState($draft)).toMatchObject({ allDay: true, startDate: "2026-11-04", endDate: "2026-11-04" });
  });

  it("without a writable calendar the draft has no calendar", async () => {
    const scope = fork();
    await allSettled(slotClicked, { scope, params: { start: new Date(2026, 10, 4, 14) } });
    expect(scope.getState($draft)?.calendarId).toBe("");
  });

  it("'New event' starts at the next half hour", async () => {
    vi.useFakeTimers();
    const scope = fork();
    for (const [now, start, end] of [[[10, 10, 15], "10:30", "11:30"], [[10, 30, 0], "11:00", "12:00"], [[10, 45, 30], "11:00", "12:00"]] as const) {
      vi.setSystemTime(new Date(2026, 10, 4, now[0], now[1], now[2], 500));
      await allSettled(createClicked, { scope });
      expect(scope.getState($draft)).toMatchObject({ allDay: false, startTime: start, endTime: end });
    }
  });
});

describe("changes in the form", () => {
  const weekly = { ...base, recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE"] };

  it("a single event's rule follows a new start day, an occurrence's or an unreadable rule stays", () => {
    expect(applyChange(weekly, { startDate: "2026-11-05" }).recurrence).toEqual(["RRULE:FREQ=WEEKLY;BYDAY=TH"]);
    expect(applyChange({ ...weekly, recurringEventId: "s" }, { startDate: "2026-11-05" }).recurrence).toEqual(weekly.recurrence);
    const odd = { ...base, recurrence: ["RRULE:FREQ=MONTHLY;BYSETPOS=-1;BYDAY=MO,TU"] };
    expect(applyChange(odd, { startDate: "2026-11-05" }).recurrence).toEqual(odd.recurrence);
  });

  it("the same time zone again keeps the end's own time zone", () => {
    expect(applyChange({ ...base, timeZone: "Europe/Warsaw", endTimeZone: "Asia/Tokyo" }, { timeZone: "Europe/Warsaw" }).endTimeZone).toBe("Asia/Tokyo");
  });

  it("switching to all-day rewrites the rule's end as a date", () => {
    const until = { ...base, timeZone: "Europe/Warsaw", recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE;UNTIL=20261231T225959Z"] };
    expect(applyChange(until, { allDay: true }).recurrence).toEqual(["RRULE:FREQ=WEEKLY;BYDAY=WE;UNTIL=20261231"]);
  });

  it("an all-day event keeps its length when moved, an invalid start leaves the end alone", () => {
    const trip = { ...base, allDay: true, startDate: "2026-11-04", endDate: "2026-11-06" };
    expect(applyChange(trip, { startDate: "2026-11-10" })).toMatchObject({ endDate: "2026-11-12" });
    expect(applyChange(trip, { startDate: "2026-02-30" })).toMatchObject({ startDate: "2026-02-30", endDate: "2026-11-06" });
  });

  it("a short late event made all-day stays one day when moved", () => {
    const late = applyChange({ ...base, startTime: "23:50", endTime: "23:55" }, { allDay: true });
    expect(applyChange(late, { startDate: "2026-11-10" })).toMatchObject({ startDate: "2026-11-10", endDate: "2026-11-10" });
  });

  it.each(["24:00", "10:60", "110:00", "10:000"])("a start that is no time yet, %s, leaves the end alone", (startTime) => {
    expect(applyChange(base, { startTime })).toMatchObject({ startTime, endDate: "2026-11-04", endTime: "10:00" });
  });
});

describe("form validation", () => {
  const check = (patch: Partial<EventDraft>) => validate({ ...base, timeZone: "Europe/Warsaw", ...patch });

  it.each([
    { startDate: "x2026-11-04" }, { endDate: "2026-11-04x" }, { startDate: "2026-02-30" }, { startDate: "2026-13-01" },
    { startDate: "2025-02-29" }, { startTime: "24:00" }, { endTime: "10:60" }, { startTime: "x09:00" }, { endTime: "10:00x" },
  ])("rejects %o", (patch) => expect(check(patch)).toBe(t.errors.checkDateTime));

  it("a year still being typed is no date, for an all-day event too", () => {
    expect(check({ allDay: true, startDate: "0050-01-01" })).toBe(t.errors.checkDateTime);
  });

  it.each(["startTime", "endTime"])("a %s with an endless number of hours is refused, not a crash", (field) => {
    expect(check({ [field]: "99999999999:00" })).toBe(t.errors.checkDateTime);
  });

  it("a day the time zone skipped whole is rejected", () => {
    const skipped = { timeZone: "Pacific/Apia", startDate: "2011-12-30", endDate: "2011-12-31" };
    expect(check(skipped)).toBe(t.errors.checkDateTime);
    expect(check({ ...skipped, startDate: "2011-12-29" })).toBeNull();
  });

  it("the last minute of the day is a valid time, times don't matter for all-day events", () => {
    expect(check({ endTime: "23:59" })).toBeNull();
    expect(check({ allDay: true, startTime: "", endTime: "" })).toBeNull();
  });

  it("a timed event must end after it starts, an all-day one may end the same day", () => {
    expect(check({ endTime: "09:00" })).toBe(t.errors.endBeforeStart);
    expect(check({ allDay: true, endDate: "2026-11-04" })).toBeNull();
    expect(check({ allDay: true, endDate: "2026-11-03" })).toBe(t.errors.endBeforeStart);
  });

  it("a series may end on the day it starts, not before it", () => {
    const until = (day: string) => [`RRULE:FREQ=WEEKLY;UNTIL=${day}`];
    expect(check({ recurrence: until("20261104T225959Z") })).toBeNull();
    expect(check({ recurrence: until("20261103T225959Z") })).toBe(t.errors.repeatEndsBeforeStart);
    expect(check({ allDay: true, recurrence: until("20261103") })).toBe(t.errors.repeatEndsBeforeStart);
    expect(check({ recurrence: ["RRULE:FREQ=WEEKLY;COUNT=1"] })).toBeNull();
    expect(check({ recurrence: ["RRULE:FREQ=HOURLY;UNTIL=20261103"] })).toBeNull();
  });

  it("one occurrence may be moved past the end of its series while its rule is not changed", () => {
    const old = ["RRULE:FREQ=WEEKLY;UNTIL=20261103T225959Z"];
    expect(check({ recurringEventId: "s", recurrence: old, originalRecurrence: old })).toBeNull();
    expect(check({ recurringEventId: "s", recurrence: old, originalRecurrence: ["RRULE:FREQ=WEEKLY"] })).toBe(t.errors.repeatEndsBeforeStart);
  });
});

describe("the card and the form", () => {
  const handlers = (over: unknown[][] = []) => [
    [saveFx, async () => undefined], [rsvpFx, async () => undefined],
    [loadSeriesFx, async () => ({ recurrence: ["RRULE:FREQ=DAILY"], start: null })], [moveFx, async () => undefined], [patchFx, async () => undefined], ...over,
  ] as never;

  it("a save failure in the open form shows in the form", async () => {
    const scope = fork({ handlers: handlers([[saveFx, () => Promise.reject({ kind: "google", message: "Nope" })]]) });
    await allSettled(eventOpened, { scope, params: ev() });
    await allSettled(saveClicked, { scope });
    expect(scope.getState($editorError)).toBe("Nope");
  });

  it("a save whose mark did not reach another copy of the meeting closes the form, says why in the bar and reads the calendar again", async () => {
    const copyFailed = [{ account: "work@x", error: { kind: "network", message: "Can't reach Google" } }];
    const scope = fork({ handlers: handlers([[saveFx, async () => ({ notMarked: copyFailed })]]) });
    const reloads = watch(scope, rereadRequested);
    await allSettled(eventOpened, { scope, params: ev() });
    await allSettled(editClicked, { scope });
    await allSettled(saveClicked, { scope });
    expect(scope.getState($editorError)).toBeNull();
    expect(scope.getState($opened)).toBeNull();
    expect(scope.getState($actionError)).toBe(t.errors.markNotCopied(["work@x"], "Can't reach Google", 1));
    expect(reloads).toHaveBeenCalledTimes(1);

    const lost = fork({ handlers: handlers([[saveFx, async () => ({ notMarked: [{ account: "work@x", error: { kind: "not_signed_in", message: "expired" } }] })]]) });
    const session = watch(lost, sessionLost);
    await allSettled(saveFx, { scope: lost, params: { draft: base, scope: "this" } });
    expect(session).toHaveBeenCalledTimes(1);
  });

  it("opening an event switches to viewing, a new slot or draft forgets the opened event", async () => {
    const scope = fork({ handlers: handlers() });
    await allSettled(createClicked, { scope });
    await allSettled(eventOpened, { scope, params: ev() });
    expect(scope.getState($mode)).toBe("view");
    await allSettled(slotClicked, { scope, params: { start: new Date(2026, 10, 4, 14) } });
    expect(scope.getState($opened)).toBeNull();
  });

  it("the series rule fills an opened occurrence's form once, only for its own series", async () => {
    let rule = ["RRULE:FREQ=DAILY"];
    const scope = fork({ handlers: handlers([[loadSeriesFx, async () => ({ recurrence: rule, start: null })]]) });
    await allSettled(eventOpened, { scope, params: occurrence });
    expect(scope.getState($draft)?.recurrence).toEqual(["RRULE:FREQ=DAILY"]);
    rule = ["RRULE:FREQ=WEEKLY"];
    await allSettled(loadSeriesFx, { scope, params: { calendarId: CAL, id: "s", day: occurrence } });
    expect(scope.getState($draft)?.recurrence).toEqual(["RRULE:FREQ=DAILY"]);
    const fresh = fork({ handlers: handlers([[loadSeriesFx, ({ calendarId }: { calendarId: string }) =>
      calendarId === CAL ? new Promise(() => {}) : Promise.resolve({ recurrence: ["RRULE:FREQ=WEEKLY"], start: null })]]) });
    scopeBind(eventOpened, { scope: fresh })(occurrence);
    await scopeBind(loadSeriesFx, { scope: fresh })({ calendarId: "other", id: "s", day: occurrence });
    expect(fresh.getState($draft)?.originalRecurrence).toBeUndefined();
  });

  it("the series rule fills the form also when another calendar was chosen while it loaded", async () => {
    let answer!: (series: SeriesInfo) => void;
    const scope = fork({ handlers: handlers([[loadSeriesFx, () => new Promise<SeriesInfo>((ok) => (answer = ok))]]) });
    const opening = allSettled(eventOpened, { scope, params: occurrence });
    scopeBind(draftChanged, { scope })({ calendarId: "me@x\u0000home" });
    answer({ recurrence: ["RRULE:FREQ=DAILY"], start: null });
    await opening;
    expect(scope.getState($draft)).toMatchObject({ calendarId: "me@x\u0000home", recurrence: ["RRULE:FREQ=DAILY"] });
  });

  it("'Cancel' does not bring back the rule of the series opened before, which came while this one still loads", async () => {
    const answers: ((series: SeriesInfo) => void)[] = [];
    const scope = fork({ handlers: handlers([[loadSeriesFx, () => new Promise<SeriesInfo>((ok) => answers.push(ok))]]) });
    const all = [occurrence, ev({ key: "t", id: "t_1", recurringEventId: "t", recurring: true })].map((e) => allSettled(eventOpened, { scope, params: e }));
    answers[0]({ recurrence: ["RRULE:FREQ=DAILY"], start: null });
    await new Promise((done) => setTimeout(done, 0));
    scopeBind(editCancelled, { scope })();
    expect(scope.getState($draft)).toMatchObject({ id: "t_1", recurrence: [] });
    answers[1]({ recurrence: ["RRULE:FREQ=WEEKLY"], start: null });
    await Promise.all(all);
  });

  it("the series rule that comes after the card closed opens nothing and breaks nothing", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    let answer!: (series: SeriesInfo) => void;
    const scope = fork({ handlers: handlers([[loadSeriesFx, () => new Promise<SeriesInfo>((ok) => (answer = ok))]]) });
    const opening = allSettled(eventOpened, { scope, params: occurrence });
    scopeBind(editorClosed, { scope })();
    answer({ recurrence: ["RRULE:FREQ=DAILY"], start: null });
    await opening;
    expect(scope.getState($draft)).toBeNull();
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });

  it("the end of a save leaves open the copy made while it was on its way, of the same event or of the next one", async () => {
    const calendars = [[fetchCalendarsFx, async () => ({ calendars: [{ id: CAL, accessRole: "owner", selected: true }] as never, failed: [], lost: [] })]];
    for (const next of [[], [ev({ key: "k2", id: "e2", title: "Dentist" })]]) {
      let finish!: () => void;
      const scope = fork({ handlers: handlers([...calendars, [saveFx, () => new Promise<void>((ok) => (finish = ok))]]) });
      await allSettled(fetchCalendarsFx, { scope, params: { accounts: ["me@x"], id: 0 } });
      await allSettled(eventOpened, { scope, params: ev() });
      const saving = allSettled(saveClicked, { scope });
      next.forEach((e) => scopeBind(eventOpened, { scope })(e));
      scopeBind(duplicateClicked, { scope })();
      finish();
      await saving;
      expect(scope.getState($draft)).toMatchObject({ title: "Dentist" });
      expect(scope.getState($draft)).not.toHaveProperty("id");
    }
  });

  it("'Cancel' brings back the occurrence with its series rule", async () => {
    const scope = fork({ handlers: handlers() });
    await allSettled(eventOpened, { scope, params: occurrence });
    await allSettled(editClicked, { scope });
    await allSettled(draftChanged, { scope, params: { title: "Changed", recurrence: [] } });
    await allSettled(editCancelled, { scope });
    expect(scope.getState($draft)).toMatchObject({ title: "Dentist", recurrence: ["RRULE:FREQ=DAILY"] });
  });

  it("a copy of an event from a read-only calendar goes to the first writable one", async () => {
    const scope = fork({ handlers: handlers([[fetchCalendarsFx, async () => ({ calendars: [{ id: "mine", accessRole: "owner", selected: true }, { id: CAL, accessRole: "reader", selected: true }] as never, failed: [], lost: [] })]]) });
    await allSettled(fetchCalendarsFx, { scope, params: { accounts: ["me@x"], id: 0 } });
    await allSettled(eventOpened, { scope, params: ev() });
    await allSettled(duplicateClicked, { scope });
    expect(scope.getState($draft)).toMatchObject({ calendarId: "mine" });
    expect(scope.getState($mode)).toBe("edit");
  });

  it("an answer to an invitation marks only the card it was given in", async () => {
    const scope = fork({ handlers: handlers() });
    const card = ev({ attendees: [{ email: "me@x", self: true, responseStatus: "needsAction" }] });
    await allSettled(eventOpened, { scope, params: card });
    await allSettled(rsvpFx, { scope, params: { event: ev({ key: "other" }), status: "accepted" } });
    expect(scope.getState($opened)).toBe(card);
  });

  it("an answer that failed shows in the card; the card is busy while answering", async () => {
    let finish!: () => void;
    const scope = fork({ handlers: handlers([[rsvpFx, () => new Promise<void>((_, no) => (finish = () => no({ kind: "google", message: "No answer" })))]]) });
    await allSettled(eventOpened, { scope, params: ev() });
    const answering = allSettled(rsvpClicked, { scope, params: "accepted" });
    await Promise.resolve();
    expect(scope.getState($busy)).toBe(true);
    finish();
    await answering;
    expect(scope.getState($editorError)).toBe("No answer");
  });

  describe("an occurrence of a meeting that is also in another account", () => {
    const shared = (day: string) => ({
      ...occurrence,
      originalStart: { dateTime: `2026-11-${day}T09:00:00+01:00` },
      alsoIn: [{ calendarId: "work@x\u0000primary", id: `w_${day}`, recurringEventId: "w" }],
    });
    const series = async () => ({ recurrence: ["RRULE:FREQ=WEEKLY"], start: { dateTime: "2026-11-04T09:00:00+01:00" } });
    const saveAs = async (scope: EffectorScope, choice: "this" | "following") => {
      await allSettled(editClicked, { scope });
      await allSettled(saveClicked, { scope });
      await allSettled(scopeChosen, { scope, params: choice });
    };

    it("from a later occurrence saves only this event: the other account would keep the old series", async () => {
      const saves = vi.fn(async () => undefined);
      const scope = fork({ handlers: handlers([[saveFx, saves], [loadSeriesFx, series]]) });
      await allSettled(eventOpened, { scope, params: shared("11") });
      expect(scope.getState($sharedOccurrence)).toBe("later");
      expect(scope.getState($onlyThisOccurrence)).toBe(true);
      await saveAs(scope, "following");
      expect(saves).not.toHaveBeenCalled();
      await allSettled(scopeChosen, { scope, params: "this" });
      expect(saves).toHaveBeenCalledWith(expect.objectContaining({ scope: "this" }));
    });

    it("from the first occurrence still changes the whole series", async () => {
      const saves = vi.fn(async () => undefined);
      const scope = fork({ handlers: handlers([[saveFx, saves], [loadSeriesFx, series]]) });
      await allSettled(eventOpened, { scope, params: shared("04") });
      expect(scope.getState($sharedOccurrence)).toBe("first");
      expect(scope.getState($onlyThisOccurrence)).toBe(false);
      await saveAs(scope, "following");
      expect(saves).toHaveBeenCalledWith(expect.objectContaining({ scope: "following" }));
    });

    it("keeps its place in the series when another calendar is chosen in the form", async () => {
      const scope = fork({ handlers: handlers([[loadSeriesFx, series]]) });
      await allSettled(eventOpened, { scope, params: shared("04") });
      await allSettled(draftChanged, { scope, params: { calendarId: "me@x\u0000home" } });
      expect(scope.getState($sharedOccurrence)).toBe("first");
    });

    it("saves only this event while its series start is unknown: loading, failed, another series", async () => {
      const loading = fork({ handlers: handlers([[loadSeriesFx, () => new Promise(() => {})]]) });
      scopeBind(eventOpened, { scope: loading })(shared("04"));
      const failed = fork({ handlers: handlers([[loadSeriesFx, () => Promise.reject({ kind: "network", message: "x" })]]) });
      await allSettled(eventOpened, { scope: failed, params: shared("04") });
      const other = fork({ handlers: handlers([[loadSeriesFx, series]]) });
      await allSettled(eventOpened, { scope: other, params: shared("04") });
      await allSettled(loadSeriesFx, { scope: other, params: { calendarId: CAL, id: "another", day: occurrence } });
      for (const scope of [loading, failed, other]) {
        expect(scope.getState($sharedOccurrence)).toBe("unknown");
        expect(scope.getState($onlyThisOccurrence)).toBe(true);
      }
    });

    it("a meeting in one account only or a single event is not limited", async () => {
      const scope = fork({ handlers: handlers([[loadSeriesFx, series]]) });
      await allSettled(eventOpened, { scope, params: { ...shared("11"), alsoIn: undefined } });
      expect(scope.getState($sharedOccurrence)).toBeNull();
      expect(scope.getState($onlyThisOccurrence)).toBe(false);
      await allSettled(eventOpened, { scope, params: { ...shared("11"), alsoIn: [] } });
      expect(scope.getState($onlyThisOccurrence)).toBe(false);
      await allSettled(eventOpened, { scope, params: { ...ev(), alsoIn: shared("11").alsoIn } });
      expect(scope.getState($onlyThisOccurrence)).toBe(false);
      expect(fork().getState($onlyThisOccurrence)).toBe(false);
    });
  });

  it("no rule was edited without a form", () => {
    expect(fork().getState($recurrenceEdited)).toBe(false);
  });

  it("an occurrence moved past the end of its series is saved alone, not as a new series that ends before it starts", async () => {
    const saves = vi.fn(async () => undefined);
    const rule = ["RRULE:FREQ=DAILY;UNTIL=20261130T225959Z"];
    const scope = fork({ handlers: handlers([[saveFx, saves], [loadSeriesFx, async () => ({ recurrence: rule, start: null })]]) });
    await allSettled(eventOpened, { scope, params: occurrence });
    await allSettled(draftChanged, { scope, params: { startDate: "2026-12-05" } });
    await allSettled(saveClicked, { scope });
    await allSettled(scopeChosen, { scope, params: "following" });
    expect(saves).not.toHaveBeenCalled();
    expect([scope.getState($editorError), scope.getState($askScope)]).toEqual([t.errors.repeatEndsBeforeStart, "save"]);
    const errors = watch(scope, $editorError);
    await allSettled(scopeChosen, { scope, params: "this" });
    expect(saves).toHaveBeenCalledTimes(1);
    expect(errors.mock.calls.flat()).not.toContain(t.errors.repeatEndsBeforeStart);
  });

  it("the last event of a series that ends exactly with it can be moved to a later hour with the events after it", async () => {
    const saves = vi.fn(async () => undefined);
    const last = { ...occurrence, originalStart: { dateTime: occurrence.start.toISOString() } };
    const rule = [`RRULE:FREQ=DAILY;UNTIL=${occurrence.start.toISOString().replace(/[-:]|\.\d+/g, "")}`];
    const scope = fork({ handlers: handlers([[saveFx, saves], [loadSeriesFx, async () => ({ recurrence: rule, start: null })]]) });
    await allSettled(eventOpened, { scope, params: last });
    await allSettled(draftChanged, { scope, params: { startTime: "22:30" } });
    await allSettled(saveClicked, { scope });
    await allSettled(scopeChosen, { scope, params: "following" });
    expect(scope.getState($editorError)).toBeNull();
    expect(saves).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["to the end of the day", "20261104T225959Z"],
    ["exactly with it", "20261104T060000Z"],
  ])("the last event of a series that ends %s can get another time zone with the events after it", async (_, until) => {
    const saves = vi.fn(async () => undefined);
    const start = new Date("2026-11-04T06:00:00Z");
    const last = ev({
      key: "o", id: "s_1", recurringEventId: "s", recurring: true, start, end: new Date("2026-11-04T07:00:00Z"),
      timeZone: "Europe/Berlin", originalStart: { dateTime: start.toISOString(), timeZone: "Europe/Berlin" },
    });
    const scope = fork({ handlers: handlers([[saveFx, saves], [loadSeriesFx, async () => ({ recurrence: [`RRULE:FREQ=DAILY;UNTIL=${until}`], start: null })]]) });
    await allSettled(eventOpened, { scope, params: last });
    await allSettled(draftChanged, { scope, params: { timeZone: "America/Los_Angeles" } });
    expect(scope.getState($recurrenceEdited)).toBe(false);
    await allSettled(saveClicked, { scope });
    await allSettled(scopeChosen, { scope, params: "following" });
    expect(scope.getState($editorError)).toBeNull();
    expect(saves).toHaveBeenCalledTimes(1);
  });

  it.each<[string, string, Partial<EventDraft>[], string]>([
    ["another time zone", "FREQ=WEEKLY;BYDAY=WE", [{ timeZone: "America/Los_Angeles" }], "FREQ=WEEKLY;BYDAY=WE;UNTIL=20261121T075959Z"],
    ["all day", "FREQ=WEEKLY;BYDAY=WE", [{ allDay: true }], "FREQ=WEEKLY;BYDAY=WE;UNTIL=20261120"],
    ["another day, which the rule follows", "FREQ=WEEKLY;BYDAY=WE", [{ startDate: "2026-11-05" }], "FREQ=WEEKLY;BYDAY=TH;UNTIL=20261120T225959Z"],
    ["12/11 typed over the first Wednesday, read as 12 January on the way", "FREQ=MONTHLY;BYDAY=1WE", [{ startDate: "2026-01-12" }, { startDate: "2026-11-12" }], "FREQ=MONTHLY;BYDAY=2TH;UNTIL=20261120T225959Z"],
  ])("the end of a series set in the form of its event stays the same day after %s", async (_, rule, changes, saved) => {
    const saves = vi.fn(async (_: { draft: EventDraft }) => undefined);
    const start = new Date("2026-11-04T15:00:00Z");
    const one = ev({
      key: "o", id: "s_1", recurringEventId: "s", recurring: true, start, end: new Date("2026-11-04T16:00:00Z"),
      timeZone: "Europe/Berlin", originalStart: { dateTime: start.toISOString(), timeZone: "Europe/Berlin" },
    });
    const scope = fork({ handlers: handlers([[saveFx, saves], [loadSeriesFx, async () => ({ recurrence: [`RRULE:${rule}`], start: null })]]) });
    await allSettled(eventOpened, { scope, params: one });
    await allSettled(draftChanged, { scope, params: { recurrence: [`RRULE:${rule};UNTIL=20261120T225959Z`] } });
    for (const change of changes) await allSettled(draftChanged, { scope, params: change });
    await allSettled(saveClicked, { scope });
    await allSettled(scopeChosen, { scope, params: "following" });
    expect(saves.mock.calls[0][0].draft.recurrence).toEqual([`RRULE:${saved}`]);
  });

  it("a choice of this event alone while another answer is on the way says nothing about the end of the series", async () => {
    const rule = ["RRULE:FREQ=DAILY;UNTIL=20261130T225959Z"];
    const scope = fork({ handlers: handlers([[loadSeriesFx, async () => ({ recurrence: rule, start: null })], [rsvpFx, () => new Promise(() => {})]]) });
    await allSettled(eventOpened, { scope, params: occurrence });
    await allSettled(draftChanged, { scope, params: { startDate: "2026-12-05" } });
    await allSettled(saveClicked, { scope });
    scopeBind(rsvpClicked, { scope })("accepted");
    scopeBind(scopeChosen, { scope })("this");
    expect(scope.getState($editorError)).toBeNull();
  });

  it("the end of the series says nothing about deleting an occurrence moved past it", async () => {
    const rule = ["RRULE:FREQ=DAILY;UNTIL=20261130T225959Z"];
    const scope = fork({ handlers: handlers([[loadSeriesFx, async () => ({ recurrence: rule, start: null })]]) });
    await allSettled(eventOpened, { scope, params: occurrence });
    await allSettled(draftChanged, { scope, params: { startDate: "2026-12-05" } });
    await allSettled(deleteClicked, { scope });
    const errors = watch(scope, $editorError);
    await allSettled(scopeChosen, { scope, params: "following" });
    expect(errors.mock.calls.flat()).not.toContain(t.errors.repeatEndsBeforeStart);
  });

  it("saving an invalid form shows why and asks nothing", async () => {
    const scope = fork({ handlers: handlers() });
    await allSettled(eventOpened, { scope, params: occurrence });
    const { startDate, startTime } = scope.getState($draft) as EventDraft;
    await allSettled(draftChanged, { scope, params: { endDate: startDate, endTime: startTime } });
    await allSettled(saveClicked, { scope });
    expect(scope.getState($editorError)).toBe(t.errors.endBeforeStart);
    expect(scope.getState($askScope)).toBeNull();
  });

  it("deleting an occurrence asks which ones, deleting a single event or a new draft doesn't", async () => {
    const requested = vi.fn();
    const scope = fork({ handlers: handlers() });
    createWatch({ unit: deleteRequested, fn: requested, scope });
    await allSettled(eventOpened, { scope, params: occurrence });
    await allSettled(deleteClicked, { scope });
    expect(scope.getState($askScope)).toBe("delete");
    await allSettled(scopeChosen, { scope, params: "following" });
    expect(requested).toHaveBeenCalledWith(expect.objectContaining({ scope: "following", event: occurrence }));
    await allSettled(createClicked, { scope });
    await allSettled(deleteClicked, { scope });
    expect(scope.getState($askScope)).toBeNull();
    await allSettled(scopeChosen, { scope, params: "this" });
    expect(requested).toHaveBeenCalledTimes(1);
  });

  it("without an opened event there is nothing to delete, with a form or without", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const scope = fork({ handlers: handlers() });
    const requested = watch(scope, deleteRequested);
    await allSettled(deleteClicked, { scope });
    for (const event of [ev(), occurrence]) {
      await allSettled(draftOpened, { scope, params: fromEvent(event) });
      await allSettled(deleteClicked, { scope });
      await allSettled(scopeChosen, { scope, params: "this" });
    }
    expect(requested).not.toHaveBeenCalled();
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });

  it("the answer to a save question saves, it never deletes", async () => {
    const requested = vi.fn();
    const scope = fork({ handlers: handlers() });
    createWatch({ unit: deleteRequested, fn: requested, scope });
    await allSettled(eventOpened, { scope, params: occurrence });
    await allSettled(saveClicked, { scope });
    expect(scope.getState($askScope)).toBe("save");
    await allSettled(scopeChosen, { scope, params: "this" });
    expect(requested).not.toHaveBeenCalled();
  });

  it("delete is ignored while an answer is on the way", async () => {
    let finish!: () => void;
    const scope = fork({ handlers: handlers([[rsvpFx, () => new Promise<void>((done) => (finish = done))]]) });
    await allSettled(eventOpened, { scope, params: occurrence });
    const answering = allSettled(rsvpClicked, { scope, params: "accepted" });
    scopeBind(deleteClicked, { scope })();
    expect(scope.getState($askScope)).toBeNull();
    finish();
    await answering;
  });
});

describe("what follows each action", () => {
  it("failures go to the bar, reloads and other windows follow every finished change", async () => {
    const fail = (message: string) => () => Promise.reject({ kind: "google", message });
    const scope = fork({ handlers: [[moveFx, fail("m")], [patchFx, fail("p")], [saveFx, async () => undefined], [rsvpFx, async () => undefined]] });
    const reloads = watch(scope, rereadRequested);
    await allSettled(moveFx, { scope, params: { event: ev(), start: new Date(), end: new Date() } });
    expect(scope.getState($actionError)).toBe(t.errors.moveFailed("m"));
    await allSettled(patchFx, { scope, params: { draft: { ...base, id: "e1" }, patch: { colorId: "1" } } });
    expect(scope.getState($actionError)).toBe(t.errors.changeFailed("p"));
    await allSettled(saveFx, { scope, params: { draft: base, scope: "this" } });
    await allSettled(rsvpFx, { scope, params: { event: ev(), status: "declined" } });
    expect(reloads).toHaveBeenCalledTimes(4);
  });

  it("every successful change reads the events again", async () => {
    const scope = fork({ handlers: [[moveFx, async () => undefined], [patchFx, async () => undefined], [saveFx, async () => undefined], [rsvpFx, async () => undefined]] });
    const reload = watch(scope, rereadRequested);
    await allSettled(moveFx, { scope, params: { event: ev(), start: new Date(), end: new Date() } });
    await allSettled(patchFx, { scope, params: { draft: { ...base, id: "e1" }, patch: { colorId: "1" } } });
    await allSettled(saveFx, { scope, params: { draft: base, scope: "this" } });
    await allSettled(rsvpFx, { scope, params: { event: ev(), status: "declined" } });
    expect(reload).toHaveBeenCalledTimes(4);
  });

  it("failures of the app itself are logged by action, an expired sign-in from any action ends the session", async () => {
    const bug = { kind: "other", message: "bug" };
    const expired = { kind: "not_signed_in", message: "expired" };
    const scope = fork({ handlers: [[saveFx, () => Promise.reject(bug)], [moveFx, () => Promise.reject(bug)]] });
    await allSettled(saveFx, { scope, params: { draft: base, scope: "this" } });
    await allSettled(moveFx, { scope, params: { event: ev(), start: new Date(), end: new Date() } });
    expect(vi.mocked(logError).mock.calls.map(([m]) => m)).toEqual(["save event failed", "move event failed"]);

    const lost = fork({ handlers: [[saveFx, () => Promise.reject(expired)], [moveFx, () => Promise.reject(expired)],
      [loadSeriesFx, () => Promise.reject(expired)], [rsvpFx, () => Promise.reject(expired)], [rsvpFx, () => Promise.reject(expired)]] });
    const session = watch(lost, sessionLost);
    await allSettled(saveFx, { scope: lost, params: { draft: base, scope: "this" } });
    await allSettled(moveFx, { scope: lost, params: { event: ev(), start: new Date(), end: new Date() } });
    await allSettled(loadSeriesFx, { scope: lost, params: { calendarId: CAL, id: "s", day: occurrence } });
    await allSettled(rsvpFx, { scope: lost, params: { event: ev(), status: "accepted" } });
    expect(session).toHaveBeenCalledTimes(4);
    expect(vi.mocked(logError)).toHaveBeenCalledTimes(2);
  });
});

describe("a save whose answer is lost", () => {
  const creation = { id: "abc12", calendarId: CAL, tried: [{ summary: '"x"' }] };
  const failing = (error: AppError) => fork({ handlers: [[saveFx, async () => Promise.reject(error)]] as never });
  const lost: AppError = { kind: "network", message: "offline", draft: { creation } };

  it("the form keeps what the person wrote and what was asked of Google, the next Save sends both", async () => {
    isAnswerLost = true;
    const scope = fork();
    await allSettled(draftOpened, { scope, params: base });
    await allSettled(saveClicked, { scope });
    const { id } = requests()[0][4] as Json;
    expect(scope.getState($draft)).toEqual({ ...base, creation: { id, calendarId: CAL, tried: [expect.objectContaining({ summary: '"x"' })] } });
    expect(scope.getState($editorError)).toBe(t.errors.mayBeAdded("offline"));
    isAnswerLost = false;
    await allSettled(draftChanged, { scope, params: { title: "y" } });
    await allSettled(saveClicked, { scope });
    // the same event, not a second one
    expect(google.primary).toEqual([expect.objectContaining({ id, summary: "y" })]);
    expect(scope.getState($draft)).toBeNull();
  });

  it.each<[string, AppError, EventDraft, string]>([
    ["a new event without an answer: it may be there", { ...lost, message: t.errors.mayBeAdded("offline") }, base, t.errors.mayBeAdded("offline")],
    ["a refusal: the change is not there", { kind: "google", message: "403" }, base, t.errors.changeFailed("403")],
    ["a split of a series without an answer: as before", lost, { ...base, id: "e1" }, t.errors.changeFailed("offline")],
  ])("the form is closed by then, %s", async (_, error, draft, text) => {
    let answer!: () => void;
    const scope = fork({ handlers: [[saveFx, () => new Promise((_ok, no) => (answer = () => no(error)))]] as never });
    await allSettled(draftOpened, { scope, params: draft });
    const saving = allSettled(saveClicked, { scope });
    void allSettled(editorClosed, { scope });
    answer();
    await saving;
    expect(scope.getState($actionError)).toBe(text);
  });

  it("Cancel takes back what the person wrote, not what may be in Google", async () => {
    const draft = { creation, unanswered: { summary: '"typed"' }, splitSeries: ["RRULE:FREQ=DAILY"], answersBack: [{ id: "s_1", guests: [{ email: "ann@x", responseStatus: "declined" as const }], series: [{ email: "ann@x" }] }] };
    const scope = failing({ ...lost, draft });
    await allSettled(eventOpened, { scope, params: ev() });
    const opened = scope.getState($draft);
    await allSettled(editClicked, { scope });
    await allSettled(draftChanged, { scope, params: { title: "typed" } });
    await allSettled(saveClicked, { scope });
    await allSettled(editCancelled, { scope });
    expect(scope.getState($draft)).toEqual({ ...opened, ...draft });
  });

  it("the event did move to the other calendar: Cancel and Delete know it there", async () => {
    const SPORT = "me@x\u0000sport";
    const scope = failing({ kind: "google", status: 403, message: "no", draft: { originalCalendarId: SPORT, movingTo: undefined } });
    await allSettled(eventOpened, { scope, params: ev() });
    await allSettled(draftChanged, { scope, params: { calendarId: SPORT, title: "typed" } });
    await allSettled(saveClicked, { scope });
    expect(scope.getState($draft)).toMatchObject({ originalCalendarId: SPORT, title: "typed" });
    expect(scope.getState($opened)).toEqual(ev({ calendarId: SPORT, key: `${SPORT}\u0000e1`, reminders: "default" }));
    await allSettled(editCancelled, { scope });
    expect(scope.getState($draft)).toMatchObject({ originalCalendarId: SPORT, calendarId: SPORT, title: "Dentist" });
  });

  it("the event moved and its own reminder did not follow: the form keeps it, Cancel shows the one the event has now", async () => {
    const SPORT = "me@x\u0000sport";
    const scope = failing({ ...lost, draft: { originalCalendarId: SPORT, movingTo: undefined } });
    await allSettled(eventOpened, { scope, params: ev({ reminders: [45], emailReminders: [60] }) });
    await allSettled(draftChanged, { scope, params: { calendarId: SPORT } });
    await allSettled(saveClicked, { scope });
    expect(scope.getState($draft)?.reminders).toEqual([45]);
    await allSettled(editCancelled, { scope });
    expect(scope.getState($draft)?.reminders).toBe("default");
    expect(scope.getState($draft)?.emailReminders).toBeUndefined();
  });

  it("the save failed before any move: Cancel shows the event's own reminder", async () => {
    const scope = failing({ ...lost, draft: { originalCalendarId: CAL, movingTo: undefined } });
    await allSettled(eventOpened, { scope, params: ev({ reminders: [45] }) });
    await allSettled(draftChanged, { scope, params: { calendarId: "me@x\u0000sport" } });
    await allSettled(saveClicked, { scope });
    await allSettled(editCancelled, { scope });
    expect(scope.getState($draft)?.reminders).toEqual([45]);
  });

  it("nobody knows whether the event moved: it stays the same event, Cancel keeps the question", async () => {
    const scope = failing({ ...lost, draft: { originalCalendarId: CAL, movingTo: "me@x\u0000sport" } });
    const event = ev();
    await allSettled(eventOpened, { scope, params: event });
    await allSettled(saveClicked, { scope });
    expect(scope.getState($opened)).toBe(event);
    await allSettled(editCancelled, { scope });
    expect(scope.getState($draft)).toMatchObject({ calendarId: CAL, originalCalendarId: CAL, movingTo: "me@x\u0000sport" });
  });

  it("the calendar shows what did reach Google; a plain refusal changes nothing", async () => {
    for (const [error, reloads] of [[lost, 1], [{ kind: "google", status: 403, message: "no" } as AppError, 0]] as const) {
      const scope = failing(error);
      const reload = watch(scope, rereadRequested);
      await allSettled(draftOpened, { scope, params: base });
      await allSettled(saveClicked, { scope });
      expect(reload).toHaveBeenCalledTimes(reloads);
    }
  });

  it("the form was closed and another opened meanwhile: that one is left alone", async () => {
    let fail = () => {};
    const scope = fork({ handlers: [[saveFx, () => new Promise((_, reject) => (fail = () => reject(lost)))]] as never });
    await allSettled(draftOpened, { scope, params: base });
    const saving = allSettled(saveClicked, { scope });
    void allSettled(draftOpened, { scope, params: { ...base, title: "other" } });
    fail();
    await saving;
    expect(scope.getState($draft)).toEqual({ ...base, title: "other" });
  });
});

describe("a form of a new event through a new sign-in", () => {
  const cal = (account: string, over: Partial<Calendar> = {}) =>
    ({ id: `${account}\u0000primary`, googleId: "primary", account, name: account, accessRole: "owner", selected: true, defaultReminders: [], ...over }) as Calendar;
  const open = async (...emails: string[]) => {
    const state = { accounts: emails.map((email) => ({ email, signedIn: true, features: [] })), next: "", failed: [] as string[] };
    const expire = (email: string) => (state.accounts = state.accounts.map((a) => (a.email === email ? { ...a, signedIn: false } : a)));
    const scope = fork({ handlers: [
      [fetchStatusFx, async () => ({ clientSource: "file" as const, accounts: state.accounts })],
      [fetchCalendarsFx, async ({ accounts }: { accounts: string[] }) => ({
        calendars: accounts.filter((a) => !state.failed.includes(a))
          .flatMap((a) => [cal(a, { id: `${a}\u0000shared`, accessRole: "reader" }), cal(a), cal(a, { id: `${a}\u0000team`, accessRole: "writer" })]), failed: state.failed, lost: [] })],
      [fetchEventsFx, async ({ id }: { id: number }) => ({ events: [], failed: [], lost: false, id })],
      [saveFx, async () => ({}) as never],
      [signInFx, async () => {
        state.accounts = [...state.accounts.filter((a) => a.email !== state.next), { email: state.next, signedIn: true, features: [] }];
        return state.next;
      }],
    ] });
    await allSettled(fetchStatusFx, { scope });
    await allSettled(createClicked, { scope });
    await allSettled(draftChanged, { scope, params: { title: "Call" } });
    const signIn = (email: string) => (state.next = email, allSettled(signInFx, { scope, params: undefined }));
    const draft = () => [scope.getState($draft)?.title, scope.getState($draft)?.calendarId];
    return { state, scope, expire, signIn, draft };
  };

  it("goes to the calendar of the account signed in to instead of the one expired", async () => {
    const { scope, expire, signIn, draft } = await open("me@x");
    expire("me@x");
    await allSettled(fetchStatusFx, { scope });
    expect(draft()).toEqual(["Call", "me@x\u0000primary"]);
    await signIn("work@x");
    expect(draft()).toEqual(["Call", "work@x\u0000primary"]);
  });

  it("goes there once its calendars come, when they do not at first", async () => {
    const { state, scope, expire, signIn, draft } = await open("me@x");
    expire("me@x");
    await allSettled(fetchStatusFx, { scope });
    state.failed = ["work@x"];
    await signIn("work@x");
    expect(draft()).toEqual(["Call", "me@x\u0000primary"]);
    state.failed = [];
    await allSettled(calendarsRequested, { scope });
    expect(draft()).toEqual(["Call", "work@x\u0000primary"]);
  });

  it("stays in its calendar after a sign-in to its own account, to one more beside it, and when its account expires beside another", async () => {
    const { scope, expire, signIn, draft } = await open("me@x");
    await signIn("work@x");
    expire("me@x");
    await allSettled(fetchStatusFx, { scope });
    expect(draft()).toEqual(["Call", "me@x\u0000primary"]);
    await allSettled(draftChanged, { scope, params: { calendarId: "me@x\u0000team" } });
    await signIn("me@x");
    expect(draft()).toEqual(["Call", "me@x\u0000team"]);
  });

  it("moves once: the calendar chosen after it stays when its account expires beside the others", async () => {
    const { scope, expire, signIn, draft } = await open("me@x");
    expire("me@x");
    await allSettled(fetchStatusFx, { scope });
    await signIn("work@x");
    await signIn("home@x");
    await allSettled(draftChanged, { scope, params: { calendarId: "home@x\u0000primary" } });
    expire("home@x");
    await allSettled(fetchStatusFx, { scope });
    expect(draft()).toEqual(["Call", "home@x\u0000primary"]);
  });

  it("stays in the calendar chosen after a sign-in to its own account, when the account of that one expires, also as the next form", async () => {
    const { scope, expire, signIn, draft } = await open("me@x", "work@x");
    const ownAgain = async () => {
      expire("me@x");
      await allSettled(fetchStatusFx, { scope });
      await signIn("me@x");
      await allSettled(draftChanged, { scope, params: { calendarId: "work@x\u0000primary" } });
    };
    await ownAgain();
    expire("work@x");
    await allSettled(fetchStatusFx, { scope });
    expect(draft()).toEqual(["Call", "work@x\u0000primary"]);
  });

  it("stays in a calendar of a third account chosen while those of the new one do not come, and a saved form leaves nothing for the next", async () => {
    const { state, scope, expire, signIn, draft } = await open("me@x", "home@x");
    expire("me@x");
    await allSettled(fetchStatusFx, { scope });
    state.failed = ["work@x"];
    await signIn("work@x");
    await allSettled(draftChanged, { scope, params: { calendarId: "home@x\u0000team" } });
    state.failed = [];
    const saving = { draft: scope.getState($draft)!, scope: "this" } as never;
    await allSettled(calendarsRequested, { scope });
    expect(draft()).toEqual(["Call", "home@x\u0000team"]);
    await allSettled(saveFx, { scope, params: saving });
    expect(scope.getState($draft)).toBeNull();
    await allSettled(createClicked, { scope });
    await allSettled(draftChanged, { scope, params: { title: "Next", calendarId: "home@x\u0000primary" } });
    expire("home@x");
    await allSettled(fetchStatusFx, { scope });
    expect(draft()).toEqual(["Next", "home@x\u0000primary"]);
  });

  it("goes to the account signed in to also when its text is changed while the calendars of that account do not come", async () => {
    const { state, scope, expire, signIn, draft } = await open("me@x", "home@x");
    expire("me@x");
    await allSettled(fetchStatusFx, { scope });
    state.failed = ["work@x"];
    await signIn("work@x");
    await allSettled(draftChanged, { scope, params: { title: "Lunch" } });
    state.failed = [];
    await allSettled(calendarsRequested, { scope });
    expect(draft()).toEqual(["Lunch", "work@x\u0000primary"]);
  });

  it("a new form opened over the waiting one stays in its calendar when that account expires later", async () => {
    const { state, scope, expire, signIn, draft } = await open("me@x", "home@x");
    expire("me@x");
    await allSettled(fetchStatusFx, { scope });
    state.failed = ["work@x"];
    await signIn("work@x");
    await allSettled(createClicked, { scope });
    expect(draft()).toEqual(["", "home@x\u0000primary"]);
    state.failed = [];
    expire("home@x");
    await allSettled(fetchStatusFx, { scope });
    expect(draft()).toEqual(["", "home@x\u0000primary"]);
  });

  it("a calendar of a third account chosen by hand stays when that account expires later", async () => {
    const { state, scope, expire, signIn, draft } = await open("me@x", "home@x");
    expire("me@x");
    await allSettled(fetchStatusFx, { scope });
    state.failed = ["work@x"];
    await signIn("work@x");
    await allSettled(draftChanged, { scope, params: { calendarId: "home@x\u0000team" } });
    state.failed = [];
    await allSettled(calendarsRequested, { scope });
    expect(draft()).toEqual(["Call", "home@x\u0000team"]);
    expire("home@x");
    await allSettled(fetchStatusFx, { scope });
    expect(draft()).toEqual(["Call", "home@x\u0000team"]);
  });

  it("an event already in Google keeps its calendar, and without a form nothing opens", async () => {
    const { scope, expire, signIn, draft } = await open("me@x");
    await allSettled(draftChanged, { scope, params: { id: "e1" } });
    expire("me@x");
    await allSettled(fetchStatusFx, { scope });
    await signIn("work@x");
    expect(draft()).toEqual(["Call", "me@x\u0000primary"]);
    await allSettled(editorClosed, { scope });
    await signIn("home@x");
    expect(scope.getState($draft)).toBeNull();
  });
});

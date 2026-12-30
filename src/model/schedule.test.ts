// @vitest-environment jsdom
// The main window reads the events of the widget and the tray agenda and sends them
import { written } from "@/shared/api/changes.test-utils";
import { allSettled, createWatch, fork, scopeBind, type Scope } from "effector";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { cacheKey, clearCache, markOnline, onConnectionChange, remember } from "@/shared/api/cache";
import { forgetFeeds } from "@/shared/api/feeds";
import { comingDays, gridOf, received, type SharedSchedule } from "@/shared/api/schedule";
import type { AppError, CalendarEvent } from "@/shared/api/types";
import { saveFormatSetting } from "@/shared/i18n";
import { addDays, localTimeZone, startOfDay, startOfMonth, type DateRange } from "@/shared/lib/date";
import { appStarted, sessionLost, signOutFx } from "./auth";
import { calendarToggled } from "./calendars";
import { connectionChanged } from "./connection";
import { feedAdded } from "./display";
import { localeChanged } from "./locale";
import { deletionChosen, deletionTakenBack } from "./deletions";
import { deletionFor } from "./deletions.test-utils";
import { calendarsTouched, copiesLagFx, eventsChanged, refreshRequested, rereadRequested } from "./events";
import { retryFx } from "./sync";
import { $now, $today, dateSelected, minuteTicked } from "./view";
import { scheduleAsked, windowsShown } from "./schedule";

const google = vi.hoisted(() => vi.fn());
const signedIn = vi.hoisted(() => ({ accounts: ["work@x"] }));
const broadcast = vi.hoisted(() => vi.fn());
const download = vi.hoisted(() => vi.fn());
vi.mock("@/shared/api/bridge", async (original) => ({
  ...(await original<typeof import("@/shared/api/bridge")>()),
  googleRequest: google,
  fetchFeed: download,
  signOut: vi.fn(async () => {}),
  getAuthStatus: async () => ({ clientSource: "file", accounts: signedIn.accounts.map((email) => ({ email, signedIn: true, features: [] })) }),
}));
vi.mock("@/shared/api/bus", async (original) => ({ ...(await original<object>()), broadcast }));

const realTimeout = setTimeout;
const NOW = new Date(2026, 10, 11, 10);
const DAY = 86_400_000;
const SHOWN = { widget: true, agenda: false, number: 1 };
const BOTH_SHOWN = { ...SHOWN, agenda: true };
const HIDDEN = { widget: false, agenda: false, number: 1 };

type Raw = { id: string; summary: string; start: { dateTime: string }; end: { dateTime: string }; iCalUID?: string; description?: string };
const raw = (id: string, start: Date, over: Partial<Raw> = {}): Raw => ({
  id, summary: id, start: { dateTime: start.toISOString() }, end: { dateTime: new Date(+start + 3_600_000).toISOString() }, ...over,
});
const at = (day: number, month = 10) => new Date(2026, month, day, 12);

let events: Record<string, Raw[]> = {};
let refused: Record<string, AppError> = {};
/** what the reads for the small windows asked: the coming days, or the grid of another month */
let reads: { kind: "list" | "coming" | "month" | "other"; calendar: string }[] = [];
const kindOf = (query: Record<string, string>) => {
  const days = Math.round((Date.parse(query.timeMax) - Date.parse(query.timeMin)) / DAY);
  return days > 45 ? "coming" : days === 42 ? "month" : "other";
};

beforeEach(() => {
  // a pause of the app, as after quick steps to other days, must not end in the next test and read there
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(NOW);
  clearCache();
  markOnline();
  localStorage.clear();
  signedIn.accounts = ["work@x"];
  events = { team: [raw("Standup", at(12), { description: "long" })], home: [raw("Dinner", at(13))] };
  refused = {};
  reads = [];
  google.mockImplementation(async (account: string, _method: string, path: string, query: Record<string, string>) => {
    if (path.endsWith("calendarList")) {
      reads.push({ kind: "list", calendar: account });
      if (refused[account]) throw refused[account];
      return { items: ["team", "home"].map((id) => ({ id, summary: id, selected: true, accessRole: "owner" })) };
    }
    const calendar = path.split("/")[4];
    const kind = kindOf(query);
    reads.push({ kind, calendar });
    const e = refused[calendar] ?? refused[kind] ?? refused[`${calendar} ${kind}`] ?? refused[`${account} ${kind}`];
    if (e) throw e;
    return { items: events[calendar].filter((x) => x.start.dateTime < query.timeMax && x.end.dateTime > query.timeMin) };
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

const sent = (): SharedSchedule[] => broadcast.mock.calls.filter(([name]) => name === "events-shared").map(([, m]) => m);
const last = () => sent().at(-1)!;
const titles = (list: { title: string }[] | null | undefined) => list?.map((e) => e.title).sort();
const readsOf = (kind: string) => reads.filter((r) => r.kind === kind).map((r) => r.calendar).sort();
const forget = () => {
  reads = [];
  broadcast.mockClear();
};
const BOTH = ["work@x", "home@x"];
const id = (calendar: string) => `work@x\u0000${calendar}`;

const opened = (retry: (ms: number) => unknown = () => new Promise(() => {})): Scope =>
  fork({
    values: [[$now, new Date()], [$today, startOfDay(new Date())]] as never,
    handlers: [[copiesLagFx, () => {}], [retryFx, retry]] as never,
  });
/** a week far from the coming days: on screen, its events are a request of their own */
const FAR = new Date(2027, 5, 9);
const started = async (shown = SHOWN, retry?: (ms: number) => unknown, screen = NOW): Promise<Scope> => {
  const scope = opened(retry);
  scopeBind(dateSelected, { scope })(screen);
  void allSettled(windowsShown, { scope, params: shown });
  scopeBind(appStarted, { scope })();
  await settle();
  return scope;
};
const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise((done) => realTimeout(done, 0));
};
const run = async (fire: () => void) => {
  fire();
  await settle();
};

/** from now on Google reads the events, but its answers come only after answer(), and those asked after freed() at once */
const held = () => {
  let answer = () => {};
  const wait = new Promise<void>((done) => (answer = done));
  const real = google.getMockImplementation()!;
  google.mockImplementation(async (...args: unknown[]) => {
    const reply = real(...args) as Promise<unknown>;
    reply.catch(() => {});
    if (!(args[2] as string).endsWith("calendarList")) await wait;
    return reply;
  });
  return { answer: () => answer(), freed: () => void google.mockImplementation(real) };
};

describe("events for the small windows", () => {
  it("are read once from each calendar while the widget is shown, and sent with the calendars", async () => {
    await started();
    expect(readsOf("coming")).toEqual(["home", "team"]);
    expect(readsOf("month")).toEqual([]);
    expect(last()).toMatchObject({ accounts: ["work@x"], failed: false, monthEvents: [], offlineSince: null, calendarsSavedAt: null, eventsSavedAt: null });
    expect(last().calendars?.map((c) => c.name)).toEqual(["home", "team"]);
    expect(titles(last().events)).toEqual(["Dinner", "Standup"]);
  });

  it("go without what a small window does not show, and come through the message with their dates", async () => {
    await started();
    const { events } = received(JSON.parse(JSON.stringify(last())));
    const standup = events?.find((e) => e.title === "Standup");
    expect(standup?.start).toEqual(at(12));
    expect(standup?.end).toEqual(new Date(+at(12) + 3_600_000));
    expect(standup).not.toHaveProperty("description");
  });

  it("are from the first day of the month grid to 45 days ahead", async () => {
    events = { team: [raw("Before the grid", at(24, 9)), raw("In the grid", at(1)), raw("Last day", at(25, 11)), raw("Too far", at(27, 11))], home: [] };
    await started();
    expect(titles(last().events)).toEqual(["In the grid", "Last day"]);
  });

  it("are not read while no window shows them, at the start, on a refresh and after a change; the calendars are sent", async () => {
    const scope = await started(HIDDEN);
    expect(last().calendars).toHaveLength(2);
    expect(last()).toMatchObject({ events: null, failed: false });
    await run(() => scopeBind(refreshRequested, { scope })());
    await run(() => scopeBind(rereadRequested, { scope })());
    expect(readsOf("coming")).toEqual([]);
  });

  it("are not read before Rust told which windows are on screen", async () => {
    const scope = opened();
    await run(() => scopeBind(appStarted, { scope })());
    await run(() => scopeBind(scheduleAsked, { scope })({ month: "2027-02-01" }));
    expect(last().calendars).toHaveLength(2);
    expect([...readsOf("coming"), ...readsOf("month")]).toEqual([]);
  });

  it("are read when the tray agenda opens", async () => {
    const scope = await started(HIDDEN);
    await run(() => scopeBind(windowsShown, { scope })({ ...HIDDEN, agenda: true }));
    expect(readsOf("coming")).toEqual(["home", "team"]);
    expect(titles(last().events)).toEqual(["Dinner", "Standup"]);
  });

  it("read less than a minute ago are not read again when a window comes on screen; older ones are", async () => {
    const scope = await started();
    const show = scopeBind(windowsShown, { scope });
    forget();
    vi.setSystemTime(+NOW + 59_000);
    await run(() => show(BOTH_SHOWN));
    expect(readsOf("coming")).toEqual([]);
    vi.setSystemTime(+NOW + 60_000);
    await run(() => show(SHOWN));
    expect(readsOf("coming")).toEqual([]);
    await run(() => show(BOTH_SHOWN));
    expect(readsOf("coming")).toEqual(["home", "team"]);
  });

  it("changed while the windows were hidden are read when one is shown, the others are not", async () => {
    const scope = await started();
    await run(() => scopeBind(windowsShown, { scope })(HIDDEN));
    forget();
    scopeBind(calendarsTouched, { scope })({ calendarIds: [id("team")] });
    await run(() => scopeBind(rereadRequested, { scope })());
    expect(readsOf("coming")).toEqual([]);
    await run(() => scopeBind(windowsShown, { scope })(SHOWN));
    expect(readsOf("coming")).toEqual(["team"]);
  });

  it("are not asked for twice by a window shown while they are on their way", async () => {
    const scope = await started();
    vi.setSystemTime(+NOW + 5 * 60_000);
    forget();
    await run(() => {
      scopeBind(rereadRequested, { scope })();
      scopeBind(refreshRequested, { scope })();
    });
    forget();
    const { answer } = held();
    await run(() => scopeBind(refreshRequested, { scope })());
    expect(readsOf("coming")).toHaveLength(2);
    await run(() => scopeBind(windowsShown, { scope })(BOTH_SHOWN));
    expect(readsOf("coming")).toHaveLength(2);
    await run(answer);
  });

  it("are all read again on a refresh, and only from the changed calendar after a change", async () => {
    const scope = await started();
    forget();
    await run(() => scopeBind(refreshRequested, { scope })());
    expect(readsOf("coming")).toEqual(["home", "team"]);
    forget();
    events.team = [raw("Planning", at(12))];
    scopeBind(calendarsTouched, { scope })({ calendarIds: [id("team")] });
    await run(() => scopeBind(rereadRequested, { scope })());
    expect(readsOf("coming")).toEqual(["team"]);
    expect(titles(last().events)).toEqual(["Dinner", "Planning"]);
  });

  it("have a change made in the app at once, before anything is read", async () => {
    const scope = await started();
    forget();
    scopeBind(eventsChanged, { scope })(written({ calendarId: id("team"), raw: raw("Lunch", at(14)) as never }));
    expect(titles(last().events)).toEqual(["Dinner", "Lunch", "Standup"]);
    expect(reads).toEqual([]);
  });

  it("keep a change made while they are read, though the answer is from before it", async () => {
    const scope = await started();
    const { answer } = held();
    await run(() => scopeBind(refreshRequested, { scope })());
    scopeBind(eventsChanged, { scope })(written({ calendarId: id("team"), raw: raw("Lunch", at(14)) as never }));
    await run(answer);
    expect(titles(last().events)).toEqual(["Dinner", "Lunch", "Standup"]);
    forget();
    // the answer from before the change does not count as read
    await run(() => scopeBind(rereadRequested, { scope })());
    expect(readsOf("coming")).toEqual(["team"]);
  });

  it("go without the one whose deletion waits for Undo, and with it again after Undo", async () => {
    const scope = await started();
    const deletion = deletionFor((last().events ?? []).find((e) => e.title === "Standup") as CalendarEvent);
    scopeBind(deletionChosen, { scope })(deletion);
    expect(titles(last().events)).toEqual(["Dinner"]);
    await allSettled(deletionTakenBack, { scope, params: deletion.id });
    expect(titles(last().events)).toEqual(["Dinner", "Standup"]);
  });

  it("go without those of a calendar hidden in the calendar list, at once", async () => {
    const scope = await started();
    scopeBind(calendarToggled, { scope })(id("team"));
    expect(titles(last().events)).toEqual(["Dinner"]);
    expect(last().calendars?.map((c) => c.name)).toEqual(["home"]);
    await settle();
  });

  it("changed while the windows were hidden are read for a window shown before the earlier read has ended", async () => {
    const scope = await started();
    const { answer, freed } = held();
    await run(() => scopeBind(refreshRequested, { scope })());
    scopeBind(windowsShown, { scope })(HIDDEN);
    freed();
    events.team = [raw("Planning", at(12))];
    scopeBind(calendarsTouched, { scope })({ calendarIds: [id("team")] });
    await run(() => scopeBind(rereadRequested, { scope })());
    await run(() => scopeBind(windowsShown, { scope })(SHOWN));
    await run(answer);
    expect(titles(last().events)).toEqual(["Dinner", "Planning"]);
  });

  it("are all read again for a window shown after a refresh it missed while an earlier read was on its way", async () => {
    const scope = await started();
    const { answer, freed } = held();
    await run(() => scopeBind(refreshRequested, { scope })());
    scopeBind(windowsShown, { scope })(HIDDEN);
    freed();
    events = { team: [raw("Planning", at(12))], home: [raw("Lunch", at(13))] };
    await run(() => scopeBind(refreshRequested, { scope })());
    await run(answer);
    forget();
    vi.setSystemTime(+NOW + 30_000);
    await run(() => scopeBind(windowsShown, { scope })(SHOWN));
    expect(readsOf("coming")).toEqual(["home", "team"]);
    expect(titles(last().events)).toEqual(["Lunch", "Planning"]);
  });

  it("are not read again for a window shown after a change in one calendar it missed, but for that calendar", async () => {
    const scope = await started();
    const { answer, freed } = held();
    await run(() => scopeBind(refreshRequested, { scope })());
    scopeBind(windowsShown, { scope })(HIDDEN);
    freed();
    scopeBind(calendarsTouched, { scope })({ calendarIds: [id("team")] });
    await run(() => scopeBind(rereadRequested, { scope })());
    await run(answer);
    forget();
    await run(() => scopeBind(windowsShown, { scope })(SHOWN));
    expect(readsOf("coming")).toEqual(["team"]);
  });

  it("follow the last word of Rust about the windows, though an older one comes after it", async () => {
    const scope = await started({ ...HIDDEN, number: 2 });
    await run(() => scopeBind(windowsShown, { scope })({ ...SHOWN, number: 1 }));
    expect(readsOf("coming")).toEqual([]);
    await run(() => scopeBind(windowsShown, { scope })({ ...SHOWN, number: 3 }));
    expect(readsOf("coming")).toEqual(["home", "team"]);
  });

  it("keep an all-day event on its day when Windows changes its time zone without a network", async () => {
    const zone = localTimeZone();
    onTestFinished(() => void vi.stubEnv("TZ", zone));
    vi.stubEnv("TZ", "Europe/Berlin");
    events = { team: [], home: [{ id: "trip", summary: "Trip", start: { date: "2026-11-12" }, end: { date: "2026-11-13" } } as never] };
    google.mockImplementation(async (_account: string, _method: string, path: string) =>
      (path.endsWith("calendarList") ? { items: [{ id: "home", summary: "home", selected: true, accessRole: "owner" }] } : { items: events.home }));
    const scope = await started();
    google.mockRejectedValue({ kind: "network", message: "offline" });
    vi.stubEnv("TZ", "America/New_York");
    await run(() => scopeBind(minuteTicked, { scope })(new Date()));
    expect(last().events?.map((e) => [e.start, e.end])).toEqual([[new Date(2026, 10, 12), new Date(2026, 10, 13)]]);
  });

  it("read before the clock of the computer was set back are read again", async () => {
    const scope = await started();
    forget();
    vi.setSystemTime(+NOW - 3_600_000);
    await run(() => scopeBind(windowsShown, { scope })(BOTH_SHOWN));
    expect(readsOf("coming")).toEqual(["home", "team"]);
  });

  it("have a meeting both accounts were invited to once, as the copy that can be edited", async () => {
    signedIn.accounts = BOTH;
    events.team = [raw("Review", at(12), { iCalUID: "review@google.com" })];
    await started();
    expect(last().events?.filter((e) => e.title === "Review")).toMatchObject([{ account: "work@x", alsoIn: [{ calendarId: "home@x\u0000team" }] }]);
  });

  it("are read from a subscription too, though not from Google, and sent with its calendar", async () => {
    onTestFinished(() => forgetFeeds());
    const url = "https://calendar.example/shifts.ics";
    const ics = ["BEGIN:VCALENDAR", "BEGIN:VEVENT", "UID:shift", "SUMMARY:Shift", "DTSTART;VALUE=DATE:20261112", "DTEND;VALUE=DATE:20261113", "END:VEVENT", "END:VCALENDAR"].join("\r\n");
    download.mockResolvedValue(ics);
    const scope = await started();
    forget();
    await run(() => scopeBind(feedAdded, { scope })({ url, name: "Shifts" }));
    expect(download).toHaveBeenCalledWith(url);
    expect(last().calendars?.map((c) => c.name)).toEqual(["home", "team", "Shifts"]);
    expect(titles(last().events)).toEqual(["Dinner", "Shift", "Standup"]);
    expect(readsOf("coming")).toEqual(["home", "team"]);
  });

  it("reach the days another first day of the week adds to the month grid", async () => {
    events.home.push(raw("October 26", new Date(2026, 9, 26, 12)));
    onTestFinished(() => saveFormatSetting({ weekStart: "system" }));
    saveFormatSetting({ weekStart: "sunday" });
    const scope = await started();
    await run(() => scopeBind(localeChanged, { scope })());
    expect(titles(last().events)).toEqual(["Dinner", "Standup"]);
    saveFormatSetting({ weekStart: "monday" });
    await run(() => scopeBind(localeChanged, { scope })());
    expect(titles(last().events)).toEqual(["Dinner", "October 26", "Standup"]);
  });

  it("are read again for a new day", async () => {
    const scope = await started();
    forget();
    vi.setSystemTime(+NOW + DAY);
    await run(() => scopeBind(minuteTicked, { scope })(new Date()));
    expect(readsOf("coming")).toEqual(["home", "team"]);
    expect(titles(last().events)).toEqual(["Dinner", "Standup"]);
  });
});

describe("a month the widget is turned to", () => {
  const FEBRUARY = { month: "2027-02-01" };

  it("is read when the coming days do not reach it, and forgotten with the current month back", async () => {
    events.home.push(raw("Skiing", at(10, 13)));
    const scope = await started();
    await run(() => scopeBind(scheduleAsked, { scope })(FEBRUARY));
    expect(readsOf("month")).toEqual(["home", "team"]);
    expect(titles(last().monthEvents)).toEqual(["Skiing"]);
    expect(titles(last().events)).toEqual(["Dinner", "Standup"]);
    await run(() => scopeBind(scheduleAsked, { scope })({ month: "2026-11-01" }));
    expect(readsOf("month")).toHaveLength(2);
    expect(last().monthEvents).toEqual([]);
  });

  it("does not show the events of the one turned to before while its own are read", async () => {
    events.home.push(raw("Skiing", at(10, 13)));
    const scope = await started();
    await run(() => scopeBind(scheduleAsked, { scope })(FEBRUARY));
    const { answer } = held();
    scopeBind(scheduleAsked, { scope })({ month: "2027-04-01" });
    expect(last().monthEvents).toEqual([]);
    await run(answer);
  });

  it("has the age of its own saved data, until another month is shown", async () => {
    const LOCKED: AppError = { kind: "unavailable", message: "no credentials" };
    const ages = () => [last().eventsSavedAt, last().monthSavedAt];
    const scope = await started();
    const turnedTo = (month: string) => run(() => scopeBind(scheduleAsked, { scope })({ month }));
    const refreshed = () => run(() => scopeBind(refreshRequested, { scope })());
    await turnedTo(FEBRUARY.month);
    expect(ages()).toEqual([null, null]);
    vi.setSystemTime(+NOW + 60_000);
    refused.month = LOCKED;
    await refreshed();
    expect(ages()).toEqual([null, +NOW]);
    await turnedTo("2027-04-01");
    expect(ages()).toEqual([null, null]);
    await turnedTo(FEBRUARY.month);
    expect(ages()).toEqual([null, +NOW]);
    const { answer } = held();
    scopeBind(refreshRequested, { scope })();
    await settle();
    await turnedTo("2026-11-01");
    expect(ages()).toEqual([null, null]);
    await run(answer);
    expect(ages()).toEqual([null, null]);
  });

  it("loses the age of the saved data of an account signed out", async () => {
    signedIn.accounts = ["work@x", "home@x"];
    const scope = await started();
    await run(() => scopeBind(scheduleAsked, { scope })(FEBRUARY));
    vi.setSystemTime(+NOW + 60_000);
    refused["home@x month"] = { kind: "unavailable", message: "no credentials" };
    await run(() => scopeBind(refreshRequested, { scope })());
    expect(last().monthSavedAt).toBe(+NOW);
    const { answer } = held();
    signedIn.accounts = ["work@x"];
    await run(() => void scopeBind(signOutFx, { scope })("home@x"));
    expect(last()).toMatchObject({ accounts: ["work@x"], monthSavedAt: null });
    await run(answer);
  });

  it("stays when another window asks, and is not read for the tray agenda alone", async () => {
    const scope = await started();
    await run(() => scopeBind(scheduleAsked, { scope })(FEBRUARY));
    await run(() => scopeBind(scheduleAsked, { scope })({}));
    forget();
    await run(() => scopeBind(refreshRequested, { scope })());
    expect(readsOf("month")).toEqual(["home", "team"]);
    await run(() => scopeBind(windowsShown, { scope })({ ...HIDDEN, agenda: true }));
    forget();
    await run(() => scopeBind(refreshRequested, { scope })());
    expect(readsOf("month")).toEqual([]);
    expect(readsOf("coming")).toEqual(["home", "team"]);
  });
});

describe("a small window that asks", () => {
  it("gets what the main window has, without a read", async () => {
    const scope = await started();
    forget();
    await run(() => scopeBind(scheduleAsked, { scope })({}));
    expect(sent()).toHaveLength(1);
    expect(titles(last().events)).toEqual(["Dinner", "Standup"]);
    expect(reads).toEqual([]);
  });

  it("can tell which of two messages was sent later", async () => {
    const scope = await started();
    await run(() => scopeBind(scheduleAsked, { scope })({}));
    const orders = sent().map((s) => s.order!);
    expect(orders.length).toBeGreaterThan(1);
    expect(new Set(orders.map((o) => o.run)).size).toBe(1);
    expect(orders.map((o) => o.number)).toEqual(orders.map((_, i) => orders[0].number + i));
  });

  it("gets nothing before the calendars are read", async () => {
    const real = google.getMockImplementation()!;
    google.mockImplementation(() => new Promise(() => {}));
    const scope = await started();
    await run(() => scopeBind(scheduleAsked, { scope })({}));
    expect(sent()).toEqual([]);
    google.mockImplementation(real);
  });
});

describe("what could not be read for the small windows", () => {
  const BUSY: AppError = { kind: "google", status: 503, message: "busy" };
  const GONE: AppError = { kind: "google", status: 404, message: "gone" };

  it("is told, with no events, when the calendars did not load", async () => {
    refused["work@x"] = GONE;
    const scope = opened();
    void allSettled(windowsShown, { scope, params: SHOWN });
    await run(() => scopeBind(appStarted, { scope })());
    expect(last()).toMatchObject({ calendars: null, events: null, failed: true });
    refused = {};
    await run(() => scopeBind(refreshRequested, { scope })());
    expect(last().failed).toBe(false);
    expect(titles(last().events)).toEqual(["Dinner", "Standup"]);
  });

  it("is told when an account with no earlier calendars does not answer for a while", async () => {
    signedIn.accounts = ["work@x", "home@x"];
    refused["home@x"] = BUSY;
    await started();
    expect(last().failed).toBe(true);
    expect(titles(last().events)).toEqual(["Dinner", "Standup"]);
  });

  it("keeps the events of a calendar refused for a while and says so; one refused for good goes without a word", async () => {
    const scope = await started();
    refused.team = BUSY;
    await run(() => scopeBind(refreshRequested, { scope })());
    expect(last().failed).toBe(true);
    expect(titles(last().events)).toEqual(["Dinner", "Standup"]);
    refused.team = GONE;
    await run(() => scopeBind(refreshRequested, { scope })());
    expect(last().failed).toBe(false);
    expect(titles(last().events)).toEqual(["Dinner"]);
  });

  it("is told when no calendar answers for these days", async () => {
    refused.coming = BUSY;
    await started();
    expect(last()).toMatchObject({ events: null, failed: true });
  });

  it("checks the sign-in when Google no longer takes it, for one calendar or for all; not when Google is busy", async () => {
    const scope = await started(SHOWN, undefined, FAR);
    const lost = vi.fn();
    createWatch({ unit: sessionLost, scope, fn: lost });
    for (const [what, error, times] of [["coming", BUSY, 0], ["team coming", BUSY, 0], ["coming", { kind: "not_signed_in", message: "" }, 1], ["team coming", { kind: "not_signed_in", message: "" }, 1]] as const) {
      lost.mockClear();
      refused = { [what]: error };
      await run(() => scopeBind(refreshRequested, { scope })());
      expect([what, error.kind, lost.mock.calls.length]).toEqual([what, error.kind, times]);
    }
  });

  it("does not check the sign-in when nothing was read yet and Google is busy", async () => {
    refused.coming = BUSY;
    const scope = await started(HIDDEN);
    const lost = vi.fn();
    createWatch({ unit: sessionLost, scope, fn: lost });
    await run(() => scopeBind(windowsShown, { scope })(SHOWN));
    expect(last().failed).toBe(true);
    expect(lost).not.toHaveBeenCalled();
  });

  it("carries the age of the saved data", async () => {
    const scope = await started();
    const off = onConnectionChange(scopeBind(connectionChanged, { scope }));
    const down: AppError = { kind: "network", message: "offline" };
    refused = { "work@x": down, team: down, home: down };
    vi.setSystemTime(+NOW + 60_000);
    await run(() => scopeBind(refreshRequested, { scope })());
    expect(last()).toMatchObject({ offlineSince: +NOW, calendarsSavedAt: +NOW, eventsSavedAt: +NOW });
    off();
  });
});

describe("a start without a network", () => {
  const down: AppError = { kind: "network", message: "offline" };
  const offlineAt = async (now: Date) => {
    vi.setSystemTime(now);
    refused = { "work@x": down, team: down, home: down };
    forget();
    await started(SHOWN, undefined, now);
  };
  /** what an earlier version saved, or this one for another window */
  const save = (calendar: string, { start, end }: DateRange, list: Raw[], when: Date) => {
    const query = { singleEvents: "true", orderBy: "startTime", timeMin: start.toISOString(), timeMax: end.toISOString(), maxResults: "2500" };
    remember(`work@x|${cacheKey(`/calendar/v3/calendars/${calendar}/events`, query)}`, { items: list }, +when);
  };
  const today = startOfDay(NOW);
  const grid = gridOf(startOfMonth(NOW));
  const listed = () => remember("work@x|/calendar/v3/users/me/calendarList?minAccessRole=reader", { items: [{ id: "team", summary: "team", selected: true, accessRole: "owner" }] }, +NOW);

  it("on the next day shows what the saved answer has of the days, and says that it is not all", async () => {
    events.home.push(raw("In the grid", at(1)), raw("The last day", at(25, 11)));
    await started();
    await offlineAt(new Date(+NOW + DAY));
    expect(titles(last().events)).toEqual(["Dinner", "In the grid", "Standup", "The last day"]);
    expect(last()).toMatchObject({ failed: true, eventsSavedAt: +NOW });
  });

  it("after an update shows the days and the grid that version 0.20.7 saved apart, each event once", async () => {
    const [past, trip, late] = [raw("Past", at(1)), raw("Trip", at(10), { end: { dateTime: at(13).toISOString() } }), raw("Late", at(20, 11))];
    listed();
    save("team", grid, [past, trip], NOW);
    save("team", comingDays(today), [trip, late], new Date(+NOW + 1000));
    await offlineAt(new Date(+NOW + 60_000));
    expect(titles(last().events)).toEqual(["Late", "Past", "Trip"]);
    expect(last()).toMatchObject({ failed: false, eventsSavedAt: +NOW });
  });

  it("does not take an answer saved while the clock of the computer was ahead for the newest", async () => {
    listed();
    for (const [ahead, other] of [[grid, comingDays(today)], [comingDays(today), grid]]) {
      save("team", ahead, [raw("meeting", at(12))], new Date(+NOW + 2 * DAY));
      save("team", other, [raw("meeting", new Date(2026, 10, 12, 15))], NOW);
      await offlineAt(new Date(+NOW + 60_000));
      expect(received(JSON.parse(JSON.stringify(last()))).events?.map((e) => e.start.getHours())).toEqual([15]);
    }
  });

  it("takes each day from the newest answer that has it", async () => {
    listed();
    save("team", grid, [raw("meeting", at(12)), raw("Past", at(1))], new Date(+NOW - 20 * DAY));
    save("team", comingDays(today), [raw("meeting", new Date(2026, 10, 12, 15))], NOW);
    await offlineAt(new Date(+NOW + 60_000));
    expect(received(JSON.parse(JSON.stringify(last()))).events?.map((e) => [e.title, e.start.getHours()]).sort()).toEqual([["Past", 12], ["meeting", 15]]);
  });

  it.each([["before today, too", { start: grid.start, end: addDays(grid.start, 7) }], ["of today on alone", null]])("shows the days %s, when the days between them were not saved", async (_, before) => {
    listed();
    if (before) save("team", before, [raw("Past", new Date(+before.start + DAY))], NOW);
    save("team", { start: today, end: addDays(today, 30) }, [raw("Soon", at(12))], NOW);
    await offlineAt(new Date(+NOW + 60_000));
    expect(titles(last().events)).toEqual(["Soon"]);
    expect(last().failed).toBe(true);
  });

  it("has an event once, at the time the newer answer gives, though an older one has it on another day", async () => {
    listed();
    save("team", grid, [raw("moved", at(12))], NOW);
    save("team", { ...comingDays(today), end: addDays(today, 60) }, [raw("moved", at(20, 11)), raw("Late", at(20, 11))], new Date(+NOW - DAY));
    await offlineAt(new Date(+NOW + 60_000));
    expect(received(JSON.parse(JSON.stringify(last()))).events?.map((e) => [e.title, e.start]).sort()).toEqual([["Late", at(20, 11)], ["moved", at(12)]]);
    expect(last().failed).toBe(false);
  });

  describe("an event over the days of two answers", () => {
    const long = (from: Date, to: Date): Raw => ({ ...raw("Trip", from), end: { dateTime: to.toISOString() } });
    const [older, newer] = [new Date(+NOW - DAY), NOW];
    const early = { start: grid.start, end: addDays(today, 5) };
    const late = { start: today, end: addDays(today, 60) };
    const shown = async (saved: [DateRange, Raw[], Date][]) => {
      listed();
      saved.forEach(([period, list, when]) => save("team", period, list, when));
      await offlineAt(new Date(+NOW + 60_000));
      return received(JSON.parse(JSON.stringify(last()))).events?.map((e) => [e.title, e.start.getDate(), e.end.getDate()]);
    };
    const trip = long(at(10), at(13));

    it.each([
      ["is gone when the newer one of the later days has it no more", [[early, [trip], older], [late, [], newer]], []],
      ["is gone when the newer one of the earlier days has it no more", [[late, [long(at(15), at(18))], older], [early, [], newer]], []],
      ["is where the newer one has it, within its days", [[early, [trip], older], [late, [long(at(20), at(22))], newer]], [["Trip", 20, 22]]],
      ["is where the newer one has it, over the edge of its days", [[early, [long(at(10), at(12))], older], [late, [trip], newer]], [["Trip", 10, 13]]],
      ["stays when it is only in days the newer one does not have", [[early, [long(at(8), at(10))], older], [late, [], newer]], [["Trip", 8, 10]]],
      ["stays when it ends as the newer one begins", [[early, [long(at(8), today)], older], [late, [], newer]], [["Trip", 8, 11]]],
      ["stays when it begins as the newer one ends", [[late, [long(early.end, at(18))], older], [early, [], newer]], [["Trip", 16, 18]]],
      ["stays when only an older one of its days does not have it", [[early, [trip], newer], [late, [], older]], [["Trip", 10, 13]]],
    ] as [string, [DateRange, Raw[], Date][], unknown[]][])("%s", async (_, saved, expected) => {
      expect(await shown(saved)).toEqual(expected);
    });
  });

  it("does not take a page of an answer for all of it, but an older whole one", async () => {
    listed();
    save("team", { start: today, end: addDays(today, 30) }, [raw("Whole", at(13))], new Date(+NOW - DAY));
    const { start, end } = comingDays(today);
    const query = { singleEvents: "true", orderBy: "startTime", timeMin: start.toISOString(), timeMax: end.toISOString(), maxResults: "2500" };
    remember(`work@x|${cacheKey("/calendar/v3/calendars/team/events", query)}`, { items: [raw("A page", at(12))], nextPageToken: "2" }, +NOW);
    await offlineAt(new Date(+NOW + 60_000));
    expect(titles(last().events)).toEqual(["Whole"]);
  });

  it.each([
    ["later ones", { start: addDays(today, 2), end: addDays(today, 60) }],
    ["those before today", { start: grid.start, end: today }],
  ])("shows no events, only that they did not load, when only %s were saved", async (_, period) => {
    listed();
    save("team", period, [raw("Another day", at(20)), raw("Past", at(2))], NOW);
    await offlineAt(new Date(+NOW + 60_000));
    expect(last()).toMatchObject({ events: null, failed: true });
  });
});

describe("a retry", () => {
  const BUSY: AppError = { kind: "google", status: 503, message: "busy" };

  it("comes with growing delays when only the small windows wait for Google, and starts over once they have their events", async () => {
    const waits: number[] = [];
    refused.coming = BUSY;
    const scope = await started(SHOWN, (ms) => void waits.push(ms), FAR);
    expect(waits).toEqual([5_000, 15_000, 60_000]);
    refused = {};
    await run(() => scopeBind(refreshRequested, { scope })());
    refused.coming = BUSY;
    await run(() => scopeBind(refreshRequested, { scope })());
    expect(waits.slice(3)).toEqual([5_000, 15_000, 60_000]);
  });

  it("goes on growing while the calendar on screen fails and the small windows have their events", async () => {
    const waits: number[] = [];
    const scope = await started(SHOWN, (ms) => void waits.push(ms), FAR);
    refused = { other: BUSY };
    await run(() => scopeBind(refreshRequested, { scope })());
    expect(waits).toEqual([5_000, 15_000, 60_000]);
  });

  it("waits for the end of the pause that refused the small windows", async () => {
    const waits: number[] = [];
    refused.coming = { kind: "paused", message: "too many requests", retryIn: 90_000 };
    await started(SHOWN, (ms) => {
      waits.push(ms);
      refused = {};
    }, FAR);
    expect(waits).toEqual([90_000]);
  });

  it("waits for the end of the pause of a single calendar too", async () => {
    const waits: number[] = [];
    refused["team coming"] = { kind: "paused", message: "too many requests", retryIn: 90_000 };
    await started(SHOWN, (ms) => {
      waits.push(ms);
      refused = {};
    }, FAR);
    expect(waits).toEqual([90_000]);
  });

  it("comes when only the small windows were given saved data", async () => {
    const waits: number[] = [];
    const scope = await started(SHOWN, (ms) => void waits.push(ms), FAR);
    refused.coming = { kind: "network", message: "offline" };
    await run(() => scopeBind(refreshRequested, { scope })());
    expect(waits).toEqual([5_000, 15_000, 60_000]);
  });

  it("starts over once the calendar on screen loads, while the small windows had their events all along", async () => {
    const waits: number[] = [];
    const scope = await started(SHOWN, (ms) => void waits.push(ms), FAR);
    for (let i = 0; i < 2; i++) {
      refused = { other: BUSY };
      await run(() => scopeBind(refreshRequested, { scope })());
      refused = {};
      await run(() => scopeBind(refreshRequested, { scope })());
    }
    expect(waits).toEqual([5_000, 15_000, 60_000, 5_000, 15_000, 60_000]);
  });

  it("does not start over when the small windows have their events and the calendar on screen does not", async () => {
    const waits: number[] = [];
    refused = { other: BUSY, coming: BUSY };
    const scope = await started(SHOWN, (ms) => {
      waits.push(ms);
      delete refused.coming;
    }, FAR);
    await run(() => scopeBind(refreshRequested, { scope })());
    expect(waits).toEqual([5_000, 15_000, 60_000]);
  });

  it("starts over for the small windows while the calendar on screen is refused for good", async () => {
    const waits: number[] = [];
    refused.other = { kind: "google", status: 403, message: "" };
    const scope = await started(SHOWN, (ms) => void waits.push(ms), FAR);
    expect(waits).toEqual([]);
    for (let i = 0; i < 2; i++) {
      refused.coming = BUSY;
      await run(() => scopeBind(refreshRequested, { scope })());
      delete refused.coming;
      await run(() => scopeBind(refreshRequested, { scope })());
    }
    expect(waits).toEqual([5_000, 15_000, 60_000, 5_000, 15_000, 60_000]);
  });

  it("is not for events no window shows any more", async () => {
    const waits: number[] = [];
    refused.coming = BUSY;
    const scope = await started(SHOWN, (ms) => void waits.push(ms), FAR);
    waits.length = 0;
    await run(() => scopeBind(windowsShown, { scope })(HIDDEN));
    // the calendar on screen loads: the count of the retries starts over
    await run(() => scopeBind(refreshRequested, { scope })());
    refused = { other: BUSY };
    await run(() => scopeBind(refreshRequested, { scope })());
    expect(waits).toEqual([5_000, 15_000, 60_000]);
  });
});

describe("a sign-out", () => {
  it("of an account takes its events, calendars and saved age away at once", async () => {
    signedIn.accounts = ["work@x", "home@x"];
    const scope = await started();
    expect(last().accounts).toEqual(["work@x", "home@x"]);
    signedIn.accounts = ["work@x"];
    await run(() => void scopeBind(signOutFx, { scope })("home@x"));
    expect(last().accounts).toEqual(["work@x"]);
    expect(last().calendars?.map((c) => c.account)).toEqual(["work@x", "work@x"]);
    expect(last().events?.map((e) => e.account)).toEqual(["work@x", "work@x"]);
  });

  it("does not let an answer or a failure from before it cover what was read after it", async () => {
    const busy: AppError = { kind: "google", status: 503, message: "busy" };
    for (const before of [{}, { coming: busy }] as Record<string, AppError>[]) {
      signedIn.accounts = BOTH;
      events.team = [raw("Old", at(12))];
      const scope = await started(HIDDEN);
      const { answer, freed } = held();
      refused = before;
      await run(() => scopeBind(windowsShown, { scope })(SHOWN));
      freed();
      refused = {};
      events.team = [raw("New", at(12))];
      signedIn.accounts = ["work@x"];
      await run(() => void scopeBind(signOutFx, { scope })("home@x"));
      await run(answer);
      expect(titles(last().events)).toEqual(["Dinner", "New"]);
      expect(last().failed).toBe(false);
    }
  });

  it("takes away the age of the saved data of that account only", async () => {
    signedIn.accounts = BOTH;
    const scope = await started();
    const down: AppError = { kind: "network", message: "offline" };
    refused = { "home@x coming": down };
    vi.setSystemTime(+NOW + 60_000);
    await run(() => scopeBind(refreshRequested, { scope })());
    refused = { "work@x coming": down, "home@x coming": down };
    await run(() => scopeBind(refreshRequested, { scope })());
    expect(last().eventsSavedAt).toBe(+NOW);
    const { answer } = held();
    signedIn.accounts = ["work@x"];
    await run(() => void scopeBind(signOutFx, { scope })("home@x"));
    expect(last()).toMatchObject({ accounts: ["work@x"], eventsSavedAt: +NOW + 60_000 });
    signedIn.accounts = [];
    await run(() => void scopeBind(signOutFx, { scope })("work@x"));
    await run(answer);
  });

  it("of the only account sends no events, and the next one starts without its events, also those still on their way", async () => {
    const scope = await started();
    const { answer, freed } = held();
    await run(() => scopeBind(refreshRequested, { scope })());
    signedIn.accounts = [];
    forget();
    await run(() => void scopeBind(signOutFx, { scope })("work@x"));
    await run(answer);
    await run(() => scopeBind(scheduleAsked, { scope })({}));
    expect(sent().filter((s) => !s.accounts.length || s.events?.length)).toEqual([]);
    freed();
    signedIn.accounts = ["home@x"];
    const next = held();
    await run(() => scopeBind(appStarted, { scope })());
    expect(last()).toMatchObject({ accounts: ["home@x"], events: null });
    await run(next.answer);
    expect(titles(last().events)).toEqual(["Dinner", "Standup"]);
  });

  it("while no small window is shown leaves nothing of the account for a new sign-in to it", async () => {
    signedIn.accounts = BOTH;
    const scope = await started();
    await run(() => scopeBind(windowsShown, { scope })(HIDDEN));
    signedIn.accounts = ["work@x"];
    await run(() => void scopeBind(signOutFx, { scope })("home@x"));
    signedIn.accounts = BOTH;
    await run(() => scopeBind(appStarted, { scope })());
    expect(last().accounts).toEqual(BOTH);
    expect(last().events?.map((e) => e.account)).toEqual(["work@x", "work@x"]);
  });

  it("is not what an added account is: the events stay while its own are read", async () => {
    const scope = await started();
    forget();
    signedIn.accounts = BOTH;
    await run(() => scopeBind(appStarted, { scope })());
    expect(last().accounts).toEqual(BOTH);
    expect(sent().filter((s) => !s.events?.length || !s.calendars?.length)).toEqual([]);
  });
});

// @vitest-environment jsdom
// The small windows' model: the main window sends the calendars and events, only the accounts are read here
import { allSettled, fork, scopeBind, type Scope } from "effector";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { $offlineText, offlineText, savedDataText } from "@/model/connection";
import { localeChanged } from "@/model/locale";
import { fetchFeed, getAuthStatus, googleRequest } from "@/shared/api/bridge";
import { broadcast } from "@/shared/api/bus";
import { clearCache } from "@/shared/api/cache";
import { VISIBILITY_KEY } from "@/shared/api/calendar";
import { googleToRead } from "@/shared/api/google.test-utils";
import type { SharedSchedule } from "@/shared/api/schedule";
import type { AppError, AuthStatus, Calendar, CalendarEvent } from "@/shared/api/types";
import { setLang } from "@/shared/i18n";
import { addDays, monthGrid } from "@/shared/lib/date";
import { FEEDS_KEY, FEED_ACCOUNT } from "@/shared/lib/feeds";
import { HOLIDAYS_KEY } from "@/shared/lib/holidays";
import {
  $accounts,
  $calendars,
  $calendarsTried,
  $colors,
  $isCurrentMonth,
  $loadFailed,
  $loading,
  $month,
  $monthEvents,
  $now,
  $signedIn,
  $status,
  $statusUnread,
  $today,
  $upcoming,
  authChanged,
  minuteTicked,
  monthReset,
  monthShifted,
  monthShown,
  refreshRequested,
  scheduleAsked,
  scheduleShared,
  widgetStarted,
  windowShown,
} from "./model";
import { schedule } from "./schedule.test-utils";

vi.mock("@/shared/api/bridge", async (original) => ({ ...(await original()), getAuthStatus: vi.fn(), googleRequest: vi.fn(), fetchFeed: vi.fn() }));
const tauri = vi.hoisted(() => ({ on: true }));
vi.mock("@/shared/api/bus", async (original) => ({
  ...(await original()),
  broadcast: vi.fn(),
  get inTauri() {
    return tauri.on;
  },
}));

const ME = "me@example.com";
const OTHER = "other@example.com";
const TODAY = new Date(2026, 10, 11);

const calendar = (googleId: string, account = ME, over: Partial<Calendar> = {}): Calendar => ({
  id: `${account}\u0000${googleId}`, googleId, account, name: googleId, color: "#101010", textColor: "#ffffff",
  accessRole: "owner", primary: false, selected: true, defaultReminders: [], ...over,
});
const event = (title: string, start = new Date(2026, 10, 12, 10), account = ME, over: Partial<CalendarEvent> = {}): CalendarEvent => ({
  key: title, id: title, calendarId: calendar("team", account).id, account, title,
  start, end: new Date(+start + 3_600_000), allDay: false, recurring: false, ...over,
});
const status = (...accounts: string[]): AuthStatus => ({
  clientSource: "build",
  accounts: [ME, OTHER].map((email) => ({ email, signedIn: accounts.includes(email), features: [] })),
});
const titles = (list: { title: string }[]) => list.map((e) => e.title);
const authStatus = vi.mocked(getAuthStatus);
const asked = (name: string) => vi.mocked(broadcast).mock.calls.filter(([n]) => n === name).map(([, payload]) => payload);

beforeEach(() => {
  authStatus.mockResolvedValue(status(ME));
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 10, 11, 9));
});
afterEach(() => {
  tauri.on = true;
  vi.useRealTimers();
  vi.resetAllMocks();
  localStorage.clear();
});

const opened = (): Scope => fork({ values: [[$now, new Date(2026, 10, 11, 9)], [$today, TODAY], [$month, new Date(2026, 10, 1)]] });
const started = async (sent?: Partial<SharedSchedule>): Promise<Scope> => {
  const scope = opened();
  await allSettled(widgetStarted, { scope });
  if (sent) await allSettled(scheduleShared, { scope, params: schedule({ accounts: [ME], ...sent }) });
  return scope;
};
const now = (scope: Scope) => ({
  calendars: scope.getState($calendars).map((c) => c.name),
  upcoming: titles(scope.getState($upcoming)),
  dots: titles(scope.getState($monthEvents)),
});

describe("calendars and events of a small window", () => {
  it("are the ones the main window sends, nothing is read from Google", async () => {
    const scope = await started({ calendars: [calendar("team", ME, { color: "#abcdef" })], events: [event("Standup")] });
    expect(now(scope)).toEqual({ calendars: ["team"], upcoming: ["Standup"], dots: ["Standup"] });
    expect(scope.getState($colors)).toEqual({ [calendar("team").id]: "#abcdef" });
    for (const fire of [refreshRequested, authChanged, scheduleAsked, windowShown]) await allSettled(fire, { scope });
    await allSettled(minuteTicked, { scope, params: new Date(2026, 10, 12, 0, 1) });
    expect(googleRequest).not.toHaveBeenCalled();
  });

  it("list the 45 days from today; the dots are of the whole grid and of the month turned to", async () => {
    const events = [
      event("Yesterday", new Date(2026, 10, 10, 10)),
      event("This morning", new Date(2026, 10, 11, 1)),
      event("Day 45", addDays(TODAY, 44)),
      event("Day 46", addDays(TODAY, 45)),
    ];
    const scope = await started({ events, monthEvents: [event("February", new Date(2027, 1, 3))] });
    expect(titles(scope.getState($upcoming))).toEqual(["This morning", "Day 45"]);
    expect(titles(scope.getState($monthEvents))).toEqual([...titles(events), "February"]);
    await allSettled(minuteTicked, { scope, params: new Date(2026, 10, 12, 0, 1) });
    expect(titles(scope.getState($upcoming))).toEqual(["Day 45", "Day 46"]);
  });

  it("are of the message sent last, though two sent at once came in the other order; a main window started again counts anew", async () => {
    const scope = await started({ events: [event("without a number")] });
    const comes = async (title: string, run: number, number: number) => {
      await allSettled(scheduleShared, { scope, params: schedule({ accounts: [ME], events: [event(title)], order: { run, number } }) });
      return now(scope).upcoming;
    };
    expect(await comes("first", 5, 1)).toEqual(["first"]);
    expect(await comes("newer", 5, 3)).toEqual(["newer"]);
    expect(await comes("older", 5, 2)).toEqual(["newer"]);
    expect(await comes("next", 5, 4)).toEqual(["next"]);
    expect(await comes("started again", 2, 1)).toEqual(["started again"]);
  });

  it("of another month are asked for again once the main window has started again; those of the current one need no asking", async () => {
    const scope = await started();
    await allSettled(monthShown, { scope });
    const comes = (run: number, number: number) =>
      allSettled(scheduleShared, { scope, params: schedule({ accounts: [ME], events: [], order: { run, number } }) });
    await comes(1, 1);
    vi.mocked(broadcast).mockClear();
    await comes(2, 1);
    expect(asked("events-asked")).toEqual([]);
    await allSettled(monthShifted, { scope, params: 1 });
    vi.mocked(broadcast).mockClear();
    await comes(2, 2);
    expect(asked("events-asked")).toEqual([]);
    await comes(3, 1);
    expect(asked("events-asked")).toEqual([{ month: "2026-12-01" }]);
  });

  it("are loading until the main window has read them", async () => {
    const scope = await started();
    const state = () => [$calendarsTried, $loading, $loadFailed].map((store) => scope.getState(store));
    expect(state()).toEqual([false, true, false]);
    await allSettled(scheduleShared, { scope, params: schedule({ accounts: [ME], events: null }) });
    expect(state()).toEqual([true, true, false]);
    await allSettled(scheduleShared, { scope, params: schedule({ accounts: [ME] }) });
    expect(state()).toEqual([true, false, false]);
    await allSettled(scheduleShared, { scope, params: schedule({ accounts: [ME], calendars: null, events: null, failed: true }) });
    expect(state()).toEqual([true, false, true]);
    expect(scope.getState($calendars)).toEqual([]);
  });

  it("are not loading while nobody is signed in", async () => {
    authStatus.mockResolvedValue(status());
    const scope = await started();
    expect(scope.getState($loading)).toBe(false);
  });

  it("that came before the accounts were read show once they are", async () => {
    const scope = opened();
    await allSettled(scheduleShared, { scope, params: schedule({ accounts: [ME], events: [event("Standup")] }) });
    expect(now(scope).upcoming).toEqual([]);
    expect(authStatus).not.toHaveBeenCalled();
    await allSettled(widgetStarted, { scope });
    expect(now(scope).upcoming).toEqual(["Standup"]);
  });
});

describe("what a small window asks the main one", () => {
  it("is what it has, once the window listens and after a read of the accounts; the month only for the grid", async () => {
    const scope = await started();
    vi.mocked(broadcast).mockClear();
    await allSettled(scheduleAsked, { scope });
    await allSettled(authChanged, { scope });
    expect(asked("events-asked")).toEqual([{ month: undefined }, { month: undefined }]);
    await allSettled(monthShown, { scope });
    await allSettled(scheduleAsked, { scope });
    expect(asked("events-asked").at(-1)).toEqual({ month: "2026-11-01" });
    expect(asked("refresh-asked")).toEqual([]);
  });

  it("is to read again only after a click on what did not load", async () => {
    const scope = await started({ failed: true });
    await allSettled(refreshRequested, { scope });
    expect(asked("refresh-asked")).toHaveLength(1);
    await allSettled(windowShown, { scope });
    expect(asked("refresh-asked")).toHaveLength(1);
  });

  it("is the month paged to; quick steps ask only for the one they stop on", async () => {
    const scope = await started();
    await allSettled(monthShown, { scope });
    vi.mocked(broadcast).mockClear();
    await allSettled(monthShifted, { scope, params: 1 });
    expect(asked("events-asked")).toEqual([{ month: "2026-12-01" }]);
    const shift = scopeBind(monthShifted, { scope });
    shift(1);
    shift(1);
    await allSettled(scope);
    expect(asked("events-asked")).toEqual([{ month: "2026-12-01" }, { month: "2027-02-01" }]);
  });
});

describe("the month of the grid", () => {
  it("arrows page it, the title brings the current one back, and so does a new day", async () => {
    const scope = await started();
    const month = () => scope.getState($month);
    await allSettled(monthShifted, { scope, params: -1 });
    expect(month()).toEqual(new Date(2026, 9, 1));
    expect(scope.getState($isCurrentMonth)).toBe(false);
    await allSettled(monthReset, { scope });
    expect(month()).toEqual(new Date(2026, 10, 1));
    expect(scope.getState($isCurrentMonth)).toBe(true);
    await allSettled(monthShifted, { scope, params: 1 });
    await allSettled(minuteTicked, { scope, params: new Date(2026, 10, 11, 9, 1) });
    expect(month()).toEqual(new Date(2026, 11, 1));
    await allSettled(minuteTicked, { scope, params: new Date(2026, 10, 12, 0, 1) });
    expect(month()).toEqual(new Date(2026, 10, 1));
  });
});

describe("the accounts of a small window", () => {
  const both = { accounts: [ME, OTHER], calendars: [calendar("team"), calendar("home", OTHER), calendar("feed", FEED_ACCOUNT)] };
  const ofBoth = [event("Mine"), event("Theirs", undefined, OTHER), event("Match", undefined, FEED_ACCOUNT)];

  it("signed out here lose their calendars and events at once, before the main window sends anything", async () => {
    authStatus.mockResolvedValue(status(ME, OTHER));
    const scope = await started({ ...both, events: ofBoth, monthEvents: [event("Later", undefined, OTHER)] });
    expect(now(scope)).toEqual({ calendars: ["team", "home", "feed"], upcoming: ["Mine", "Theirs", "Match"], dots: ["Mine", "Theirs", "Match", "Later"] });
    authStatus.mockResolvedValue(status(ME));
    await allSettled(authChanged, { scope });
    expect(now(scope)).toEqual({ calendars: ["team", "feed"], upcoming: ["Mine", "Match"], dots: ["Mine", "Match"] });
  });

  it("keep a meeting shown in the copy of an account signed out, while a signed-in one has it too", async () => {
    const copy = { calendarId: calendar("home", OTHER).id } as NonNullable<CalendarEvent["alsoIn"]>[number];
    const scope = await started({ ...both, events: [event("Shared", undefined, "gone@example.com", { alsoIn: [copy, { ...copy, calendarId: calendar("team").id }] }), event("Not mine", undefined, OTHER, { alsoIn: [copy] })] });
    expect(now(scope).upcoming).toEqual(["Shared"]);
  });

  it("all signed out leave nothing, also for the next sign-in", async () => {
    const scope = await started({ events: [event("Mine")], failed: true, offlineSince: 1, calendarsSavedAt: 2, eventsSavedAt: 3, monthSavedAt: 4 });
    await allSettled(monthShown, { scope });
    authStatus.mockResolvedValue(status());
    await allSettled(authChanged, { scope });
    expect(now(scope)).toEqual({ calendars: [], upcoming: [], dots: [] });
    expect([$signedIn, $calendarsTried, $loadFailed, $offlineText].map((store) => scope.getState(store as typeof $signedIn))).toEqual([false, false, false, null]);
    authStatus.mockResolvedValue(status(ME));
    await allSettled(authChanged, { scope });
    expect(now(scope).upcoming).toEqual([]);
    expect(scope.getState($loading)).toBe(true);
  });

  it("without an OAuth client are not signed in", async () => {
    authStatus.mockResolvedValue({ ...status(ME), clientSource: "none" });
    expect((await started()).getState($accounts)).toEqual([]);
  });

  it("of another session are not mixed with these: their message shows nothing", async () => {
    const scope = await started({ events: [event("Mine")] });
    await allSettled(scheduleShared, { scope, params: schedule({ accounts: ["demo"], events: [event("Example", undefined, "demo")] }) });
    expect(now(scope).upcoming).toEqual([]);
    expect(scope.getState($calendarsTried)).toBe(false);
  });

  it("are read again when the main window has others, once for each message, also when they stay the same", async () => {
    const scope = await started();
    authStatus.mockClear();
    await allSettled(scheduleShared, { scope, params: schedule({ accounts: [ME] }) });
    expect(authStatus).not.toHaveBeenCalled();
    await allSettled(scheduleShared, { scope, params: schedule({ ...both, events: ofBoth }) });
    expect(authStatus).toHaveBeenCalledTimes(1);
    expect(now(scope).upcoming).toEqual(["Mine", "Match"]);
    authStatus.mockResolvedValue(status(ME, OTHER));
    await allSettled(scheduleShared, { scope, params: schedule({ ...both, events: ofBoth }) });
    expect(authStatus).toHaveBeenCalledTimes(2);
    expect(scope.getState($accounts)).toEqual([ME, OTHER]);
    expect(now(scope).upcoming).toEqual(["Mine", "Theirs", "Match"]);
  });

  it("that could not be read are read again at a click, on a show and at the next minute, and not once they are known", async () => {
    const locked: AppError = { kind: "unavailable", message: "locked" };
    const scope = await started();
    const retries = [
      () => allSettled(refreshRequested, { scope }),
      () => allSettled(windowShown, { scope }),
      () => allSettled(minuteTicked, { scope, params: new Date() }),
    ];
    for (const retry of retries) {
      authStatus.mockRejectedValue(locked);
      await allSettled(authChanged, { scope });
      expect(scope.getState($statusUnread)).toBe(true);
      expect(scope.getState($status)).toEqual(status(ME));
      authStatus.mockClear().mockResolvedValue(status(ME));
      await retry();
      expect(authStatus).toHaveBeenCalledTimes(1);
      expect(scope.getState($statusUnread)).toBe(false);
      await retry();
      expect(authStatus).toHaveBeenCalledTimes(1);
    }
  });
});

describe("the age of the data in a small window", () => {
  const at = +new Date(2026, 10, 11, 8);

  it("is the one the main window shows, until fresh data comes", async () => {
    const scope = await started({ offlineSince: at });
    const text = () => scope.getState($offlineText);
    expect(text()).toBe(offlineText(at));
    await allSettled(scheduleShared, { scope, params: schedule({ accounts: [ME], calendarsSavedAt: at }) });
    expect(text()).toBe(savedDataText(at));
    await allSettled(scheduleShared, { scope, params: schedule({ accounts: [ME], eventsSavedAt: at }) });
    expect(text()).toBe(savedDataText(at));
    await allSettled(scheduleShared, { scope, params: schedule({ accounts: [ME] }) });
    expect(text()).toBeNull();
  });

  it("counts the month the widget is turned to, the older of the two; the tray agenda shows no month", async () => {
    const scope = await started({ eventsSavedAt: at + 3_600_000, monthSavedAt: at });
    expect(scope.getState($offlineText)).toBe(savedDataText(at + 3_600_000));
    await allSettled(monthShown, { scope });
    expect(scope.getState($offlineText)).toBe(savedDataText(at));
    await allSettled(scheduleShared, { scope, params: schedule({ accounts: [ME], monthSavedAt: at }) });
    expect(scope.getState($offlineText)).toBe(savedDataText(at));
  });
});

describe("in a browser, where no main window answers", () => {
  const { listCalendars, listEvents, request } = googleToRead();
  beforeEach(() => {
    tauri.on = false;
    clearCache();
    vi.mocked(googleRequest).mockImplementation(request as typeof googleRequest);
    listCalendars.mockResolvedValue([calendar("team"), calendar("home")]);
    listEvents.mockImplementation(async (id) => {
      const [account, name] = id.split("\u0000");
      return [event(`from ${name}`, undefined, account, { calendarId: id })];
    });
  });
  const ranges = () => listEvents.mock.calls.map(([, range]) => [range.start, range.end]);

  it("the window reads the calendars switched on and their events itself, and again at a refresh", async () => {
    localStorage.setItem(VISIBILITY_KEY, JSON.stringify({ [calendar("home").id]: false }));
    const scope = await started();
    expect(now(scope)).toEqual({ calendars: ["team"], upcoming: ["from team"], dots: ["from team"] });
    expect(scope.getState($loadFailed)).toBe(false);
    expect(ranges()).toEqual([[monthGrid(TODAY)[0], addDays(TODAY, 45)]]);
    await allSettled(refreshRequested, { scope });
    expect(listEvents).toHaveBeenCalledTimes(2);
    expect(asked("events-asked")).toEqual([]);
  });

  it("with holidays and subscriptions, and none of them beside the examples", async () => {
    localStorage.setItem(HOLIDAYS_KEY, JSON.stringify("US"));
    localStorage.setItem(FEEDS_KEY, JSON.stringify([{ id: "f", url: "https://x/y.ics", name: "Matches", color: "#123456" }]));
    const scope = await started();
    expect(now(scope).calendars).toHaveLength(4);
    expect(now(scope).calendars.at(-1)).toBe("Matches");

    authStatus.mockResolvedValue({ clientSource: "none", accounts: [{ email: "demo", signedIn: true, features: [] }] });
    listCalendars.mockResolvedValue([calendar("sample", "demo")]);
    expect(now(await started()).calendars).toEqual(["sample"]);
  });

  it("the month of the grid is read too, and a calendar that fails for a while is told", async () => {
    listEvents.mockImplementation(async (id) => {
      if (id === calendar("home").id) throw { kind: "google", status: 503, message: "busy" };
      return [event("Standup")];
    });
    const scope = opened();
    await allSettled(monthShown, { scope });
    await allSettled(widgetStarted, { scope });
    expect(scope.getState($loadFailed)).toBe(true);
    const grid = monthGrid(TODAY);
    expect(ranges()).toContainEqual([grid[0], addDays(grid[41], 1)]);
  });

  it("they are read again in another language: the holidays have their names in it", async () => {
    localStorage.setItem(HOLIDAYS_KEY, JSON.stringify("PL"));
    const scope = await started();
    const holidays = () => scope.getState($calendars).at(-1)?.googleId;
    setLang("de");
    await allSettled(localeChanged, { scope });
    expect(holidays()).toMatch(/^de\.polish/);
    setLang("ru");
  });

  it("nothing is read while nobody is signed in", async () => {
    localStorage.setItem(FEEDS_KEY, JSON.stringify([{ id: "f", url: "https://x/y.ics", name: "Matches", color: "#123456" }]));
    authStatus.mockResolvedValue(status());
    await started();
    expect(googleRequest).not.toHaveBeenCalled();
    expect(fetchFeed).not.toHaveBeenCalled();
  });
});



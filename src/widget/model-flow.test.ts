// @vitest-environment jsdom
// The widget model end to end on mocked Google requests: sign-in status → calendars → nearest events and month dots
import { allSettled, fork, type Scope } from "effector";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { $cachedCalendarsAt } from "../model/connection";
import { localeChanged } from "../model/locale";
import { getAuthStatus } from "../shared/api/bridge";
import { VISIBILITY_KEY, listAllCalendars, listEvents } from "../shared/api/calendar";
import { forgetFeeds } from "../shared/api/feeds";
import type { AppError, AuthStatus, Calendar, CalendarEvent } from "../shared/api/types";
import { addDays, addMonths, monthGrid, startOfDay, startOfMonth } from "../shared/lib/date";
import { FEEDS_KEY } from "../shared/lib/feeds";
import { setFormat, setLang, t } from "../shared/i18n";
import { HOLIDAYS_KEY } from "../shared/lib/holidays";
import {
  $accounts,
  $calendars,
  $calendarsTried,
  $colors,
  $error,
  $loading,
  $monthEvents,
  $now,
  $signedIn,
  $status,
  $today,
  $upcoming,
  authChanged,
  fetchCalendarsFx,
  fetchMonthFx,
  fetchStatusFx,
  fetchUpcomingFx,
  minuteTicked,
  monthShifted,
  refreshRequested,
  monthShown,
  scheduleShown,
  widgetStarted,
  $month,
} from "./model";

vi.mock("../shared/api/bridge", async (original) => ({ ...(await original()), getAuthStatus: vi.fn() }));
vi.mock("../shared/api/feeds", async (original) => ({ ...(await original()), forgetFeeds: vi.fn() }));
vi.mock("../shared/api/calendar", async (original) => ({
  ...(await original()),
  listAllCalendars: vi.fn(),
  listEvents: vi.fn(),
}));

const ME = "me@example.com";
const OTHER = "old@example.com";

const calendar = (googleId: string, over: Partial<Calendar> = {}): Calendar => ({
  id: `${ME}\u0000${googleId}`,
  googleId,
  account: ME,
  name: googleId,
  color: `#${googleId.length}0${googleId.length}0${googleId.length}0`,
  textColor: "#ffffff",
  accessRole: "owner",
  primary: false,
  selected: true,
  defaultReminders: [],
  ...over,
});

const event = (title: string, calendarId = calendar("primary").id): CalendarEvent => ({
  key: title,
  id: title,
  calendarId,
  account: ME,
  title,
  start: new Date(2026, 10, 11, 10),
  end: new Date(2026, 10, 11, 11),
  allDay: false,
  recurring: false,
});

const status = (accounts: AuthStatus["accounts"], clientSource: AuthStatus["clientSource"] = "build"): AuthStatus => ({
  clientSource,
  accounts,
});
const signedIn = status([
  { email: ME, signedIn: true, features: [] },
  { email: OTHER, signedIn: false, features: [] },
]);

const error = (kind: AppError["kind"], message: string = kind): AppError => ({ kind, message });

const authStatus = vi.mocked(getAuthStatus);
const allCalendars = vi.mocked(listAllCalendars);
const events = vi.mocked(listEvents);

const titles = (list: CalendarEvent[]) => list.map((e) => e.title);

/** the status answers this from now on, and from the seventh read on fails: a loop ends as a failed test, not a hang */
const askingStopsAfterSix = (answer = signedIn) =>
  authStatus.mockImplementation(async () => {
    if (authStatus.mock.calls.length > 6) throw error("network");
    return answer;
  });

beforeEach(() => {
  authStatus.mockResolvedValue(signedIn);
  allCalendars.mockResolvedValue({ calendars: [calendar("primary")], failed: [], lost: [] });
  events.mockImplementation(async (id) => [event(`from ${id.split("\u0000")[1]}`, id)]);
});

afterEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
});

const started = async () => {
  const scope = fork();
  await allSettled(scheduleShown, { scope });
  await allSettled(monthShown, { scope });
  await allSettled(widgetStarted, { scope });
  return scope;
};

describe("calendars of the widget", () => {
  it("skips saved feeds and holidays until the OAuth client is restored", async () => {
    localStorage.setItem(FEEDS_KEY, JSON.stringify([{ id: "sport", url: "https://a.test/a.ics", name: "Sport", color: "#123456" }]));
    localStorage.setItem(HOLIDAYS_KEY, JSON.stringify("PL"));
    const example = calendar("sample", { account: "demo", id: "demo\u0000sample" });
    authStatus.mockResolvedValueOnce(status([{ email: "demo", signedIn: true, features: [] }], "none"));
    allCalendars.mockResolvedValueOnce({ calendars: [example], failed: [], lost: [] });
    const demo = await started();
    expect(demo.getState($calendars)).toEqual([example]);
    expect(events.mock.calls.map(([id]) => id)).toEqual([example.id, example.id]);
    const restored = await started();
    expect(restored.getState($calendars).map((c) => c.googleId)).toEqual(["primary", expect.stringContaining(".polish#holiday@"), "sport"]);
    expect(events.mock.calls.map(([id]) => id)).toContain(restored.getState($calendars).find((c) => c.feed)?.id);
  });

  it("are those of signed-in accounts, as enabled in the main window, with holidays and subscriptions", async () => {
    allCalendars.mockResolvedValue({
      calendars: [
        calendar("primary"),
        calendar("hidden-by-id"),
        calendar("hidden-by-google-id"),
        calendar("unselected", { selected: false }),
        calendar("shown-by-setting", { selected: false }),
      ],
      failed: [],
      lost: [],
    });
    localStorage.setItem(
      VISIBILITY_KEY,
      JSON.stringify({ [`${ME}\u0000hidden-by-id`]: false, "hidden-by-google-id": false, "shown-by-setting": true, "off-feed": false }),
    );
    localStorage.setItem(HOLIDAYS_KEY, JSON.stringify("PL"));
    localStorage.setItem(
      FEEDS_KEY,
      JSON.stringify([
        { id: "on-feed", url: "https://a.test/a.ics", name: "Sport", color: "#123456" },
        { id: "off-feed", url: "https://a.test/b.ics", name: "Hidden", color: "#654321" },
        { id: "broken" },
      ]),
    );
    const scope = await started();
    expect(allCalendars).toHaveBeenCalledWith([ME]);
    const list = scope.getState($calendars);
    expect(list.map((c) => c.googleId)).toEqual([
      "primary",
      "shown-by-setting",
      expect.stringContaining(".polish#holiday@"),
      "on-feed",
    ]);
    expect(list[2]).toMatchObject({ holiday: true, account: ME });
    expect(list[3]).toMatchObject({ feed: true, name: "Sport", color: "#123456" });
    expect(scope.getState($colors)).toEqual(Object.fromEntries(list.map((c) => [c.id, c.color])));
    expect(scope.getState($calendarsTried)).toBe(true);
  });

  it("have no holiday calendar without a country", async () => {
    const scope = await started();
    expect(scope.getState($calendars).map((c) => c.googleId)).toEqual(["primary"]);
  });

  it("are not asked for while nobody is signed in", async () => {
    for (const s of [status([{ email: ME, signedIn: false, features: [] }]), status([{ email: ME, signedIn: true, features: [] }], "none"), status([])]) {
      authStatus.mockResolvedValue(s);
      const scope = await started();
      expect(scope.getState($signedIn)).toBe(false);
      expect(scope.getState($accounts)).toEqual([]);
      expect(scope.getState($calendarsTried)).toBe(false);
    }
    expect(allCalendars).not.toHaveBeenCalled();
  });
});

describe("a late calendar list in the widget", () => {
  type Loaded = Awaited<ReturnType<typeof listAllCalendars>>;
  const held = () => {
    let answer!: (loaded: Loaded) => void;
    let refuse!: (e: AppError) => void;
    allCalendars.mockImplementationOnce(() => new Promise<Loaded>((ok, reject) => ((answer = ok), (refuse = reject))));
    return { answer: (loaded: Loaded) => answer(loaded), refuse: (e: AppError) => refuse(e) };
  };
  const googleIds = (scope: Scope) => scope.getState($calendars).map((c) => c.googleId);

  it("of an older refresh does not replace the newer list, its events or its cache time", async () => {
    const scope = await started();
    const older = held();
    allCalendars.mockResolvedValueOnce({ calendars: [calendar("newer")], failed: [], lost: [] });
    const first = allSettled(refreshRequested, { scope });
    const second = allSettled(refreshRequested, { scope });
    await vi.waitFor(() => expect(titles(scope.getState($upcoming))).toEqual(["from newer"]));
    older.answer({ calendars: [calendar("older")], failed: [], lost: [], cachedAt: { [ME]: 1 } });
    await Promise.all([first, second]);
    expect(googleIds(scope)).toEqual(["newer"]);
    expect(titles(scope.getState($upcoming))).toEqual(["from newer"]);
    expect(scope.getState($cachedCalendarsAt)).toBeNull();
  });

  it("failing after a newer one loaded shows no error", async () => {
    const scope = await started();
    const older = held();
    allCalendars.mockResolvedValueOnce({ calendars: [calendar("newer")], failed: [], lost: [] });
    const first = allSettled(refreshRequested, { scope });
    const second = allSettled(refreshRequested, { scope });
    await vi.waitFor(() => expect(googleIds(scope)).toEqual(["newer"]));
    older.refuse(error("not_signed_in", "late"));
    await Promise.all([first, second]);
    expect(scope.getState($error)).toBeNull();
    expect(authStatus).toHaveBeenCalledTimes(1);
  });

  it("arriving after a sign-out is not shown", async () => {
    const scope = await started();
    const late = held();
    const refresh = allSettled(refreshRequested, { scope });
    authStatus.mockResolvedValue(status([{ email: ME, signedIn: false, features: [] }]));
    await vi.waitFor(() => expect(allCalendars).toHaveBeenCalledTimes(2));
    const signOut = allSettled(authChanged, { scope });
    await vi.waitFor(() => expect(scope.getState($signedIn)).toBe(false));
    late.answer({ calendars: [calendar("late")], failed: [], lost: [], cachedAt: { [ME]: 1 } });
    await Promise.all([refresh, signOut]);
    expect(scope.getState($calendars)).toEqual([]);
    expect(scope.getState($calendarsTried)).toBe(false);
    expect(scope.getState($upcoming)).toEqual([]);
    expect(scope.getState($cachedCalendarsAt)).toBeNull();
  });
});

describe("events of the widget", () => {
  it("are the nearest 45 days from every calendar and the dots of the month grid", async () => {
    allCalendars.mockResolvedValue({ calendars: [calendar("primary"), calendar("team")], failed: [], lost: [] });
    const scope = await started();
    expect(scope.getState($status)).toEqual(signedIn);
    expect(scope.getState($accounts)).toEqual([ME]);
    expect(scope.getState($signedIn)).toBe(true);

    const today = scope.getState($today);
    const grid = monthGrid(scope.getState($month));
    expect(events.mock.calls.map(([id, range]) => [id.split("\u0000")[1], range])).toEqual([
      ["primary", { start: today, end: addDays(today, 45) }],
      ["team", { start: today, end: addDays(today, 45) }],
      ["primary", { start: grid[0], end: addDays(grid[41], 1) }],
      ["team", { start: grid[0], end: addDays(grid[41], 1) }],
    ]);
    expect(titles(scope.getState($upcoming))).toEqual(["from primary", "from team"]);
    expect(titles(scope.getState($monthEvents))).toEqual(["from primary", "from team"]);
    expect(scope.getState($error)).toBeNull();
  });

  it("keep the calendars that answered when others failed", async () => {
    allCalendars.mockResolvedValue({ calendars: [calendar("primary"), calendar("team"), calendar("sport")], failed: [], lost: [] });
    events.mockImplementation(async (id) => {
      if (!id.endsWith("primary")) throw error("network");
      return [event("kept", id)];
    });
    const scope = await started();
    expect(titles(scope.getState($upcoming))).toEqual(["kept"]);
    expect(scope.getState($error)).toBe(t.errors.calendarsFailed("team, sport"));
  });

  it("show a meeting both accounts were invited to once, as the main window does", async () => {
    const second = "second@example.com";
    authStatus.mockResolvedValue(
      status([
        { email: ME, signedIn: true, features: [] },
        { email: second, signedIn: true, features: [] },
      ]),
    );
    allCalendars.mockResolvedValue({
      calendars: [calendar("primary"), calendar("theirs", { id: `${second}\u0000theirs`, account: second })],
      failed: [],
      lost: [],
    });
    events.mockImplementation(async (id) => {
      const [account, googleId] = id.split("\u0000");
      return [{ ...event(`copy in ${googleId}`, id), account, iCalUID: "meeting" }];
    });
    const scope = await started();
    expect(titles(scope.getState($upcoming))).toEqual(["copy in primary"]);
    expect(scope.getState($upcoming)[0].alsoIn?.map((c) => c.calendarId)).toEqual([`${second}\u0000theirs`]);
    expect(titles(scope.getState($monthEvents))).toEqual(["copy in primary"]);
  });

  it("report the first error when every calendar failed", async () => {
    allCalendars.mockResolvedValue({ calendars: [calendar("primary"), calendar("team")], failed: [], lost: [] });
    events.mockImplementation(async (id) => {
      throw error("network", `down: ${id.split("\u0000")[1]}`);
    });
    const scope = await started();
    expect(scope.getState($error)).toBe("down: primary");
    expect(scope.getState($upcoming)).toEqual([]);
  });

  it("are empty, not an error, with no calendars", async () => {
    allCalendars.mockResolvedValue({ calendars: [], failed: [], lost: [] });
    const scope = await started();
    expect(scope.getState($upcoming)).toEqual([]);
    expect(scope.getState($error)).toBeNull();
    expect(events).not.toHaveBeenCalled();
  });
});

describe("errors in the widget", () => {
  it("show why the calendars did not load, and clear once events arrive", async () => {
    allCalendars.mockRejectedValueOnce(error("network", "offline"));
    const scope = await started();
    expect(scope.getState($error)).toBe("offline");
    expect(scope.getState($calendarsTried)).toBe(true);
    await allSettled(refreshRequested, { scope });
    expect(scope.getState($error)).toBeNull();
    expect(titles(scope.getState($upcoming))).toEqual(["from primary"]);
  });

  it("ask for the sign-in status again when Google no longer accepts the sign-in", async () => {
    const scope = await started();
    expect(authStatus).toHaveBeenCalledTimes(1);
    allCalendars.mockRejectedValueOnce(error("not_signed_in"));
    await allSettled(refreshRequested, { scope });
    expect(authStatus).toHaveBeenCalledTimes(2);

    // the app marks the account signed out by then: the widget takes that status
    events.mockRejectedValue(error("not_signed_in"));
    askingStopsAfterSix(status([{ email: ME, signedIn: false, features: [] }]));
    await allSettled(refreshRequested, { scope });
    expect(authStatus).toHaveBeenCalledTimes(3);
    expect(scope.getState($signedIn)).toBe(false);
  });

  describe("when Google refuses an account that still counts as signed in", () => {
    it("the calendars ask for the status once and load nothing again", async () => {
      const scope = await started();
      askingStopsAfterSix();
      allCalendars.mockRejectedValue(error("not_signed_in"));
      await allSettled(refreshRequested, { scope });
      expect(authStatus).toHaveBeenCalledTimes(2);
      expect(allCalendars).toHaveBeenCalledTimes(2);
      expect(scope.getState($error)).toBe("not_signed_in");
    });

    it("the events ask for the status once and load nothing again", async () => {
      const scope = await started();
      askingStopsAfterSix();
      events.mockRejectedValue(error("not_signed_in"));
      await allSettled(refreshRequested, { scope });
      expect(authStatus).toHaveBeenCalledTimes(2);
      expect(allCalendars).toHaveBeenCalledTimes(2);
    });

    it("a refresh tries once more", async () => {
      const scope = await started();
      askingStopsAfterSix();
      allCalendars.mockRejectedValue(error("not_signed_in"));
      await allSettled(refreshRequested, { scope });
      await allSettled(refreshRequested, { scope });
      expect(authStatus).toHaveBeenCalledTimes(3);
      expect(allCalendars).toHaveBeenCalledTimes(3);
    });

    it("a status read again with other accounts signed in is taken, and the calendars load for them once", async () => {
      const scope = await started();
      askingStopsAfterSix(status([{ email: ME, signedIn: false, features: [] }, { email: OTHER, signedIn: true, features: [] }]));
      allCalendars.mockRejectedValueOnce(error("not_signed_in"));
      await allSettled(refreshRequested, { scope });
      expect(scope.getState($accounts)).toEqual([OTHER]);
      expect(allCalendars).toHaveBeenLastCalledWith([OTHER]);
      expect(authStatus).toHaveBeenCalledTimes(2);
    });

    it("a status read again with nobody signed in clears calendars and events", async () => {
      const scope = await started();
      askingStopsAfterSix(status([{ email: ME, signedIn: false, features: [] }]));
      allCalendars.mockRejectedValueOnce(error("not_signed_in"));
      await allSettled(refreshRequested, { scope });
      expect(scope.getState($calendars)).toEqual([]);
      expect(scope.getState($upcoming)).toEqual([]);
      expect(authStatus).toHaveBeenCalledTimes(2);
    });

    it("a sign-in in another window loads again", async () => {
      const scope = await started();
      allCalendars.mockRejectedValueOnce(error("not_signed_in"));
      await allSettled(refreshRequested, { scope });
      await allSettled(authChanged, { scope });
      expect(allCalendars).toHaveBeenCalledTimes(3);
      expect(scope.getState($error)).toBeNull();
    });
  });

  it("ask for the sign-in status again at a refresh while it could not be read", async () => {
    authStatus.mockRejectedValueOnce(error("other", "file locked"));
    const scope = await started();
    expect(scope.getState($calendars)).toEqual([]);
    await allSettled(refreshRequested, { scope });
    expect(scope.getState($calendars).map((c) => c.googleId)).toEqual(["primary"]);
    await allSettled(refreshRequested, { scope });
    expect(authStatus).toHaveBeenCalledTimes(2);
  });

  it("read the status again at a refresh after a read that failed, also when an earlier one is known", async () => {
    const scope = await started();
    authStatus.mockRejectedValueOnce(error("unavailable", "file locked"));
    await allSettled(authChanged, { scope });
    expect(scope.getState($calendars).map((c) => c.googleId)).toEqual(["primary"]);
    authStatus.mockClear();
    await allSettled(refreshRequested, { scope });
    await allSettled(refreshRequested, { scope });
    expect(authStatus).toHaveBeenCalledTimes(1);
  });

  it("other failures do not ask for the status again", async () => {
    const scope = await started();
    allCalendars.mockRejectedValueOnce(error("network"));
    await allSettled(refreshRequested, { scope });
    events.mockRejectedValue(error("network"));
    await allSettled(refreshRequested, { scope });
    expect(authStatus).toHaveBeenCalledTimes(1);
  });

  it("of an older request are not shown over a newer list", async () => {
    let fail!: (e: AppError) => void;
    let succeed!: (v: { events: CalendarEvent[] }) => void;
    const scope = fork({
      handlers: [
        [
          fetchUpcomingFx,
          ({ today }: { today: Date }) =>
            new Promise<{ events: CalendarEvent[] }>((ok, reject) => (today.getDate() === 1 ? (fail = reject) : (succeed = ok))),
        ],
      ],
    });
    const first = allSettled(fetchUpcomingFx, { scope, params: { calendars: [], today: new Date(2026, 10, 1) } });
    const second = allSettled(fetchUpcomingFx, { scope, params: { calendars: [], today: new Date(2026, 10, 2) } });
    succeed({ events: [event("new")] });
    await new Promise((tick) => setTimeout(tick));
    fail(error("network", "late"));
    await Promise.all([first, second]);
    expect(scope.getState($error)).toBeNull();
    expect(titles(scope.getState($upcoming))).toEqual(["new"]);
  });
});

describe("signing out in the widget", () => {
  it("clears calendars and events", async () => {
    const scope = await started();
    expect(scope.getState($calendars)).not.toEqual([]);
    authStatus.mockResolvedValue(status([{ email: ME, signedIn: false, features: [] }]));
    await allSettled(authChanged, { scope });
    expect(scope.getState($calendars)).toEqual([]);
    expect(scope.getState($upcoming)).toEqual([]);
    expect(scope.getState($monthEvents)).toEqual([]);
    expect(scope.getState($calendarsTried)).toBe(false);
  });

  it("clears the subscriptions too, so quick add waits for the calendars of the next sign-in", async () => {
    localStorage.setItem(FEEDS_KEY, JSON.stringify([{ id: "sport", url: "https://a.test/a.ics", name: "Sport", color: "#123456" }]));
    const scope = await started();
    expect(scope.getState($calendars).map((c) => c.googleId)).toEqual(["primary", "sport"]);
    authStatus.mockResolvedValue(status([{ email: ME, signedIn: false, features: [] }]));
    await allSettled(authChanged, { scope });
    expect(scope.getState($calendars)).toEqual([]);
  });

  it("keeps the events and month dots that arrive after it empty", async () => {
    const scope = await started();
    const held: (() => void)[] = [];
    events.mockImplementation(
      (id) => new Promise((ok) => held.push(() => ok([event(`late from ${id.split("\u0000")[1]}`, id)]))),
    );
    const refresh = allSettled(refreshRequested, { scope });
    await vi.waitFor(() => expect(held).toHaveLength(2));
    authStatus.mockResolvedValue(status([{ email: ME, signedIn: false, features: [] }]));
    const signOut = allSettled(authChanged, { scope });
    await vi.waitFor(() => expect(scope.getState($signedIn)).toBe(false));
    held.forEach((answer) => answer());
    await Promise.all([refresh, signOut]);
    expect(scope.getState($upcoming)).toEqual([]);
    expect(scope.getState($monthEvents)).toEqual([]);
  });

  it("keeps the events of a subscription that arrive after it empty and stops loading them", async () => {
    localStorage.setItem(FEEDS_KEY, JSON.stringify([{ id: "sport", url: "https://a.test/a.ics", name: "Sport", color: "#123456" }]));
    localStorage.setItem(VISIBILITY_KEY, JSON.stringify({ [calendar("primary").id]: false }));
    const scope = await started();
    expect(titles(scope.getState($upcoming))).toEqual(["from sport"]);
    const held: (() => void)[] = [];
    events.mockImplementation((id) => new Promise((ok) => held.push(() => ok([event("late", id)]))));
    const refresh = allSettled(refreshRequested, { scope });
    await vi.waitFor(() => expect(held).toHaveLength(2));
    authStatus.mockResolvedValue(status([{ email: ME, signedIn: false, features: [] }]));
    const signOut = allSettled(authChanged, { scope });
    await vi.waitFor(() => expect(scope.getState($signedIn)).toBe(false));
    expect(scope.getState($loading)).toBe(false);
    held.forEach((answer) => answer());
    await Promise.all([refresh, signOut]);
    expect(scope.getState($upcoming)).toEqual([]);
    expect(scope.getState($monthEvents)).toEqual([]);
  });

  it("shows no error from the events that fail after it", async () => {
    const scope = await started();
    const held: (() => void)[] = [];
    events.mockImplementation(() => new Promise((_, reject) => held.push(() => reject(error("network", "late")))));
    const refresh = allSettled(refreshRequested, { scope });
    await vi.waitFor(() => expect(held).toHaveLength(2));
    authStatus.mockResolvedValue(status([{ email: ME, signedIn: false, features: [] }]));
    const signOut = allSettled(authChanged, { scope });
    await vi.waitFor(() => expect(scope.getState($signedIn)).toBe(false));
    held.forEach((refuse) => refuse());
    await Promise.all([refresh, signOut]);
    expect(scope.getState($error)).toBeNull();
  });

  /** the next calendar list waits until answered */
  const heldCalendars = () => {
    let answer!: () => void;
    allCalendars.mockImplementationOnce(
      () => new Promise((ok) => (answer = () => ok({ calendars: [calendar("primary")], failed: [], lost: [] }))),
    );
    return () => answer();
  };

  it("clears the load error, so an account signed in next does not see it while its calendars load", async () => {
    allCalendars.mockRejectedValueOnce(error("network", "offline"));
    const scope = await started();
    expect(scope.getState($error)).toBe("offline");
    authStatus.mockResolvedValue(status([{ email: ME, signedIn: false, features: [] }]));
    await allSettled(authChanged, { scope });
    expect(scope.getState($error)).toBeNull();

    const release = heldCalendars();
    authStatus.mockResolvedValue(signedIn);
    const signIn = allSettled(authChanged, { scope });
    await vi.waitFor(() => expect(scope.getState($signedIn)).toBe(true));
    expect(scope.getState($error)).toBeNull();
    release();
    await signIn;
  });

  it("hides the loading of the events requested before it", async () => {
    const scope = await started();
    const held: (() => void)[] = [];
    events.mockImplementation((id) => new Promise((ok) => held.push(() => ok([event("late", id)]))));
    const refresh = allSettled(refreshRequested, { scope });
    await vi.waitFor(() => expect(held).toHaveLength(2));
    expect(scope.getState($loading)).toBe(true);
    authStatus.mockResolvedValue(status([{ email: ME, signedIn: false, features: [] }]));
    const signOut = allSettled(authChanged, { scope });
    await vi.waitFor(() => expect(scope.getState($signedIn)).toBe(false));
    expect(scope.getState($loading)).toBe(false);

    events.mockImplementation(async (id) => [event("fresh", id)]);
    authStatus.mockResolvedValue(signedIn);
    const signIn = allSettled(authChanged, { scope });
    await vi.waitFor(() => expect(titles(scope.getState($upcoming))).toEqual(["fresh"]));
    expect(scope.getState($loading)).toBe(false);
    held.forEach((answer) => answer());
    await Promise.all([refresh, signOut, signIn]);
    expect(titles(scope.getState($upcoming))).toEqual(["fresh"]);
    expect(scope.getState($loading)).toBe(false);
  });

  describe("of one of two accounts", () => {
    const both = status([
      { email: ME, signedIn: true, features: [] },
      { email: OTHER, signedIn: true, features: [] },
    ]);
    const onlyMe = status([
      { email: ME, signedIn: true, features: [] },
      { email: OTHER, signedIn: false, features: [] },
    ]);
    const ofAccount = (title: string, id: string) => ({ ...event(title, id), account: id.split("\u0000")[0] });
    const accountsOf = (list: CalendarEvent[]) => [...new Set(list.map((e) => e.account))];

    beforeEach(() => {
      authStatus.mockResolvedValue(both);
      allCalendars.mockResolvedValue({
        calendars: [calendar("primary"), calendar("theirs", { id: `${OTHER}\u0000theirs`, account: OTHER })],
        failed: [],
        lost: [],
      });
      events.mockImplementation(async (id) => [ofAccount(`from ${id.split("\u0000")[1]}`, id)]);
    });

    it("hides that account's events at once, before the next load", async () => {
      localStorage.setItem(FEEDS_KEY, JSON.stringify([{ id: "sport", url: "https://a.test/a.ics", name: "Sport", color: "#123456" }]));
      const scope = await started();
      expect(accountsOf(scope.getState($upcoming))).toEqual([ME, OTHER, "ics"]);
      expect(accountsOf(scope.getState($monthEvents))).toEqual([ME, OTHER, "ics"]);
      const release = heldCalendars();
      authStatus.mockResolvedValue(onlyMe);
      const signOut = allSettled(authChanged, { scope });
      await vi.waitFor(() => expect(scope.getState($accounts)).toEqual([ME]));
      expect(titles(scope.getState($upcoming))).toEqual(["from primary", "from sport"]);
      expect(titles(scope.getState($monthEvents))).toEqual(["from primary", "from sport"]);
      release();
      await signOut;
    });

    it("after a sign-out of both, keeps no calendars from before it for an account Google is busy for", async () => {
      const scope = await started();
      authStatus.mockResolvedValue(status([
        { email: ME, signedIn: false, features: [] },
        { email: OTHER, signedIn: false, features: [] },
      ]));
      await allSettled(authChanged, { scope });
      allCalendars.mockResolvedValue({
        calendars: [calendar("theirs", { id: `${OTHER}\u0000theirs`, account: OTHER })],
        failed: [ME],
        temporarilyFailed: [ME],
        lost: [],
      });
      authStatus.mockResolvedValue(both);
      await allSettled(authChanged, { scope });
      expect(scope.getState($calendars).map((c) => c.googleId)).toEqual(["theirs"]);
    });

    it("drops that account's calendars at once, so quick add does not offer them before the next load", async () => {
      localStorage.setItem(FEEDS_KEY, JSON.stringify([{ id: "sport", url: "https://a.test/a.ics", name: "Sport", color: "#123456" }]));
      const scope = await started();
      expect(scope.getState($calendars).map((c) => c.account)).toEqual([ME, OTHER, "ics"]);
      const release = heldCalendars();
      authStatus.mockResolvedValue(onlyMe);
      const signOut = allSettled(authChanged, { scope });
      await vi.waitFor(() => expect(scope.getState($accounts)).toEqual([ME]));
      expect(scope.getState($calendars).map((c) => c.googleId)).toEqual(["primary", "sport"]);
      release();
      await signOut;
    });

    it("keeps a meeting shown in that account's copy while a signed-in account has it too", async () => {
      events.mockImplementation(async (id) => [{ ...ofAccount(`copy in ${id.split("\u0000")[1]}`, id), iCalUID: "meeting" }]);
      allCalendars.mockResolvedValue({
        calendars: [
          calendar("primary", { accessRole: "reader" }),
          calendar("theirs", { id: `${OTHER}\u0000theirs`, account: OTHER }),
          calendar("left", { id: "left@example.com\u0000left", account: "left@example.com", accessRole: "reader" }),
        ],
        failed: [],
        lost: [],
      });
      const scope = await started();
      expect(titles(scope.getState($upcoming))).toEqual(["copy in theirs"]);
      const release = heldCalendars();
      authStatus.mockResolvedValue(onlyMe);
      const signOut = allSettled(authChanged, { scope });
      await vi.waitFor(() => expect(scope.getState($accounts)).toEqual([ME]));
      expect(titles(scope.getState($upcoming))).toEqual(["copy in theirs"]);
      expect(titles(scope.getState($monthEvents))).toEqual(["copy in theirs"]);
      release();
      await signOut;
    });

    it("does not show that account's events requested before it", async () => {
      const scope = await started();
      const held: (() => void)[] = [];
      events.mockImplementation((id) => new Promise((ok) => held.push(() => ok([ofAccount("late", id)]))));
      const refresh = allSettled(refreshRequested, { scope });
      await vi.waitFor(() => expect(held).toHaveLength(4));
      const release = heldCalendars();
      authStatus.mockResolvedValue(onlyMe);
      const signOut = allSettled(authChanged, { scope });
      await vi.waitFor(() => expect(scope.getState($accounts)).toEqual([ME]));
      held.forEach((answer) => answer());
      await new Promise((tick) => setTimeout(tick));
      expect(accountsOf(scope.getState($upcoming))).toEqual([ME]);
      expect(accountsOf(scope.getState($monthEvents))).toEqual([ME]);
      events.mockImplementation(async (id) => [ofAccount("fresh", id)]);
      release();
      await Promise.all([refresh, signOut]);
    });
  });

  it("is not a status read again with the same account: the events on their way are kept, subscriptions' included", async () => {
    localStorage.setItem(FEEDS_KEY, JSON.stringify([{ id: "sport", url: "https://a.test/a.ics", name: "Sport", color: "#123456" }]));
    const scope = await started();
    const held: (() => void)[] = [];
    events.mockImplementation((id) => new Promise((ok) => held.push(() => ok([event(`late from ${id.split("\u0000")[1]}`, id)]))));
    const refresh = allSettled(refreshRequested, { scope });
    await vi.waitFor(() => expect(held).toHaveLength(4));
    const release = heldCalendars();
    authStatus.mockResolvedValue({ ...signedIn });
    const reread = allSettled(authChanged, { scope });
    await vi.waitFor(() => expect(authStatus).toHaveBeenCalledTimes(2));
    held.forEach((answer) => answer());
    await vi.waitFor(() => expect(titles(scope.getState($upcoming))).toEqual(["late from primary", "late from sport"]));
    expect(titles(scope.getState($monthEvents))).toEqual(["late from primary", "late from sport"]);
    expect(scope.getState($loading)).toBe(false);
    events.mockImplementation(async (id) => [event("fresh", id)]);
    release();
    await Promise.all([refresh, reread]);
  });

  it("does not happen while some account is still signed in", async () => {
    const scope = await started();
    allCalendars.mockRejectedValueOnce(error("network"));
    await allSettled(authChanged, { scope });
    expect(scope.getState($calendars).map((c) => c.googleId)).toEqual(["primary"]);
    expect(titles(scope.getState($upcoming))).toEqual(["from primary"]);
    expect(titles(scope.getState($monthEvents))).toEqual(["from primary"]);
  });
});

describe("time in the widget", () => {
  it("a new minute of the same day reloads nothing", async () => {
    const scope = await started();
    const calls = allCalendars.mock.calls.length;
    const later = new Date(scope.getState($today).getTime() + 60_000);
    await allSettled(minuteTicked, { scope, params: later });
    expect(scope.getState($now)).toEqual(later);
    expect(allCalendars).toHaveBeenCalledTimes(calls);
    expect(forgetFeeds).not.toHaveBeenCalled();
  });

  it("a new day returns to the current month and reloads with subscriptions", async () => {
    const scope = await started();
    await allSettled(monthShifted, { scope, params: 1 });
    const tomorrow = addDays(scope.getState($today), 1);
    await allSettled(minuteTicked, { scope, params: new Date(tomorrow.getTime() + 60_000) });
    expect(scope.getState($today)).toEqual(tomorrow);
    expect(scope.getState($month)).toEqual(startOfMonth(new Date()));
    expect(forgetFeeds).toHaveBeenCalledTimes(1);
    expect(allCalendars).toHaveBeenCalledTimes(2);
    expect(events).toHaveBeenCalledWith(expect.anything(), { start: tomorrow, end: addDays(tomorrow, 45) }, expect.any(Function));
  });

  it("a new day reloads nothing while signed out", async () => {
    authStatus.mockResolvedValue(status([]));
    const scope = await started();
    await allSettled(minuteTicked, { scope, params: addDays(startOfDay(new Date()), 1) });
    expect(forgetFeeds).not.toHaveBeenCalled();
    expect(allCalendars).not.toHaveBeenCalled();
  });
});

describe("paging months in the widget", () => {
  it("hides the old dots and loads the new month", async () => {
    const scope = await started();
    let finish!: (v: CalendarEvent[]) => void;
    events.mockImplementation(() => new Promise((ok) => (finish = ok)));
    const paging = allSettled(monthShifted, { scope, params: 1 });
    expect(scope.getState($monthEvents)).toEqual([]);
    finish([event("next month")]);
    await paging;
    const grid = monthGrid(addMonths(startOfMonth(new Date()), 1));
    expect(events).toHaveBeenLastCalledWith(expect.anything(), { start: grid[0], end: addDays(grid[41], 1) }, expect.any(Function));
    expect(titles(scope.getState($monthEvents))).toEqual(["next month"]);
  });

  it("quick steps load only the month they stop on, one step loads at once", async () => {
    const scope = await started();
    events.mockClear();
    const steps = [1, 1, 1, 1].map((params) => allSettled(monthShifted, { scope, params }));
    const starts = () => events.mock.calls.map(([, range]) => range.start);
    const firstDay = (months: number) => monthGrid(addMonths(startOfMonth(new Date()), months))[0];
    expect(scope.getState($month)).toEqual(addMonths(startOfMonth(new Date()), 4));
    expect(starts()).toEqual([firstDay(1)]);
    await Promise.all(steps);
    expect(starts()).toEqual([firstDay(1), firstDay(4)]);
  });

  it("keeps the events and the dots of a calendar Google refuses for a while, not of one refused for good", async () => {
    allCalendars.mockResolvedValue({ calendars: [calendar("primary"), calendar("team")], failed: [], lost: [] });
    const scope = await started();
    const shown = () => [$upcoming, $monthEvents].map((store) => titles(scope.getState(store)));
    const both = ["from primary", "from team"];
    const refuseTeam = (code: number) =>
      events.mockImplementation(async (id) => {
        if (id === calendar("team").id) throw { ...error("google"), status: code };
        return [event("from primary", id)];
      });
    refuseTeam(429);
    for (let i = 0; i < 2; i++) await allSettled(refreshRequested, { scope });
    expect(shown()).toEqual([both, both]);
    refuseTeam(403);
    await allSettled(refreshRequested, { scope });
    expect(shown()).toEqual([["from primary"], ["from primary"]]);
  });

  it("does not load dots while signed out", async () => {
    authStatus.mockResolvedValue(status([]));
    const scope = await started();
    await allSettled(monthShifted, { scope, params: 1 });
    expect(events).not.toHaveBeenCalled();
  });

  it("ignores the dots of a month already paged past", async () => {
    const month = startOfMonth(new Date());
    const scope = fork({
      handlers: [[fetchMonthFx, ({ month: m }: { month: Date }) => ({ month: m, events: [event("stale")] })]],
    });
    await allSettled(fetchMonthFx, { scope, params: { calendars: [], month: addMonths(month, 1) } });
    expect(scope.getState($monthEvents)).toEqual([]);
    await allSettled(fetchMonthFx, { scope, params: { calendars: [], month } });
    expect(titles(scope.getState($monthEvents))).toEqual(["stale"]);
  });
});

describe("a setting changed while the widget is open", () => {
  afterEach(() => {
    setLang("ru");
    setFormat({ weekStart: "system", timeFormat: "system" });
  });

  it("another first day of the week reads the dots of the days the grid now shows; another time format reads nothing", async () => {
    const scope = await started();
    events.mockClear();
    setFormat({ timeFormat: "12h" });
    await allSettled(localeChanged, { scope });
    expect(events).not.toHaveBeenCalled();
    setFormat({ weekStart: "saturday" });
    await allSettled(localeChanged, { scope });
    const grid = monthGrid(scope.getState($month));
    expect(grid[0].getDay()).toBe(6);
    expect(events.mock.calls).toEqual([[calendar("primary").id, { start: grid[0], end: addDays(grid[41], 1) }, expect.any(Function)]]);
  });

  it("another language reads the calendars again: the holidays have their own in each language", async () => {
    localStorage.setItem(HOLIDAYS_KEY, JSON.stringify("PL"));
    const scope = await started();
    expect(scope.getState($calendars)[1].googleId).toMatch(/^ru\.polish/);
    setLang("en");
    await allSettled(localeChanged, { scope });
    expect(scope.getState($calendars)[1].googleId).toMatch(/^en\.polish/);

    authStatus.mockResolvedValue(status([]));
    const signedOut = await started();
    allCalendars.mockClear();
    setLang("de");
    await allSettled(localeChanged, { scope: signedOut });
    expect(allCalendars).not.toHaveBeenCalled();
  });
});

describe("loading in the widget", () => {
  it("is shown while the nearest events load", async () => {
    let finish!: (v: { events: CalendarEvent[] }) => void;
    const scope: Scope = fork({ handlers: [[fetchUpcomingFx, () => new Promise((ok) => (finish = ok))]] });
    const loading = allSettled(fetchUpcomingFx, { scope, params: { calendars: [], today: new Date() } });
    expect(scope.getState($loading)).toBe(true);
    finish({ events: [] });
    await loading;
    expect(scope.getState($loading)).toBe(false);
  });

  it("the status and calendar requests are the real ones", async () => {
    const scope = fork();
    await allSettled(fetchStatusFx, { scope });
    expect(authStatus).toHaveBeenCalledTimes(1);
    await allSettled(fetchCalendarsFx, { scope, params: [ME] });
    expect(scope.getState($calendars).map((c) => c.googleId)).toEqual(["primary"]);
  });
});

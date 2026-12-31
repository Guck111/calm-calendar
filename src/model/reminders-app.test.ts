// Reminders inside the app: the schedule sent to Rust, the window of two days and what starts a load
import { deleted, written } from "@/shared/api/changes.test-utils";
import { allSettled, fork } from "effector";
import { invoke } from "@tauri-apps/api/core";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { asRead, googleToRead } from "@/shared/api/google.test-utils";
import { calendarRef, splitRef } from "@/shared/api/ref";
import type { Calendar, CalendarEvent } from "@/shared/api/types";
import { t } from "@/shared/i18n";
import { formatTimeRange, localTimeZone } from "@/shared/lib/date";
import { fetchStatusFx, signOutFx } from "./auth";
import { calendarToggled, fetchCalendarsFx } from "./calendars";
import { deletionChosen, deletionTakenBack } from "./deletions";
import { deletionFor } from "./deletions.test-utils";
import { calendarsTouched, copiesLagFx, eventsChanged, fetchEventsFx, refreshRequested, reloadRequested, rereadRequested } from "./events";
import { localeChanged } from "./locale";
import { minuteTicked, nextClicked, todayClicked, viewChanged } from "./view";
import { retryFx } from "./sync";
import { holidayRegionChanged } from "./display";
import { HOLIDAY_REGIONS } from "@/shared/lib/holidays";
import { buildAlerts, buildReminders, loadReminderEventsFx, remindedOnce, sendRemindersFx } from "./reminders";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => undefined) }));
vi.mock("@/shared/api/bus", () => ({ inTauri: true, broadcast: vi.fn(), subscribe: vi.fn(() => () => {}), openMain: vi.fn() }));
const googleRequest = vi.hoisted(() => vi.fn());
vi.mock("@/shared/api/bridge", async (original) => ({ ...(await original<typeof import("@/shared/api/bridge")>()), googleRequest }));
const { listEvents, request } = googleToRead();
beforeEach(() => {
  listEvents.mockReset();
  googleRequest.mockImplementation(request);
});
afterEach(() => {
  vi.clearAllMocks();
  vi.useRealTimers();
});

const now = new Date(2026, 10, 4, 12);
const ev = (minutesFromNow: number, over: Partial<CalendarEvent> = {}): CalendarEvent => {
  const start = new Date(now.getTime() + minutesFromNow * 60_000);
  return { key: `k${minutesFromNow}`, id: "e", calendarId: "c", account: "me@x", title: "Call", start, end: new Date(start.getTime() + 3_600_000), allDay: false, recurring: false, reminders: [0], ...over };
};
const cal = { id: "c", defaultReminders: [15] } as Calendar;

describe("reminder texts and window", () => {
  it("a day before says 'in 1 day', two days 'in 2 days'", () => {
    const [day] = buildReminders([ev(24 * 60, { reminders: [24 * 60] })], [cal], now);
    expect(day.body.startsWith(t.reminders.inDays(1))).toBe(true);
    const [two] = buildReminders([ev(47 * 60, { reminders: [2880] })], [cal], new Date(now.getTime() - 60 * 60_000));
    expect(two.body.startsWith(t.reminders.inDays(2))).toBe(true);
  });

  it("an event without its own reminders uses the calendar's, an all-day one gets none", () => {
    expect(buildReminders([ev(30, { reminders: undefined })], [cal], now).map((r) => r.at)).toEqual([now.getTime() + 15 * 60_000]);
    expect(buildReminders([ev(30, { reminders: undefined, allDay: true })], [cal], now)).toEqual([]);
  });

  it("the window includes a minute ago and exactly two days ahead", () => {
    expect(buildReminders([ev(-1), ev(48 * 60)], [cal], now)).toHaveLength(2);
    expect(buildReminders([ev(-2), ev(48 * 60 + 1)], [cal], now)).toHaveLength(0);
    expect(buildAlerts([ev(0), ev(48 * 60 + 1)], [], now)).toHaveLength(2);
    expect(buildAlerts([ev(-1), ev(48 * 60 + 2)], [], now)).toHaveLength(0);
  });

  it("the private text has no place, the full one has", () => {
    const [r] = buildReminders([ev(0, { location: "Room 4" })], [cal], now);
    expect(r.body.endsWith(" · Room 4")).toBe(true);
    expect(r.privateBody).toBe(r.body.replace(" · Room 4", ""));
  });
});

describe("schedule sent to the app", () => {
  it.each([["ME", ["me@x"]], ["everyone", ["me@x", "work@x"]]])("the reminders kept apart are forgotten with the account that signs out, and only with it: %s", async (who, gone) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);
    const scope = fork({ handlers: [[signOutFx, () => undefined], [fetchStatusFx, () => ({ clientSource: "file", accounts: [] })], [retryFx, () => undefined]] });
    const [main, team] = ["me@x", "work@x"].map((account) => [`${who} ${account} main`, `${who} ${account} team`].map((c) => ev(30, { key: c, calendarId: c, account, iCalUID: `${who} ${account}` }))).reduce(([a, b], [x, y]) => [[...a, x], [...b, y]], [[], []] as CalendarEvent[][]);
    const keysOf = async (events: CalendarEvent[]): Promise<string[]> => {
      await allSettled(sendRemindersFx, { scope, params: { events, calendars: [], unread: [] } });
      const { items } = vi.mocked(invoke).mock.lastCall?.[1] as { items: { key: string; alert?: boolean }[] };
      return items.filter((i) => !i.alert).map((i) => i.key);
    };
    const before = await keysOf([...main, ...team]);
    await allSettled(signOutFx, { scope, params: gone.length > 1 ? (undefined as never) : gone[0] });
    const after = await keysOf(team);
    // alone from the start, a copy has the key of its meeting
    expect(after).toEqual(team.map((e, i) => (gone.includes(e.account) ? before[i] : before[i + 2])));
  });

  it("the reminders kept apart are forgotten a minute after the start: the list does not grow while the app runs", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const scope = fork();
    const [main, team] = ["main", "team"].map((c) => ev(30, { key: c, calendarId: c, iCalUID: "passed" }));
    const keysAt = async (minutes: number, ...events: CalendarEvent[]): Promise<string[]> => {
      vi.setSystemTime(now.getTime() + minutes * 60_000);
      await allSettled(sendRemindersFx, { scope, params: { events, calendars: [], unread: [] } });
      const { items } = vi.mocked(invoke).mock.lastCall?.[1] as { items: { key: string; alert?: boolean }[] };
      return items.filter((i) => !i.alert).map((i) => i.key);
    };
    const [ofMain, ofTeam] = await keysAt(0, main, team);
    expect(await keysAt(31, team)).toEqual([ofTeam]);
    await keysAt(31.1);
    // the clock goes back only to see what is kept: alone from the start, a copy has the key of its meeting
    expect(await keysAt(0, team)).toEqual([ofMain]);
  });

  it("an event moved to another calendar, and the days of a moved series, keep their reminder; one with a similar id has its own", async () => {
    vi.useFakeTimers({ now, toFake: ["Date"] });
    const scope = fork();
    const [HOME, TEAM] = ["me@x\u0000me@x", "me@x\u0000team@x"];
    const of = (calendarId: string, id: string) => ev(30, { key: `${calendarId}\u0000${id}`, id, calendarId, iCalUID: `moved ${id}` });
    const keysOf = async (...events: CalendarEvent[]): Promise<string[]> => {
      await allSettled(sendRemindersFx, { scope, params: { events, calendars: [], unread: [] } });
      const { items } = vi.mocked(invoke).mock.lastCall?.[1] as { items: { key: string; alert?: boolean }[] };
      return items.filter((i) => !i.alert).map((i) => i.key);
    };
    const ids = ["m", "m_20261104T113000Z", "m2", "m_R20261104T113000_20261104T113000Z"];
    const before = await keysOf(...ids.map((id) => of(HOME, id)));
    await allSettled(eventsChanged, { scope, params: written({ calendarId: TEAM, from: HOME, raw: { id: "m" } }) });
    const [event, day, ...others] = await keysOf(...ids.map((id) => of(TEAM, id)));
    expect([event, day]).toEqual(before.slice(0, 2));
    others.forEach((key, i) => expect(key).not.toBe(before[i + 2]));
    // a new copy in the calendar it left is reminded of for itself
    expect(new Set(await keysOf(of(TEAM, "m"), of(HOME, "m"))).size).toBe(2);
  });

  it("the schedule sent with the move itself already has the reminder the event had", async () => {
    vi.useFakeTimers({ now, toFake: ["Date"] });
    const [HOME, TEAM] = ["me@x\u0000me@x", "me@x\u0000team@x"];
    const time = (minutes: number) => ({ dateTime: new Date(now.getTime() + minutes * 60_000).toISOString() });
    const raw = { id: "sent", iCalUID: "sent@g", summary: "Call", start: time(30), end: time(90), reminders: { useDefault: false, overrides: [{ method: "popup", minutes: 10 }] } };
    const event = ev(30, { key: `${HOME}\u0000sent`, id: "sent", calendarId: HOME, iCalUID: "sent@g", reminders: [10] });
    let isRead = false;
    const scope = fork({ handlers: [
      [fetchStatusFx, async () => ({ clientSource: "file", accounts: [{ email: "me@x", signedIn: true, features: [] }] })],
      [fetchCalendarsFx, async () => ({ calendars: [HOME, TEAM].map((id) => ({ id, googleId: id.split("\u0000")[1], account: "me@x", selected: true, defaultReminders: [] }) as unknown as Calendar), failed: [], lost: [] })],
      [loadReminderEventsFx, () => (isRead ? new Promise(() => {}) : { byCalendar: { [HOME]: [event], [TEAM]: [] }, failed: [] })], [copiesLagFx, () => new Promise(() => {})],
    ] });
    const settle = () => new Promise((done) => setTimeout(done));
    void allSettled(fetchStatusFx, { scope });
    await settle();
    isRead = true;
    const sent = () => (vi.mocked(invoke).mock.lastCall?.[1] as { items: { key: string }[] }).items.map((i) => i.key);
    const before = sent();
    expect(before).toHaveLength(2);
    void allSettled(eventsChanged, { scope, params: written({ calendarId: TEAM, from: HOME, raw }) });
    await settle();
    expect(sent()).toEqual(before);
  });

  it("loads events of two days around now, by calendar, naming those that failed", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);
    const [good, bad] = ["good", "bad"].map((name) => calendarRef("me@x", name));
    const call = asRead(ev(30, { calendarId: good }));
    listEvents.mockImplementation(async (id) => {
      if (id === bad) throw { kind: "network", message: "offline" };
      return [call];
    });
    const { value } = await allSettled(loadReminderEventsFx, { scope: fork(), params: { calendars: [{ id: good }, { id: bad }] as Calendar[], id: 1 } });
    expect(value).toEqual({ byCalendar: { [good]: [call] }, failed: [bad] });
    const days = { start: new Date(now.getTime() - 60_000), end: new Date(now.getTime() + 48 * 3_600_000) };
    expect(listEvents.mock.calls).toEqual([[good, days], [bad, days]]);
  });

  it("reminders and alerts go to Rust with its field names", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);
    const meeting = ev(30, { meeting: { url: "https://meet.google.com/abc-defg-hij", provider: "Google Meet" } });
    const { value } = await allSettled(sendRemindersFx, { scope: fork(), params: { events: [meeting], calendars: [cal], unread: [] } });
    expect(value).toBe(1);
    const { items } = vi.mocked(invoke).mock.calls[0][1] as { items: Record<string, unknown>[] };
    expect(vi.mocked(invoke).mock.calls[0][0]).toBe("schedule_reminders");
    expect(vi.mocked(invoke).mock.calls[0][1]).toMatchObject({ unread: [] });
    const [reminder] = buildReminders([meeting], [cal], now);
    expect(items).toEqual([
      expect.objectContaining({
        title: "Call",
        private_title: t.reminders.privateTitle,
        private_body: reminder.privateBody,
        join_label: t.meeting.join,
        url: meeting.meeting?.url,
        provider: "Google Meet",
      }),
      expect.objectContaining({ title: "Call", alert: true, join_label: t.meeting.join, provider: "Google Meet" }),
    ]);
    expect(items[0]).not.toHaveProperty("privateTitle");
    expect(items[0]).not.toHaveProperty("privateBody");
  });

  it("each reminder names the accounts its event is in, so a sign-out of them takes it off", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);
    const inWork = { calendarId: "d", account: "work@x" };
    const events = [ev(30, { key: "a", iCalUID: "m" }), ev(30, { key: "b", ...inWork, iCalUID: "m" }), ev(60, { key: "c", ...inWork })];
    const calendars = [{ ...cal, accessRole: "owner" }, { ...cal, id: "d", accessRole: "owner" }] as Calendar[];
    await allSettled(sendRemindersFx, { scope: fork(), params: { events, calendars, unread: [] } });
    const { items } = vi.mocked(invoke).mock.calls[0][1] as { items: { start: number; accounts: string[] }[] };
    expect([...new Set(items.map((i) => `${i.start}: ${i.accounts}`))].sort()).toEqual([`${+events[0].start}: me@x,work@x`, `${+events[2].start}: work@x`]);
  });

  it("a meeting two accounts were invited to goes to Rust once, as the copy the calendar shows", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);
    const copies = [ev(30, { key: "a", iCalUID: "m" }), ev(30, { key: "b", calendarId: "d", account: "you@x", title: "Editable", iCalUID: "m" })];
    const calendars = [{ ...cal, accessRole: "reader" }, { ...cal, id: "d", accessRole: "owner" }] as Calendar[];
    await allSettled(sendRemindersFx, { scope: fork(), params: { events: copies, calendars, unread: [] } });
    const { items } = vi.mocked(invoke).mock.calls[0][1] as { items: { title: string; alert?: boolean }[] };
    expect(items.map((i) => [i.title, Boolean(i.alert)])).toEqual([
      ["Editable", false],
      ["Editable", true],
    ]);
  });

  it("the text without the countdown goes to Rust too: a snoozed copy is shown when the countdown is out of date", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);
    const event = ev(30, { location: "Room 4" });
    await allSettled(sendRemindersFx, { scope: fork(), params: { events: [event], calendars: [cal], unread: [] } });
    const { items } = vi.mocked(invoke).mock.calls[0][1] as { items: Record<string, unknown>[] };
    const when = formatTimeRange(event.start, event.end);
    expect(items.map((i) => [i.alert ?? false, i.detail, i.private_detail])).toEqual([
      [false, `${when} · Room 4`, when],
      [true, `${when} · Room 4`, when],
    ]);
    expect(items[0]).not.toHaveProperty("privateDetail");
  });

  it("an alert carries its event's color to Rust, for the window's Join key: its own color, else its calendar's", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);
    const calendars = [{ ...cal, color: "#123456" }, { ...cal, id: "d", color: "#abcdef" }] as Calendar[];
    const events = [ev(30, { colorId: "11" }), ev(40, { key: "b", calendarId: "d" })];
    await allSettled(sendRemindersFx, { scope: fork(), params: { events, calendars, unread: [] } });
    const { items } = vi.mocked(invoke).mock.calls[0][1] as { items: Record<string, unknown>[] };
    expect(items.filter((i) => i.alert).map((i) => i.color)).toEqual(["#d50000", "#abcdef"]);
    expect(items.filter((i) => !i.alert).map((i) => i.color)).toEqual([undefined, undefined]);
  });

  it("an alert carries a notification text: while Windows is quiet it goes to the notification center instead", () => {
    const [alert] = buildAlerts([ev(30, { location: "Room 4" })], [], now);
    const [reminder] = buildReminders([ev(30, { location: "Room 4", reminders: [1] })], [cal], now);
    expect(alert).toMatchObject({ body: reminder.body, privateTitle: reminder.privateTitle, privateBody: reminder.privateBody });
  });

  it("the mark to remind while Windows is quiet goes to Rust with the event times, for the window", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);
    const marked = ev(30, { remindInQuiet: true });
    await allSettled(sendRemindersFx, { scope: fork(), params: { events: [marked, ev(40)], calendars: [cal], unread: [] } });
    const { items } = vi.mocked(invoke).mock.calls[0][1] as { items: Record<string, unknown>[] };
    const times = [marked.start.getTime(), marked.end.getTime()];
    expect(items.filter((i) => i.remind_in_quiet).map((i) => [Boolean(i.alert), i.start, i.end])).toEqual([
      [false, ...times],
      [true, ...times],
    ]);
    expect(items.filter((i) => !i.remind_in_quiet)).toHaveLength(2);
    expect(items[0]).not.toHaveProperty("remindInQuiet");
  });

  it("an all-day event is not reminded while Windows is quiet: the window has no hours to show for it", () => {
    const allDay = ev(24 * 60, { allDay: true, reminders: [15 * 60], remindInQuiet: true });
    expect(buildReminders([allDay], [cal], now)[0]).not.toHaveProperty("remindInQuiet");
  });

  it("signing in, a calendar change and a reload load the schedule again with a new number; nothing while signed out", async () => {
    const load = vi.fn(async ({ id }: { id: number }) => ({ byCalendar: {}, failed: [] as string[], id }));
    const scope = fork({ handlers: [
      [fetchStatusFx, async () => ({ clientSource: "file", accounts: [{ email: "me@x", signedIn: true, features: [] }] })],
      [fetchCalendarsFx, async () => ({ calendars: [{ id: "c", selected: true } as Calendar], failed: [], lost: [] })],
      [loadReminderEventsFx, load], [sendRemindersFx, async () => 0],
    ] });
    await allSettled(fetchStatusFx, { scope });
    await allSettled(reloadRequested, { scope });
    expect(load.mock.calls.map(([p]) => p.id)).toEqual([1, 2]);
    const signedOut = fork({ handlers: [[loadReminderEventsFx, load]] });
    await allSettled(reloadRequested, { scope: signedOut });
    expect(load).toHaveBeenCalledTimes(2);
  });

  describe("after a change", () => {
    const opened = async () => {
      const calendars = ["a", "b", "c"].map((name) => ({ id: calendarRef("me@x", name), googleId: name, account: "me@x", selected: true, accessRole: "owner", defaultReminders: [] }) as unknown as Calendar);
      const failing = new Set<string>();
      const state = { held: Promise.resolve() };
      const nameOf = (id: string) => splitRef(id).googleId;
      listEvents.mockImplementation(async (id) => {
        await state.held;
        if (failing.has(nameOf(id))) throw { kind: "google", status: 503, message: "" };
        return [ev(30, { id: nameOf(id), calendarId: id })];
      });
      const send = vi.fn(async (_: { events: CalendarEvent[] }) => 0);
      const scope = fork({ handlers: [
        [fetchStatusFx, async () => ({ clientSource: "file", accounts: [{ email: "me@x", signedIn: true, features: [] }] })],
        [fetchCalendarsFx, async () => ({ calendars, failed: [], lost: [] })], [fetchEventsFx, () => new Promise(() => {})], [sendRemindersFx, send],
      ] });
      const read = () => listEvents.mock.calls.splice(0).map(([id]) => nameOf(id));
      const run = (unit: typeof rereadRequested) => void allSettled(unit, { scope });
      const touch = (name: string) => void allSettled(calendarsTouched, { scope, params: { calendarIds: [calendarRef("me@x", name)] } });
      const settle = () => new Promise((done) => setTimeout(done));
      void allSettled(fetchStatusFx, { scope });
      await settle();
      expect(read()).toEqual(["a", "b", "c"]);
      return { failing, state, send, read, reread: () => run(rereadRequested), reload: () => run(reloadRequested), touch, settle };
    };

    it("only the calendars it touched are read, the events of the others stay in the schedule, sent again each time", async () => {
      const { send, read, reread, touch, settle } = await opened();
      send.mockClear();
      touch("b");
      reread();
      await settle();
      expect(read()).toEqual(["b"]);
      expect(send.mock.lastCall?.[0].events.map((e) => e.id)).toEqual(["a", "b", "c"]);
      reread();
      await settle();
      expect(read()).toEqual([]);
      expect(send).toHaveBeenCalledTimes(2);
    });

    it("a calendar that did not answer is read again, and so is each one when the read of all was cut short", async () => {
      const { failing, state, read, reread, reload, touch, settle } = await opened();
      failing.add("a");
      touch("a");
      reread();
      await settle();
      touch("b");
      reread();
      await settle();
      expect(read()).toEqual(["a", "a", "b"]);
      failing.clear();
      let answer = () => {};
      state.held = new Promise<void>((done) => (answer = done));
      reload();
      await settle();
      reread();
      answer();
      await settle();
      expect(read()).toEqual(["a", "b", "c", "a", "b", "c"]);
      reread();
      await settle();
      expect(read()).toEqual([]);
    });

    it("a late answer to a read it cut short is not taken for the one to the next read", async () => {
      const { state, send, reread, reload, settle } = await opened();
      send.mockClear();
      let answer = () => {};
      state.held = new Promise<void>((done) => (answer = done));
      reload();
      await settle();
      state.held = new Promise<void>(() => {});
      reread();
      reload();
      answer();
      await settle();
      expect(send).not.toHaveBeenCalled();
    });

    it.each([
      { name: "moved into the two days", view: "week", earlier: 3 * 24 * 60, before: [] },
      { name: "moved in them with another month on screen", view: "month", earlier: 90, before: ["me@x", "work@x"].map((account) => [calendarRef(account, account), 90]) },
    ] as const)("a meeting of two accounts $name, the answer lost: both copies are reminded of, and read once more later", async ({ view, earlier, before }) => {
      vi.useFakeTimers({ now, toFake: ["Date"] });
      const [me, work] = ["me@x", "work@x"].map((account) => ({ id: calendarRef(account, account), googleId: account, account, selected: true, accessRole: "owner", defaultReminders: [] }) as unknown as Calendar);
      const minutes = { [me.id]: earlier, [work.id]: earlier };
      listEvents.mockImplementation(async (id, range) =>
        [ev(minutes[id], { id: "m", iCalUID: "m@g", calendarId: id, account: splitRef(id).account })].filter((e) => e.start < range.end && e.end > range.start));
      const send = vi.fn(async (_: { events: CalendarEvent[] }) => 0);
      let copiesThere = () => {};
      const scope = fork({ handlers: [
        [fetchStatusFx, async () => ({ clientSource: "file", accounts: [me, work].map(({ account }) => ({ email: account, signedIn: true, features: [] })) })],
        [fetchCalendarsFx, async () => ({ calendars: [me, work], failed: [], lost: [] })], [sendRemindersFx, send],
        [copiesLagFx, () => new Promise<void>((done) => (copiesThere = done))],
      ] });
      const sent = () => send.mock.lastCall?.[0].events.map((e) => [e.calendarId, (e.start.getTime() - now.getTime()) / 60_000]);
      const settle = () => new Promise((done) => setTimeout(done));
      void allSettled(todayClicked, { scope });
      void allSettled(viewChanged, { scope, params: view });
      if (view === "month") for (let i = 0; i < 2; i++) void allSettled(nextClicked, { scope });
      void allSettled(fetchStatusFx, { scope });
      await settle();
      expect(sent()).toEqual(before);
      minutes[me.id] = 60;
      minutes[work.id] = 120;
      void allSettled(calendarsTouched, { scope, params: { calendarIds: [me.id], id: "m" } });
      void allSettled(rereadRequested, { scope });
      await settle();
      expect(sent()).toEqual([[me.id, 60], [work.id, 120]]);
      minutes[work.id] = 60;
      copiesThere();
      await settle();
      expect(sent()).toEqual([[me.id, 60], [work.id, 60]]);
    });

    it("an answer from before the change does not count", async () => {
      const { state, read, reread, reload, touch, settle } = await opened();
      let answer = () => {};
      state.held = new Promise<void>((done) => (answer = done));
      reload();
      await settle();
      touch("c");
      answer();
      await settle();
      expect(read()).toEqual(["a", "b", "c"]);
      reread();
      await settle();
      expect(read()).toEqual(["c"]);
    });
  });

  it("an all-day event is reminded of by the midnight of the new zone after Windows changed it without a network", async () => {
    const zone = localTimeZone();
    onTestFinished(() => void vi.stubEnv("TZ", zone));
    vi.stubEnv("TZ", "Europe/Berlin");
    let offline = false;
    const trip = ev(0, { start: new Date(2026, 10, 6), end: new Date(2026, 10, 7), allDay: true });
    const send = vi.fn(async (_: { events: CalendarEvent[] }) => 1);
    const scope = fork({ handlers: [
      [fetchStatusFx, async () => ({ clientSource: "file", accounts: [{ email: "me@x", signedIn: true, features: [] }] })],
      [fetchCalendarsFx, async () => ({ calendars: [{ id: "c", selected: true } as Calendar], failed: [], lost: [] })],
      [loadReminderEventsFx, async () => (offline ? { byCalendar: {}, failed: ["c"] } : { byCalendar: { c: [trip] }, failed: [] })],
      [sendRemindersFx, send],
    ] });
    await allSettled(minuteTicked, { scope, params: new Date() });
    await allSettled(fetchStatusFx, { scope });
    offline = true;
    vi.stubEnv("TZ", "America/New_York");
    await allSettled(minuteTicked, { scope, params: new Date() });
    expect(send.mock.lastCall?.[0].events.map((e) => [e.start, e.end])).toEqual([[new Date(2026, 10, 6), new Date(2026, 10, 7)]]);
  });

  it("a new sign-in after an expired one sends the reminders again without a restart of the window", async () => {
    const meeting = ev(30);
    const account = { email: "me@x", features: [] };
    let signedIn = true;
    const send = vi.fn(async (_: { events: CalendarEvent[] }) => 1);
    const scope = fork({ handlers: [
      [fetchStatusFx, async () => ({ clientSource: "file", accounts: [{ ...account, signedIn }] })],
      [fetchCalendarsFx, async () => ({ calendars: [{ id: "c", selected: true } as Calendar], failed: [], lost: [] })],
      [loadReminderEventsFx, async ({ id }: { id: number }) => ({ byCalendar: { c: [meeting] }, failed: [], id })],
      [sendRemindersFx, send],
    ] });
    await allSettled(fetchStatusFx, { scope });
    signedIn = false;
    send.mockClear();
    await allSettled(fetchStatusFx, { scope });
    expect(send).not.toHaveBeenCalled();
    signedIn = true;
    await allSettled(fetchStatusFx, { scope });
    expect(send.mock.lastCall?.[0].events).toEqual([meeting]);
  });

  const ME = "me@x";
  const WORK = "work@x";
  const of = (account: string, over: Partial<Calendar> = {}) => ({ id: account, account, selected: true, ...over }) as Calendar;
  const meetings: Record<string, CalendarEvent> = { [ME]: ev(30, { calendarId: ME }), [WORK]: ev(90, { calendarId: WORK, account: WORK }), ["home@x"]: ev(120, { calendarId: "home@x", account: "home@x" }) };

  const HOME = "home@x";
  const twoAccounts = async (...more: string[]) => {
    const all = [ME, WORK, ...more];
    const state = { accounts: all, expired: [] as string[], refused: [] as string[], busy: [] as string[], calendars: all.map((a) => of(a)), offline: false, held: null as Promise<void> | null, reads: 0, events: meetings };
    const listed = (account: string) => state.accounts.includes(account) && !state.expired.includes(account);
    const send = vi.fn(async (_: { events: CalendarEvent[]; calendars: Calendar[] }) => 1);
    const scope = fork({ handlers: [
      [fetchStatusFx, async () => ({ clientSource: "file", accounts: state.accounts.map((email) => ({ email, signedIn: listed(email), features: [] })) })],
      [fetchCalendarsFx, async () => {
        if (state.offline) throw { kind: "network", message: "offline" };
        const failed = [...state.refused, ...state.busy];
        return { calendars: state.calendars.filter((c) => listed(c.account) && !failed.includes(c.account)), failed, lost: [], temporarilyFailed: state.busy };
      }],
      [retryFx, async () => {}],
      [loadReminderEventsFx, async ({ calendars }: { calendars: Calendar[] }) => {
        if (state.held) {
          state.reads++;
          await state.held;
        }
        const read = calendars.filter((c) => !state.offline && !state.busy.includes(c.account));
        return { byCalendar: Object.fromEntries(read.map((c) => [c.id, [state.events[c.account]]])), failed: [] };
      }],
      [sendRemindersFx, send],
      [signOutFx, async (account: string) => {
        if (account === "locked") throw { kind: "unavailable", message: "locked" };
        state.accounts = account ? state.accounts.filter((a) => a !== account) : [];
      }],
    ] });
    await allSettled(fetchStatusFx, { scope });
    const sent = () => [...(send.mock.lastCall?.[0].events ?? [])].map((e) => e.account).sort();
    const sentCalendars = () => [...(send.mock.lastCall?.[0].calendars ?? [])].map((c) => c.id).sort();
    const refresh = () => allSettled(refreshRequested, { scope });
    expect(sent()).toEqual([...all].sort());
    return { state, scope, send, sent, sentCalendars, refresh };
  };

  it.each(["expired", "refused"] as const)("an account whose sign-in expired beside another one keeps its reminders until it is signed out, and so does one Google refused (%s)", async (how) => {
    const { state, scope, send, sent, sentCalendars, refresh } = await twoAccounts();
    state[how] = [WORK];
    for (let reads = 0; reads < 2; reads++) {
      await allSettled(fetchStatusFx, { scope });
      await refresh();
      expect(sent()).toEqual([ME, WORK]);
      expect(send.mock.lastCall?.[0]).toMatchObject({ unread: [] });
      expect(sentCalendars()).toEqual([ME, WORK]);
    }
    await allSettled(localeChanged, { scope });
    expect(sentCalendars()).toEqual([ME, WORK]);
    await allSettled(signOutFx, { scope, params: WORK });
    expect(sent()).toEqual([ME]);
    await refresh();
    expect(sent()).toEqual([ME]);
  });

  it("a meeting organized by an account whose sign-in expired is reminded of as the account that answers has it", async () => {
    const { state, scope, send, refresh } = await twoAccounts();
    state.calendars = [ME, WORK].map((a) => of(a, { owned: true, accessRole: "owner", defaultReminders: [] }));
    const meeting = (account: string, title: string) => ev(30, { calendarId: account, account, title, iCalUID: "m", organizerSelf: account === WORK, key: account });
    state.events = { [ME]: meeting(ME, "Call"), [WORK]: meeting(WORK, "Call") };
    await refresh();
    state.expired = [WORK];
    state.events = { ...state.events, [ME]: meeting(ME, "Call, another link") };
    await allSettled(fetchStatusFx, { scope });
    await refresh();
    const { events, calendars } = send.mock.lastCall?.[0] as { events: CalendarEvent[]; calendars: Calendar[] };
    expect(events).toHaveLength(2);
    expect(remindedOnce(events, calendars).map((e) => [e.title, e.remindedFor])).toEqual([["Call, another link", [ME, WORK]]]);
  });

  it.each(["expired", "refused", "busy"] as const)("signing out of one account leaves the reminders of another that does not answer now (%s)", async (how) => {
    const { state, scope, sent, refresh } = await twoAccounts(HOME);
    state[how] = [WORK];
    await allSettled(fetchStatusFx, { scope });
    await refresh();
    await allSettled(signOutFx, { scope, params: HOME });
    expect(sent()).toEqual([ME, WORK]);
    await refresh();
    expect(sent()).toEqual([ME, WORK]);
    await allSettled(signOutFx, { scope, params: ME });
    expect(sent()).toEqual([WORK]);
    await refresh();
    expect(sent()).toEqual([WORK]);
    await allSettled(signOutFx, { scope, params: WORK });
    expect(sent()).toEqual([]);
  });

  it("an event being deleted is not reminded of, 'Undo' brings the reminder back, and a deleted one stays off without a reload", async () => {
    const { scope, sent } = await twoAccounts();
    const place = { calendarId: WORK, id: "e" };
    const deletion = deletionFor({ ...place, key: "e", title: "Call", start: new Date(), end: new Date() } as CalendarEvent);
    await allSettled(deletionChosen, { scope, params: deletion });
    expect(sent()).toEqual([ME]);
    await allSettled(reloadRequested, { scope });
    expect(sent()).toEqual([ME]);
    await allSettled(localeChanged, { scope });
    expect(sent()).toEqual([ME]);
    await allSettled(deletionTakenBack, { scope, params: deletion.id });
    expect(sent()).toEqual([ME, WORK]);
    await allSettled(eventsChanged, { scope, params: deleted(place) });
    await allSettled(localeChanged, { scope });
    expect(sent()).toEqual([ME]);
  });

  it("changes Google took while the events were being read, or cannot be read, are in the schedule", async () => {
    const { state, scope, send } = await twoAccounts();
    const starts = () => send.mock.lastCall?.[0].events.map((e) => `${e.calendarId} ${e.start.getHours()}`).sort();
    const moved = (h: number) => ({
      calendarId: ME, raw: { id: "e", start: { dateTime: new Date(2026, 10, 4, h).toISOString() }, end: { dateTime: new Date(2026, 10, 4, h + 1).toISOString() } },
    });
    let answer = () => {};
    state.held = new Promise<void>((done) => (answer = done));
    const reading = allSettled(reloadRequested, { scope });
    void allSettled(eventsChanged, { scope, params: deleted({ calendarId: WORK, id: "e" }) });
    void allSettled(eventsChanged, { scope, params: written(moved(20)) });
    answer();
    await reading;
    expect(starts()).toEqual([`${ME} 20`]);
    state.busy = [ME];
    await allSettled(eventsChanged, { scope, params: written(moved(22)) });
    await allSettled(reloadRequested, { scope });
    expect(starts()).toEqual([`${ME} 22`, `${WORK} ${meetings[WORK].start.getHours()}`]);
  });

  it("a meeting of two accounts moved while the events were being read: a copy that came as it was before is reminded of at the new time", async () => {
    const { state, scope, send } = await twoAccounts();
    const copies = [ME, WORK].map((account) => ({ ...meetings[account], id: "m", iCalUID: "m@google", start: new Date(2026, 10, 4, 14), end: new Date(2026, 10, 4, 15) }));
    const hours = () => send.mock.lastCall?.[0].events.map((e) => e.start.getHours());
    const settle = () => new Promise((done) => setTimeout(done));
    const time = { start: new Date(2026, 10, 4, 20), end: new Date(2026, 10, 4, 21) };
    state.events = { [ME]: copies[0], [WORK]: copies[1] };
    await allSettled(reloadRequested, { scope });
    expect(hours()).toEqual([14, 14]);
    let answer = () => {};
    state.held = new Promise<void>((done) => (answer = done));
    state.events = { [ME]: { ...copies[0], ...time }, [WORK]: copies[1] };
    void allSettled(reloadRequested, { scope });
    void allSettled(eventsChanged, { scope, params: written({
      calendarId: ME, raw: { id: "m", iCalUID: "m@google", start: { dateTime: time.start.toISOString() }, end: { dateTime: time.end.toISOString() } },
    }) });
    answer();
    await settle();
    expect(hours()).toEqual([20, 20]);
  });

  it("an account that expired and signed in again without a network in between keeps its reminders", async () => {
    const { state, scope, sent } = await twoAccounts();
    state.offline = true;
    state.expired = [WORK];
    await allSettled(fetchStatusFx, { scope });
    await allSettled(reloadRequested, { scope });
    expect(sent()).toEqual([ME, WORK]);
    state.expired = [];
    await allSettled(fetchStatusFx, { scope });
    await allSettled(reloadRequested, { scope });
    expect(sent()).toEqual([ME, WORK]);
  });

  it("a new sign-in keeps the reminders until the calendars of the account are read", async () => {
    const { state, scope, sent, refresh } = await twoAccounts();
    state.expired = [WORK];
    await allSettled(fetchStatusFx, { scope });
    await refresh();
    state.expired = [];
    state.offline = true;
    await allSettled(fetchStatusFx, { scope });
    await allSettled(reloadRequested, { scope });
    expect(sent()).toEqual([ME, WORK]);
    state.offline = false;
    state.calendars = [of(ME)];
    await refresh();
    expect(sent()).toEqual([ME]);
  });

  it("signing out of one account offline leaves the reminders of the other", async () => {
    const { state, scope, sent } = await twoAccounts();
    state.offline = true;
    await allSettled(signOutFx, { scope, params: ME });
    expect(sent()).toEqual([WORK]);
  });

  it("an answer on its way at the sign-out does not bring the reminders of that account back", async () => {
    const { state, scope, sent, refresh } = await twoAccounts();
    state.expired = [WORK];
    await allSettled(fetchStatusFx, { scope });
    let come = () => {};
    state.held = new Promise<void>((done) => (come = done));
    const reading = refresh();
    await vi.waitFor(() => expect(state.reads).toBe(1));
    const leaving = allSettled(signOutFx, { scope, params: ME });
    await vi.waitFor(() => expect(sent()).toEqual([WORK]));
    come();
    await Promise.all([reading, leaving]);
    expect(sent()).toEqual([WORK]);
  });

  it("a reminder names the calendars of all copies of its meeting, for Rust to know which of them were read", () => {
    const calendars = [ME, WORK].map((a) => of(a, { accessRole: "owner", defaultReminders: [10] }));
    const copies = [ME, WORK].map((account) => ev(30, { calendarId: account, account, iCalUID: "m", key: account }));
    const shared = remindedOnce(copies, calendars);
    expect(buildReminders(shared, calendars, now).map((r) => [...r.calendars].sort())).toEqual([[ME, WORK]]);
    expect(buildReminders([copies[0]], calendars, now).map((r) => [r.calendars, r.askedBy])).toEqual([[[ME], [ME]]]);
  });

  it("each time of a shared meeting names the calendars that ask for it", () => {
    const calendars = [ME, WORK].map((a) => of(a, { accessRole: "owner" }));
    const copies = [[ME, 5], [WORK, 30]].map(([account, minutes]) => ev(60, { calendarId: String(account), account: String(account), iCalUID: "m", key: String(account), reminders: [Number(minutes)] }));
    const asked = buildReminders(remindedOnce(copies, calendars), calendars, now).map((r) => [(r.start - r.at) / 60_000, r.askedBy]);
    expect(Object.fromEntries(asked)).toEqual({ 5: [ME], 30: [WORK] });
  });

  it("an account that has not listed its calendars is named, though the holidays are already a calendar of it", async () => {
    const send = vi.fn(async (_: { events: CalendarEvent[]; unread?: string[] }) => 1);
    const scope = fork({ handlers: [
      [fetchStatusFx, async () => ({ clientSource: "file", accounts: [{ email: ME, signedIn: true, features: [] }] })],
      [fetchCalendarsFx, async () => ({ calendars: [], failed: [ME], lost: [], temporarilyFailed: [ME] })],
      [retryFx, async () => {}],
      [loadReminderEventsFx, async () => ({ byCalendar: {}, failed: [] })],
      [sendRemindersFx, send],
    ] });
    await allSettled(holidayRegionChanged, { scope, params: Object.keys(HOLIDAY_REGIONS)[0] });
    await allSettled(fetchStatusFx, { scope });
    expect(send.mock.lastCall?.[0]).toMatchObject({ calendars: [{ account: ME }], unread: [expect.stringContaining("#holiday@"), ME] });
  });

  it("one calendar that never answers is named alone, beside the others of its account", async () => {
    const send = vi.fn(async (_: { events: CalendarEvent[]; unread?: string[] }) => 1);
    const busy = of(ME, { id: "busy" });
    const scope = fork({ handlers: [
      [fetchStatusFx, async () => ({ clientSource: "file", accounts: [{ email: ME, signedIn: true, features: [] }] })],
      [fetchCalendarsFx, async () => ({ calendars: [of(ME), busy], failed: [], lost: [] })],
      [loadReminderEventsFx, async () => ({ byCalendar: { [ME]: [meetings[ME]] }, failed: ["busy"] })],
      [sendRemindersFx, send],
    ] });
    await allSettled(fetchStatusFx, { scope });
    expect(send.mock.lastCall?.[0]).toMatchObject({ events: [meetings[ME]], unread: ["busy"] });
  });

  it("a page that started without a network, as after a crash, names what it has not read, until it answers", async () => {
    const send = vi.fn(async (_: { events: CalendarEvent[]; unread?: string[] }) => 1);
    let failed = [ME];
    const scope = fork({ handlers: [
      [fetchStatusFx, async () => ({ clientSource: "file", accounts: [ME, WORK, HOME].map((email) => ({ email, signedIn: true, features: [] })) })],
      [fetchCalendarsFx, async () => ({ calendars: [of(ME), of(WORK)], failed: [HOME], lost: [], temporarilyFailed: [HOME] })],
      [retryFx, async () => {}],
      [loadReminderEventsFx, async () => ({ byCalendar: Object.fromEntries([ME, WORK].filter((id) => !failed.includes(id)).map((id) => [id, [meetings[id]]])), failed })],
      [sendRemindersFx, send],
    ] });
    await allSettled(fetchStatusFx, { scope });
    const last = () => ({ events: send.mock.lastCall?.[0].events.map((e) => e.account), unread: send.mock.lastCall?.[0].unread });
    expect(last()).toEqual({ events: [WORK], unread: [ME, HOME] });
    await allSettled(localeChanged, { scope });
    expect(last()).toEqual({ events: [WORK], unread: [ME, HOME] });
    failed = [];
    await allSettled(refreshRequested, { scope });
    expect(last()).toEqual({ events: [ME, WORK], unread: [HOME] });
    failed = [ME];
    await allSettled(refreshRequested, { scope });
    expect(last()).toEqual({ events: [ME, WORK], unread: [HOME] });
  });

  it.each(["fails", "answers"])("an account is named from the start until its events were read, also between its list of calendars and the read that %s", async (how) => {
    const send = vi.fn(async (_: { events: CalendarEvent[]; unread?: string[] }) => 1);
    const calendars = [of(ME), of(WORK)];
    let listed = [ME];
    let reading: Promise<void> | undefined;
    let ends = () => {};
    const scope = fork({ handlers: [
      [fetchStatusFx, async () => ({ clientSource: "file", accounts: [ME, WORK].map((email) => ({ email, signedIn: true, features: [] })) })],
      [fetchCalendarsFx, async () => ({ calendars: calendars.filter((c) => listed.includes(c.account)), failed: [ME, WORK].filter((a) => !listed.includes(a)), lost: [], temporarilyFailed: [] })],
      [retryFx, async () => {}],
      [loadReminderEventsFx, async ({ calendars: read }: { calendars: Calendar[] }) => {
        await reading;
        const ids = read.map((c) => c.id).filter((id) => id === ME || how === "answers");
        return { byCalendar: Object.fromEntries(ids.map((id) => [id, [meetings[id]]])), failed: read.map((c) => c.id).filter((id) => !ids.includes(id)) };
      }],
      [sendRemindersFx, send],
    ] });
    const unread = () => send.mock.lastCall?.[0].unread;
    await allSettled(fetchStatusFx, { scope });
    expect(unread()).toEqual([WORK]);
    listed = [ME, WORK];
    reading = new Promise<void>((done) => (ends = done));
    const refreshed = allSettled(refreshRequested, { scope });
    await vi.waitFor(() => expect(scope.getState(loadReminderEventsFx.pending)).toBe(true));
    await new Promise((done) => setTimeout(done));
    send.mockClear();
    void allSettled(localeChanged, { scope });
    await vi.waitFor(() => expect(send).toHaveBeenCalled());
    expect(unread()).toEqual([WORK]);
    ends();
    await refreshed;
    expect(unread()).toEqual(how === "answers" ? [] : [WORK]);
  });

  it("signing out of all accounts leaves nothing to remind of, also after a change of the language", async () => {
    const { scope, send } = await twoAccounts();
    send.mockClear();
    await allSettled(signOutFx, { scope, params: undefined as never });
    expect(send).toHaveBeenCalled();
    for (const [schedule] of send.mock.calls) expect(schedule).toEqual({ events: [], calendars: [], unread: [] });
    send.mockClear();
    await allSettled(localeChanged, { scope });
    expect(send).not.toHaveBeenCalled();
  });

  it("a calendar switched off while the list of its account does not load goes from the reminders", async () => {
    const { state, scope, sent, refresh } = await twoAccounts();
    state.busy = [WORK];
    await refresh();
    expect(sent()).toEqual([ME, WORK]);
    await allSettled(calendarToggled, { scope, params: WORK });
    expect(sent()).toEqual([ME]);
  });

  it("a calendar switched off or no longer shared goes from the reminders", async () => {
    const { state, scope, sent, refresh } = await twoAccounts();
    await allSettled(calendarToggled, { scope, params: WORK });
    expect(sent()).toEqual([ME]);
    await allSettled(calendarToggled, { scope, params: WORK });
    expect(sent()).toEqual([ME, WORK]);
    state.calendars = [of(ME), of(WORK, { id: "other", selected: false })];
    await refresh();
    expect(sent()).toEqual([ME]);
  });

  it("a sign-out that failed offline leaves the schedule as it was", async () => {
    const { state, scope, send } = await twoAccounts();
    state.offline = true;
    send.mockClear();
    void allSettled(signOutFx, { scope, params: "locked" });
    await new Promise((done) => setTimeout(done));
    expect(send).not.toHaveBeenCalled();
  });
});

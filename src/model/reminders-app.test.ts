// Reminders inside the app: the schedule sent to Rust, the window of two days and what starts a load
import { allSettled, fork } from "effector";
import { invoke } from "@tauri-apps/api/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as api from "../shared/api/calendar";
import type { Calendar, CalendarEvent } from "../shared/api/types";
import { t } from "../shared/i18n";
import { formatTime } from "../shared/lib/date";
import { fetchStatusFx } from "./auth";
import { fetchCalendarsFx } from "./calendars";
import { reloadRequested } from "./events";
import { buildAlerts, buildReminders, loadReminderEventsFx, sendRemindersFx } from "./reminders";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => undefined) }));
vi.mock("../shared/api/bus", () => ({ inTauri: true, broadcast: vi.fn(), subscribe: vi.fn(() => () => {}), openMain: vi.fn() }));
vi.mock("../shared/api/calendar", async (original) => ({ ...(await original<typeof import("../shared/api/calendar")>()), listEvents: vi.fn() }));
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
  it("loads events of two days around now, by calendar, naming those that failed", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);
    vi.mocked(api.listEvents).mockImplementation(async (id) => {
      if (id === "bad") throw new Error("offline");
      return [ev(30)];
    });
    const { value } = await allSettled(loadReminderEventsFx, { scope: fork(), params: { calendars: [{ id: "c" }, { id: "bad" }] as Calendar[], id: 1 } });
    expect(value).toEqual({ byCalendar: { c: [ev(30)] }, failed: ["bad"] });
    expect(vi.mocked(api.listEvents)).toHaveBeenCalledWith("c", { start: new Date(now.getTime() - 60_000), end: new Date(now.getTime() + 48 * 3_600_000) }, expect.any(Function));
  });

  it("reminders and alerts go to Rust with its field names", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);
    const meeting = ev(30, { meeting: { url: "https://meet.google.com/abc-defg-hij", provider: "Google Meet" } });
    const { value } = await allSettled(sendRemindersFx, { scope: fork(), params: { events: [meeting], calendars: [cal] } });
    expect(value).toBe(1);
    const { items } = vi.mocked(invoke).mock.calls[0][1] as { items: Record<string, unknown>[] };
    expect(vi.mocked(invoke).mock.calls[0][0]).toBe("schedule_reminders");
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

  it("a meeting two accounts were invited to goes to Rust once, as the copy the calendar shows", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);
    const copies = [ev(30, { key: "a", iCalUID: "m" }), ev(30, { key: "b", calendarId: "d", account: "you@x", iCalUID: "m" })];
    const calendars = [{ ...cal, accessRole: "reader" }, { ...cal, id: "d", accessRole: "owner" }] as Calendar[];
    await allSettled(sendRemindersFx, { scope: fork(), params: { events: copies, calendars } });
    const { items } = vi.mocked(invoke).mock.calls[0][1] as { items: { key: string; alert?: boolean }[] };
    expect(items.map((i) => [i.key.split("\u0000")[0], Boolean(i.alert)])).toEqual([
      ["b", false],
      ["b", true],
    ]);
  });

  it("the text without the countdown goes to Rust too: a snoozed copy is shown when the countdown is out of date", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);
    const event = ev(30, { location: "Room 4" });
    await allSettled(sendRemindersFx, { scope: fork(), params: { events: [event], calendars: [cal] } });
    const { items } = vi.mocked(invoke).mock.calls[0][1] as { items: Record<string, unknown>[] };
    const when = `${formatTime(event.start)}–${formatTime(event.end)}`;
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
    await allSettled(sendRemindersFx, { scope: fork(), params: { events, calendars } });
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
    await allSettled(sendRemindersFx, { scope: fork(), params: { events: [marked, ev(40)], calendars: [cal] } });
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
});

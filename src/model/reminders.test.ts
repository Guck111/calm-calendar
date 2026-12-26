import { allSettled, fork } from "effector";
import { describe, expect, it } from "vitest";
import { oneCopyPerMeeting } from "@/shared/api/load";
import type { Calendar, CalendarEvent } from "@/shared/api/types";
import { buildAlerts, buildReminders, loadReminderEventsFx, remindedOnce, sendRemindersFx } from "./reminders";
import { setFormat } from "@/shared/i18n";

const now = new Date(2026, 10, 4, 18, 0);
const ev = (over: Partial<CalendarEvent>): CalendarEvent => ({
  key: "c\u0000e",
  id: "e",
  calendarId: "c", account: "",
  title: "Урок",
  start: new Date(2026, 10, 4, 19, 0),
  end: new Date(2026, 10, 4, 19, 50),
  allDay: false,
  recurring: false,
  reminders: "default",
  ...over,
});
const calendars = [{ id: "c", defaultReminders: [10, 30] }];

it("keeps examples out of reminders, alerts and the tray schedule", () => {
  const events = [ev({ account: "demo", reminders: [10], remindInQuiet: true })];
  expect(buildReminders(events, calendars, now)).toEqual([]);
  expect(buildAlerts(events, [], now)).toEqual([]);
});
const copy = (calendarId: string, account: string, over: Partial<CalendarEvent> = {}) =>
  ev({ key: `${calendarId}\u0000e`, calendarId, account, iCalUID: "meet", ...over });

describe("reminders", () => {
  it("taken from the calendar by default", () => {
    const list = buildReminders([ev({})], calendars, now);
    expect(list.map((r) => r.at)).toEqual([
      new Date(2026, 10, 4, 18, 50).getTime(),
      new Date(2026, 10, 4, 18, 30).getTime(),
    ]);
    expect(list[0]).toMatchObject({ title: "Урок", body: "Через 10 мин · 19:00–19:50" });
    expect(list[0].privateBody).not.toContain("Урок");
  });

  it("an event without copies is of its own account", () => {
    expect(buildReminders([ev({ account: "me@x" })], calendars, now)[0].accounts).toEqual(["me@x"]);
  });

  it("notifications and the reminder window show the time in the chosen format", () => {
    setFormat({ timeFormat: "12h" });
    const [r] = buildReminders([ev({})], calendars, now);
    const [a] = buildAlerts([ev({})], [], now);
    setFormat({ timeFormat: "system" });
    const twelve = /7:00–7:50.PM/;
    for (const text of [r.body, r.privateBody, a.detail, a.privateDetail]) expect(text).toMatch(twelve);
    expect(buildReminders([ev({})], calendars, now)[0].body).toContain("19:00–19:50");
  });

  it("an event without a title is named by the placeholder in the notification and in the reminder window", () => {
    expect(buildReminders([ev({ title: "" })], calendars, now)[0].title).toBe("(без названия)");
    expect(buildAlerts([ev({ title: "" })], [], now)[0].title).toBe("(без названия)");
  });

  it("a video meeting reminder has a link and a button label", () => {
    const meeting = { url: "https://meet.google.com/abc-defg-hij", provider: "Google Meet" };
    const [r] = buildReminders([ev({ meeting, reminders: [5] })], calendars, now);
    expect(r).toMatchObject({ url: meeting.url, joinLabel: "Подключиться" });
    expect(buildReminders([ev({ reminders: [5] })], calendars, now)[0].url).toBeUndefined();
  });

  it("the event's own reminders replace the calendar settings", () => {
    const list = buildReminders([ev({ reminders: [0] })], calendars, now);
    expect(list).toHaveLength(1);
    expect(list[0].body).toBe("Начинается сейчас · 19:00–19:50");
  });

  it("past and too distant ones are excluded", () => {
    expect(buildReminders([ev({ reminders: [90] })], calendars, now)).toHaveLength(0);
    const far = ev({ start: new Date(2026, 10, 10, 9), end: new Date(2026, 10, 10, 10) });
    expect(buildReminders([far], calendars, now)).toHaveLength(0);
  });

  it("an all-day event without explicit reminders doesn't remind", () => {
    const allDay = ev({ allDay: true, start: new Date(2026, 10, 5), end: new Date(2026, 10, 6) });
    expect(buildReminders([allDay], calendars, now)).toHaveLength(0);
    expect(buildReminders([{ ...allDay, reminders: [5 * 60] }], calendars, now)[0].body).toBe("Завтра · Весь день");
  });

  it("an all-day reminder names the day of the event, not hours from midnight", () => {
    const morning = new Date(2026, 10, 4, 8, 0);
    const onDay = (day: number, minutes: number) =>
      buildReminders([ev({ allDay: true, start: new Date(2026, 10, day), end: new Date(2026, 10, day + 1), reminders: [minutes] })], calendars, morning)[0].body;
    expect(onDay(5, 15 * 60)).toBe("Завтра · Весь день");
    expect(onDay(5, -9 * 60)).toBe("Сегодня · Весь день");
    expect(onDay(4, -9 * 60)).toBe("Сегодня · Весь день");
    expect(onDay(6, 2 * 1440 - 9 * 60)).toBe("Через 2 дн. · Весь день");
  });

  it("names the day of the event, which a click on the notification opens", () => {
    const tomorrow = ev({ reminders: [10], start: new Date(2026, 10, 5, 9), end: new Date(2026, 10, 5, 10) });
    expect(buildReminders([tomorrow], calendars, now)[0].day).toBe("2026-11-05");
    const allDay = ev({ allDay: true, start: new Date(2026, 10, 5), end: new Date(2026, 10, 6), reminders: [5 * 60] });
    expect(buildReminders([allDay], calendars, now)[0].day).toBe("2026-11-05");
    expect(buildAlerts([ev({})], [], now)[0].day).toBe("2026-11-04");
  });

  it("occurrences have different keys so each one is shown", () => {
    const a = ev({ reminders: [10] });
    const b = ev({ reminders: [10], start: new Date(2026, 10, 5, 19), end: new Date(2026, 10, 5, 20) });
    const keys = buildReminders([a, b], calendars, now).map((r) => r.key);
    expect(new Set(keys).size).toBe(2);
  });
});

describe("reminder schedule when loading fails", () => {
  const home = { id: "home", defaultReminders: [10] } as unknown as Calendar;
  const work = { id: "work", defaultReminders: [10] } as unknown as Calendar;
  const lesson = ev({ key: "home\u0000l", calendarId: "home", title: "Lesson" });
  const standup = ev({ key: "work\u0000s", calendarId: "work", title: "Standup" });

  type Load = { byCalendar: Record<string, CalendarEvent[]>; failed: string[] };
  const setup = (answers: (req: { id: number }) => Promise<Load>) => {
    const sent: string[][] = [];
    const scope = fork({
      handlers: [
        [loadReminderEventsFx, answers],
        [sendRemindersFx, async ({ events }: { events: CalendarEvent[] }) => void sent.push(events.map((e) => e.title))],
      ],
    });
    return { scope, sent };
  };

  it("a calendar that failed keeps its earlier reminders", async () => {
    const { scope, sent } = setup(async ({ id }): Promise<Load> =>
      id === 1 ? { byCalendar: { home: [lesson], work: [standup] }, failed: [] } : { byCalendar: { home: [lesson] }, failed: ["work"] },
    );
    await allSettled(loadReminderEventsFx, { scope, params: { calendars: [home, work], id: 1 } });
    await allSettled(loadReminderEventsFx, { scope, params: { calendars: [home, work], id: 2 } });
    expect(sent.at(-1)).toEqual(["Lesson", "Standup"]);
  });

  it("a full failure keeps the whole schedule", async () => {
    const { scope, sent } = setup(async ({ id }): Promise<Load> =>
      id === 1 ? { byCalendar: { home: [lesson] }, failed: [] } : { byCalendar: {}, failed: ["home"] },
    );
    await allSettled(loadReminderEventsFx, { scope, params: { calendars: [home], id: 1 } });
    await allSettled(loadReminderEventsFx, { scope, params: { calendars: [home], id: 2 } });
    expect(sent.at(-1)).toEqual(["Lesson"]);
  });

  it("a late answer of an older load doesn't replace a newer schedule", async () => {
    let older!: () => void;
    const { scope, sent } = setup(({ id }) =>
      id === 1
        ? new Promise((ok) => (older = () => ok({ byCalendar: { home: [] }, failed: [] })))
        : Promise.resolve({ byCalendar: { home: [lesson] }, failed: [] }),
    );
    const steps = [
      allSettled(loadReminderEventsFx, { scope, params: { calendars: [home], id: 1 } }),
      allSettled(loadReminderEventsFx, { scope, params: { calendars: [home], id: 2 } }),
    ];
    older();
    await Promise.all(steps);
    expect(sent).toEqual([["Lesson"]]);
  });
});

describe("the Do not disturb mark of a meeting copy the calendar does not show now", () => {
  const home = { id: "home", defaultReminders: [10], accessRole: "owner" } as unknown as Calendar;
  const work = { id: "work", defaultReminders: [10], accessRole: "owner" } as unknown as Calendar;
  const unmarked = copy("home", "A");
  const marked = copy("work", "B", { remindInQuiet: true });
  type Answer = { calendars: Calendar[]; byCalendar: Record<string, CalendarEvent[]>; failed: string[] };
  type Sent = { events: CalendarEvent[]; calendars: Calendar[] };
  const bothAnswered: Answer = { calendars: [home, work], byCalendar: { home: [unmarked], work: [marked] }, failed: [] };
  const workFailed: Answer = { calendars: [home, work], byCalendar: { home: [unmarked] }, failed: ["work"] };
  const workHidden: Answer = { calendars: [home], byCalendar: { home: [unmarked] }, failed: [] };

  const lastSchedule = async (...later: Answer[]): Promise<Sent> => {
    const answers = [bothAnswered, ...later];
    const sent: Sent[] = [];
    const scope = fork({
      handlers: [
        [loadReminderEventsFx, async ({ id }: { id: number }) => answers[id - 1]],
        [sendRemindersFx, async (r: Sent) => void sent.push(r)],
      ],
    });
    for (const [i, { calendars }] of answers.entries()) await allSettled(loadReminderEventsFx, { scope, params: { calendars, id: i + 1 } });
    return sent.at(-1)!;
  };
  const quiet = ({ events, calendars }: Sent) => remindedOnce(events, calendars).map((e) => e.remindInQuiet ?? false);

  it("still counts when its calendar did not answer: the last known copy keeps the mark", async () => {
    expect(quiet(await lastSchedule(workFailed))).toEqual([true]);
  });

  it("is what the calendar says again once it answers", async () => {
    const answeredUnmarked: Answer = { ...bothAnswered, byCalendar: { home: [unmarked], work: [copy("work", "B")] } };
    expect(quiet(await lastSchedule(workFailed, answeredUnmarked))).toEqual([false]);
  });

  it("does not count when its calendar is hidden, and the hidden calendar does not remind", async () => {
    const schedule = await lastSchedule(workHidden);
    expect(schedule.events.map((e) => e.calendarId)).toEqual(["home"]);
    expect(quiet(schedule)).toEqual([false]);
  });
});

describe("one meeting two accounts were invited to", () => {
  const cal = (id: string, defaultReminders: number[], accessRole: Calendar["accessRole"] = "owner") => ({ id, defaultReminders, accessRole });
  const own = [cal("home", [10]), cal("work", [30])];
  const remind = (events: CalendarEvent[], cals = own) => buildReminders(remindedOnce(events, cals), cals, now);
  const alerts = (events: CalendarEvent[], cals = own) => buildAlerts(remindedOnce(events, cals), [], now);
  const at = (h: number, m: number) => new Date(2026, 10, 4, h, m).getTime();
  const eventOf = (key: string) => key.slice(0, key.lastIndexOf("\u0000"));

  it("reminds once at each time any copy asks for, as one event", () => {
    const list = remind([copy("home", "A", { reminders: [10, 30] }), copy("work", "B", { reminders: [30, 5] })]);
    expect(list.map((r) => r.at).sort()).toEqual([at(18, 30), at(18, 50), at(18, 55)]);
    expect(new Set(list.map((r) => eventOf(r.key))).size).toBe(1);
  });

  it("is the same reminder and alert whichever copies there are: Rust does not show it again when the organizer's account answers later", () => {
    const cals = own.map((c) => ({ ...c, owned: true as const }));
    const [guest, organizer] = [copy("home", "A", { reminders: [10], organizerSelf: false }), copy("work", "B", { reminders: [10], organizerSelf: true })];
    const another = copy("home", "A", { key: "another", iCalUID: "another", reminders: [] });
    const keys = (events: CalendarEvent[]) => [...remind([another, ...events], cals), ...alerts([another, ...events], cals)].map((r) => r.key);
    expect(keys([guest])).toHaveLength(3);
    expect([keys([guest, organizer]), keys([organizer])]).toEqual([keys([guest]), keys([guest])]);
  });

  it("copies that have split keep each its own reminder when the other goes", () => {
    const later = copy("work", "B", { reminders: [10], start: new Date(2026, 10, 4, 20), end: new Date(2026, 10, 4, 21) });
    const keyOfLater = (events: CalendarEvent[]) => remind(events).find((r) => r.start === later.start.getTime())?.key;
    expect(keyOfLater([copy("home", "A", { reminders: [10] }), later])).toBe(keyOfLater([later]));
  });

  it("two calendars of one account remind each for itself, and so do two days of a series at one time", () => {
    const days = ["2026-11-04T19:00:00Z", "2026-11-05T19:00:00Z"].map((dateTime, i) => copy("home", "A", { key: `d${i}`, reminders: [10], originalStart: { dateTime } }));
    for (const events of [[copy("home", "A", { reminders: [10] }), copy("work", "A", { reminders: [10] })], days]) {
      expect(new Set(remind(events).map((r) => r.key)).size).toBe(2);
    }
  });

  it("a copy keeps its reminder when the other calendar of its account is hidden and shown again, and passes it on to another account", () => {
    const [mine, team, work] = [copy("home", "A", { reminders: [10] }), copy("team", "A", { reminders: [10] }), copy("work", "B", { reminders: [10] })];
    const given: Parameters<typeof remindedOnce>[2] = new Map();
    const keys = (...events: CalendarEvent[]) => Object.fromEntries(remindedOnce(events, own, given).map((e) => [e.calendarId, e.key]));
    const both = keys(mine, team);
    expect(both.home).not.toBe(both.team);
    expect(keys(team)).toEqual({ team: both.team });
    expect(keys(team, mine)).toEqual(both);
    expect(keys(work)).toEqual({ work: both.home });
  });

  it("a copy that was alone keeps its reminder when the other calendar of its account is shown", () => {
    const [mine, team] = [copy("home", "A", { reminders: [10] }), copy("team", "A", { reminders: [10] })];
    const given: Parameters<typeof remindedOnce>[2] = new Map();
    const keys = (...events: CalendarEvent[]) => Object.fromEntries(remindedOnce(events, own, given).map((e) => [e.calendarId, e.key]));
    const alone = keys(team).team;
    expect(keys(mine, team).team).toBe(alone);
    // each was alone once: still a reminder for each
    given.clear();
    keys(team);
    keys(mine);
    expect(new Set(Object.values(keys(mine, team))).size).toBe(2);
  });

  describe("the keys given before", () => {
    const setup = () => {
      const given: Parameters<typeof remindedOnce>[2] = new Map();
      return (...events: CalendarEvent[]) => Object.fromEntries(remindedOnce(events, [...own, cal("team", []), cal("third", [])], given).map((e) => [e.calendarId, e.key]));
    };

    it("the copy that comes to stand for one already reminded of has the same reminder, and so has either alone later", () => {
      const [mine, work] = [copy("home", "A"), copy("work", "B")];
      const keys = setup();
      const { work: first } = keys(work);
      expect(keys(mine, work)).toEqual({ home: first });
      expect([keys(mine), keys(work)]).toEqual([{ home: first }, { work: first }]);
    });

    it("of two calendars of an account, the one that stands for a copy already reminded of has its reminder, though listed after", () => {
      const cals = [cal("team", []), { ...cal("home", []), owned: true as const }, cal("work", [])];
      const given: Parameters<typeof remindedOnce>[2] = new Map();
      const keys = (...events: CalendarEvent[]) => Object.fromEntries(remindedOnce(events, cals, given).map((e) => [e.calendarId, e.key]));
      const { work } = keys(copy("work", "B"));
      const both = keys(copy("team", "A"), copy("home", "A"), copy("work", "B"));
      expect(both.home).toBe(work);
      expect(both.team).not.toBe(work);
    });

    it("whichever calendars are shown one after another, no two copies ever have one reminder but for the account that takes the place of another", () => {
      const cals = [cal("team", []), { ...cal("home", []), owned: true as const }, cal("third", []), { ...cal("work", []), owned: true as const }];
      const copies = [copy("team", "A"), copy("home", "A"), copy("third", "A"), copy("work", "B", { organizerSelf: true })];
      const sets = Array.from({ length: 15 }, (_, i) => copies.filter((_c, bit) => (i + 1) & (1 << bit)));
      const wrong: string[] = [];
      for (const first of sets) for (const second of sets) for (const third of sets) {
        const given: Parameters<typeof remindedOnce>[2] = new Map();
        const keysOfA = new Map<string, string>();
        for (const step of [first, second, third]) {
          const shown = remindedOnce(step, cals, given);
          const ofA = shown.filter((e) => e.account === "A");
          const isWrong = new Set(shown.map((e) => e.key)).size < shown.length || ofA.some((e) => (keysOfA.get(e.key) ?? e.calendarId) !== e.calendarId);
          if (isWrong) wrong.push([first, second, third].map((s) => s.map((e) => e.calendarId).join("+")).join(" > "));
          ofA.forEach((e) => keysOfA.set(e.key, e.calendarId));
        }
      }
      expect(wrong).toEqual([]);
    });

    it("an event of no meeting is told by its own key", () => {
      expect(remindedOnce([ev({ key: "a" }), ev({ key: "b" })], own).map((e) => e.key)).toEqual(["a", "b"]);
    });

    it("two calendars of one account shown in turn remind each for itself, and each keeps its own when both are shown", () => {
      const [mine, team] = [copy("home", "A"), copy("team", "A")];
      const keys = setup();
      const { home } = keys(mine);
      const { team: other } = keys(team);
      expect(other).not.toBe(home);
      expect(keys(mine, team)).toEqual({ home, team: other });
      expect(keys(team, mine)).toEqual({ home, team: other });
    });

    it("a calendar that comes to stand for the copy of another account does not take the reminder of the one that stood for it", () => {
      const [mine, team, work] = [copy("home", "A"), copy("team", "A"), copy("work", "B")];
      const keys = setup();
      const { team: before } = keys(team, work);
      const both = keys(mine, work, team);
      expect(both.team).toBe(before);
      expect(both.home).not.toBe(before);
    });
  });

  it("each copy brings the reminders of its own calendar", () => {
    expect(remind([copy("home", "A"), copy("work", "B")]).map((r) => r.at).sort()).toEqual([at(18, 30), at(18, 50)]);
  });

  it("reminds while Windows is quiet when any copy is marked so", () => {
    const copies = [copy("home", "A"), copy("work", "B", { remindInQuiet: true })];
    expect(remind(copies).map((r) => r.remindInQuiet)).toEqual([true, true]);
    expect(alerts(copies).map((a) => a.remindInQuiet)).toEqual([true]);
  });

  it("a mark on a copy in a calendar that can only be read does not count: it can't be taken off", () => {
    const cals = [cal("home", [10]), cal("work", [30], "reader")];
    const copies = [copy("home", "A"), copy("work", "B", { remindInQuiet: true })];
    expect(remind(copies, cals).map((r) => r.remindInQuiet ?? false)).toEqual([false, false]);
    expect(alerts(copies, cals).map((a) => a.remindInQuiet ?? false)).toEqual([false]);
    expect(alerts([copy("home", "A", { remindInQuiet: true }), copy("work", "B")], cals).map((a) => a.remindInQuiet)).toEqual([true]);
  });

  it("my copy next to a colleague's one listed first: the mark is on the copy the calendar shows it on", () => {
    const cals = [cal("kate", []), { ...cal("mine", []), owned: true as const }, { ...cal("work", []), owned: true as const }];
    const copies = [copy("kate", "A"), copy("mine", "A"), copy("work", "B", { remindInQuiet: true })];
    const marks = (events: CalendarEvent[]) => events.map((e) => [e.calendarId, e.remindInQuiet ?? false]);
    expect(marks(remindedOnce(copies, cals))).toEqual([["kate", false], ["mine", true]]);
    expect(marks(oneCopyPerMeeting(copies, cals as unknown as Calendar[]))).toEqual([["kate", false], ["mine", true]]);
  });

  it("shows one alert, of the same event as the reminders", () => {
    const copies = [copy("home", "A"), copy("work", "B")];
    expect(alerts(copies).map((a) => eventOf(a.key))).toEqual([eventOf(remind(copies)[0].key)]);
  });

  it("is the copy the calendar shows: one that can be edited before a read-only one", () => {
    const cals = [cal("a1", [10], "reader"), cal("a2", [10], "reader"), cal("b1", [10])];
    const copies = [copy("a1", "A"), copy("a2", "A"), copy("b1", "B")];
    expect(remindedOnce(copies, cals).map((e) => e.calendarId)).toEqual(["b1"]);
  });

  it("copies in two calendars of one account stay apart, as in the calendar", () => {
    const cals = [...own, cal("home2", [10])];
    const copies = [copy("home", "A", { reminders: [10] }), copy("home2", "A", { reminders: [10] })];
    expect(remind(copies, cals)).toHaveLength(2);
    expect(alerts(copies, cals)).toHaveLength(2);
  });

  it("other occurrences and other meetings are not merged", () => {
    const tomorrow = { start: new Date(2026, 10, 5, 9, 0), end: new Date(2026, 10, 5, 10, 0), reminders: [10] };
    expect(remind([copy("home", "A", { reminders: [10] }), copy("work", "B", tomorrow)])).toHaveLength(2);
    expect(remind([copy("home", "A", { reminders: [10] }), copy("work", "B", { iCalUID: "other", reminders: [10] })])).toHaveLength(2);
    expect(alerts([copy("home", "A", { iCalUID: undefined }), copy("work", "B", { iCalUID: undefined })])).toHaveLength(2);
  });
});

// The language, the first day of the week and the time format change while the window stays: no store keeps the old ones
import { allSettled, createWatch, fork, type Scope } from "effector";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppError, AuthStatus, Calendar, CalendarEvent } from "@/shared/api/types";
import { saveFormatSetting, saveLangSetting, setFormat, setLang, t } from "@/shared/i18n";
import { toDateKey } from "@/shared/lib/date";
import { $taskError } from "@/widget/model";
import { $authError, $status, $statusError, fetchStatusFx } from "./auth";
import { $calendars, $visibility, $visibleCalendars, calendarToggled, fetchCalendarsFx } from "./calendars";
import { $offlineSince, $offlineText } from "./connection";
import { $feeds, $holidayRegion } from "./display";
import { $draft, $editorError, $mode, $opened, draftChanged, draftOpened, editClicked, editorClosed, eventOpened, saveClicked } from "./editor";
import { $actionError, $events, $loadError, actionFailed, fetchEventsFx, refreshRequested } from "./events";
import { $findTimeError, fetchBusyFx, waitFx } from "./find-time";
import { $lang, $weekStart, localeChanged } from "./locale";
import { $reminderEvents } from "./events";
import { loadReminderEventsFx, sendRemindersFx } from "./reminders";
import { $query, $results, $searchProblem, searchFx, searchRequested } from "./search";
import { retryFx } from "./sync";
import { googleRequest } from "@/shared/api/bridge";
import { clearDemo } from "@/shared/api/demo";
import { $tasks, $tasksError } from "./tasks";
import { fetchTasksFx } from "./tasks-requests";
import { tasksRequested } from "./tasks-reading";
import { $uploadError } from "./upload";
import { $range, dateSelected, viewChanged } from "./view";
import "./tasks-shared";

const ME = "me@example.com";
const CAL = `${ME}\u0000primary`;
const status: AuthStatus = { clientSource: "build", accounts: [{ email: ME, signedIn: true, features: ["freebusy"] }] };
const calendar = { id: CAL, googleId: "primary", account: ME, name: "Personal", accessRole: "owner", primary: true, selected: true, defaultReminders: [] } as unknown as Calendar;
const offline: AppError = { kind: "network", message: "offline" };
const event = (over: Partial<CalendarEvent> = {}): CalendarEvent => ({
  key: "k", id: "e", calendarId: CAL, account: ME, title: "", start: new Date(2026, 10, 11, 15), end: new Date(2026, 10, 11, 16),
  allDay: false, recurring: false, ...over,
});

const scopeWith = (values: [unknown, unknown][] = [], handlers: [unknown, unknown][] = []): Scope =>
  fork({
    values: [[$status, status], ...values] as never,
    handlers: [
      [fetchStatusFx, async () => status],
      [fetchCalendarsFx, async () => ({ calendars: [calendar], failed: [], lost: [] })],
      [fetchEventsFx, async ({ id }: { id: number }) => ({ events: [], failed: [], lost: false, id })],
      [fetchTasksFx, async ({ id }: { id: number }) => ({ lists: [], tasks: [], failed: [], id })],
      [loadReminderEventsFx, async () => ({ byCalendar: {}, failed: [] })],
      [sendRemindersFx, async () => 0],
      [retryFx, async () => Promise.reject(new Error("no retries in tests"))],
      [waitFx, async (key: string) => key],
      ...handlers,
    ] as never,
  });

const calls = (scope: Scope, unit: Parameters<typeof createWatch>[0]["unit"]) => {
  const fn = vi.fn();
  createWatch({ unit, scope, fn });
  return fn;
};

/** the language chosen in the settings, for a forked scope */
const choose = (lang: "en" | "de", scope: Scope) => {
  setLang(lang, lang === "en" ? "en-GB" : "de-DE");
  return allSettled(localeChanged, { scope });
};
const format = (s: Parameters<typeof setFormat>[0], scope: Scope) => {
  setFormat(s);
  return allSettled(localeChanged, { scope });
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 10, 11, 12));
});
afterEach(() => {
  vi.useRealTimers();
  setFormat({ weekStart: "system", timeFormat: "system" });
  setLang("ru");
  localeChanged();
});

it("excludes saved subscriptions from preview loads and restores them with the account", async () => {
  const values: [unknown, unknown][] = [[$feeds, [{ id: "sport", url: "https://a.test/a.ics", name: "Sport", color: "#123456" }]], [$holidayRegion, "PL"]];
  const demo = scopeWith(values,
    [[fetchStatusFx, () => ({ clientSource: "none", accounts: [{ email: "demo", signedIn: true, features: [] }] })],
    [fetchCalendarsFx, () => ({ calendars: [{ ...calendar, id: "demo\u0000sample", account: "demo" }], failed: [], lost: [] })]]);
  const loads = calls(demo, fetchEventsFx);
  await allSettled(fetchStatusFx, { scope: demo });
  expect(demo.getState($calendars).map((c) => c.account)).toEqual(["demo"]);
  expect(loads).toHaveBeenCalled();
  for (const [{ calendars }] of loads.mock.calls) expect(calendars.map((c: Calendar) => c.account)).toEqual(["demo"]);
  const restored = scopeWith(values);
  await allSettled(fetchCalendarsFx, { scope: restored, params: { accounts: [ME], id: 1 } });
  expect(restored.getState($calendars).map((c) => c.googleId)).toEqual(["primary", expect.stringContaining(".polish#holiday@"), "sport"]);
});

it("updates the sample task in the open task list but keeps the new task title", async () => {
  const scope = fork({
    values: [[$lang, "en"], [$status, { clientSource: "none", accounts: [{ email: "demo", signedIn: true, features: ["tasks"] }] }]] as never,
    handlers: [[fetchCalendarsFx, () => ({ calendars: [], failed: [], lost: [] })]] as never,
  });
  const titles = () => scope.getState($tasks).map((task) => task.title);
  try {
    setLang("en");
    await googleRequest("demo", "POST", "/tasks/v1/lists/sample/tasks", {}, { title: "Custom task" });
    await allSettled(tasksRequested, { scope });
    expect(titles()).toEqual(expect.arrayContaining(["Custom task", t.demo.shopping]));
    await choose("de", scope);
    expect(titles()).toEqual(expect.arrayContaining(["Custom task", t.demo.shopping]));
  } finally {
    await clearDemo();
  }
});

it("changing the preview language reloads calendars once without scheduling reminders", async () => {
  const scope = scopeWith([[$status, { clientSource: "none", accounts: [{ email: "demo", signedIn: true, features: ["tasks"] }] }]]);
  const loads = calls(scope, fetchCalendarsFx);
  const schedules = calls(scope, loadReminderEventsFx);
  await choose("de", scope);
  expect(loads).toHaveBeenCalledTimes(1);
  expect(loads).toHaveBeenCalledWith(expect.objectContaining({ accounts: ["demo"] }));
  expect(schedules).not.toHaveBeenCalled();
});

it("a setting saved in the window reaches the stores", () => {
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} });
  saveLangSetting("de");
  expect($lang.getState()).toBe("de");
  saveFormatSetting({ weekStart: "saturday" });
  expect($weekStart.getState()).toBe(6);
  vi.unstubAllGlobals();
});

describe("the first day of the week", () => {
  it("moves the week on screen and loads the events of the new days; another format loads nothing", async () => {
    const scope = scopeWith();
    await allSettled(refreshRequested, { scope });
    await allSettled(viewChanged, { scope, params: "week" });
    await allSettled(dateSelected, { scope, params: new Date(2026, 10, 11) });
    expect(toDateKey(scope.getState($range).start)).toBe("2026-11-09");
    const loads = calls(scope, fetchEventsFx);

    await format({ timeFormat: "12h" }, scope);
    expect(loads).not.toHaveBeenCalled();

    await format({ weekStart: "sunday" }, scope);
    expect(toDateKey(scope.getState($range).start)).toBe("2026-11-08");
    expect(loads).toHaveBeenCalledOnce();
    expect(toDateKey(loads.mock.calls[0][0].range.start)).toBe("2026-11-08");
  });
});

describe("the time format", () => {
  it("is taken by the time of the saved data shown offline", async () => {
    const scope = scopeWith([[$offlineSince, new Date(2026, 10, 11, 9, 5).getTime()]]);
    await choose("en", scope);
    expect(scope.getState($offlineText)).toContain("09:05");
    await format({ timeFormat: "12h" }, scope);
    expect(scope.getState($offlineText)).toMatch(/9:05\sam/);
  });

  it("is taken by the reminders that wait in the app, without asking Google; nothing is sent before the first load", async () => {
    const scope = scopeWith([[$reminderEvents, { [CAL]: [event()] }]]);
    const sent = calls(scope, sendRemindersFx);
    const loads = calls(scope, loadReminderEventsFx);
    await format({ timeFormat: "12h" }, scope);
    expect(sent).toHaveBeenCalledOnce();
    expect(sent.mock.calls[0][0].events).toEqual([event()]);
    expect(loads).not.toHaveBeenCalled();

    const empty = scopeWith();
    const nothing = calls(empty, sendRemindersFx);
    await format({ timeFormat: "24h" }, empty);
    expect(nothing).not.toHaveBeenCalled();
  });

  it("keeps the errors on screen", async () => {
    const scope = scopeWith();
    await allSettled(actionFailed, { scope, params: "not saved" });
    await format({ timeFormat: "12h" }, scope);
    expect(scope.getState($actionError)).toBe("not saved");
  });
});

describe("the language", () => {
  it("is taken by the notice that the data is saved", async () => {
    const since = new Date(2026, 10, 11, 9, 5).getTime();
    const scope = scopeWith([[$offlineSince, since]]);
    await format({ timeFormat: "24h" }, scope);
    await choose("en", scope);
    expect(scope.getState($offlineText)).toBe(t.errors.offline("09:05"));
    await choose("de", scope);
    expect(scope.getState($offlineText)).toBe(t.errors.offline("09:05"));
  });

  it("reads the calendars again, and the holidays come in it", async () => {
    const scope = scopeWith([[$holidayRegion, "PL"]]);
    await allSettled(fetchCalendarsFx, { scope, params: { accounts: [ME], id: 1 } });
    const refreshed = calls(scope, refreshRequested);
    await choose("en", scope);
    expect(refreshed).toHaveBeenCalledOnce();
    const holidays = scope.getState($calendars).find((c) => c.holiday);
    expect(holidays).toMatchObject({ name: "Poland", googleId: "en.polish#holiday@group.v.calendar.google.com" });
  });

  describe("with holidays switched off", () => {
    const OLD = `${ME}\u0000ru.polish#holiday@group.v.calendar.google.com`;
    const loaded = async (visibility: Record<string, boolean>, handlers: [unknown, unknown][] = []) => {
      const scope = scopeWith([[$holidayRegion, "PL"], [$visibility, visibility]], handlers);
      await allSettled(fetchCalendarsFx, { scope, params: { accounts: [ME], id: 1 } });
      return scope;
    };
    const shown = (scope: Scope) => scope.getState($visibleCalendars).some((c) => c.holiday);

    it("keeps them off when another account becomes the first one", async () => {
      const accounts = [{ ...status.accounts[0], signedIn: false }, { ...status.accounts[0], email: "second@example.com" }];
      const scope = await loaded({}, [[fetchStatusFx, async () => ({ ...status, accounts })]]);
      await allSettled(calendarToggled, { scope, params: OLD });
      await allSettled(fetchStatusFx, { scope });
      expect(scope.getState($calendars).find((c) => c.holiday)?.account).toBe("second@example.com");
      expect(shown(scope)).toBe(false);
    });

    it("keeps them off, and on again once they are switched on", async () => {
      const scope = await loaded({});
      expect(shown(scope)).toBe(true);
      await allSettled(calendarToggled, { scope, params: OLD });
      expect(shown(scope)).toBe(false);
      await choose("en", scope);
      expect(shown(scope)).toBe(false);
      await allSettled(calendarToggled, { scope, params: OLD.replace("ru.", "en.") });
      expect(shown(scope)).toBe(true);
      await choose("de", scope);
      expect(shown(scope)).toBe(true);
    });

    it("the choice of an older version holds until a new one", async () => {
      const scope = await loaded({ [OLD]: false });
      expect(shown(scope)).toBe(false);
      await allSettled(calendarToggled, { scope, params: OLD });
      expect(shown(scope)).toBe(true);
    });
  });

  describe("with holidays on screen", () => {
    const OLD = `${ME}\u0000ru.polish#holiday@group.v.calendar.google.com`;
    const holiday = event({ key: "h", id: "h", calendarId: OLD, title: "День независимости", allDay: true });
    const withHolidays = async (handlers: [unknown, unknown][] = []) => {
      const scope = scopeWith([[$holidayRegion, "PL"]], handlers);
      await allSettled(fetchCalendarsFx, { scope, params: { accounts: [ME], id: 1 } });
      return scope;
    };

    it("names them in it when Google does not answer, and takes the old ones off", async () => {
      let online = true;
      const answer = async () => (online ? { calendars: [calendar], failed: [], lost: [] } : Promise.reject(offline));
      const events = async ({ id }: { id: number }) =>
        online ? { events: [event(), holiday], failed: [], lost: false, id } : Promise.reject(offline);
      const scope = await withHolidays([[fetchCalendarsFx, answer], [fetchEventsFx, events]]);
      expect(scope.getState($events)).toHaveLength(2);
      online = false;
      await choose("en", scope);
      expect(scope.getState($calendars).find((c) => c.holiday)?.name).toBe("Poland");
      expect(scope.getState($events)).toEqual([event()]);
    });

    it("closes the card of one: its calendar is another in each language", async () => {
      const scope = await withHolidays();
      await allSettled(eventOpened, { scope, params: holiday });
      await choose("en", scope);
      expect([scope.getState($opened), scope.getState($draft)]).toEqual([null, null]);
    });

    it("closes nothing when no card is open", async () => {
      const failures = vi.spyOn(console, "error").mockImplementation(() => {});
      const scope = await withHolidays();
      const closed = calls(scope, editorClosed);
      await choose("en", scope);
      expect(closed).not.toHaveBeenCalled();
      expect(failures).not.toHaveBeenCalled();
      failures.mockRestore();
    });

    it("leaves the card of any other event open, and a form with what is typed there", async () => {
      const scope = await withHolidays();
      await allSettled(eventOpened, { scope, params: event() });
      await choose("en", scope);
      expect(scope.getState($opened)).toEqual(event());
      await allSettled(editClicked, { scope });
      await allSettled(draftChanged, { scope, params: { title: "Typed" } });
      await choose("de", scope);
      expect(scope.getState($draft)?.title).toBe("Typed");
    });

    it("leaves the form of an event whose account is signed out: what is typed there stays", async () => {
      const scope = await withHolidays();
      await allSettled(eventOpened, { scope, params: event({ calendarId: "work@example.com\u0000primary" }) });
      await allSettled(editClicked, { scope });
      await allSettled(draftChanged, { scope, params: { title: "Typed" } });
      await choose("en", scope);
      expect(scope.getState($draft)?.title).toBe("Typed");
    });
  });

  it.each([
    ["sign-in", $authError],
    ["event form", $editorError],
    ["upload", $uploadError],
    ["tasks", $tasksError],
    ["widget's task", $taskError],
  ])("takes the old text of the %s error off the screen", async (_, store) => {
    const scope = scopeWith([[store, "старый текст"]]);
    await choose("en", scope);
    expect(scope.getState(store)).toBeNull();
  });

  it("takes the old text of a failed action off; a failure after it is in the new language", async () => {
    const scope = scopeWith();
    await allSettled(actionFailed, { scope, params: "старый текст" });
    await choose("en", scope);
    expect(scope.getState($actionError)).toBeNull();
    await allSettled(actionFailed, { scope, params: t.errors.createFailed });
    expect(scope.getState($actionError)).toBe("Couldn't create the event");
  });

  it("writes a load error again", async () => {
    const fail = async () => Promise.reject({ kind: "other", message: t.errors.network });
    const scope = scopeWith([], [[fetchCalendarsFx, fail]]);
    await allSettled(refreshRequested, { scope });
    expect(scope.getState($loadError)).toBe(t.errors.network);
    await choose("en", scope);
    expect(scope.getState($loadError)).toBe(t.errors.network);
  });

  it("takes a load error off while the events are asked for again", async () => {
    let answer = async () => Promise.reject({ kind: "other", message: "старый текст" });
    const scope = scopeWith([], [[fetchCalendarsFx, () => answer()]]);
    await allSettled(refreshRequested, { scope });
    expect(scope.getState($loadError)).toBe("старый текст");
    answer = () => new Promise(() => {});
    void choose("en", scope);
    await Promise.resolve();
    expect(scope.getState($loadError)).toBeNull();
  });

  it("names the accounts that did not answer in the new language while they are asked again", async () => {
    let answer = async () => ({ calendars: [calendar], failed: ["work@example.com"], lost: [] as string[] });
    const scope = scopeWith([], [[fetchCalendarsFx, () => answer()]]);
    await allSettled(refreshRequested, { scope });
    answer = () => new Promise(() => {});
    void choose("en", scope);
    await Promise.resolve();
    expect(scope.getState($loadError)).toBe(t.errors.accountsFailed("work@example.com"));
  });

  it("asks for the sign-in status again when it could not be read, and only then", async () => {
    const fail = vi.fn(async () => Promise.reject({ kind: "other", message: t.errors.network }));
    const scope = scopeWith([[$statusError, "старый текст"]], [[fetchStatusFx, fail]]);
    await choose("en", scope);
    expect(scope.getState($statusError)).toBe(t.errors.network);

    const fine = scopeWith();
    const asked = calls(fine, fetchStatusFx);
    await choose("de", fine);
    expect(asked).not.toHaveBeenCalled();
  });

  it("searches again after a problem, taking its old text off at once", async () => {
    const failed: AppError = { ...offline };
    let fails = true;
    const answer = async ({ id }: { id: number }) =>
      fails ? Promise.reject(failed) : { id, results: [event()], failed: [], cut: false };
    const scope = scopeWith([[$query, "call"]], [[searchFx, answer]]);
    await allSettled(searchRequested, { scope });
    expect(scope.getState($searchProblem)).toBe(t.search.failed("offline"));
    await choose("en", scope);
    expect(scope.getState($searchProblem)).toBe(t.search.failed("offline"));

    fails = false;
    const answered = choose("de", scope);
    expect(scope.getState($searchProblem)).toBeNull();
    await answered;
    expect(scope.getState($results)).toEqual([event()]);
  });

  it("searches again in the holidays of the new language; nothing is searched for without a text", async () => {
    const answer = async ({ id, calendars }: { id: number; calendars: Calendar[] }) =>
      ({ id, results: calendars.map((c) => event({ key: c.id, title: c.name })), failed: [], cut: false });
    const scope = scopeWith([[$holidayRegion, "PL"], [$query, "independence"]], [[searchFx, answer]]);
    await allSettled(fetchCalendarsFx, { scope, params: { accounts: [ME], id: 1 } });
    await allSettled(searchRequested, { scope });
    expect(scope.getState($results)?.map((e) => e.title)).toEqual(["Personal", "Польша"]);
    const answered = choose("en", scope);
    expect(scope.getState($results)).toBeNull();
    await answered;
    expect(scope.getState($results)?.map((e) => e.title)).toEqual(["Personal", "Poland"]);

    const empty = scopeWith();
    const searched = calls(empty, searchFx);
    await choose("de", empty);
    expect(searched).not.toHaveBeenCalled();
  });

  it("is the one the form answers in when Save is pressed after the change", async () => {
    const scope = scopeWith();
    const draft = {
      calendarId: CAL, title: "", allDay: false, startDate: "2026-11-11", startTime: "14:00", endDate: "2026-11-11", endTime: "13:00",
      location: "", description: "", recurrence: [],
    };
    await allSettled(draftOpened, { scope, params: draft });
    const before = t.errors.endBeforeStart;
    await choose("en", scope);
    await allSettled(saveClicked, { scope });
    expect(t.errors.endBeforeStart).not.toBe(before);
    expect(scope.getState($editorError)).toBe(t.errors.endBeforeStart);
  });

  it("asks the guests' time again when it failed, and only then", async () => {
    const draft = {
      calendarId: CAL, title: "", allDay: false, startDate: "2026-11-11", startTime: "14:00", endDate: "2026-11-11", endTime: "15:00",
      location: "", description: "", recurrence: [], guests: [{ email: "anna@example.com" }],
    };
    const opened: [unknown, unknown][] = [[$draft, draft], [$mode, "edit"]];
    const fail = async () => Promise.reject(offline);
    const scope = scopeWith([...opened, [$findTimeError, "старый текст"]], [[fetchBusyFx, fail]]);
    await choose("en", scope);
    expect(scope.getState($findTimeError)).toBe(t.findTime.failed("offline"));

    const fine = scopeWith(opened, [[fetchBusyFx, fail]]);
    const asked = calls(fine, waitFx);
    await choose("de", fine);
    expect(asked).not.toHaveBeenCalled();
  });
});

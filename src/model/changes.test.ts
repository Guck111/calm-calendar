// @vitest-environment jsdom
// What each write leaves on screen, in the widget, in the reminders and in the saved answers while Google cannot be
// read: the whole app over a Google that keeps its events and series
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { moment } from "@/shared/api/changes.test-utils";
import { flatten, memoryEvents } from "@/shared/api/memory";
import type { SharedSchedule } from "@/shared/api/schedule";
import type { AppError, CalendarEvent, EventDraft, Scope } from "@/shared/api/types";
import { localTimeZone } from "@/shared/lib/date";
import { fromEvent, remindInQuietChange } from "./event-draft";

const mocks = vi.hoisted(() => ({
  google: vi.fn(), logError: vi.fn(), broadcast: vi.fn(), invoke: vi.fn(async (_command: string, _args?: unknown) => undefined), accounts: [] as string[], disk: new Map<string, string>(),
}));
vi.mock("@/shared/lib/log", async (original) => ({ ...(await original<object>()), logError: mocks.logError }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("@/shared/api/bus", async (original) => ({ ...(await original<object>()), inTauri: true, broadcast: mocks.broadcast }));
vi.mock("@/shared/api/bridge", async (original) => ({
  ...(await original<object>()),
  googleRequest: mocks.google,
  ...(await import("@/shared/api/mine.test-utils")).mineOn(mocks.disk),
  signOut: async (account: string) => {
    mocks.accounts = mocks.accounts.filter((a) => a !== account);
    (await import("@/shared/api/cache")).clearCache(account);
  },
  getAuthStatus: async () => ({ clientSource: "file", accounts: mocks.accounts.map((email) => ({ email, signedIn: true, features: [] })) }),
}));

type Json = Record<string, unknown>;
type Request = { method: string; path: string; body?: Json };
const NOW = new Date(2026, 10, 9, 8);
const PAUSED: AppError = { kind: "paused", message: "wait", retryIn: 60_000 };
const OFFLINE: AppError = { kind: "network", message: "offline" };
const LIMIT: AppError = { kind: "google", status: 403, reason: "rateLimitExceeded", message: "403" };
const ME = "me@x";
const WORK = "work@x";

/** by calendar at Google */
let events: Record<string, Json[]>;
/** the calendars of each account */
let lists: Record<string, string[]>;
/** what the reads of an account get instead of an answer */
let reads: (account: string) => AppError | undefined;
/** what a change gets: a refusal, which Google does not do, or a lost answer to one it did */
let refused: (request: Request) => AppError | undefined;
let lost: (request: Request) => boolean;
/** the changes wait for answer() */
let held: { answer: () => void; request: Request }[] | undefined;
/** Google gives no days of the new series */
let noDays: boolean;
let clock: number;
let requests: string[];

const EVENTS = /^\/calendar\/v3\/calendars\/([^/]+)\/events(?:\/([^/?]+))?(\/instances|\/move)?$/;
const statusOf = (e: unknown) => {
  const status = Number(/^\d{3}/.exec((e as AppError).message)?.[0]);
  return Object.assign({}, e, status ? { status } : {});
};
const answerOf = (path: string, method: string, query: Record<string, string>, body?: Json): unknown => {
  const [, calendar] = EVENTS.exec(path) as RegExpExecArray;
  const name = decodeURIComponent(calendar);
  try {
    const answer = memoryEvents(events, name, EVENTS.exec(path) as RegExpExecArray, () => `made${++clock}`, method, query, body) as Json | null;
    if (path.endsWith("/move")) {
      // seen live: the answer has the time of the change before the move, the event itself a new one
      const moved = events[query.destination].find((e) => e.id === answer?.id) as Json;
      moved.updated = new Date(++clock).toISOString();
      return JSON.parse(JSON.stringify(answer));
    }
    const isEvent = method !== "GET" && answer?.id;
    // Google does not count a change of the reminders alone
    if (isEvent && (Object.keys(body ?? {}).some((field) => field !== "reminders") || method === "POST")) answer.updated = new Date(++clock).toISOString();
    return answer && JSON.parse(JSON.stringify(answer));
  } catch (e) {
    throw statusOf(e);
  }
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"], now: NOW });
  localStorage.clear();
  mocks.disk.clear();
  mocks.accounts = [ME];
  lists = { [ME]: [ME, "team"], [WORK]: [WORK, "team"] };
  events = { [ME]: [], [WORK]: [], team: [] };
  [reads, refused, lost, held] = [() => undefined, () => undefined, () => false, undefined];
  clock = NOW.getTime();
  noDays = false;
  requests = [];
  mocks.google.mockImplementation(async (account: string, method: string, path: string, query: Record<string, string> = {}, body?: Json) => {
    const isRead = method === "GET" && (path.endsWith("calendarList") || (path.endsWith("/events") && !query.iCalUID));
    const failure = isRead ? reads(account) : undefined;
    if (failure) throw failure;
    if (path.endsWith("calendarList")) {
      return { items: lists[account].map((id) => ({ id, summary: id, selected: true, accessRole: "owner", primary: id === account, defaultReminders: [{ method: "popup", minutes: 10 }] })) };
    }
    if (method === "GET") return noDays && path.endsWith("/instances") && query.timeMin ? { items: [] } : answerOf(path, method, query, body);
    const request = { method, path, body };
    requests.push(`${method} ${path.split("/events")[1]}`);
    const refusal = refused(request);
    if (refusal) throw refusal;
    const answer = answerOf(path, method, query, body);
    const waiting = held;
    if (waiting) await new Promise<void>((done) => waiting.push({ answer: done, request }));
    if (lost(request)) throw OFFLINE;
    return answer;
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

const wait = async (ms = 0) => {
  await vi.advanceTimersByTimeAsync(ms);
  for (let i = 0; i < 5; i++) await vi.advanceTimersByTimeAsync(0);
};

/** the main window, started, with the week of 9-15 November on screen and the widget shown */
const started = async () => {
  vi.resetModules();
  mocks.broadcast.mockClear();
  mocks.invoke.mockClear();
  const [auth, model, editor, undo, sync, view, schedule, locale] = await Promise.all([
    import("./auth"), import("./events"), import("./editor"), import("./undo-bar"), import("./sync"), import("./view"), import("./schedule"), import("./locale"), import("./reminders"), import("./deletions-send"), import("./moved-meanwhile"), import("./undo-move"),
  ]);
  sync.retryFx.use(() => new Promise(() => {}));
  // as main.tsx does before the first event is on the screen
  await (await import("./deletions")).readDeletionsFx();
  view.viewChanged("week");
  schedule.windowsShown({ widget: true, agenda: false, number: 1 });
  auth.appStarted();
  await wait();
  const text = (title: string, start: Date | string, account: string) => `${account === ME ? "" : "work: "}${title} ${new Date(start).getDate()}/${new Date(start).getHours()}`;
  const inWeek = (e: { start: Date | string }) => new Date(e.start) < new Date(2026, 10, 16);
  const screen = () => model.$events.getState().map((e) => text(e.title, e.start, e.account)).sort();
  const widget = () => {
    const sent = mocks.broadcast.mock.calls.filter(([name]) => name === "events-shared").at(-1)?.[1] as SharedSchedule;
    return (sent.events ?? []).filter(inWeek).map((e) => text(e.title, e.start, e.account)).sort();
  };
  /** the coming two days, as sent to Rust */
  const reminders = () => {
    locale.localeChanged();
    const { items } = mocks.invoke.mock.calls.filter(([name]) => name === "schedule_reminders").at(-1)?.[1] as { items: { title: string; start: number; alert?: boolean; accounts: string[] }[] };
    return [...new Set(items.filter((i) => !i.alert).map((i) => text(i.title, new Date(i.start), i.accounts[0])))].sort();
  };
  const find = (title: string, day: number, account = ME): CalendarEvent => {
    const found = model.$events.getState().find((e) => e.title === title && e.start.getDate() === day && e.account === account);
    if (!found) throw new Error(`no ${title} on ${day}: ${screen().join(", ")}`);
    return found;
  };
  const draftOf = (e: CalendarEvent, over: Partial<EventDraft>): EventDraft => {
    const series = events[e.calendarId.split("\u0000")[1]].find(({ id }) => id === e.recurringEventId);
    return { ...fromEvent(e, series?.recurrence as string[] | undefined), ...over };
  };
  const save = async (e: CalendarEvent, over: Partial<EventDraft>, scope: Scope = "this") => {
    const saved = editor.saveFx({ draft: draftOf(e, over), scope }).then(() => undefined, (error: AppError) => error);
    await wait(20_000);
    return saved;
  };
  const remove = async (e: CalendarEvent, scope: Scope = "this") => {
    editor.deleteRequested({ scope, event: e });
    undo.undoDismissed();
    await wait();
  };
  const refresh = async () => {
    model.refreshRequested();
    await wait();
  };
  return { auth, model, editor, undo, view, screen, widget, reminders, find, draftOf, save, remove, refresh };
};
type App = Awaited<ReturnType<typeof started>>;

const time = (day: number, hour: number) => ({ dateTime: new Date(2026, 10, day, hour).toISOString(), timeZone: "UTC" });
const single = (title: string, day: number, hour = 12, over: Json = {}): Json =>
  ({ id: title.toLowerCase(), iCalUID: `${title}@g`, summary: title, start: time(day, hour), end: time(day, hour + 1), updated: NOW.toISOString(), ...over });
/** every day at 12 from 9 to 13 November */
const daily = (over: Json = {}): Json => ({ ...single("Daily", 9), recurrence: ["RRULE:FREQ=DAILY;COUNT=5"], ...over });
/** a day of the series with changes of its own */
const own = (calendar: string, day: number, over: Json): void => {
  const found = flatten(events[calendar]).find((e) => e.recurringEventId && new Date((e.start as { dateTime: string }).dateTime).getDate() === day) as Json;
  events[calendar].push({ ...found, ...over });
};
const days = (...list: number[]) => list.map((d) => `Daily ${d}/12`);

/** Makes a change while Google refuses the reads, then starts the app again without a network, then with Google back */
const everywhere = async (app: App, change: () => Promise<unknown>, expected: string[], after = expected) => {
  let changed = false;
  const before = refused;
  refused = (request) => {
    changed = true;
    return before(request);
  };
  const mayRead = reads;
  reads = (account) => (changed ? PAUSED : mayRead(account));
  await change();
  // an all-day event has no reminder of its own here
  const soon = (list: string[]) => list.filter((e) => / (9|10)\/(?!0)/.test(e)).sort();
  const all = [...expected].sort();
  expect({ screen: app.screen(), widget: app.widget(), reminders: app.reminders() }).toEqual({ screen: all, widget: all, reminders: soon(expected) });
  await app.refresh();
  expect({ screen: app.screen(), widget: app.widget() }).toEqual({ screen: all, widget: all });
  reads = () => OFFLINE;
  const offline = await started();
  expect({ saved: offline.screen(), widget: offline.widget() }).toEqual({ saved: all, widget: all });
  reads = () => undefined;
  await offline.refresh();
  expect(offline.screen()).toEqual([...after].sort());
};

/** a new event like the one on screen */
const newDraft = (app: App, e: CalendarEvent, over: Partial<EventDraft>): EventDraft => {
  const { id: _, baseline: __, originalCalendarId: ___, ...draft } = app.draftOf(e, over);
  return draft as EventDraft;
};
const hoursOf = (app: App) => app.model.$events.getState().map((e) => [e.title, e.start.getHours()]);
const NO: AppError = { kind: "google", status: 403, message: "403: no" };

describe("this and following", () => {
  const following = async (day: number, over: Partial<EventDraft>, expected: string[], after = expected) => {
    const app = await started();
    await everywhere(app, () => app.save(app.find("Daily", day), over, "following"), expected, after);
  };
  beforeEach(() => void (events[ME] = [daily()]));

  it("changed: the days stay as they were until Google is read", async () => {
    await following(11, { location: "Room 1" }, days(9, 10, 11, 12, 13));
  });

  it("changed: a day with its own title is there once, as it is in the new series", async () => {
    own(ME, 12, { summary: "Special" });
    await following(11, { location: "Room 1" }, [...days(9, 10, 11, 13), "Special 12/12"]);
  });

  it("changed: a day moved to another one is there once, a cancelled one is not", async () => {
    own(ME, 12, { summary: "Moved", start: time(14, 15), end: time(14, 16) });
    own(ME, 13, { status: "cancelled" });
    await following(11, { location: "Room 1" }, [...days(9, 10, 11), "Moved 14/15"]);
  });

  it("changed: once a refresh in the middle has brought the new series, each day is there once", async () => {
    own(ME, 12, { summary: "Special" });
    const app = await started();
    held = [];
    const saving = app.save(app.find("Daily", 11), { location: "Room 1" }, "following");
    await vi.waitFor(() => expect(held).toHaveLength(1));
    held[0].answer();
    // the new series and its changed day are at Google, the old one is still whole
    await vi.waitFor(() => expect(held).toHaveLength(2));
    await app.refresh();
    expect(app.screen()).toHaveLength(8);
    reads = () => PAUSED;
    held.splice(0).forEach(({ answer }) => answer());
    await vi.waitFor(() => expect(held).toHaveLength(1));
    held.splice(0).forEach(({ answer }) => answer());
    await wait(20_000);
    expect(await saving).toBeUndefined();
    expect(app.screen()).toEqual([...days(10, 11, 13, 9), "Special 12/12"]);
    expect(app.widget()).toEqual(app.screen());
  });

  describe("a later day changed on screen before the days of the new series are there", () => {
    const drag = (app: App, day: number, hour: number) =>
      void app.editor.eventMoved({ event: app.find("Daily", day), start: new Date(2026, 10, day, hour), end: new Date(2026, 10, day, hour + 1) });
    const atGoogle = () => flatten(events[ME]).filter((e) => e.status !== "cancelled" && !e.recurrence)
      .map((e) => `${e.summary} ${new Date((e.start as { dateTime: string }).dateTime).getDate()}/${new Date((e.start as { dateTime: string }).dateTime).getHours()}`).sort();
    const moved = { startDate: "2026-11-11", startTime: "14:00", endDate: "2026-11-11", endTime: "15:00", timeZone: localTimeZone() };

    /** the change is made while the first request of the save has no answer */
    const during = async (over: Partial<EventDraft>, change: (app: App) => void) => {
      const app = await started();
      held = [];
      const saving = app.save(app.find("Daily", 11), over, "following");
      await vi.waitFor(() => expect(held).toHaveLength(1));
      change(app);
      const [first] = held;
      held = undefined;
      first.answer();
      expect(await saving).toBeUndefined();
      await app.refresh();
      expect(app.screen()).toEqual(atGoogle());
      return app;
    };

    it.each([
      ["with a new place", { location: "Room 1" }, ["Daily 10/12", "Daily 11/12", "Daily 12/18", "Daily 13/12", "Daily 9/12"]],
      ["at another time", moved, ["Daily 10/12", "Daily 11/14", "Daily 12/18", "Daily 13/14", "Daily 9/12"]],
    ])("dragged while the series is saved %s: it is where it was dropped, once", async (_, over, expected) => {
      const app = await during(over, (app) => drag(app, 12, 18));
      expect(app.screen()).toEqual(expected);
    });

    it("given a title of its own while the series is saved", async () => {
      const app = await during({ location: "Room 1" }, (app) => {
        const day = app.find("Daily", 12);
        void app.editor.patchFx({ draft: { ...app.draftOf(day, { title: "Special" }), id: day.id }, patch: { title: "Special" } });
      });
      expect(app.screen()).toEqual([...days(10, 11, 13, 9), "Special 12/12"]);
    });

    it("answered after the save: the answer is of the day in the new series", async () => {
      events[ME] = [daily({ organizer: { email: "boss@x" }, attendees: [{ email: "boss@x", organizer: true }, { email: ME, self: true, responseStatus: "needsAction" }] })];
      const app = await started();
      reads = () => (requests.length ? PAUSED : undefined);
      await app.save(app.find("Daily", 11), { remindInQuiet: true }, "following");
      await app.editor.rsvpFx({ event: app.find("Daily", 12), status: "declined" });
      const answers = flatten(events[ME]).filter((e) => (e.attendees as { self?: boolean; responseStatus?: string }[] | undefined)?.some((a) => a.responseStatus === "declined"));
      expect(answers.map((e) => new Date((e.start as { dateTime: string }).dateTime).getDate())).toEqual([12]);
      expect(app.screen().filter((e) => e.includes(" 12/"))).toHaveLength(1);
    });

    it("dragged after the save, while Google cannot be read: it is there once", async () => {
      const app = await started();
      reads = () => (requests.length ? PAUSED : undefined);
      await app.save(app.find("Daily", 11), { location: "Room 1" }, "following");
      drag(app, 12, 18);
      await wait(1_000);
      expect(app.screen().filter((e) => e.includes(" 12/"))).toEqual(["Daily 12/18"]);
      expect(atGoogle()).toEqual(["Daily 10/12", "Daily 11/12", "Daily 12/18", "Daily 13/12", "Daily 9/12"]);
    });

    it("of an all-day series, given a title of its own", async () => {
      events[ME] = [daily({ start: { date: "2026-11-09" }, end: { date: "2026-11-10" } })];
      const app = await started();
      reads = () => (requests.length ? PAUSED : undefined);
      await app.save(app.find("Daily", 11), { location: "Room 1" }, "following");
      for (const [day, title] of [[10, "Early"], [11, "First"], [12, "Special"]] as const) {
        expect(await app.save(app.find("Daily", day), { title })).toBeUndefined();
      }
      reads = () => undefined;
      await app.refresh();
      expect(app.screen()).toEqual(["Daily 13/0", "Daily 9/0", "Early 10/0", "First 11/0", "Special 12/0"]);
    });

    it("split once more from an earlier day: a day after both splits is in the series of the first one", async () => {
      const app = await started();
      reads = () => (requests.length ? PAUSED : undefined);
      await app.save(app.find("Daily", 12), { location: "Room 1" }, "following");
      await app.save(app.find("Daily", 11), { location: "Room 2" }, "following");
      drag(app, 13, 18);
      await wait(1_000);
      expect(atGoogle()).toEqual(["Daily 10/12", "Daily 11/12", "Daily 12/12", "Daily 13/18", "Daily 9/12"]);
    });

    describe("the new series changed once more before Google is read", () => {
      const twice = async (day: number, over: Partial<EventDraft>) => {
        const app = await started();
        reads = () => (requests.length ? PAUSED : undefined);
        await app.save(app.find("Daily", 11), { location: "Room 1" }, "following");
        expect(await app.save(app.find("Daily", day), over, "following")).toBeUndefined();
        return app;
      };
      const at = (day: number, hour: number) =>
        ({ startDate: `2026-11-${day}`, startTime: `${hour}:00`, endDate: `2026-11-${day}`, endTime: `${hour + 1}:00`, timeZone: localTimeZone() });

      it.each([
        ["split from a later day", 12, { location: "Room 2" }, ["Daily 10/12", "Daily 11/12", "Daily 12/12", "Daily 13/18", "Daily 9/12"]],
        ["split from a later day at another time", 12, at(12, 14), ["Daily 10/12", "Daily 11/12", "Daily 12/14", "Daily 13/18", "Daily 9/12"]],
        ["moved whole to another time", 11, at(11, 14), ["Daily 10/12", "Daily 11/14", "Daily 12/14", "Daily 13/18", "Daily 9/12"]],
        ["changed whole at the same time", 11, { location: "Room 2" }, ["Daily 10/12", "Daily 11/12", "Daily 12/12", "Daily 13/18", "Daily 9/12"]],
      ])("%s: a day after that is where it was dropped, once", async (_, day, over, expected) => {
        const app = await twice(day, over);
        drag(app, 13, 18);
        await wait(1_000);
        expect(app.model.$actionError.getState()).toBeNull();
        expect(atGoogle()).toEqual(expected);
        reads = () => undefined;
        await app.refresh();
        expect(app.screen()).toEqual(expected);
      });

      it("split from a later day: a day between the two stays in the middle series", async () => {
        events[ME] = [daily({ recurrence: ["RRULE:FREQ=DAILY;COUNT=7"] })];
        const app = await twice(13, at(13, 14));
        drag(app, 12, 18);
        await wait(1_000);
        expect(app.model.$actionError.getState()).toBeNull();
        expect(atGoogle()).toEqual(["Daily 10/12", "Daily 11/12", "Daily 12/18", "Daily 13/14", "Daily 14/14", "Daily 15/14", "Daily 9/12"]);
      });

      it.each([
        ["split twice", [[11, { location: "Room 1" }], [12, { location: "Room 2" }]]],
        ["split, moved whole and split", [[11, { location: "Room 1" }], [11, at(11, 14)], [12, { location: "Room 2" }]]],
      ] as [string, [number, Partial<EventDraft>][]][])("%s, and the last series is being moved: an old day waits for that too", async (_, saves) => {
        const app = await started();
        const old = app.find("Daily", 13);
        for (const [day, over] of saves) expect(await app.save(app.find("Daily", day), over, "following")).toBeUndefined();
        held = [];
        const saving = app.save(app.find("Daily", 12), at(12, 16), "following");
        await vi.waitFor(() => expect(held).toHaveLength(1));
        app.editor.eventMoved({ event: old, start: new Date(2026, 10, 13, 18), end: new Date(2026, 10, 13, 19) });
        await wait(1_000);
        expect(held).toHaveLength(1);
        const [move] = held;
        held = undefined;
        move.answer();
        expect(await saving).toBeUndefined();
        await wait(1_000);
        expect(app.model.$actionError.getState()).toBeNull();
        expect(atGoogle().filter((e) => / 1[23]/.test(e))).toEqual(["Daily 12/16", "Daily 13/18"]);
      });

      it("split twice, then the series of the first split goes on again: a later day is in that one", async () => {
        const app = await twice(12, { location: "Room 2" });
        const madeSeries = (place: string) => events[ME].find(({ location, recurrence }) => recurrence && location === place) as Json;
        const last = madeSeries("Room 2");
        events[ME] = events[ME].filter((e) => e !== last);
        madeSeries("Room 1").recurrence = ["RRULE:FREQ=DAILY;COUNT=3"];
        drag(app, 13, 18);
        await wait(1_000);
        expect(app.model.$actionError.getState()).toBeNull();
        expect(atGoogle()).toEqual(["Daily 10/12", "Daily 11/12", "Daily 12/12", "Daily 13/18", "Daily 9/12"]);
      });

      it("moved whole while an old day dragged meanwhile waits for it: the day is where it was dropped", async () => {
        // a day with a place of its own is shown in the new series at once, the later ones are not
        own(ME, 11, { location: "Room 1" });
        const app = await started();
        reads = () => (requests.length ? PAUSED : undefined);
        await app.save(app.find("Daily", 11), { title: "Daily", description: "New" }, "following");
        const first = app.find("Daily", 11);
        expect(first.recurringEventId).not.toBe("daily");
        held = [];
        const saving = app.save(first, at(11, 14), "following");
        await vi.waitFor(() => expect(held).toHaveLength(1));
        drag(app, 13, 18);
        await wait(1_000);
        const [move] = held;
        held = undefined;
        move.answer();
        expect(await saving).toBeUndefined();
        await wait(1_000);
        expect(app.model.$actionError.getState()).toBeNull();
        expect(atGoogle()).toEqual(["Daily 10/12", "Daily 11/14", "Daily 12/14", "Daily 13/18", "Daily 9/12"]);
      });

      it("moved whole to a later day: a day it has no more is refused by Google, nothing else changes", async () => {
        const app = await twice(11, at(13, 12));
        const before = atGoogle();
        const event = app.find("Daily", 12);
        await expect(app.editor.moveFx({ event, start: new Date(2026, 10, 12, 18), end: new Date(2026, 10, 12, 19) })).rejects.toMatchObject({ status: 404 });
        expect(atGoogle()).toEqual(before);
      });

      it("moved whole to another time, then split: the days go by both", async () => {
        const app = await twice(11, at(11, 14));
        expect(await app.save(app.find("Daily", 12), { location: "Room 3" }, "following")).toBeUndefined();
        drag(app, 13, 18);
        await wait(1_000);
        expect(atGoogle()).toEqual(["Daily 10/12", "Daily 11/14", "Daily 12/14", "Daily 13/18", "Daily 9/12"]);
        expect(flatten(events[ME]).find((e) => new Date((e.start as { dateTime: string }).dateTime).getHours() === 18)?.location).toBe("Room 3");
      });
    });

    it.each([
      ["at another time: Undo gives the time of the new series", false, "Daily 12/14"],
      ["at another time, the day has a time of its own: Undo gives that one", true, "Daily 12/16"],
    ])("dragged after the series was saved %s", async (_, isOwn, back) => {
      if (isOwn) own(ME, 12, { start: time(12, 16), end: time(12, 17) });
      const app = await started();
      reads = () => (requests.length ? PAUSED : undefined);
      await app.save(app.find("Daily", 11), moved, "following");
      drag(app, 12, 18);
      await wait(1_000);
      expect(atGoogle()).toContain("Daily 12/18");
      app.undo.undoClicked();
      await wait(1_000);
      expect(app.model.$actionError.getState()).toBeNull();
      expect(atGoogle()).toContain(back);
      expect(app.screen().filter((e) => e.includes(" 12/"))).toEqual([back]);
    });

    describe("after the save, while the old days are on screen", () => {
      const splitApp = async (over: Partial<EventDraft> = { location: "Room 1" }) => {
        const app = await started();
        reads = () => (requests.length ? PAUSED : undefined);
        await app.save(app.find("Daily", 11), over, "following");
        return app;
      };
      const old = (app: App, day: number) => {
        const event = app.find("Daily", day);
        expect(event.recurringEventId).toBe("daily");
        return event;
      };
      const dragOld = (app: App, event: CalendarEvent, day: number, hour: number) =>
        app.editor.moveFx({ event, start: new Date(2026, 10, day, hour), end: new Date(2026, 10, day, hour + 1) });

      it("dragged three days away and undone: it is back", async () => {
        const app = await splitApp();
        app.editor.eventMoved({ event: old(app, 12), start: new Date(2026, 10, 15, 12), end: new Date(2026, 10, 15, 13) });
        await wait(1_000);
        expect(atGoogle()).toContain("Daily 15/12");
        app.undo.undoClicked();
        await wait(1_000);
        expect(app.model.$actionError.getState()).toBeNull();
        expect(atGoogle()).toEqual([...days(10, 11, 12, 13, 9)]);
      });

      it("moved far before the split and carried along, then dragged: it is where it was dropped", async () => {
        own(ME, 12, { start: time(15, 12), end: time(15, 13) });
        const app = await started();
        const event = app.find("Daily", 15);
        reads = () => (requests.length ? PAUSED : undefined);
        await app.save(app.find("Daily", 11), { location: "Room 1" }, "following");
        await dragOld(app, event, 14, 18);
        expect(atGoogle()).toEqual(["Daily 10/12", "Daily 11/12", "Daily 13/12", "Daily 14/18", "Daily 9/12"]);
      });

      it.each([
        ["the new series stays", false, ["Room 1 12", "undefined 18"]],
        ["the new series is deleted", true, ["undefined 18"]],
      ])("the old series goes on again, %s: a day of it is its own", async (_, isDeleted, expected) => {
        const app = await splitApp();
        const event = old(app, 12);
        const series = events[ME].find(({ id }) => id === "daily") as Json;
        series.recurrence = ["RRULE:FREQ=DAILY;COUNT=5"];
        if (isDeleted) events[ME] = [series];
        await dragOld(app, event, 12, 18);
        const on12 = flatten(events[ME]).map((e) => ({ place: e.location, start: new Date((e.start as { dateTime: string }).dateTime) })).filter(({ start }) => start.getDate() === 12);
        expect(on12.map(({ place, start }) => `${place} ${start.getHours()}`).sort()).toEqual(expected);
      });

      it("the new series is deleted: the change is refused, nothing else changes", async () => {
        const app = await splitApp();
        const event = old(app, 12);
        events[ME] = events[ME].filter(({ id, recurringEventId }) => id === "daily" || recurringEventId === "daily");
        await expect(dragOld(app, event, 12, 18)).rejects.toMatchObject({ status: 404 });
        expect(atGoogle()).toEqual(days(10, 9));
      });

      it("the old series cannot be read: the change fails and nothing is sent", async () => {
        const app = await splitApp();
        const event = old(app, 12);
        const real = mocks.google.getMockImplementation() as (...args: unknown[]) => Promise<unknown>;
        mocks.google.mockImplementation(async (...args: unknown[]) => {
          if (args[1] === "GET" && String(args[2]).endsWith("/events/daily")) throw OFFLINE;
          return real(...args);
        });
        requests = ["the save"];
        await expect(dragOld(app, event, 12, 18)).rejects.toEqual(OFFLINE);
        expect(requests).toEqual(["the save"]);
      });

      describe("the account signed out and in again: where its series were split is forgotten", () => {
        const none = { clientSource: "file" as const, accounts: [] };

        it("after the save", async () => {
          const app = await splitApp();
          const event = old(app, 12);
          const { forgetMovesOfOthers } = await import("@/shared/api/write-queue");
          forgetMovesOfOthers([ME]);
          await dragOld(app, event, 12, 18);
          expect(atGoogle()).toContain("Daily 12/18");
          forgetMovesOfOthers([]);
          await expect(dragOld(app, event, 12, 20)).rejects.toMatchObject({ status: 404 });
        });

        it("before the answer to the save", async () => {
          const app = await started();
          const { current, setCurrent } = await import("@/shared/api/active-account");
          const event = app.find("Daily", 12);
          setCurrent(none);
          await app.save(app.find("Daily", 11), { location: "Room 1" }, "following");
          setCurrent(current);
          await expect(dragOld(app, event, 12, 18)).rejects.toMatchObject({ status: 404 });
        });
      });

      it("dragged by the old day, then by the new one: the second waits for the first", async () => {
        const app = await splitApp();
        held = [];
        const first = dragOld(app, old(app, 12), 12, 18);
        await vi.waitFor(() => expect(held).toHaveLength(1));
        const [one] = held;
        reads = () => undefined;
        await app.refresh();
        const fresh = app.find("Daily", 12);
        expect(fresh.recurringEventId).not.toBe("daily");
        const second = dragOld(app, fresh, 12, 20);
        await wait(1_000);
        expect(held).toHaveLength(1);
        held = undefined;
        one.answer();
        await Promise.all([first, second]);
        expect(atGoogle()).toContain("Daily 12/20");
      });
    });

    it("an earlier day stays in the old series", async () => {
      const app = await during({ location: "Room 1" }, (app) => drag(app, 10, 18));
      expect(app.screen()).toEqual(["Daily 10/18", ...days(11, 12, 13, 9)]);
    });

    it("changed with the days after it: each day is there once, in the series made last", async () => {
      const app = await during({ location: "Room 1" }, (app) => {
        void app.editor.saveFx({ draft: app.draftOf(app.find("Daily", 13), { title: "Late" }), scope: "following" });
      });
      expect(app.screen()).toEqual([...days(10, 11, 12, 9), "Late 13/12"]);
    });
  });

  describe("the next one saved in the form too, with the old days on screen", () => {
    type Series = { title: string; days: number[] };
    /** the series at Google, by the days they have */
    const seriesAtGoogle = (): Series[] => {
      const all = flatten(events[ME]).filter((e) => e.recurringEventId && e.status !== "cancelled");
      return [...new Set(all.map((e) => e.recurringEventId))].map((series) => all.filter((e) => e.recurringEventId === series)).map((own) => ({
        title: own[0].summary as string,
        days: own.map((e) => new Date((e.start as { dateTime?: string; date?: string }).dateTime ?? `${(e.start as { date: string }).date}T00:00`).getDate()).sort((a, b) => a - b),
      }));
    };
    /** what a person does: a click on the day, a new title, Save, "This and following" */
    const saveInForm = async ({ editor, find }: App, title: string, day: number, next: string, pause = 0) => {
      editor.eventOpened(find(title, day));
      await wait(pause);
      editor.editClicked();
      editor.draftChanged({ title: next });
      editor.saveClicked();
      editor.scopeChosen("following");
    };
    const shown = ({ editor }: App) => ({ error: editor.$editorError.getState(), open: editor.$editorOpen.getState() });
    const DONE = { error: null, open: false };
    const kinds: [string, Json][] = [
      ["ended by a count", {}],
      ["ended by a date", { recurrence: [`RRULE:FREQ=DAILY;UNTIL=${new Date(2026, 10, 13, 12).toISOString().replace(/[-:]|\.\d+/g, "")}`] }],
      ["of all-day events", { start: { date: "2026-11-09" }, end: { date: "2026-11-10" } }],
    ];

    it.each(kinds)("a series %s: it is split twice", async (_, over) => {
      events[ME] = [daily(over)];
      const app = await started();
      reads = () => (requests.length ? PAUSED : undefined);
      await saveInForm(app, "Daily", 11, "Second");
      await wait(20_000);
      expect(shown(app)).toEqual(DONE);
      await saveInForm(app, "Daily", 12, "Third");
      await wait(20_000);
      expect(shown(app)).toEqual(DONE);
      expect(seriesAtGoogle()).toEqual([{ title: "Daily", days: [9, 10] }, { title: "Second", days: [11] }, { title: "Third", days: [12, 13] }]);
    });

    it("the form shows the rule of the new series", async () => {
      const app = await started();
      reads = () => (requests.length ? PAUSED : undefined);
      await saveInForm(app, "Daily", 11, "Second");
      await wait(20_000);
      app.editor.eventOpened(app.find("Daily", 12));
      await wait();
      expect(app.editor.$draft.getState()?.recurrence).toEqual(["RRULE:FREQ=DAILY;COUNT=3"]);
      app.editor.eventOpened(app.find("Daily", 10));
      await wait();
      expect(app.editor.$draft.getState()?.recurrence).toEqual([expect.stringContaining("FREQ=DAILY;UNTIL=")]);
    });

    it("opened when the old series is cut and the answer to that is still on its way: the rule comes after it", async () => {
      const app = await started();
      held = [];
      await saveInForm(app, "Daily", 11, "Second");
      await vi.waitFor(() => expect(held).toHaveLength(1));
      held.splice(0).forEach(({ answer }) => answer());
      reads = () => PAUSED;
      app.editor.editorClosed();
      await vi.waitFor(() => expect(held).toHaveLength(1));
      const [cut] = held as NonNullable<typeof held>;
      held = undefined;
      app.editor.eventOpened(app.find("Daily", 12));
      await wait();
      cut.answer();
      await wait(20_000);
      app.editor.editClicked();
      app.editor.draftChanged({ title: "Third" });
      app.editor.saveClicked();
      app.editor.scopeChosen("following");
      await wait(20_000);
      expect(shown(app)).toEqual(DONE);
      expect(seriesAtGoogle()).toEqual([{ title: "Daily", days: [9, 10] }, { title: "Second", days: [11] }, { title: "Third", days: [12, 13] }]);
    });

    describe("a day opened before the rule of another one came", () => {
      const split = async () => {
        const app = await started();
        reads = () => (requests.length ? PAUSED : undefined);
        await saveInForm(app, "Daily", 11, "Second");
        await wait(20_000);
        return app;
      };
      const openedAndClosed = ({ editor, find }: App, day: number) => {
        editor.eventOpened(find("Daily", day));
        editor.editorClosed();
      };
      const ruleInForm = ({ editor }: App) => editor.$draft.getState()?.recurrence;

      it("of the new series, after one of the old: it is split again", async () => {
        const app = await split();
        openedAndClosed(app, 10);
        await saveInForm(app, "Daily", 12, "Third", 0);
        await wait(20_000);
        expect(shown(app)).toEqual(DONE);
        expect(seriesAtGoogle()).toEqual([{ title: "Daily", days: [9, 10] }, { title: "Second", days: [11] }, { title: "Third", days: [12, 13] }]);
      });

      it("of the old series, after one of the new: Cancel brings back its own rule", async () => {
        const app = await split();
        openedAndClosed(app, 12);
        app.editor.eventOpened(app.find("Daily", 10));
        await wait();
        app.editor.editClicked();
        app.editor.editCancelled();
        expect(ruleInForm(app)).toEqual([expect.stringContaining("FREQ=DAILY;UNTIL=")]);
      });

      it("the same day, opened before the split and after it: the rule from before is not shown", async () => {
        const app = await started();
        const google = mocks.google.getMockImplementation() as (...request: unknown[]) => Promise<unknown>;
        let answer = () => {};
        const late = new Promise<void>((done) => (answer = done));
        mocks.google.mockImplementationOnce(async (...request) => {
          const before = await google(...request);
          await late;
          return before;
        });
        openedAndClosed(app, 12);
        await wait();
        reads = () => (requests.length ? PAUSED : undefined);
        await saveInForm(app, "Daily", 11, "Second");
        await wait(20_000);
        app.editor.eventOpened(app.find("Daily", 12));
        answer();
        await wait();
        expect(ruleInForm(app)).toEqual(["RRULE:FREQ=DAILY;COUNT=3"]);
      });
    });
  });

  it("without the repeat: the days after it go at once", async () => {
    await following(11, { recurrence: [] }, days(9, 10, 11));
  });

  it("without the repeat: a later day with its own title goes too, and Google is not asked for the days of a single event", async () => {
    own(ME, 12, { summary: "Special" });
    await following(11, { recurrence: [] }, days(9, 10, 11));
    expect(mocks.google.mock.calls.filter(([, , path]) => /made\d+\/instances|[0-9a-f]{32}\/instances/.test(path as string))).toEqual([]);
  });

  it("without the repeat from the first day: that day alone stays", async () => {
    await following(9, { recurrence: [] }, days(9));
  });

  it("refused half way and taken back: all is as it was, also when a refresh in the middle brought both series", async () => {
    own(ME, 12, { summary: "Special" });
    own(ME, 13, { summary: "Late" });
    for (const inTheMiddle of [false, true]) {
      const app = await started();
      const before = app.screen();
      let patched = 0;
      let refresh = () => Promise.resolve();
      refused = ({ method, path }) => {
        if (method === "PATCH" && path.includes("_") && ++patched === 2) {
          void refresh();
          return { kind: "google", status: 403, message: "403: no" };
        }
        return undefined;
      };
      if (inTheMiddle) refresh = async () => {
        reads = () => undefined;
        app.model.refreshRequested();
      };
      await everywhere(app, async () => expect(await app.save(app.find("Daily", 11), { location: "Room 1" }, "following")).toMatchObject({ status: 403 }), before);
      expect(requests.at(-1)).toMatch(/^DELETE/);
      refused = () => undefined;
    }
  });

  it("neither confirmed nor taken back: what is shown is what was there, once", async () => {
    own(ME, 12, { summary: "Special" });
    const app = await started();
    const before = app.screen();
    // the new series is there, but neither the cut of the old one nor the removal of the new one went through
    refused = ({ method, path }) => (path.endsWith("/daily") || method === "DELETE" ? { kind: "google", status: 403, message: "403: no" } : undefined);
    reads = () => (requests.length ? PAUSED : undefined);
    expect(await app.save(app.find("Daily", 11), { location: "Room 1" }, "following")).toMatchObject({ status: 403 });
    expect(app.screen()).toEqual(before);
    expect(app.widget()).toEqual(before);
  });

  it("half way through, with the new series not taken back either: what is shown is what was there, once", async () => {
    own(ME, 12, { summary: "Special" });
    own(ME, 13, { summary: "Late" });
    const app = await started();
    const before = app.screen();
    let patched = 0;
    refused = ({ method, path }) => (method === "DELETE" || (path.includes("_") && ++patched === 2) ? { kind: "google", status: 403, message: "403: no" } : undefined);
    reads = () => (requests.length ? PAUSED : undefined);
    expect(await app.save(app.find("Daily", 11), { location: "Room 1" }, "following")).toMatchObject({ status: 403 });
    expect(app.screen()).toEqual(before);
    expect(app.widget()).toEqual(before);
  });

  it("changed: a day the new series does not have stays until Google is read", async () => {
    own(ME, 12, { summary: "Special" });
    const app = await started();
    noDays = true;
    await everywhere(app, () => app.save(app.find("Daily", 11), { location: "Room 1" }, "following"), [...days(9, 10, 11, 13), "Special 12/12"], days(9, 10, 11, 12, 13));
  });

  it("deleted: the days before stay, by their place in the series and not by where they were moved", async () => {
    own(ME, 12, { summary: "Early", start: time(9, 15), end: time(9, 16) });
    own(ME, 10, { summary: "Late", start: time(14, 15), end: time(14, 16) });
    const app = await started();
    await everywhere(app, () => app.remove(app.find("Daily", 11), "following"), [...days(9), "Late 14/15"]);
  });

  it("in a calendar two accounts have: the same for both", async () => {
    mocks.accounts = [ME, WORK];
    events = { [ME]: [], [WORK]: [], team: [daily()] };
    own("team", 12, { summary: "Special" });
    const app = await started();
    reads = () => (requests.length ? PAUSED : undefined);
    await app.save(app.find("Daily", 11), { recurrence: [] }, "following");
    expect(app.screen()).toEqual(days(10, 11, 9));
    const { calendarToggled } = await import("./calendars");
    calendarToggled(`${ME}\u0000team`);
    await wait();
    expect(app.screen()).toEqual(days(10, 11, 9).map((day) => `work: ${day}`));
  });

  it("deleted from the first day: the series is gone", async () => {
    const app = await started();
    await everywhere(app, () => app.remove(app.find("Daily", 9), "following"), []);
  });

  it("deleted, after the series was made a single event elsewhere: nothing is sent, and that event is there", async () => {
    const app = await started();
    const day = app.find("Daily", 11);
    delete events[ME][0].recurrence;
    app.editor.deleteRequested({ scope: "following", event: day });
    app.undo.undoDismissed();
    await wait();
    expect(requests).toEqual([]);
    const { $ended } = await import("./deletions");
    expect($ended.getState().map(({ over }) => over.why)).toEqual(["single"]);
    expect(app.screen()).toEqual(days(9));
    expect(app.widget()).toEqual(days(9));
  });

  describe.each([
    ["where it was", 12, days(9, 10, 11)],
    ["moved before it", 10, days(9, 10, 11)],
    ["moved after it", 14, days(9, 10, 11)],
  ])("of a timed series from a day made an all-day event, %s", (_, day, left) => {
    const whole = { summary: "Whole", start: { date: `2026-11-${day}` }, end: { date: `2026-11-${day + 1}` } };

    it("deleted: hidden from its place in the series on, while Undo is offered and after", async () => {
      own(ME, 12, whole);
      const app = await started();
      const event = app.find("Whole", day);
      app.editor.deleteRequested({ scope: "following", event });
      await wait();
      expect(app.screen()).toEqual([...left].sort());
      app.undo.undoClicked();
      await wait();
      await everywhere(app, () => app.remove(app.find("Whole", day), "following"), left);
    });

    it("without the repeat from the day before it: it goes too", async () => {
      own(ME, 12, whole);
      await following(11, { recurrence: [] }, left);
    });
  });

  it("changed while Google cannot be read: an old day still shown stays when Google does not know it any more", async () => {
    const app = await started();
    reads = () => (requests.length ? PAUSED : undefined);
    await app.save(app.find("Daily", 11), { location: "Room 1" }, "following");
    noDays = true;
    expect(await app.save(app.find("Daily", 13), { title: "Late" })).toMatchObject({ status: 404 });
    expect([app.screen(), app.widget()]).toEqual([days(10, 11, 12, 13, 9), days(10, 11, 12, 13, 9)]);
    expect(app.reminders()).toEqual(days(10, 9));
  });

  it("changed with a lost answer, then only this event, and that is refused: the screen is as Google has it", async () => {
    const app = await started();
    const day = app.find("Daily", 11);
    lost = ({ method }) => method === "POST";
    const draft = app.draftOf(day, { location: "Room 1" });
    const first = (await app.editor.saveFx({ draft, scope: "following" }).catch((e: AppError) => e)) as AppError;
    lost = () => false;
    await wait(20_000);
    await app.refresh();
    refused = ({ method }) => (method === "PATCH" ? NO : undefined);
    expect(await app.editor.saveFx({ draft: { ...draft, ...first.draft }, scope: "this" }).catch((e: AppError) => e)).toMatchObject({ status: 403 });
    await wait(20_000);
    expect([app.screen(), app.widget()]).toEqual([days(10, 11, 12, 13, 9), days(10, 11, 12, 13, 9)]);
  });

  it("only this event, but the series was moved on another device: the save says so, and the event opened again is saved", async () => {
    const app = await started();
    const old = app.find("Daily", 11);
    events[ME] = [{ ...daily(), start: time(9, 9), end: time(9, 10) }, { id: old.id, recurringEventId: "daily", status: "cancelled", originalStartTime: time(11, 12), start: time(11, 12) }];
    // seen live: a day of a moved series takes no change by its old id
    refused = ({ path }) => (path.endsWith(old.id) ? { kind: "google", status: 400, message: "400" } : undefined);
    expect(await app.save(old, { title: "Late" })).toMatchObject({ kind: "series_changed" });
    expect(await app.save(app.find("Daily", 11), { title: "Late" })).toBeUndefined();
    expect(app.screen()).toEqual(["Daily 10/9", "Daily 12/9", "Daily 13/9", "Daily 9/9", "Late 11/9"]);
  });

  it("changed when the repeat has changed on another device: the save says so, and the screen is as Google has it", async () => {
    const app = await started();
    const draft = app.draftOf(app.find("Daily", 11), { recurrence: ["RRULE:FREQ=DAILY;COUNT=2"] });
    events[ME] = [daily({ recurrence: ["RRULE:FREQ=DAILY;COUNT=4"] })];
    expect(await app.editor.saveFx({ draft, scope: "following" }).catch((e: AppError) => e)).toMatchObject({ kind: "series_changed" });
    await wait(1_000);
    expect(app.screen()).toEqual(days(10, 11, 12, 9));
  });

  it("changed when Google has the series no more: its days go at once, with the error", async () => {
    const app = await started();
    const draft = app.draftOf(app.find("Daily", 11), { location: "Room 1" });
    events[ME] = [];
    expect(await app.editor.saveFx({ draft, scope: "following" }).catch((e: AppError) => e)).toMatchObject({ status: 404 });
    await wait(1_000);
    expect(requests).toEqual([]);
    expect([app.screen(), app.widget()]).toEqual([[], []]);
  });

  it.each([
    ["this event", "this", 12, { recurrence: ["RRULE:FREQ=DAILY;COUNT=2"] }, days(10, 9)],
    ["this and following", "following", 12, { recurrence: ["RRULE:FREQ=DAILY;COUNT=2"] }, days(10, 9)],
    ["this and following of what repeats no more", "following", 11, { recurrence: undefined }, days(9)],
  ] as [string, Scope, number, Json, string[]][])("deleted when Google has other days than the screen: it is read again at once (%s)", async (_, scope, day, elsewhere, left) => {
    const app = await started();
    const event = app.find("Daily", day);
    Object.assign(events[ME][0], elsewhere);
    app.editor.deleteRequested({ scope, event });
    app.undo.undoDismissed();
    await wait(1_000);
    expect(requests).toEqual([]);
    expect([app.screen(), app.widget()]).toEqual([left, left]);
  });

  it("of an all-day series deleted, waiting for Google: the chosen day stays away also after Windows changed its time zone", async () => {
    const zone = localTimeZone();
    onTestFinished(() => void vi.stubEnv("TZ", zone));
    vi.stubEnv("TZ", "America/New_York");
    vi.setSystemTime(new Date(2026, 10, 9, 8));
    events[ME] = [daily({ start: { date: "2026-11-09" }, end: { date: "2026-11-10" } })];
    const app = await started();
    refused = () => LIMIT;
    await app.remove(app.find("Daily", 11), "following");
    expect(app.screen()).toEqual(["Daily 10/0", "Daily 9/0"]);
    vi.stubEnv("TZ", "Europe/Berlin");
    app.view.minuteTicked(new Date());
    await wait(1_000);
    expect(app.screen()).toEqual(["Daily 10/0", "Daily 9/0"]);
  });

  it("of an all-day series deleted: the chosen day goes and the one before stays", async () => {
    events[ME] = [daily({ start: { date: "2026-11-09" }, end: { date: "2026-11-10" } })];
    const app = await started();
    await everywhere(app, () => app.remove(app.find("Daily", 11), "following"), ["Daily 9/0", "Daily 10/0"]);
  });
});

describe("an event", () => {
  beforeEach(() => void (events[ME] = [single("Lunch", 10), single("Other", 11)]));

  it("made at Google though its answer was lost, then saved to another calendar, is there once", async () => {
    const app = await started();
    lost = ({ method }) => method === "POST";
    const draft = newDraft(app, app.find("Other", 11), { title: "New" });
    const error = (await app.editor.saveFx({ draft, scope: "this" }).catch((e: AppError) => e)) as AppError;
    await wait();
    await app.refresh();
    expect(app.screen()).toEqual(["Lunch 10/12", "New 11/12", "Other 11/12"]);
    lost = () => false;
    await everywhere(app, async () => {
      await app.editor.saveFx({ draft: { ...draft, ...error.draft, calendarId: `${ME}\u0000team` }, scope: "this" });
      await wait();
    }, ["Lunch 10/12", "New 11/12", "Other 11/12"]);
    expect(events[ME].map((e) => e.summary)).toEqual(["Lunch", "Other"]);
  });

  it("made at Google though its answer was lost, saved once more while Google cannot be read, is there", async () => {
    const app = await started();
    lost = ({ method }) => method === "POST";
    reads = () => (requests.length ? PAUSED : undefined);
    const draft = newDraft(app, app.find("Other", 11), { title: "New" });
    const first = (await app.editor.saveFx({ draft, scope: "this" }).catch((e: AppError) => e)) as AppError;
    lost = () => false;
    await everywhere(app, async () => {
      await app.editor.saveFx({ draft: { ...draft, ...first.draft }, scope: "this" });
      await wait();
    }, ["Lunch 10/12", "New 11/12", "Other 11/12"]);
  });

  it("made at Google though its answer was lost, looked for again and deleted before that answer comes, stays away", async () => {
    const app = await started();
    lost = ({ method }) => method === "POST";
    const draft = newDraft(app, app.find("Other", 11), { title: "New" });
    const first = (await app.editor.saveFx({ draft, scope: "this" }).catch((e: AppError) => e)) as AppError;
    lost = () => false;
    await wait();
    await app.refresh();
    reads = () => PAUSED;
    const real = mocks.google.getMockImplementation() as (...args: unknown[]) => Promise<unknown>;
    let answer: (() => void) | undefined;
    mocks.google.mockImplementation(async (...args: unknown[]) => {
      const found = await real(...args);
      // the first read is of the save, the next one of the deletion
      if (!answer && args[1] === "GET" && /events\/[0-9a-f]{32}$/.test(args[2] as string)) await new Promise<void>((done) => (answer = done));
      return found;
    });
    const saving = app.editor.saveFx({ draft: { ...draft, ...first.draft }, scope: "this" });
    await wait(5);
    await app.remove(app.find("New", 11));
    answer?.();
    await saving;
    await wait();
    expect([app.screen(), app.widget()]).toEqual([["Lunch 10/12", "Other 11/12"], ["Lunch 10/12", "Other 11/12"]]);
  });

  it("made at Google with the Do not disturb mark, its answer lost, then saved without the mark: it has none, there and on screen", async () => {
    const app = await started();
    lost = ({ method }) => method === "POST";
    reads = () => (requests.length ? PAUSED : undefined);
    const draft = newDraft(app, app.find("Other", 11), { title: "New", remindInQuiet: true });
    const first = (await app.editor.saveFx({ draft, scope: "this" }).catch((e: AppError) => e)) as AppError;
    lost = () => false;
    const left = { ...draft, ...first.draft };
    await app.editor.saveFx({ draft: { ...left, ...remindInQuietChange(left, false) }, scope: "this" });
    await wait();
    expect(events[ME].at(-1)).toMatchObject({ summary: "New", extendedProperties: { private: {} } });
    expect(app.find("New", 11).remindInQuiet).toBeUndefined();
  });

  it("taken back from one calendar and refused in the other is not there", async () => {
    const app = await started();
    lost = ({ method }) => method === "POST";
    const draft = newDraft(app, app.find("Other", 11), { title: "New" });
    const first = (await app.editor.saveFx({ draft, scope: "this" }).catch((e: AppError) => e)) as AppError;
    lost = () => false;
    await wait();
    await app.refresh();
    expect(app.screen()).toContain("New 11/12");
    refused = ({ method }) => (method === "POST" ? NO : undefined);
    expect(await app.editor.saveFx({ draft: { ...draft, ...first.draft, calendarId: `${ME}\u0000team` }, scope: "this" }).catch((e: AppError) => e)).toMatchObject({ status: 403 });
    await wait();
    expect([app.screen(), app.widget()]).toEqual([["Lunch 10/12", "Other 11/12"], ["Lunch 10/12", "Other 11/12"]]);
  });

  it("saved, then refused when saved again: the refusal asks Google for nothing more", async () => {
    const app = await started();
    await app.save(app.find("Lunch", 10), { title: "Late lunch" });
    const readings = () => mocks.google.mock.calls.filter(([, method]) => method === "GET").length;
    // what a save itself has to know is asked for in any case
    const cost = async () => {
      const before = readings();
      await app.save(app.find("Late lunch", 10), { title: "Later" });
      return readings() - before;
    };
    refused = () => NO;
    const refusal = await cost();
    refused = () => undefined;
    expect([refusal, await cost() > refusal]).toEqual([0, true]);
  });

  describe("moved to another calendar", () => {
    const TEAM = `${ME}\u0000team`;
    const own = () => ({ reminders: { useDefault: false, overrides: [{ method: "popup", minutes: 45 }] } });
    const at = (app: App) => app.model.$events.getState().filter((e) => e.id === "lunch").map((e) => [e.title, e.start.getHours(), e.calendarId, e.reminders, e.organizerSelf]);
    beforeEach(() => void (events[ME] = [single("Lunch", 10, 12, { ...own(), organizer: { email: ME, self: true } }), single("Other", 11)]));

    it.each([
      ["alone", {}, ["Lunch", 12]],
      ["with a new title and time", { title: "Dinner", startDate: "2026-11-10", startTime: "15:00", endDate: "2026-11-10", endTime: "16:00", timeZone: localTimeZone() }, ["Dinner", 15]],
    ] as [string, Partial<EventDraft>, [string, number]][])("%s: it is there, with its own reminder, which Google drops at the move", async (_, over, [title, hour]) => {
      const app = await started();
      await everywhere(app, async () => {
        expect(await app.save(app.find("Lunch", 10), { calendarId: TEAM, ...over })).toBeUndefined();
        expect(at(app)).toEqual([[title, hour, TEAM, [45], true]]);
      }, [`${title} 10/${hour}`, "Other 11/12"]);
    });

    it("with no card open: no error is logged", async () => {
      const app = await started();
      const logged = vi.spyOn(console, "error");
      expect(await app.save(app.find("Lunch", 10), { calendarId: TEAM })).toBeUndefined();
      await wait();
      expect(logged).not.toHaveBeenCalled();
      logged.mockRestore();
    });

    it("and its own reminder is refused: the form keeps it, Cancel shows the one of that calendar, and the next save brings it", async () => {
      (events[ME][0].reminders as ReturnType<typeof own>["reminders"]).overrides.push({ method: "email", minutes: 60 });
      const app = await started();
      const { editor } = app;
      editor.eventOpened(app.find("Lunch", 10));
      editor.editClicked();
      editor.draftChanged({ calendarId: TEAM });
      refused = ({ method }) => (method === "PATCH" ? NO : undefined);
      editor.saveClicked();
      await vi.waitFor(() => expect(editor.$editorError.getState()).not.toBeNull());
      expect(editor.$draft.getState()?.reminders).toEqual([45]);
      editor.editCancelled();
      expect(editor.$draft.getState()).toMatchObject({ calendarId: TEAM, reminders: "default" });
      expect(editor.$draft.getState()?.emailReminders).toBeUndefined();
      refused = () => undefined;
      editor.editClicked();
      editor.draftChanged({ reminders: [45] });
      editor.saveClicked();
      await wait();
      expect(at(app)).toEqual([["Lunch", 12, TEAM, [45], true]]);
    });

    it("the answer came never, and the next save was refused: Cancel shows the reminder of that calendar", async () => {
      (events[ME][0].reminders as ReturnType<typeof own>["reminders"]).overrides.push({ method: "email", minutes: 60 });
      const app = await started();
      const { editor } = app;
      const error = () => vi.waitFor(() => expect(editor.$editorError.getState()).not.toBeNull());
      editor.eventOpened(app.find("Lunch", 10));
      editor.editClicked();
      editor.draftChanged({ calendarId: TEAM });
      lost = ({ path }) => path.endsWith("/move");
      editor.saveClicked();
      await error();
      lost = () => false;
      refused = ({ method }) => (method === "PATCH" ? NO : undefined);
      editor.saveClicked();
      await vi.waitFor(() => expect(editor.$busy.getState()).toBe(false));
      await error();
      editor.editCancelled();
      expect(editor.$draft.getState()).toMatchObject({ calendarId: TEAM, reminders: "default" });
      expect(editor.$draft.getState()?.emailReminders).toBeUndefined();
    });

    it("and opened again before the answers: its card has its own reminder", async () => {
      const app = await started();
      const { editor } = app;
      editor.eventOpened(app.find("Lunch", 10));
      editor.editClicked();
      editor.draftChanged({ calendarId: TEAM });
      editor.saveClicked();
      editor.editorClosed();
      editor.eventOpened(app.find("Lunch", 10));
      await wait();
      expect(editor.$opened.getState()).toMatchObject({ calendarId: TEAM, reminders: [45] });
    });

    it.each<[string, Partial<EventDraft>, number | undefined, unknown]>([
      ["nothing: the one set on the phone before is in the form", {}, 20, [20]],
      ["another reminder: it stays", { reminders: [30] }, 20, [30]],
      ["as in the calendar: it stays", { reminders: "default" }, 20, "default"],
      ["the one it was opened with, after another one was sent: it stays", { reminders: [45] }, 20, [45]],
      ["nothing, and Google's answer to the move tells no reminders: its own stays", {}, undefined, [45]],
    ])("its own reminder is refused, and while it was on its way the form was given %s", async (_, given, onPhone, left) => {
      const app = await started();
      const { editor } = app;
      editor.eventOpened(app.find("Lunch", 10));
      editor.editClicked();
      editor.draftChanged({ calendarId: TEAM });
      events[ME][0].reminders = (onPhone !== undefined ? { useDefault: false, overrides: [{ method: "popup", minutes: onPhone }, { method: "email", minutes: 60 }] } : undefined) as never;
      refused = ({ method }) => (method === "PATCH" ? NO : undefined);
      if (given.reminders?.[0] === 45) editor.draftChanged({ reminders: [30] });
      editor.saveClicked();
      editor.draftChanged(given);
      await vi.waitFor(() => expect(editor.$editorError.getState()).not.toBeNull());
      expect(editor.$draft.getState()).toMatchObject({ calendarId: TEAM, reminders: left });
      expect(editor.$draft.getState()?.emailReminders).toEqual(given.reminders === undefined && onPhone !== undefined ? [60] : undefined);
      refused = () => undefined;
      editor.saveClicked();
      await wait();
      expect(at(app)).toEqual([["Lunch", 12, TEAM, left, true]]);
    });

    it.each<[string, Partial<EventDraft>, unknown, object[]]>([
      ["untouched: it shows the one of that calendar, and the next save leaves alone one set on the phone since", {}, "default", [{ method: "popup", minutes: 20 }]],
      ["another one chosen meanwhile: it stays, and the next save brings it", { reminders: [30] }, [30], [{ method: "popup", minutes: 30 }]],
      ["the same calendar chosen in it by hand: it shows the one of that calendar", { calendarId: TEAM }, "default", [{ method: "popup", minutes: 20 }]],
    ])("its own reminder is refused, and the form opened again before the answers, %s", async (_, chosen, shown, sent) => {
      const app = await started();
      const { editor } = app;
      editor.eventOpened(app.find("Lunch", 10));
      editor.editClicked();
      editor.draftChanged({ calendarId: TEAM });
      refused = ({ method }) => (method === "PATCH" ? NO : undefined);
      editor.saveClicked();
      editor.editorClosed();
      editor.eventOpened(app.find("Lunch", 10));
      editor.editClicked();
      editor.draftChanged(chosen);
      await wait();
      expect(editor.$draft.getState()).toMatchObject({ calendarId: TEAM, reminders: shown });
      refused = () => undefined;
      events.team.find((e) => e.id === "lunch")!.reminders = { useDefault: false, overrides: [{ method: "popup", minutes: 20 }] } as never;
      editor.draftChanged({ title: "Dinner" });
      editor.saveClicked();
      await wait();
      const saved = events.team.find((e) => e.summary === "Dinner");
      expect((saved?.reminders as { overrides?: object[] } | undefined)?.overrides ?? []).toEqual(sent);
    });

    it("opened again before the answers, and another account has a copy: its card has the reminder of its own account", async () => {
      const guests = (self: string) => [ME, WORK].map((email) => ({ email, ...(email === self ? { self: true } : {}) }));
      const five = { reminders: { useDefault: false, overrides: [{ method: "popup", minutes: 5 }] } };
      mocks.accounts = [ME, WORK];
      events[ME] = [single("Lunch", 10, 12, { ...own(), organizer: { email: ME, self: true }, attendees: guests(ME) })];
      events[WORK] = [single("Lunch", 10, 12, { ...five, organizer: { email: ME }, attendees: guests(WORK) })];
      const app = await started();
      const { editor } = app;
      editor.eventOpened(app.find("Lunch", 10));
      editor.editClicked();
      editor.draftChanged({ calendarId: TEAM, ...remindInQuietChange(editor.$draft.getState() as EventDraft, true) });
      editor.saveClicked();
      editor.editorClosed();
      editor.eventOpened(app.find("Lunch", 10));
      await wait();
      expect(events[WORK][0].extendedProperties).toMatchObject({ private: { calmRemindInQuiet: "1" } });
      expect(editor.$opened.getState()).toMatchObject({ calendarId: TEAM, reminders: [45] });
    });

    it("that another account has too: it is there for both", async () => {
      mocks.accounts = [ME, WORK];
      const app = await started();
      reads = () => (requests.length ? PAUSED : undefined);
      await app.save(app.find("Lunch", 10), { calendarId: TEAM });
      expect(app.widget()).toEqual(["Lunch 10/12", "Other 11/12"]);
      const { calendarToggled } = await import("./calendars");
      calendarToggled(TEAM);
      await wait();
      expect(app.screen()).toEqual(["Other 11/12", "work: Lunch 10/12"]);
    });

    it("right after a drag, then dragged again, then moved back: each change is there", async () => {
      const app = await started();
      reads = () => (requests.length ? PAUSED : undefined);
      const drag = async (hour: number) => {
        app.editor.eventMoved({ event: app.find("Lunch", 10), start: new Date(2026, 10, 10, hour), end: new Date(2026, 10, 10, hour + 1) });
        await wait(100);
      };
      await drag(14);
      await app.save(app.find("Lunch", 10), { calendarId: TEAM });
      expect(at(app)).toEqual([["Lunch", 14, TEAM, [45], true]]);
      await drag(16);
      await app.save(app.find("Lunch", 10), { reminders: [5] });
      expect(at(app)).toEqual([["Lunch", 16, TEAM, [5], true]]);
      await app.save(app.find("Lunch", 10), { calendarId: `${ME}\u0000${ME}` });
      expect(at(app)).toEqual([["Lunch", 16, `${ME}\u0000${ME}`, [5], true]]);
      expect(app.widget()).toEqual(["Lunch 10/16", "Other 11/12"]);
    });

    it("then deleted, and the deletion undone: it comes back", async () => {
      const app = await started();
      reads = () => (requests.length ? PAUSED : undefined);
      await app.save(app.find("Lunch", 10), { calendarId: TEAM });
      const event = app.find("Lunch", 10);
      app.editor.deleteRequested({ scope: "this", event });
      await wait();
      expect(app.screen()).toEqual(["Other 11/12"]);
      app.undo.undoClicked();
      await wait();
      expect(at(app)).toEqual([["Lunch", 12, TEAM, [45], true]]);
    });
  });

  describe("saved to another calendar, and its card opened again before the answer", () => {
    const TEAM = `${ME}\u0000team`;
    const inTeam = () => events.team.filter(({ status }) => status !== "cancelled").map(({ summary }) => summary);
    const inOwn = () => events[ME].filter(({ status }) => status !== "cancelled").map(({ summary }) => summary);
    beforeEach(() => void (events[ME] = [single("Lunch", 10), single("Other", 11)]));

    /** what a person does: another calendar in the form, Save, close, a click on the event, all before Google answers */
    const reopened = async (answered: "in time" | "never" = "in time", meanwhile = (_: App) => {}) => {
      const app = await started();
      const { editor } = app;
      editor.eventOpened(app.find("Lunch", 10));
      editor.editClicked();
      editor.draftChanged({ calendarId: TEAM });
      held = [];
      editor.saveClicked();
      await vi.waitFor(() => expect(held).toHaveLength(1));
      editor.editorClosed();
      editor.eventOpened(app.find("Lunch", 10));
      meanwhile(app);
      const [move] = held;
      held = undefined;
      if (answered === "never") lost = ({ path }) => path.endsWith("/move");
      reads = () => PAUSED;
      move.answer();
      await wait();
      return app;
    };

    it("deleted from that card, the answer came never: it is not deleted, as it is not where it was seen, and is seen in its new calendar", async () => {
      const app = await reopened("never");
      app.editor.deleteClicked();
      await wait();
      expect([app.screen(), app.widget()]).toEqual([["Other 11/12"], ["Other 11/12"]]);
      app.undo.undoDismissed();
      [reads, lost] = [() => undefined, () => false];
      await app.refresh();
      expect([app.screen(), inTeam(), mocks.disk.size]).toEqual([["Lunch 10/12", "Other 11/12"], ["Lunch"], 0]);
    });

    it("deleted from that card, the answer came in time: it goes off the screen at once, and from the new calendar after a restart", async () => {
      const app = await reopened();
      app.editor.deleteClicked();
      await wait();
      expect([app.screen(), app.widget()]).toEqual([["Other 11/12"], ["Other 11/12"]]);
      expect(inTeam()).toEqual(["Lunch"]);
      reads = () => undefined;
      lost = () => false;
      const next = await started();
      expect([next.screen(), inTeam(), inOwn()]).toEqual([["Other 11/12"], [], ["Other"]]);
    });

    it("deleted from that card and undone: it is there in its new calendar", async () => {
      const app = await reopened();
      app.editor.deleteClicked();
      app.undo.undoClicked();
      await wait();
      expect([app.screen(), inTeam()]).toEqual([["Lunch 10/12", "Other 11/12"], ["Lunch"]]);
    });

    it("another calendar chosen in that card meanwhile: the save takes it there", async () => {
      lists[ME].push("club");
      events.club = [];
      const app = await reopened("in time", ({ editor }) => {
        editor.editClicked();
        editor.draftChanged({ calendarId: `${ME}\u0000club` });
      });
      app.editor.saveClicked();
      await wait();
      expect([app.model.$actionError.getState(), inTeam(), inOwn(), events.club.map(({ summary }) => summary)]).toEqual([null, [], ["Other"], ["Lunch"]]);
    });

    it("the answer came: the card names the new calendar", async () => {
      expect((await reopened()).editor.$opened.getState()?.calendarId).toBe(TEAM);
    });

    it.each(["in time", "never"] as const)("saved again from that card with another title, the answer came %s: it stays in the new calendar", async (answered) => {
      const app = await reopened(answered);
      lost = () => false;
      app.editor.editClicked();
      app.editor.draftChanged({ title: "Dinner" });
      app.model.actionErrorClosed();
      app.editor.saveClicked();
      await wait();
      expect([app.model.$actionError.getState(), inTeam(), inOwn()]).toEqual([null, ["Dinner"], ["Other"]]);
    });

    it("the card of another event is left alone", async () => {
      const app = await started();
      const lunch = app.find("Lunch", 10);
      held = [];
      const saving = app.save(lunch, { calendarId: TEAM });
      await vi.waitFor(() => expect(held).toHaveLength(1));
      app.editor.eventOpened(app.find("Other", 11));
      const [move] = held;
      held = undefined;
      move.answer();
      await saving;
      app.editor.deleteClicked();
      app.undo.undoDismissed();
      await wait();
      expect([inTeam(), inOwn()]).toEqual([["Lunch"], []]);
    });
  });

  it("moved to another calendar and time, with a refresh before the last answer, is once in a month read before", async () => {
    const app = await started();
    for (const view of ["month", "week"] as const) {
      app.view.viewChanged(view);
      await wait(5_000);
    }
    const answered = async () => {
      await vi.waitFor(() => expect(held).toHaveLength(1));
      held?.splice(0).forEach(({ answer }) => answer());
    };
    held = [];
    const saving = app.save(app.find("Lunch", 10), { calendarId: `${ME}\u0000team`, startTime: "15:00", endTime: "16:00", timeZone: localTimeZone() });
    await answered();
    await vi.waitFor(() => expect(held).toHaveLength(1));
    await app.refresh();
    await answered();
    held = undefined;
    expect(await saving).toBeUndefined();
    reads = () => OFFLINE;
    const offline = await started();
    offline.view.viewChanged("month");
    await wait(5_000);
    expect(hoursOf(offline).sort()).toEqual([["Lunch", 15], ["Other", 12]]);
  });

  it("has the reminders set last, also when the clock of the computer was set back between", async () => {
    const app = await started();
    reads = () => (requests.length ? PAUSED : undefined);
    for (const [minutes, reminder] of [[10, 10], [1, 30]]) {
      vi.setSystemTime(+NOW + minutes * 60_000);
      await app.save(app.find("Lunch", 10), { reminders: [reminder] });
    }
    expect(app.find("Lunch", 10).reminders).toEqual([30]);
  });

  it("is still there for one account when another, which has the calendar too, may not see it any more", async () => {
    mocks.accounts = [ME, WORK];
    events = { [ME]: [], [WORK]: [], team: [single("Lunch", 10)] };
    const app = await started();
    refused = () => ({ kind: "google", status: 404, message: "404" });
    reads = () => (requests.length ? PAUSED : undefined);
    await app.remove(app.find("Lunch", 10));
    await app.refresh();
    expect([app.screen(), app.widget(), app.model.$actionError.getState()]).toEqual([["Lunch 10/12"], ["Lunch 10/12"], null]);
  });

  it("Google answers 404 for stays until it is read: the account may only have lost its access", async () => {
    const app = await started();
    const lunch = app.find("Lunch", 10);
    refused = ({ path }) => (path.endsWith("/move") ? { kind: "google", status: 404, message: "404" } : undefined);
    reads = () => (requests.length ? PAUSED : undefined);
    expect(await app.save(lunch, { calendarId: `${ME}\u0000team` })).toMatchObject({ status: 404 });
    expect(app.screen()).toEqual(["Lunch 10/12", "Other 11/12"]);
    refused = () => undefined;
    events[ME] = events[ME].filter((e) => e.id !== "lunch");
    expect(await app.save(lunch, { title: "Late lunch" })).toMatchObject({ status: 404 });
    expect(app.screen()).toEqual(["Lunch 10/12", "Other 11/12"]);
    reads = () => undefined;
    expect(await app.save(app.find("Lunch", 10), { title: "Late lunch" })).toMatchObject({ status: 404 });
    expect(app.screen()).toEqual(["Other 11/12"]);
    expect(app.widget()).toEqual(["Other 11/12"]);
  });
});

describe("a meeting of two accounts", () => {
  const guests = (self: string) => ({ attendees: [ME, WORK].map((email) => ({ email, ...(email === self ? { self: true } : {}) })) });
  beforeEach(() => {
    mocks.accounts = [ME, WORK];
    events = { [ME]: [single("Call", 10, 12, guests(ME))], [WORK]: [single("Call", 10, 12, guests(WORK))], team: [] };
  });

  it.each([["its sign-in expired", { kind: "not_signed_in", message: "" }], ["it has no network", OFFLINE]] as [string, AppError][])(
    "deleted in one, not in the other as %s: it is hidden in both, and goes from the other later", async (_, failure) => {
      const app = await started();
      refused = ({ path }) => (path.includes(encodeURIComponent(WORK)) ? failure : undefined);
      reads = () => (requests.length ? PAUSED : undefined);
      await app.remove(app.find("Call", 10));
      await app.refresh();
      expect([app.screen(), app.widget()]).toEqual([[], []]);
      refused = () => undefined;
      reads = () => undefined;
      await app.refresh();
      expect([app.screen(), events[WORK].filter(({ status }) => status !== "cancelled")]).toEqual([[], []]);
    });

  it("deleted in both, though Google has deleted the second copy before: both go at once", async () => {
    const app = await started();
    refused = ({ path }) => (path.includes(encodeURIComponent(WORK)) ? { kind: "google", status: 410, message: "410" } : undefined);
    reads = () => (requests.length ? PAUSED : undefined);
    await app.remove(app.find("Call", 10));
    await app.refresh();
    expect([app.screen(), app.widget(), app.model.$actionError.getState()]).toEqual([[], [], null]);
  });

  it("deleted in one while Google asks the other to wait is hidden in both", async () => {
    const app = await started();
    refused = ({ path }) => (path.includes(encodeURIComponent(WORK)) ? LIMIT : undefined);
    reads = () => (requests.length ? PAUSED : undefined);
    await app.remove(app.find("Call", 10));
    await app.refresh();
    expect([app.screen(), app.widget(), app.reminders()]).toEqual([[], [], []]);
  });
});

it("an answer that comes after the sign-out of its account leaves nothing behind", async () => {
  mocks.accounts = [ME, WORK];
  events[ME] = [single("Lunch", 10)];
  const app = await started();
  held = [];
  app.editor.eventPatched({ event: app.find("Lunch", 10), patch: { colorId: "5" } });
  await vi.waitFor(() => expect(held).toHaveLength(1));
  const [{ answer }] = held;
  app.auth.signOutClicked(ME);
  await wait();
  answer();
  await wait();
  expect([app.screen(), app.widget()]).toEqual([[], []]);
  expect(Object.values(localStorage).join()).not.toContain("Lunch");
  // the event as the answer had it is not measured against after a new sign-in: an older state read then counts
  mocks.accounts = [ME, WORK];
  events[ME] = [single("Lunch", 11, 12, { updated: new Date(+NOW - 1000).toISOString() })];
  app.auth.appStarted();
  await wait();
  app.model.eventsChanged({ goes: [], touched: [], comes: [{ calendarId: `${ME}\u0000${ME}`, raw: single("Lunch", 12) as never, sent: [], began: moment(Date.now()), at: moment(Date.now()) }] });
  expect(app.widget()).toEqual(["Lunch 12/12"]);
});

it("an answer that comes after a sign-out and a new sign-in is not measured by what was known before them", async () => {
  events[ME] = [single("Lunch", 10)];
  const app = await started();
  const lunch = app.find("Lunch", 10);
  const late = { goes: [], touched: [], comes: [{ calendarId: lunch.calendarId, raw: single("Lunch", 10) as never, sent: [], began: moment(Date.now()), at: moment(Date.now()) }] };
  await wait(5);
  await app.remove(lunch);
  app.model.eventsChanged(late);
  expect(app.widget()).toEqual([]);
  app.auth.signOutClicked(ME);
  await wait();
  mocks.accounts = [ME];
  app.auth.appStarted();
  await wait();
  app.model.eventsChanged(late);
  expect(app.widget()).toEqual(["Lunch 10/12"]);
});

it.each([
  ["is saved, without an error, and read", false, ["Late lunch 10/12"]],
  ["leaves the event as it was while Google cannot be read", true, ["Lunch 10/12"]],
])("a change that cannot be put in, as the app does not understand the answer, %s", async (_, paused, expected) => {
  events[ME] = [single("Lunch", 10)];
  const app = await started();
  const real = mocks.google.getMockImplementation() as (...args: unknown[]) => Promise<unknown>;
  mocks.google.mockImplementation(async (...args: unknown[]) => {
    const answer = await real(...args);
    return args[1] === "PATCH" ? { ...(answer as Json), attendees: 5, attendeesOmitted: true, extendedProperties: 5, start: 5 } : answer;
  });
  reads = () => (paused && requests.length ? PAUSED : undefined);
  expect(await app.save(app.find("Lunch", 10), { title: "Late lunch", location: "Room 1" })).toBeUndefined();
  expect(app.screen()).toEqual(expected);
  expect(app.widget()).toEqual(expected);
  expect(mocks.logError.mock.calls).toEqual([["a write is not put in", expect.any(TypeError)]]);
});

describe("answers to changes made at once", () => {
  /** the second change goes once the first is answered */
  const inOrder = async (change: (app: App) => Promise<void> | void, check: (app: App) => void) => {
    events = { [ME]: [single("Lunch", 10)], [WORK]: [], team: [] };
    [held, requests, reads] = [[], [], () => (requests.length ? PAUSED : undefined)];
    const app = await started();
    await change(app);
    for (const i of [0, 1]) {
      await vi.waitFor(() => expect(held).toHaveLength(i + 1));
      held?.[i].answer();
      await wait();
    }
    check(app);
    reads = () => OFFLINE;
    held = undefined;
    check(await started());
  };
  const colorOf = (app: App) => app.model.$events.getState().map((e) => [e.start.getDate(), e.start.getHours(), e.colorId]);
  const move = (app: App, day: number, hour: number) =>
    app.editor.eventMoved({ event: app.find("Lunch", 10), start: new Date(2026, 10, day, hour), end: new Date(2026, 10, day, hour + 1) });
  const color = (app: App, colorId: string) => app.editor.eventPatched({ event: app.find("Lunch", 10), patch: { colorId } });

  it("a drag and a color are both there", async () => {
    await inOrder((app) => {
      color(app, "5");
      move(app, 11, 15);
    }, (app) => expect(colorOf(app)).toEqual([[11, 15, "5"]]));
  });

  it("a change does not bring back the event deleted after it", async () => {
    await inOrder(async (app) => {
      const lunch = app.find("Lunch", 10);
      color(app, "5");
      await wait(5);
      app.editor.deleteRequested({ scope: "this", event: lunch });
      app.undo.undoDismissed();
    }, (app) => expect(app.screen()).toEqual([]));
  });
});

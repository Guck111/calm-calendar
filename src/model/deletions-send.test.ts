// What the person sees of a deletion from the press to its end, what goes to Google and what is on the disk meanwhile.
// Google keeps its events here, the disk keeps its records over a new start and may refuse to write
import { allSettled, createWatch, type EventCallable, fork } from "effector";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { memoryEvents } from "@/shared/api/memory";
import type { RawEvent } from "@/shared/api/google-events";
import { mineOn } from "@/shared/api/mine.test-utils";
import type { AppError, Calendar, CalendarEvent, EventDraft, Scope } from "@/shared/api/types";
import { formatTime, formatWeekdayAndDateShort } from "@/shared/lib/date";
import { computerWith } from "@/shared/lib/storage.test-utils";

const mocks = vi.hoisted(() => ({ google: vi.fn(), mineRead: vi.fn(), mineWrite: vi.fn(), logError: vi.fn(), track: vi.fn() }));
vi.mock("@/shared/api/bridge", async (original) => ({
  ...(await original<typeof import("@/shared/api/bridge")>()), googleRequest: mocks.google, mineRead: mocks.mineRead, mineWrite: mocks.mineWrite,
}));
vi.mock("@/shared/lib/log", async (original) => ({ ...(await original<typeof import("@/shared/lib/log")>()), logError: mocks.logError }));
vi.mock("@/shared/telemetry", async (original) => ({ ...(await original<typeof import("@/shared/telemetry")>()), track: mocks.track }));

type Json = Record<string, unknown>;
const [A, B] = ["a@x", "b@x"];
const PATH = /^\/calendar\/v3\/calendars\/([^/]+)\/events(?:\/([^/?]+))?(\/instances|\/move)?$/;
const OFFLINE: AppError = { kind: "network", message: "offline" };
const FORBIDDEN: AppError = { kind: "google", status: 403, message: "403: Forbidden" };
const BUSY: AppError = { kind: "google", status: 429, message: "429" };

/** by calendar */
let google: Record<string, Json[]>;
let isOnline: boolean;
/** Google may be slow with the events alone */
let areEventsRead: boolean;
let signOutFails: boolean;
/** what Google answers a write with, by the event it is of */
let refusals: Record<string, AppError>;
let disk: Map<string, string>;
let diskFails: { read?: true; write?: true };
let computer: ReturnType<typeof computerWith>;

const answerOf = (calendar: string, method: string, path: string, query: Record<string, string>, body?: Json) => {
  const parts = PATH.exec(path) as RegExpExecArray;
  try {
    return memoryEvents(google, calendar, parts, () => "made", method, query, body);
  } catch (e) {
    throw { ...(e as AppError), status: Number((e as AppError).message.slice(0, 3)) };
  }
};
beforeEach(() => {
  google = { [A]: [], sport: [], [B]: [] };
  [isOnline, areEventsRead, refusals, disk, diskFails] = [true, true, {}, new Map(), {}];
  signOutFails = false;
  computer = computerWith();
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.google.mockImplementation(async (account: string, method: string, path: string, query: Record<string, string> = {}, body?: Json) => {
    const [, calendar, id] = PATH.exec(path) as RegExpExecArray;
    if (!isOnline) throw OFFLINE;
    const refusal = refusals[`${id} of ${account}`] ?? refusals[id];
    if (method !== "GET" && refusal) throw refusal;
    return answerOf(decodeURIComponent(calendar), method, path, query, body);
  });
  mocks.mineRead.mockImplementation(async () => {
    if (diskFails.read) throw { kind: "other", message: "26" } satisfies AppError;
    return mineOn(disk).mineRead();
  });
  mocks.mineWrite.mockImplementation(async (put: [string, string][], remove: string[]) => {
    if (diskFails.write) throw { kind: "other", message: "13" } satisfies AppError;
    return mineOn(disk).mineWrite(put, remove);
  });
});
/** effector tells of an error in a step only there */
let stepFails: ReturnType<typeof vi.spyOn>;
beforeEach(() => void (stepFails = vi.spyOn(console, "error").mockImplementation(() => {})));
afterEach(() => {
  expect(stepFails.mock.calls).toEqual([]);
  stepFails.mockRestore();
  vi.unstubAllGlobals();
});

const time = (day: number, hour = 9) => ({ dateTime: new Date(Date.UTC(2030, 0, day, hour)).toISOString(), timeZone: "UTC" });
const event = (id: string, title: string, day: number, more: Json = {}): Json =>
  ({ id, iCalUID: id, summary: title, start: time(day), end: time(day, 10), organizer: { self: true }, ...more });
/** at 9:00 on the Mondays from 7 January 2030 */
const yoga = (more: Json = {}) => event("s", "Yoga", 7, { recurrence: ["RRULE:FREQ=WEEKLY;COUNT=4"], ...more });
const idOf = (day: number) => `s_203001${String(day).padStart(2, "0")}T090000Z`;
const calendar = (account: string, googleId: string) =>
  ({ id: `${account}\u0000${googleId}`, googleId, account, name: googleId, selected: true, primary: googleId === account, accessRole: "owner" }) as Calendar;
const CALENDARS = [calendar(A, A), calendar(A, "sport"), calendar(B, B)];

const whenOf = (day: number, hour: number) => {
  const at = new Date(Date.UTC(2030, 0, day, hour));
  return `${formatWeekdayAndDateShort(at)}, ${formatTime(at)}`;
};
/** where the day of the 14th of a series moved to 12:00 stands */
const WHEN = whenOf(14, 12);
const writes = () =>
  mocks.google.mock.calls.filter(([, method]) => method !== "GET").map(([account, method, path]) => `${method} ${(path as string).split("/").at(-1)} of ${account}`);
const all = () => [...disk.values()].map((body) => JSON.parse(body) as { before: { title: string }; copies: { state: string }[]; over?: { why: string } });
/** what may still go, on the disk */
const records = () => all().filter(({ over }) => !over);
/** how others ended */
const lines = () => all().flatMap(({ over }) => over?.why ?? []);

/** the main window, started as main.tsx does: with all the disk has, the network as it is */
const start = async (accounts: string[] = [A, B]) => {
  vi.stubGlobal("localStorage", computer.open());
  vi.resetModules();
  const [{ t }, google_, auth, calendars, events, editor, bar, deletions, changes, sending, unsent, view] = await Promise.all([
    import("@/shared/i18n"), import("@/shared/api/google-events"), import("./auth"), import("./calendars"), import("./events"), import("./editor"), import("./undo-bar"),
    import("./deletions"), import("@/shared/api/changes"), import("./deletions-send"), import("./unsent"), import("./view"), import("./undo-move"),
  ]);
  let signedIn = accounts;
  const listed = () => CALENDARS.filter((c) => signedIn.includes(c.account));
  const inGoogle = () => listed().flatMap(({ id, googleId }) =>
    (answerOf(googleId, "GET", `/calendar/v3/calendars/${googleId}/events`, { timeMin: "2030-01-01T00:00:00Z", timeMax: "2030-02-01T00:00:00Z" }) as { items: RawEvent[] })
      .items.map((raw) => google_.toCalendarEvent(id, raw) as CalendarEvent));
  const scope = fork({
    handlers: [
      [bar.undoTimerFx, () => -1],
      [events.copiesLagFx, () => undefined],
      [auth.fetchStatusFx, async () => ({ clientSource: "file" as const, accounts: accounts.map((email) => ({ email, signedIn: signedIn.includes(email), features: [] })) })],
      [auth.signOutFx, async (account?: string) => {
        if (signOutFails) throw { kind: "unavailable", message: "locked" } satisfies AppError;
        signedIn = signedIn.filter((email) => account && email !== account);
      }],
      [calendars.fetchCalendarsFx, async () => {
        if (!isOnline) throw OFFLINE;
        return { calendars: listed(), failed: [], lost: [] };
      }],
      [events.fetchEventsFx, async ({ id }: { id: number }) => {
        if (!isOnline || !areEventsRead) throw OFFLINE;
        return { events: inGoogle(), failed: [], lost: false, id };
      }],
    ],
  });
  const run = <T,>(unit: EventCallable<T>, params?: T) => allSettled(unit as EventCallable<unknown>, { scope, params }) as Promise<unknown>;
  const count = (unit: Parameters<typeof createWatch>[0]["unit"]) => {
    const fn = vi.fn();
    createWatch({ unit, scope, fn });
    return fn;
  };
  createWatch({ unit: events.eventsChanged, scope, fn: () => {} });
  changes.onEventsChanged((change) => void run(events.eventsChanged, change));
  const screen = () => scope.getState(events.$events);
  const find = (title: string, day?: number, account = A) =>
    screen().find((e) => e.title === title && e.account === account && (day === undefined || e.start.getUTCDate() === day)) as CalendarEvent;
  const choose = async (chosen: CalendarEvent, days: Scope = "this") => {
    await run(editor.eventOpened, chosen);
    await run(editor.deleteClicked);
    if (chosen.recurring) await run(editor.scopeChosen, days);
  };
  await allSettled(deletions.readDeletionsFx, { scope });
  const app = {
    t, scope, run, count, find, choose, auth, calendars, events, editor, bar, deletions, sending, view,
    refresh: () => run(events.refreshRequested),
    shown: () => screen().map((e) => `${e.title} ${e.start.getUTCDate()}${e.account === A ? "" : ` of ${e.account}`}`).sort(),
    error: () => scope.getState(events.$actionError),
    /** the words of the bar over the calendar */
    told: () => Object.values(scope.getState(unsent.$unsentList).words).filter(Boolean),
    rows: () => scope.getState(unsent.$unsentList),
    hideBar: () => run(unsent.barHidden),
    dismiss: () => run(bar.undoDismissed),
    undo: () => run(bar.undoClicked),
    /** chosen, and the bar is gone */
    remove: async (chosen: CalendarEvent, days: Scope = "this") => {
      await choose(chosen, days);
      await run(bar.undoDismissed);
    },
    signIn: (...now: string[]) => {
      signedIn = now;
      return allSettled(auth.fetchStatusFx, { scope });
    },
    save: (chosen: CalendarEvent, patch: Partial<EventDraft>, days: Scope = "this") =>
      allSettled(editor.saveFx, { scope, params: { draft: { ...google_draft(chosen), ...patch }, scope: days } }),
  };
  await allSettled(auth.fetchStatusFx, { scope });
  return app;
};
const question = (app: Awaited<ReturnType<typeof start>>) => app.scope.getState(app.sending.$signOutQuestion);
const google_draft = (e: CalendarEvent): EventDraft => draftOf(e);
let draftOf: (e: CalendarEvent) => EventDraft;
beforeEach(async () => {
  draftOf = (await import("./event-draft")).fromEvent;
});

describe("a deletion", () => {
  beforeEach(() => void (google[A] = [event("d", "Dentist", 9), event("l", "Lunch", 10)]));

  it("is off the screen and on the disk at once, and goes when the bar does", async () => {
    const app = await start();
    const reread = app.count(app.events.fetchEventsFx);
    await app.choose(app.find("Dentist"));
    expect([app.shown(), writes(), records().map(({ before }) => before.title)]).toEqual([["Lunch 10"], [], ["Dentist"]]);
    await app.refresh();
    expect(app.shown()).toEqual(["Lunch 10"]);
    reread.mockClear();
    await app.dismiss();
    expect([app.shown(), writes(), records(), app.error()]).toEqual([["Lunch 10"], ["DELETE d of a@x"], [], null]);
    expect(reread).toHaveBeenCalledTimes(1);
  });

  it("taken back, it is on the screen at once, also of what was read meanwhile, and never goes", async () => {
    const app = await start();
    await app.choose(app.find("Dentist"));
    await app.refresh();
    await app.undo();
    await app.refresh();
    expect([app.shown(), writes(), records()]).toEqual([["Dentist 9", "Lunch 10"], [], []]);
  });

  it("chosen without a network is not seen again: it goes once Google answers, without a word", async () => {
    const app = await start();
    const dentist = app.find("Dentist");
    isOnline = false;
    const [reread, lost] = [app.count(app.events.rereadRequested), app.count(app.auth.sessionLost)];
    await app.remove(dentist);
    await app.refresh();
    expect([app.shown(), app.error(), writes()]).toEqual([["Lunch 10"], null, []]);
    // nothing has changed in Google, and nobody has to sign in
    expect([reread.mock.calls, lost.mock.calls]).toEqual([[], []]);
    isOnline = true;
    await app.refresh();
    expect([app.shown(), app.error(), writes(), records()]).toEqual([["Lunch 10"], null, ["DELETE d of a@x"], []]);
  });

  it("chosen without a network goes after a new start, and is not seen there for a moment", async () => {
    const app = await start();
    const dentist = app.find("Dentist");
    isOnline = false;
    await app.remove(dentist);
    await start();
    isOnline = true;
    const next = await start();
    expect([next.shown(), writes(), records()]).toEqual([["Lunch 10"], ["DELETE d of a@x"], []]);
    expect(mocks.logError).not.toHaveBeenCalled();
    // of each write: how many records are put, how many are erased
    expect(mocks.mineWrite.mock.calls.map(([put, remove]) => [put.length, remove.length])).toEqual([[1, 0], [1, 0], [0, 1]]);
  });

  it("the app ends while the bar is shown: it goes at the next start", async () => {
    const app = await start();
    await app.choose(app.find("Dentist"));
    const next = await start();
    expect([next.shown(), writes(), records()]).toEqual([["Lunch 10"], ["DELETE d of a@x"], []]);
  });

  it("the next one sends the one before", async () => {
    const app = await start();
    await app.choose(app.find("Dentist"));
    await app.choose(app.find("Lunch"));
    expect([app.shown(), writes()]).toEqual([[], ["DELETE d of a@x"]]);
    await app.undo();
    expect(app.shown()).toEqual(["Lunch 10"]);
  });

  it("refused by Google stays hidden, says why once and is not tried again, after a new start either", async () => {
    refusals = { d: FORBIDDEN };
    const app = await start();
    await app.remove(app.find("Dentist"));
    expect([app.shown(), app.told(), app.error()]).toEqual([["Lunch 10"], [app.t.unsent.notSent("1"), app.t.unsent.refusedNamed("Dentist")], null]);
    await app.refresh();
    const next = await start();
    expect([next.shown(), next.told(), writes()]).toEqual([["Lunch 10"], [app.t.unsent.notSent("1"), app.t.unsent.refusedNamed("Dentist")], ["DELETE d of a@x"]]);
  });

  it("refused by Google is not written to the disk again each time Google answers", async () => {
    refusals = { d: FORBIDDEN };
    const app = await start();
    await app.remove(app.find("Dentist"));
    const written = mocks.mineWrite.mock.calls.length;
    await app.refresh();
    expect(mocks.mineWrite.mock.calls.length).toBe(written);
  });

  it("that finds another event there ends: the event is seen, with the reason", async () => {
    const app = await start();
    const dentist = app.find("Dentist");
    google[A][0].recurrence = ["RRULE:FREQ=WEEKLY;COUNT=2"];
    await app.remove(dentist);
    expect([app.shown(), app.told(), writes(), records()]).toEqual([["Dentist 16", "Dentist 9", "Lunch 10"], [app.t.errors.deleteDroppedAsSeries("Dentist")], [], []]);
    expect(lines()).toEqual(["series"]);
    expect(mocks.track).not.toHaveBeenCalledWith("pending_delete", expect.anything());
  });

  it.each<[string, () => void, "this" | "following", (t: Awaited<ReturnType<typeof start>>["t"]) => string]>([
    ["made a single event", () => void delete google[A][0].recurrence, "this", (t) => t.errors.deleteDroppedAsSingle("Yoga")],
    ["at another hour", () => void Object.assign(google[A][0], { start: time(7, 12), end: time(7, 13) }), "following", (t) => t.errors.deleteDroppedAsMoved("Yoga", WHEN)],
  ])("of a series that is %s by now ends, with the reason", async (_, change, days, why) => {
    google[A] = [yoga()];
    const app = await start();
    const day = app.find("Yoga", 14);
    change();
    await app.remove(day, days);
    expect([app.told(), writes(), records()]).toEqual([[why(app.t)], [], []]);
    expect(mocks.track.mock.calls.filter(([name]) => name === "pending_delete")).toHaveLength(days === "following" ? 1 : 0);
  });

  it("an expired sign-in met on the way asks for a new one; the deletion waits for it", async () => {
    const app = await start();
    const lost = app.count(app.auth.sessionLost);
    refusals = { d: { kind: "not_signed_in", message: "" } };
    await app.remove(app.find("Dentist"));
    // the account counts as signed in all the same: it is not asked in a circle
    expect([lost.mock.calls.length, app.shown(), records().length, writes().length]).toEqual([1, ["Lunch 10"], 1, 1]);
  });

  it("before Google has listed the calendars nothing is asked: a calendar not known yet would look like a lost one", async () => {
    isOnline = false;
    const app = await start();
    disk.clear();
    const { deletionFor } = await import("./deletions.test-utils");
    const deletion = deletionFor({ ...(await import("@/shared/api/google-events")).toCalendarEvent(CALENDARS[0].id, google[A][0] as RawEvent) as CalendarEvent });
    disk.set(deletion.id, JSON.stringify(deletion));
    const next = await start();
    expect(mocks.google).not.toHaveBeenCalled();
    isOnline = true;
    await next.refresh();
    expect([writes(), records(), app.error()]).toEqual([["DELETE d of a@x"], [], null]);
  });

  it.each([["cannot be read", { dateTime: "unreadable" }], ["is not told", undefined]])("of a day whose place in the series %s: that day alone goes, the later ones with it are refused", async (_, originalStart) => {
    google[A] = [yoga()];
    const app = await start();
    const day = { ...app.find("Yoga", 14), originalStart };
    await app.remove(day, "following");
    expect([app.shown().length, app.error(), records(), writes()]).toEqual([4, app.t.scope.unreadableDate, [], []]);
    await app.remove(day);
    expect([app.shown(), records(), writes()]).toEqual([["Yoga 21", "Yoga 28", "Yoga 7"], [], [`DELETE ${idOf(14)} of a@x`]]);
  });

  it("a day of a series or it and the later ones", async () => {
    google[A] = [yoga()];
    const app = await start();
    await app.remove(app.find("Yoga", 14));
    expect(app.shown()).toEqual(["Yoga 21", "Yoga 28", "Yoga 7"]);
    await app.remove(app.find("Yoga", 21), "following");
    expect([app.shown(), writes(), records()]).toEqual([["Yoga 7"], [`DELETE ${idOf(14)} of a@x`, "PATCH s of a@x"], []]);
  });
});

describe("the disk", () => {
  beforeEach(() => void (google[A] = [event("d", "Dentist", 9), event("l", "Lunch", 10)]));

  it("full when Undo is pressed: the event stays hidden and does not go, and is seen once that is written", async () => {
    const app = await start();
    await app.choose(app.find("Dentist"));
    diskFails = { write: true };
    await app.undo();
    expect([app.shown(), app.error()]).toEqual([["Lunch 10"], app.t.errors.notWritten]);
    expect(mocks.logError).toHaveBeenCalledWith("a deletion is not written", { kind: "other", message: "13" });
    await app.refresh();
    expect([app.shown(), writes(), records().length]).toEqual([["Lunch 10"], [], 1]);
    // told once, not at every refresh; pressed again, the person is answered again
    await app.run(app.events.actionErrorClosed);
    await app.refresh();
    expect(app.error()).toBeNull();
    diskFails = {};
    await app.refresh();
    expect([app.shown(), writes(), records()]).toEqual([["Dentist 9", "Lunch 10"], [], []]);
  });

  it("full when the event is deleted: the person hears of it, Undo works at once, and without a network it is not deleted", async () => {
    diskFails = { write: true };
    const app = await start();
    await app.choose(app.find("Dentist"));
    expect([app.shown(), app.error()]).toEqual([["Lunch 10"], app.t.errors.notWritten]);
    await app.undo();
    expect(app.shown()).toEqual(["Dentist 9", "Lunch 10"]);
    await app.choose(app.find("Dentist"));
    isOnline = false;
    await app.dismiss();
    expect([app.shown(), app.error()]).toEqual([["Dentist 9", "Lunch 10"], `${app.t.errors.notWritten} · ${app.t.errors.deleteFailed("offline")}`]);
    isOnline = true;
    await app.refresh();
    expect([app.shown(), writes()]).toEqual([["Dentist 9", "Lunch 10"], []]);
    await app.remove(app.find("Dentist"));
    expect([app.shown(), writes()]).toEqual([["Lunch 10"], ["DELETE d of a@x"]]);
  });

  it("full, and the account is signed out: the event is back, and the person hears that a sign-in is needed", async () => {
    const app = await start();
    const dentist = app.find("Dentist");
    await app.signIn(B);
    diskFails = { write: true };
    await app.remove(dentist);
    expect(app.error()).toBe(`${app.t.errors.notWritten} · ${app.t.errors.deleteFailed(app.t.errors.notSignedIn)}`);
  });

  it("full when the deletion is over: the event Google has changed is seen, and that it is over is written later", async () => {
    refusals = { l: FORBIDDEN };
    const app = await start();
    // another record, which is on the disk as it is
    await app.remove(app.find("Lunch"));
    await app.run(app.events.actionErrorClosed);
    await app.choose(app.find("Dentist"));
    google[A][0].recurrence = ["RRULE:FREQ=WEEKLY;COUNT=2"];
    diskFails = { write: true };
    await app.dismiss();
    expect([app.shown(), records().length, app.told().at(-1), app.error()]).toEqual([["Dentist 16", "Dentist 9"], 2, app.t.unsent.notDeleted("1"), app.t.errors.notWritten]);
    // told once
    await app.run(app.events.actionErrorClosed);
    await app.refresh();
    expect([app.error(), records().length]).toEqual([null, 2]);
    diskFails = {};
    await app.refresh();
    expect([records().length, lines()]).toEqual([1, ["series"]]);
    const [put, remove] = mocks.mineWrite.mock.lastCall as [string[][], string[]];
    expect([put.length, remove]).toEqual([1, []]);
    const written = mocks.mineWrite.mock.calls.length;
    await app.refresh();
    expect(mocks.mineWrite).toHaveBeenCalledTimes(written);
  });

  it("full at the deletion, and an account signed out meanwhile: what was never written is not written later, and Undo leaves nothing behind", async () => {
    const meeting = event("m", "Planning", 11, { organizer: { email: "boss@x" } });
    [google[A], google[B]] = [[meeting], [{ ...meeting }]];
    const app = await start();
    diskFails = { write: true };
    await app.choose({ ...app.find("Planning"), alsoIn: [{ calendarId: CALENDARS[2].id, id: "m", own: true, notifiesGuests: false }] });
    await app.run(app.auth.signOutFx as never, B);
    diskFails = {};
    await app.run(app.view.minuteTicked, new Date());
    await app.undo();
    expect([app.shown(), disk.size]).toEqual([["Planning 11"], 0]);
  });

  it("with room again, what it did not take is written within a minute, with no network: the event taken back is seen, and never goes", async () => {
    const app = await start();
    const chosen = [app.find("Dentist"), app.find("Lunch")];
    isOnline = false;
    for (const one of chosen) await app.remove(one);
    const tick = () => app.run(app.view.minuteTicked, new Date());
    diskFails = { write: true };
    await app.run(app.deletions.deletionTakenBack, app.rows().unsent[0].id);
    await app.run(app.events.actionErrorClosed);
    await tick();
    // the person has been told once, and so has the log
    expect([app.shown(), app.error(), records().length, mocks.logError.mock.calls.length]).toEqual([[], null, 2, 1]);
    diskFails = {};
    await tick();
    expect([app.shown(), records().length]).toEqual([["Dentist 9"], 1]);
    isOnline = true;
    const next = await start();
    await next.refresh();
    expect([next.shown(), writes()]).toEqual([["Dentist 9"], ["DELETE l of a@x"]]);
  });

  it("that is not read is not written to either: a deletion goes at once, and the list of an earlier version stays for the next start", async () => {
    diskFails = { read: true };
    const before = [{ draft: { ...draftBefore, id: "l", title: "Lunch" }, scope: "this" }];
    computer = computerWith({ "calm.pendingDeletes": JSON.stringify(before) });
    const app = await start();
    await app.remove(app.find("Dentist"));
    expect([app.shown(), app.error(), writes()]).toEqual([["Lunch 10"], null, ["DELETE d of a@x"]]);
    expect(mocks.mineWrite).not.toHaveBeenCalled();
    expect(mocks.logError).toHaveBeenCalledWith("mine.db is not read", expect.anything());
    computer.quit();
    diskFails = {};
    const next = await start();
    expect([next.shown(), writes().slice(1)]).toEqual([[], ["DELETE l of a@x"]]);
  });

  const draftBefore = {
    id: "d", calendarId: `${A}\u0000${A}`, title: "Dentist", allDay: false, startDate: "2030-01-09", startTime: "09:00", endDate: "2030-01-09", endTime: "10:00",
    timeZone: "UTC", location: "", description: "", recurrence: [],
  };
  it("takes over the list of an earlier version: first it is written, then the list is erased", async () => {
    computer = computerWith({ "calm.pendingDeletes": JSON.stringify([{ draft: draftBefore, scope: "this" }]) });
    isOnline = false;
    diskFails = { write: true };
    const full = await start();
    computer.quit();
    expect(full.scope.getState(full.deletions.$waiting)).toEqual([]);
    expect(mocks.logError).toHaveBeenCalledWith("the deletions of an earlier version stay where they are", { kind: "other", message: "13" });
    const list = computer.read("calm.pendingDeletes");
    expect(list).not.toBeNull();
    diskFails = {};
    await start();
    computer.quit();
    expect([computer.read("calm.pendingDeletes"), records().map(({ before }) => before.title)]).toEqual([null, ["Dentist"]]);
    // the app fell over before the disk heard that the list is erased, and something else waits by now
    disk.set("other", [...disk.values()][0].replace(/"id":"[0-9a-f]{64}"/, '"id":"other"').replaceAll('"id":"d"', '"id":"l"'));
    computer = computerWith({ "calm.pendingDeletes": list as string });
    const twice = await start();
    expect(twice.scope.getState(twice.deletions.$waiting).map(({ deletion }) => deletion.id).sort()).toEqual([...disk.keys()].sort());
    expect(disk.size).toBe(2);
    disk.delete("other");
    isOnline = true;
    expect((await start()).shown()).toEqual(["Lunch 10"]);
    expect([writes(), records()]).toEqual([["DELETE d of a@x"], []]);
  });

  it("that is not read: one Google refuses is seen again, and the reason names the account when there are two", async () => {
    google[A].push(event("m", "Planning", 11, { organizer: { email: "boss@x" } }));
    google[B] = [event("m", "Planning", 11, { organizer: { email: "boss@x" } })];
    diskFails = { read: true };
    refusals = { d: FORBIDDEN, "m of b@x": FORBIDDEN, "m of a@x": BUSY };
    const app = await start();
    const meeting = app.find("Planning");
    await app.remove(app.find("Dentist"));
    expect([app.find("Dentist").title, app.error(), app.rows().unsent]).toEqual(["Dentist", app.t.errors.deleteFailed("403: Forbidden"), []]);
    await app.run(app.events.actionErrorClosed);
    await app.remove({ ...meeting, alsoIn: [{ calendarId: CALENDARS[2].id, id: "m", own: true, notifiesGuests: false }] });
    expect(app.error()).toBe(app.t.errors.deleteCopyFailed(B, "403: Forbidden"));
  });

  it("with one entry no record can be made of: the others wait as before, those of mine.db too", async () => {
    const first = await start();
    const lunch = first.find("Lunch");
    isOnline = false;
    await first.remove(lunch);
    computer = computerWith({ "calm.pendingDeletes": JSON.stringify([{ draft: { ...draftBefore, id: "x", allDay: true, endDate: null }, scope: "this" }, { draft: draftBefore, scope: "this" }]) });
    const app = await start();
    computer.quit();
    expect(app.scope.getState(app.deletions.$deletions).map(({ before }) => before.title).sort()).toEqual(["Dentist", "Lunch"]);
    expect([records().length, computer.read("calm.pendingDeletes")]).toEqual([2, null]);
  });

  it("takes over long names too: a day of a team calendar, of a series that was split before", async () => {
    const id = `${"b".repeat(26)}_R20300107T090000_20300109T090000Z`;
    const team = `anna.kowalska@example.com\u0000c_${"0123456789abcdef".repeat(4)}@group.calendar.google.com`;
    computer = computerWith({ "calm.pendingDeletes": JSON.stringify([{ draft: { ...draftBefore, id, calendarId: team, recurringEventId: id.slice(0, 44) }, scope: "following" }, { draft: draftBefore, scope: "this" }]) });
    isOnline = false;
    await start([A, "anna.kowalska@example.com"]);
    computer.quit();
    expect([computer.read("calm.pendingDeletes"), records().length]).toEqual([null, 2]);
  });

  it("full when what was deleted elsewhere is over: brought back in Google, the event is seen", async () => {
    const app = await start();
    const dentist = google[A][0];
    await app.choose(app.find("Dentist"));
    google[A][0] = { id: "d", status: "cancelled", summary: "Dentist", start: time(9), end: time(9, 10) };
    diskFails = { write: true };
    await app.dismiss();
    google[A][0] = dentist;
    await app.refresh();
    expect([app.shown(), writes()]).toEqual([["Dentist 9", "Lunch 10"], []]);
  });

  it("a damaged record hides nothing and is not sent, the others are", async () => {
    const app = await start();
    isOnline = false;
    await app.remove(app.find("Dentist"));
    const [[id, body]] = disk;
    disk = new Map([["bad", JSON.stringify({ ...JSON.parse(body) as Json, id: "" })], [id, body]]);
    isOnline = true;
    expect((await start()).shown()).toEqual(["Lunch 10"]);
    expect(writes()).toEqual(["DELETE d of a@x"]);
    expect(mocks.logError).toHaveBeenCalledWith("a waiting deletion is damaged and is not sent");
  });
});

describe("what is deleted takes no change", () => {
  it.each<[string, (app: Awaited<ReturnType<typeof start>>, e: CalendarEvent) => Promise<unknown>]>([
    ["a save of a form opened before", (app, e) => app.save(e, { title: "Surgeon" })],
    ["a save to another calendar", (app, e) => app.save(e, { calendarId: CALENDARS[1].id })],
    ["a drag", (app, event) => app.run(app.editor.eventMoved, { event, start: event.end, end: new Date(+event.end + 60_000) })],
    ["a color", (app, event) => app.run(app.editor.eventPatched, { event, patch: { colorId: "5" } })],
    ["an answer", (app, event) => allSettled(app.editor.rsvpFx, { scope: app.scope, params: { event, status: "declined" } })],
    ["Undo of an old move", async (app, event) => allSettled((await import("./undo-move")).restoreMoveFx, { scope: app.scope, params: { event, start: event.start, end: event.end } })],
  ])("%s", async (_, change) => {
    google[A] = [event("d", "Dentist", 9)];
    const app = await start();
    const dentist = app.find("Dentist");
    isOnline = false;
    await app.remove(dentist);
    isOnline = true;
    await change(app, dentist);
    expect(writes().filter((write) => !write.startsWith("DELETE"))).toEqual([]);
    await app.refresh();
    expect([app.shown(), writes()]).toEqual([[], ["DELETE d of a@x"]]);
  });

  it("the person hears why", async () => {
    google[A] = [event("d", "Dentist", 9)];
    const app = await start();
    const dentist = app.find("Dentist");
    isOnline = false;
    await app.remove(dentist);
    await app.run(app.editor.eventPatched, { event: dentist, patch: { colorId: "5" } });
    expect(app.error()).toBe(app.t.errors.changeFailed(app.t.errors.deletedHere));
  });

  it("deleted once more, from a card opened before, it is still one deletion", async () => {
    google[A] = [event("d", "Dentist", 9)];
    const app = await start();
    const dentist = app.find("Dentist");
    isOnline = false;
    await app.remove(dentist);
    await app.choose(dentist);
    expect([records().length, app.scope.getState(app.bar.$undo)]).toEqual([1, null]);
  });

  it("another event, or a new one, does", async () => {
    google[A] = [event("d", "Dentist", 9), event("l", "Lunch", 10)];
    const app = await start();
    await app.choose(app.find("Dentist"));
    await app.save(app.find("Lunch"), { title: "Late lunch" });
    expect([app.scope.getState(app.bar.$undo)?.title, writes()]).toEqual(["Dentist", ["PATCH l of a@x"]]);
    await app.save(app.find("Lunch") ?? app.find("Late lunch"), { id: undefined, originalCalendarId: undefined, title: "New" });
    expect(app.shown()).toEqual(["Late lunch 10", "New 10"]);
  });
});

describe("a deletion right after a save the screen does not show yet", () => {
  it("of an event taken to another calendar goes from there, though nothing can be read since", async () => {
    google[A] = [event("d", "Dentist", 9), event("l", "Lunch", 10)];
    const app = await start();
    areEventsRead = false;
    await app.save(app.find("Dentist"), { calendarId: CALENDARS[1].id });
    await app.remove(app.find("Dentist"));
    expect([app.shown(), app.find("Lunch").calendarId, google.sport, app.error()]).toEqual([["Lunch 10"], CALENDARS[0].id, [], null]);
  });

  it("of a day that went to the new series is not taken: the day is of another series now, and the person is told to delete it again", async () => {
    google[A] = [yoga()];
    const app = await start();
    const [before, late] = [app.find("Yoga", 14), app.find("Yoga", 21)];
    await app.save(before, { title: "Yoga at the park", originalRecurrence: google[A][0].recurrence as string[], recurrence: google[A][0].recurrence as string[] }, "following");
    expect(app.shown()).toEqual(["Yoga 7", "Yoga at the park 14", "Yoga at the park 21", "Yoga at the park 28"]);
    await app.remove(late, "following");
    expect(app.error()).toBe(app.t.errors.deleteDroppedBySplit("Yoga"));
    await app.remove(late);
    expect([app.shown().length, app.error(), records()]).toEqual([4, app.t.errors.occurrenceDeleteDroppedBySplit("Yoga"), []]);
    // the days before stay in the old series
    await app.remove(app.find("Yoga", 7));
    expect(app.shown()).toEqual(["Yoga at the park 14", "Yoga at the park 21", "Yoga at the park 28"]);
  });
});

describe("how a deletion ended", () => {
  beforeEach(() => void (google[A] = [event("d", "Dentist", 9), event("l", "Lunch", 10)]));
  /** @returns the line as the list shows it */
  const endedAs = async (app: Awaited<ReturnType<typeof start>>) => {
    const { overText } = await import("./deletion-text");
    return app.scope.getState(app.deletions.$ended).map(overText);
  };
  /** Google has another event there by the time the network is back */
  const ended = async (change: () => void, title = "Dentist") => {
    const app = await start();
    const chosen = app.find(title);
    isOnline = false;
    await app.remove(chosen);
    change();
    isOnline = true;
    await app.refresh();
    return app;
  };
  const madeSeries = () => void (google[A][0].recurrence = ["RRULE:FREQ=WEEKLY;COUNT=2"]);

  it("is read after a new start too, hides nothing there and sends nothing, until it is closed", async () => {
    await ended(madeSeries);
    const app = await start();
    expect([await endedAs(app), app.shown(), writes(), app.error()]).toEqual([[app.t.errors.deleteDroppedAsSeries("Dentist")], ["Dentist 16", "Dentist 9", "Lunch 10"], [], null]);
    // it is what was deleted again, and is not deleted now
    delete google[A][0].recurrence;
    await app.refresh();
    expect([app.shown(), writes()]).toEqual([["Dentist 9", "Lunch 10"], []]);
    // one that waits is no such line
    await app.choose(app.find("Lunch"));
    expect((await endedAs(app)).length).toBe(1);
    await app.undo();
    await app.save(app.find("Dentist", 9), { title: "Surgeon" });
    expect(app.shown()).toContain("Surgeon 9");
    await app.run(app.deletions.lineClosed, app.scope.getState(app.deletions.$ended)[0].id);
    expect([await endedAs(app), disk.size]).toEqual([[], 0]);
  });

  it("a line nobody closes goes by itself after seven days", async () => {
    const app = await ended(madeSeries);
    onTestFinished(() => void vi.useRealTimers());
    vi.setSystemTime(Date.now() + 6.9 * 24 * 3_600_000);
    await app.refresh();
    expect(disk.size).toBe(1);
    vi.setSystemTime(Date.now() + 0.2 * 24 * 3_600_000);
    await app.refresh();
    expect([await endedAs(app), disk.size]).toEqual([[], 0]);
  });

  it.each(["at a start", "while the app runs"])("an old line goes without a network too: %s", async (when) => {
    onTestFinished(() => void vi.useRealTimers());
    let app = await ended(() => void (google[A][0].recurrence = ["RRULE:FREQ=WEEKLY;COUNT=2"]));
    isOnline = false;
    vi.setSystemTime(Date.now() + 14 * 24 * 3_600_000);
    if (when === "at a start") app = await start();
    else await app.run((await import("./view")).minuteTicked, new Date());
    expect([await endedAs(app), disk.size]).toEqual([[], 0]);
  });

  it("a minute with nothing old changes nothing: the calendar is not counted anew", async () => {
    const app = await ended(() => void (google[A][0].recurrence = ["RRULE:FREQ=WEEKLY;COUNT=2"]));
    const counted = app.count(app.deletions.$deletions.updates);
    await app.run(app.view.minuteTicked, new Date());
    expect([(await endedAs(app)).length, counted.mock.calls.length]).toEqual([1, 0]);
    // nor with an old one that a full disk does not let go
    onTestFinished(() => void vi.useRealTimers());
    vi.setSystemTime(Date.now() + 8 * 24 * 3_600_000);
    diskFails = { write: true };
    for (let i = 0; i < 3; i++) await app.run(app.view.minuteTicked, new Date());
    expect([await endedAs(app), disk.size, counted.mock.calls.length]).toEqual([[], 1, 1]);
  });

  it("each minute only what is old goes", async () => {
    const app = await ended(() => void (google[A][0].recurrence = ["RRULE:FREQ=WEEKLY;COUNT=2"]));
    onTestFinished(() => void vi.useRealTimers());
    const lunch = app.find("Lunch");
    google[A][1].recurrence = ["RRULE:FREQ=WEEKLY;COUNT=2"];
    vi.setSystemTime(Date.now() + 6 * 24 * 3_600_000);
    await app.remove(lunch);
    vi.setSystemTime(Date.now() + 2 * 24 * 3_600_000);
    await app.run(app.view.minuteTicked, new Date());
    expect([(await endedAs(app)).length, disk.size]).toEqual([1, 1]);
  });

  it("deleted though it had been moved in Google: a line says where to, and nothing is reported as a failure", async () => {
    const app = await ended(() => void Object.assign(google[A][0], { start: time(14, 12), end: time(14, 13) }));
    expect([app.shown(), app.error(), writes()]).toEqual([["Lunch 10"], null, ["DELETE d of a@x"]]);
    expect(await endedAs(app)).toEqual([app.t.errors.deletedThoughMoved("Dentist", whenOf(14, 12))]);
  });

  it.each<[string, Json, Partial<EventDraft>]>([
    ["another day of an all-day one", { start: { date: "2030-01-09" }, end: { date: "2030-01-10" } }, { startDate: "2030-01-20", endDate: "2030-01-20" }],
    ["All day switched on", {}, { allDay: true, startDate: "2030-01-20", endDate: "2030-01-20" }],
    ["another hour and zone", {}, { startTime: "18:00", endTime: "19:00", timeZone: "Asia/Tokyo" }],
  ])("what is typed in the form and not saved is not a move: %s", async (_, times, typed) => {
    Object.assign(google[A][0], times);
    const app = await start();
    const dentist = app.find("Dentist");
    const delivered = async () => {
      await app.run(app.editor.eventOpened, dentist);
      await app.run(app.editor.editClicked);
      await app.run(app.editor.draftChanged, typed);
      await app.run(app.editor.deleteClicked);
      await app.dismiss();
    };
    isOnline = false;
    await delivered();
    const [{ when }] = app.rows().unsent;
    expect(when).toBe(times.start ? `${formatWeekdayAndDateShort(new Date(2030, 0, 9))}, ${app.t.common.allDay}` : whenOf(9, 9));
    isOnline = true;
    await app.refresh();
    expect([writes(), app.rows()]).toMatchObject([["DELETE d of a@x"], { unsent: [], ended: [] }]);
  });

  it("deleted as it was, or on another device before: no line", async () => {
    expect(await endedAs(await ended(() => {}))).toEqual([]);
    expect(await endedAs(await ended(() => void (google[A] = [{ id: "l", status: "cancelled", summary: "Lunch", start: time(10), end: time(10, 10) }]), "Lunch"))).toEqual([]);
    expect(disk.size).toBe(0);
  });

  /** what Google gives in the calendar an event has left, seen live on 2026-12-29 */
  const left = { id: "d", status: "cancelled", start: { dateTime: "2000-01-01T00:00:00Z" }, end: { dateTime: "2000-01-01T00:00:00Z" } };
  it("moved to another calendar: the line says so, and nothing is deleted", async () => {
    const app = await ended(() => {
      google.sport = [google[A][0]];
      google[A] = [left];
    });
    expect([await endedAs(app), app.shown(), writes()]).toEqual([[app.t.errors.deleteDroppedToCalendar("Dentist")], ["Dentist 9"], []]);
  });

  it.each<[string, Json]>([["a title", { summary: "Dentist" }], ["the time it had", { start: time(9), end: time(9, 10) }], ["no time", { start: undefined, end: undefined }]])(
    "moved, and Google no longer marks it as before (%s): nothing is said, and nothing is deleted either", async (_, more) => {
      const app = await ended(() => {
        google.sport = [google[A][0]];
        google[A] = [{ ...left, ...more }];
      });
      expect([await endedAs(app), app.shown(), writes(), disk.size]).toEqual([[], ["Dentist 9"], [], 0]);
    });

  it("deleted in one account, and another event stands in the other by the time that one answers: the line says where it is gone", async () => {
    const meeting = event("m", "Planning", 11, { organizer: { email: "boss@x" } });
    [google[A], google[B]] = [[meeting], [{ ...meeting }]];
    const app = await start();
    const chosen = app.find("Planning");
    await app.signIn(A);
    await app.remove({ ...chosen, alsoIn: [{ calendarId: CALENDARS[2].id, id: "m", own: true }] });
    google[B][0].recurrence = ["RRULE:FREQ=WEEKLY;COUNT=2"];
    await app.signIn(A, B);
    expect(await endedAs(app)).toEqual([app.t.errors.deletedNotEverywhere("Planning", A, B)]);
  });

  it("a series whose dates were changed so that it cannot be cut there, and one made all-day", async () => {
    google[A] = [yoga()];
    const app = await start();
    const first = app.find("Yoga", 7);
    google[A][0].recurrence = [...(google[A][0].recurrence as string[]), "RDATE:20300102T090000Z"];
    await app.remove(first, "following");
    google[A] = [yoga({ start: { date: "2030-01-07" }, end: { date: "2030-01-08" } })];
    await app.remove({ ...first, id: idOf(14), originalStart: time(14), start: new Date(time(14).dateTime), end: new Date(time(14, 10).dateTime) });
    expect(await endedAs(app)).toEqual([app.t.errors.deleteDroppedAsChanged("Yoga"), app.t.errors.deleteDroppedAsMoved("Yoga", `${formatWeekdayAndDateShort(new Date(2030, 0, 14))}, ${app.t.common.allDay}`)]);
  });
});

describe("several that wait", () => {
  beforeEach(() => void (google[A] = [event("d", "Dentist", 9), event("l", "Lunch", 10), event("w", "Walk", 11)]));
  const waiting = async (...titles: string[]) => {
    const app = await start();
    const chosen = titles.map((title) => app.find(title));
    isOnline = false;
    for (const e of chosen) await app.remove(e);
    isOnline = true;
    return app;
  };

  it("go one after another, and the events are read again once, after the last", async () => {
    const app = await waiting("Dentist", "Lunch", "Walk");
    let [now, most] = [0, 0];
    const answer = mocks.google.getMockImplementation() as (...asked: unknown[]) => Promise<unknown>;
    mocks.google.mockImplementation(async (...asked: unknown[]) => {
      most = Math.max(most, ++now);
      await Promise.resolve();
      return answer(...asked).finally(() => now--);
    });
    const reread = app.count(app.events.rereadRequested);
    await app.refresh();
    expect([writes(), most, app.shown(), records()]).toEqual([["DELETE d of a@x", "DELETE l of a@x", "DELETE w of a@x"], 1, [], []]);
    expect(reread).toHaveBeenCalledTimes(1);
    // the next one gets no answer: there is nothing new to read
    google[A] = [event("t", "Tea", 12)];
    await app.refresh();
    const tea = app.find("Tea");
    isOnline = false;
    await app.remove(tea);
    expect(reread).toHaveBeenCalledTimes(1);
  });

  it("Google asks for a pause: the rest waits for its next answer, hidden and without an error", async () => {
    refusals = { d: BUSY };
    const app = await waiting("Dentist", "Lunch");
    await app.refresh();
    expect([writes(), app.shown(), app.error()]).toEqual([["DELETE d of a@x"], ["Walk 11"], null]);
    refusals = {};
    await app.refresh();
    expect([writes().slice(1), app.shown()]).toEqual([["DELETE d of a@x", "DELETE l of a@x"], ["Walk 11"]]);
  });

  it("the one whose bar has just closed goes before the ones from before", async () => {
    const app = await waiting("Dentist", "Lunch");
    const walk = app.find("Walk");
    await app.choose(walk);
    let release = () => {};
    const answer = mocks.google.getMockImplementation() as (...asked: unknown[]) => Promise<unknown>;
    mocks.google.mockImplementationOnce(async (...asked: unknown[]) => {
      await new Promise<void>((done) => (release = done));
      return answer(...asked);
    });
    const refreshed = app.refresh();
    await vi.waitFor(() => expect(mocks.google.mock.lastCall?.[2]).toContain("/d"));
    const dismissed = app.dismiss();
    release();
    await Promise.all([refreshed, dismissed]);
    expect(writes()).toEqual(["DELETE d of a@x", "DELETE w of a@x", "DELETE l of a@x"]);
  });

  it("two of the same day: taking back the later one leaves the earlier", async () => {
    google[A] = [yoga()];
    const app = await start();
    const [first, day] = [app.find("Yoga", 14), app.find("Yoga", 21)];
    isOnline = false;
    await app.remove(day);
    await app.choose(first, "following");
    expect(app.shown()).toEqual(["Yoga 7"]);
    await app.undo();
    isOnline = true;
    await app.refresh();
    expect(app.shown()).toEqual(["Yoga 14", "Yoga 28", "Yoga 7"]);
  });
});

describe("a meeting of two accounts", () => {
  const meet = (organizer = A) => {
    const seenBy = (me: string) => event("m", "Planning", 9, { organizer: { email: organizer, ...(me === organizer ? { self: true } : {}) }, attendees: [{ email: A }, { email: B }] });
    [google[A], google[B]] = [[seenBy(A)], [seenBy(B)]];
  };

  it("goes from both, and one that waits for a sign-in is hidden there alone", async () => {
    meet("boss@x");
    const app = await start();
    const meeting = app.find("Planning");
    await app.signIn(A);
    // another one waits before it on the disk
    isOnline = false;
    google[A].push(event("d", "Dentist", 11));
    await app.remove({ ...meeting, key: "d", id: "d", title: "Dentist" });
    isOnline = true;
    refusals = { d: BUSY };
    await app.remove({ ...meeting, alsoIn: [{ calendarId: CALENDARS[2].id, id: "m", own: true }] });
    expect([writes(), records()[1].copies.map(({ state }) => state)]).toEqual([["DELETE m of a@x"], ["done", "waiting"]]);
    refusals = {};
    // the invitation is accepted again on the phone: the deletion will never go there
    meet("boss@x");
    await app.refresh();
    expect(app.shown()).toEqual(["Planning 9"]);
    await app.signIn(A, B);
    expect([app.shown(), google[B], records()]).toEqual([["Planning 9"], [], []]);
  });

  it("full while one account has deleted it and the other still waits: nothing is said, it is asked again", async () => {
    meet("boss@x");
    const app = await start();
    const meeting = app.find("Planning");
    await app.signIn(A);
    await app.choose({ ...meeting, alsoIn: [{ calendarId: CALENDARS[2].id, id: "m", own: true }] });
    diskFails = { write: true };
    await app.dismiss();
    expect([app.shown(), app.error(), writes()]).toEqual([[], null, ["DELETE m of a@x"]]);
  });

  it("refused in one after it has gone from the other is over: that copy is seen, with the reason, also when its record could not be erased", async () => {
    meet("boss@x");
    refusals = { "m of b@x": FORBIDDEN };
    const app = await start();
    await app.choose({ ...app.find("Planning"), alsoIn: [{ calendarId: CALENDARS[2].id, id: "m", own: true }] });
    diskFails = { write: true };
    await app.dismiss();
    expect([app.shown(), app.told(), app.error()]).toEqual([["Planning 9 of b@x"], [app.t.errors.deletedInPart("Planning", A, B)], app.t.errors.notWritten]);
  });

  it("refused by the organizer's calendar stays in the other one, however often Google answers", async () => {
    meet();
    refusals = { m: FORBIDDEN };
    const app = await start();
    await app.remove({ ...app.find("Planning"), alsoIn: [{ calendarId: CALENDARS[2].id, id: "m", own: true }] });
    refusals = {};
    await app.refresh();
    await start();
    expect([google[B].length, writes()]).toEqual([1, ["DELETE m of a@x"]]);
    expect(app.rows().unsent.map(({ text }) => text)).toEqual([app.t.unsent.refusedIn(`${A}, ${B}`)]);
  });
});

describe("a save of a series", () => {
  const recurrence = yoga().recurrence as string[];
  const waitsFor = async (days: [number, Scope][]) => {
    google[A] = [yoga()];
    const app = await start();
    const [first, ...chosen] = [app.find("Yoga", 7), ...days.map(([day]) => app.find("Yoga", day))];
    isOnline = false;
    for (const [i, e] of chosen.entries()) await app.remove(e, days[i][1]);
    return { app, saveAll: () => app.save(first, { startTime: "10:00", endTime: "11:00", recurrence, originalRecurrence: recurrence }, "following") };
  };

  it("sends the deletions of its days first, the one of the later days before the others, or they would be back at the new time", async () => {
    const { app, saveAll } = await waitsFor([[14, "this"], [21, "following"]]);
    isOnline = true;
    await saveAll();
    expect(writes().slice(0, 2)).toEqual(["PATCH s of a@x", `DELETE ${idOf(14)} of a@x`]);
    expect([app.shown(), records()]).toEqual([["Yoga 7"], []]);
  });

  it("one under the bar goes too, and its bar with it; one of another event stays", async () => {
    google[A] = [yoga(), event("l", "Lunch", 10)];
    const app = await start();
    const first = app.find("Yoga", 7);
    const save = () => app.save(first, { startTime: "10:00", endTime: "11:00", recurrence, originalRecurrence: recurrence }, "following");
    await app.choose(app.find("Yoga", 14));
    await save();
    expect([app.scope.getState(app.bar.$undo), writes()[0]]).toEqual([null, `DELETE ${idOf(14)} of a@x`]);
    await app.choose(app.find("Lunch"));
    await app.save(first, { title: "Yoga at the park", recurrence, originalRecurrence: recurrence }, "following");
    expect([app.scope.getState(app.bar.$undo)?.title, google[A][0].summary]).toEqual(["Lunch", "Yoga at the park"]);
  });

  it("a save of one day sends no deletion of the others", async () => {
    google[A] = [yoga()];
    const app = await start();
    const first = app.find("Yoga", 7);
    await app.choose(app.find("Yoga", 14));
    await app.save(first, { title: "Yoga at the park" });
    expect([app.scope.getState(app.bar.$undo)?.title, writes()]).toEqual(["Yoga", [`PATCH ${idOf(7)} of a@x`]]);
  });

  it.each([["timed", yoga()], ["all-day", yoga({ start: { date: "2030-01-07" }, end: { date: "2030-01-08" } })]])("of two with the following days the earliest goes first, and nothing is left for the other: %s", async (_, series) => {
    google[A] = [series];
    const app = await start();
    const first = app.find("Yoga", 7) ?? app.find("Yoga");
    const [early, late] = [1, 2].map((i) => app.scope.getState(app.events.$events)[i]);
    isOnline = false;
    await app.remove(late, "following");
    await app.remove(early, "following");
    isOnline = true;
    await app.save(first, { title: "Yoga at the park", recurrence, originalRecurrence: recurrence }, "following");
    expect(writes()).toEqual(["PATCH s of a@x", "PATCH s of a@x"]);
  });

  it("the bar of another event stays when one that waited before is sent", async () => {
    google[A] = [yoga(), event("l", "Lunch", 10)];
    const app = await start();
    const [first, day, lunch] = [app.find("Yoga", 7), app.find("Yoga", 14), app.find("Lunch")];
    isOnline = false;
    await app.remove(day);
    await app.choose(lunch);
    isOnline = true;
    await app.save(first, { title: "Yoga at the park", recurrence, originalRecurrence: recurrence }, "following");
    expect([app.scope.getState(app.bar.$undo)?.title, writes()[0]]).toEqual(["Lunch", `DELETE ${idOf(14)} of a@x`]);
  });

  it.each<[string, () => void]>([
    ["moved to another hour", () => void Object.assign(google[A][0], { start: time(7, 12), end: time(7, 13) })],
    ["left alone, as its deletion is refused", () => void (refusals = { [idOf(14)]: FORBIDDEN })],
  ])("is made when the deletion of its day has come to an end: %s", async (_, change) => {
    const { app, saveAll } = await waitsFor([[14, "this"]]);
    change();
    isOnline = true;
    await saveAll();
    expect(app.scope.getState(app.editor.$editorError)).toBeNull();
    expect(writes().at(-1)).toBe("PATCH s of a@x");
  });

  it("is made after a sign-out of the account the days were deleted in, the earliest day first, also with the address of a single day before it", async () => {
    const recurrence = ["RRULE:FREQ=WEEKLY;COUNT=4"];
    google[A] = [yoga({ organizer: { email: "boss@x" } })];
    google[B] = [event("w", "Yoga", 7, { recurrence, organizer: { email: "boss@x" } })];
    const app = await start();
    const first = app.find("Yoga", 7, B);
    const chosen = [21, 14].map((day) => app.find("Yoga", day));
    isOnline = false;
    for (const [i, day] of [21, 14].entries()) {
      const copy = { own: true as const, notifiesGuests: false };
      await app.remove({ ...chosen[i], organizerSelf: false, alsoIn: [{ ...copy, calendarId: "c@x\u0000c@x", id: `one${day}` }, { ...copy, calendarId: CALENDARS[2].id, id: `w_203001${day}T090000Z`, recurringEventId: "w" }] });
    }
    await app.run(app.auth.signOutClicked, A);
    await app.run(app.sending.signOutConfirmed);
    isOnline = true;
    const saved = await app.save(first, { title: "Later", recurrence, originalRecurrence: recurrence }, "following");
    expect([saved.status, writes()]).toEqual(["done", ["DELETE w_20300114T090000Z of b@x", "DELETE w_20300121T090000Z of b@x", "PATCH w of b@x"]]);
  });

  it("is made though one of them is taken back while the one before it goes", async () => {
    const { app, saveAll } = await waitsFor([[14, "this"], [21, "this"]]);
    isOnline = true;
    const answers = mocks.google.getMockImplementation() as (...args: unknown[]) => Promise<unknown>;
    let isTakenBack = false;
    mocks.google.mockImplementation(async (...args) => {
      if (args[1] === "DELETE" && !isTakenBack) {
        isTakenBack = true;
        const second = app.scope.getState(app.deletions.$deletions)[1];
        void allSettled(app.deletions.deletionTakenBack, { scope: app.scope, params: second.id });
      }
      return answers(...args);
    });
    await saveAll();
    expect(app.scope.getState(app.editor.$editorError)).toBeNull();
    expect(writes()).toEqual([`DELETE ${idOf(14)} of a@x`, "PATCH s of a@x"]);
  });

  it("is not made when one of them cannot go, and says why", async () => {
    const { app, saveAll } = await waitsFor([[14, "this"]]);
    await saveAll();
    isOnline = true;
    expect([google[A][0].start, records().length]).toEqual([time(7), 1]);
    expect(app.scope.getState(app.editor.$editorError)).toBe("offline");
  });

  it("one chosen on the copy of another account goes before it too, and holds it back", async () => {
    google[A] = [yoga({ organizer: { email: "boss@x" } })];
    google[B] = [event("w", "Yoga", 7, { recurrence, organizer: { email: "boss@x" } })];
    const app = await start();
    const first = app.find("Yoga", 7);
    const save = () => app.save(first, { title: "Later", recurrence, originalRecurrence: recurrence }, "following");
    isOnline = false;
    await app.remove({ ...app.find("Yoga", 14, B), alsoIn: [{ calendarId: CALENDARS[0].id, id: idOf(14), recurringEventId: "s", own: true }] });
    await save();
    isOnline = true;
    expect(google[A][0].summary).toBe("Yoga");
    await save();
    expect(writes()).toContain(`DELETE ${idOf(14)} of a@x`);
    expect(writes().at(-1)).toBe("PATCH s of a@x");
  });

  it("is not made while the deletion waits for the sign-in of the organizer's account, and says so", async () => {
    google[A] = [yoga({ organizer: { email: B } })];
    const app = await start();
    const first = app.find("Yoga", 7);
    await app.signIn(A);
    await app.remove({ ...app.find("Yoga", 14), organizerSelf: false, alsoIn: [{ calendarId: CALENDARS[2].id, id: idOf(14), recurringEventId: "s", own: true, notifiesGuests: true }] });
    const lost = app.count(app.auth.sessionLost);
    await app.save(first, { title: "Later", recurrence, originalRecurrence: recurrence }, "following");
    expect([writes(), app.scope.getState(app.editor.$editorError)]).toEqual([[], app.t.errors.deleteCopyFailed(B, app.t.errors.notSignedIn)]);
    expect(lost).toHaveBeenCalledTimes(1);
  });

  it("is made when only a copy of the meeting in another account still waits", async () => {
    google[A] = [yoga({ organizer: { email: "boss@x" } })];
    const app = await start([A]);
    const first = app.find("Yoga", 7);
    await app.remove({ ...app.find("Yoga", 14), alsoIn: [{ calendarId: CALENDARS[2].id, id: "w_14", recurringEventId: "w", own: true }] });
    expect(records().length).toBe(1);
    await app.save(first, { title: "Yoga at the park", recurrence, originalRecurrence: recurrence }, "following");
    expect(app.shown()).toContain("Yoga at the park 7");
  });

  it("one taken back that could not be erased neither goes nor holds the save", async () => {
    google[A] = [yoga()];
    const app = await start();
    const first = app.find("Yoga", 7);
    await app.choose(app.find("Yoga", 14));
    diskFails = { write: true };
    await app.undo();
    await app.save(first, { title: "Yoga at the park", recurrence, originalRecurrence: recurrence }, "following");
    expect(writes().filter((write) => write.startsWith("DELETE"))).toEqual([]);
    expect(app.shown()).toContain("Yoga at the park 7");
  });
});

describe("a calendar two accounts have", () => {
  const TEAM = [A, B].map((account) => calendar(account, "team"));
  beforeEach(() => {
    CALENDARS.push(...TEAM);
    google.team = [yoga(), event("d", "Dentist", 9)];
  });
  afterEach(() => void CALENDARS.splice(-TEAM.length));
  const seen = (app: Awaited<ReturnType<typeof start>>) => app.shown().filter((title) => title.startsWith("Dentist"));

  it("an event deleted in one is hidden in the other too, also once the first has signed out, and Undo shows it in both", async () => {
    const app = await start();
    await app.choose(app.find("Dentist"));
    expect(seen(app)).toEqual([]);
    await app.undo();
    expect(seen(app)).toEqual(["Dentist 9", "Dentist 9 of b@x"]);
    const dentist = app.find("Dentist");
    isOnline = false;
    await app.remove(dentist);
    isOnline = true;
    await app.signIn(B);
    expect([seen(app), writes()]).toEqual([[], []]);
    await app.signIn(A, B);
    expect([seen(app), writes()]).toEqual([[], ["DELETE d of a@x"]]);
  });

  it("a series is saved through one after the deletion of its day through the other has gone; a form in which nothing was changed sends nothing", async () => {
    const app = await start();
    const [first, day] = [app.find("Yoga", 7, B), app.find("Yoga", 14)];
    await app.choose(day);
    const recurrence = google.team[0].recurrence as string[];
    await app.save(first, { recurrence, originalRecurrence: recurrence }, "following");
    expect([writes(), app.scope.getState(app.bar.$undo)?.title]).toEqual([[], "Yoga"]);
    await app.save(first, { title: "Yoga at the park", recurrence, originalRecurrence: recurrence }, "following");
    expect(writes()[0]).toBe(`DELETE ${idOf(14)} of a@x`);
  });
});

describe("the list of what is not sent", () => {
  beforeEach(() => void (google[A] = [event("d", "Dentist", 9), event("l", "Lunch", 10)]));
  const whenShort = (day: number, hour = 9) => whenOf(day, hour);

  it("has no deletion that goes at once, nor one under the bar with Undo", async () => {
    const app = await start();
    await app.choose(app.find("Dentist"));
    isOnline = false;
    expect(app.rows().unsent).toEqual([]);
    isOnline = true;
    await app.dismiss();
    expect([app.rows().unsent, app.told()]).toEqual([[], []]);
  });

  it("tells after ten seconds of one Google does not answer about", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    try {
      const app = await start();
      await app.choose(app.find("Dentist"));
      const answers = mocks.google.getMockImplementation() as (...args: unknown[]) => Promise<unknown>;
      let answer!: () => void;
      const slow = new Promise<void>((done) => (answer = done));
      mocks.google.mockImplementation(async (...args) => {
        await slow;
        return answers(...args);
      });
      const gone = app.dismiss();
      await vi.advanceTimersByTimeAsync(9_000);
      expect(app.rows().unsent).toEqual([]);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(app.rows().unsent).toMatchObject([{ title: "Dentist", text: app.t.unsent.waits, canReturn: true, isSending: true }]);
      answer();
      await gone;
      expect(app.rows().unsent).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("names the event, its time and the reason, and gives it back", async () => {
    const app = await start();
    const [dentist, lunch] = [app.find("Dentist"), app.find("Lunch")];
    isOnline = false;
    await app.remove(dentist);
    await app.remove(lunch);
    expect(app.told()).toEqual([app.t.unsent.notSent("2")]);
    expect(app.rows().unsent).toMatchObject([
      { title: "Dentist", when: whenShort(9), text: app.t.unsent.waitsForNetwork, isRefused: false, canReturn: true, isSending: false },
      { title: "Lunch", when: whenShort(10), text: app.t.unsent.waitsForNetwork, isSending: false },
    ]);
    await app.run(app.deletions.deletionTakenBack, app.rows().unsent[0].id);
    expect([app.shown(), app.told(), records().length]).toEqual([["Dentist 9"], [app.t.unsent.notSent("1")], 1]);
    isOnline = true;
    await app.refresh();
    expect([app.shown(), app.told(), writes()]).toEqual([["Dentist 9"], [], ["DELETE l of a@x"]]);
  });

  it("is there after a new start: at once with one that was refused, after ten seconds with one that waits", async () => {
    refusals = { l: FORBIDDEN };
    const app = await start();
    const dentist = app.find("Dentist");
    await app.remove(app.find("Lunch"));
    isOnline = false;
    await app.remove(dentist);
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    try {
      const again = await start();
      expect(again.rows().unsent.map(({ title, isRefused, text }) => [title, isRefused, text])).toEqual([["Lunch", true, again.t.unsent.refused]]);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(again.told()).toEqual([again.t.unsent.notSent("2"), again.t.unsent.refusedNamed("Lunch")]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("says that Google asked for a pause, and which account is to be signed in", async () => {
    const app = await start();
    refusals = { d: { ...BUSY, message: app.t.errors.paused } };
    const lunch = app.find("Lunch");
    await app.remove(app.find("Dentist"));
    expect(app.rows().unsent[0].text).toBe(app.t.errors.paused);
    await app.signIn(B);
    await app.remove(lunch);
    expect(app.rows().unsent.map(({ text }) => text)).toEqual([app.t.unsent.waitsForSignIn(A), app.t.unsent.waitsForSignIn(A)]);
  });

  it("asks Google about two at once: each row is told apart, and is free again after its own answer", async () => {
    google[B] = [event("w", "Walk", 11)];
    const app = await start();
    const [dentist, walk] = [app.find("Dentist"), app.find("Walk", 11, B)];
    isOnline = false;
    await app.remove(dentist);
    await app.remove(walk);
    [isOnline, refusals] = [true, { w: BUSY }];
    const answers = mocks.google.getMockImplementation() as (...args: unknown[]) => Promise<unknown>;
    let answer!: () => void;
    const slow = new Promise<void>((done) => (answer = done));
    mocks.google.mockImplementation(async (...args) => {
      if (args[0] === A && args[1] === "DELETE") await slow;
      return answers(...args);
    });
    const sending = () => app.rows().unsent.map(({ title, isSending }) => [title, isSending]);
    const read = app.refresh();
    await vi.waitFor(() => expect(sending()).toEqual([["Dentist", true], ["Walk", false]]));
    const signedOut = app.run(app.auth.signOutClicked, B);
    await vi.waitFor(() => expect(question(app)).not.toBeNull());
    expect(sending()).toEqual([["Dentist", true], ["Walk", false]]);
    answer();
    await Promise.all([read, signedOut]);
    expect(sending()).toEqual([["Walk", false]]);
  });

  it("refused in one account and waiting in the other: red, with the account, at once after a start too", async () => {
    const meeting = event("m", "Planning", 11, { organizer: { email: "boss@x" } });
    [google[A], google[B]] = [[meeting], [{ ...meeting }]];
    refusals = { "m of a@x": FORBIDDEN, "m of b@x": BUSY };
    const app = await start();
    await app.remove({ ...app.find("Planning"), alsoIn: [{ calendarId: CALENDARS[2].id, id: "m", own: true, notifiesGuests: false }] });
    const row = [{ text: app.t.unsent.refusedIn(A), isRefused: true, canReturn: true }];
    expect(app.rows().unsent).toMatchObject(row);
    isOnline = false;
    expect((await start()).rows().unsent).toMatchObject(row);
  });

  it("waits for the account that is left, not for the sign-in to one it is gone from", async () => {
    const meeting = event("m", "Planning", 11, { organizer: { email: "boss@x" } });
    [google[A], google[B]] = [[meeting], [{ ...meeting }]];
    refusals = { "m of b@x": { ...BUSY, message: "later" } };
    const app = await start();
    await app.remove({ ...app.find("Planning"), alsoIn: [{ calendarId: CALENDARS[2].id, id: "m", own: true, notifiesGuests: false }] });
    await app.signIn(B);
    expect(app.rows().unsent[0].text).toBe(`${app.t.unsent.deletedIn(A)}. later`);
  });

  it("says there is no network of one that was not tried yet, and works in the app as it runs, with no scope of a test", async () => {
    const first = await start();
    const dentist = first.find("Dentist");
    isOnline = false;
    await first.remove(dentist);
    vi.resetModules();
    const [{ readDeletionsFx }, { $unsentList }, { connectionChanged }, { fetchStatusFx }, { fetchCalendarsFx }] = await Promise.all([import("./deletions"), import("./unsent"), import("./connection"), import("./auth"), import("./calendars")]);
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    onTestFinished(() => void vi.useRealTimers());
    fetchStatusFx.use(async () => ({ clientSource: "file" as const, accounts: [{ email: A, signedIn: true, features: [] }] }));
    // so nothing is tried, and only the ten seconds tell of it
    fetchCalendarsFx.use(() => new Promise(() => {}));
    await readDeletionsFx();
    await fetchStatusFx();
    connectionChanged(Date.now());
    expect($unsentList.getState().unsent).toEqual([]);
    await vi.advanceTimersByTimeAsync(10_000);
    expect($unsentList.getState().unsent.map(({ text }) => text)).toEqual([first.t.unsent.waitsForNetwork]);
  });

  it("does not give back what is gone from one account and waits in the other", async () => {
    const meeting = event("m", "Planning", 11, { organizer: { email: "boss@x" } });
    [google[A], google[B]] = [[meeting], [{ ...meeting }]];
    refusals = { "m of b@x": { ...BUSY, message: "later" } };
    const app = await start();
    await app.remove({ ...app.find("Planning"), alsoIn: [{ calendarId: CALENDARS[2].id, id: "m", own: true, notifiesGuests: false }] });
    expect(app.rows().unsent).toMatchObject([{ text: `${app.t.unsent.deletedIn(A)}. later`, canReturn: false }]);
  });

  it("tells of a day with the following ones", async () => {
    google[A] = [yoga()];
    const app = await start();
    const day = app.find("Yoga", 14);
    isOnline = false;
    await app.remove(day, "following");
    expect(app.rows().unsent[0].when).toBe(`${whenShort(14)}. ${app.t.scope.following}`);
  });

  it("keeps how others ended until they are closed; the bar says why of one, and counts more", async () => {
    google[A] = [yoga(), event("d", "Dentist", 9)];
    const app = await start();
    const [day, dentist] = [app.find("Yoga", 14), app.find("Dentist")];
    Object.assign(google[A][0], { start: time(7, 12), end: time(7, 13) });
    await app.remove(day);
    expect([app.told(), app.rows().unsent]).toEqual([[app.t.errors.deleteDroppedAsMoved("Yoga", WHEN)], []]);
    Object.assign(google[A][1], { start: time(12), end: time(12, 10) });
    await app.remove(dentist);
    expect(app.told()).toEqual([`${app.t.unsent.notDeleted("1")}. ${app.t.unsent.deletedThoughMoved("1")}`]);
    for (const { id } of app.rows().ended) await app.run(app.deletions.lineClosed, id);
    expect([app.told(), app.rows().ended, disk.size]).toEqual([[], [], 0]);
  });

  it("hidden with the cross, the bar comes back with one more row, with a refusal and after a start, and what waits goes as before", async () => {
    google[A].push(event("w", "Walk", 11));
    const app = await start();
    const [dentist, lunch] = [app.find("Dentist"), app.find("Lunch")];
    isOnline = false;
    await app.remove(dentist);
    await app.hideBar();
    expect([app.told(), app.shown(), records().length]).toEqual([[], ["Lunch 10", "Walk 11"], 1]);
    await app.refresh();
    expect(app.told()).toEqual([]);
    await app.remove(lunch);
    expect(app.told()).toEqual([app.t.unsent.notSent("2")]);
    await app.hideBar();
    [isOnline, refusals] = [true, { d: FORBIDDEN }];
    await app.refresh();
    expect([app.told(), google[A].map(({ id }) => id)]).toEqual([[app.t.unsent.notSent("1"), app.t.unsent.refusedNamed("Dentist")], ["d", "w"]]);
    await app.hideBar();
    await app.refresh();
    expect(app.told()).toEqual([]);
    const again = await start();
    expect(again.told()).toEqual([again.t.unsent.notSent("1"), again.t.unsent.refusedNamed("Dentist")]);
  });

  it("back after the cross, the bar stays while anything waits, also with the new one taken back", async () => {
    const app = await start();
    const [dentist, lunch] = [app.find("Dentist"), app.find("Lunch")];
    isOnline = false;
    await app.remove(dentist);
    await app.hideBar();
    await app.remove(lunch);
    await app.run(app.deletions.deletionTakenBack, app.rows().unsent[1].id);
    expect(app.told()).toEqual([app.t.unsent.notSent("1")]);
    await app.hideBar();
    expect(app.told()).toEqual([]);
  });

  it("the cross settles no row: the list has them all when the bar is back, also those that ended", async () => {
    const app = await start();
    const [dentist, lunch] = [app.find("Dentist"), app.find("Lunch")];
    google[A][0].recurrence = ["RRULE:FREQ=WEEKLY;COUNT=2"];
    await app.remove(dentist);
    expect(app.told()).toEqual([app.t.errors.deleteDroppedAsSeries("Dentist")]);
    await app.hideBar();
    expect([app.told(), app.rows().ended.length, disk.size]).toEqual([[], 1, 1]);
    await app.refresh();
    expect(app.told()).toEqual([]);
    isOnline = false;
    await app.remove(lunch);
    expect([app.told(), app.rows().unsent.length, app.rows().ended.length]).toEqual([[app.t.unsent.notSent("1"), app.t.unsent.notDeleted("1")], 1, 1]);
    await app.hideBar();
    const again = await start();
    expect(again.told()).toEqual([again.t.errors.deleteDroppedAsSeries("Dentist")]);
  });

  it("hidden with the cross, the bar is back when one that waited ends as not deleted, and not when it is deleted", async () => {
    const app = await start();
    const chosen = [app.find("Dentist"), app.find("Lunch")];
    isOnline = false;
    for (const one of chosen) await app.remove(one);
    await app.hideBar();
    [isOnline, refusals] = [true, { l: BUSY }];
    await app.refresh();
    expect([writes(), app.told()]).toEqual([["DELETE d of a@x", "DELETE l of a@x"], []]);
    google[A][0].recurrence = ["RRULE:FREQ=WEEKLY;COUNT=2"];
    await app.refresh();
    expect(app.told()).toEqual([app.t.errors.deleteDroppedAsSeries("Lunch")]);
  });

  it("hidden with the cross, the bar is not back for one that was deleted though it had been moved: its row is told at the next start", async () => {
    google[A].push(event("w", "Walk", 11));
    const app = await start();
    const [dentist, lunch, walk] = ["Dentist", "Lunch", "Walk"].map((title) => app.find(title));
    isOnline = false;
    await app.remove(dentist);
    await app.hideBar();
    Object.assign(google[A][0], { start: time(12), end: time(12, 10) });
    isOnline = true;
    await app.refresh();
    Object.assign(google[A][0], { start: time(13), end: time(13, 10) });
    await app.remove(lunch);
    expect([app.told(), app.rows().ended.length, google[A].map(({ id }) => id)]).toEqual([[], 2, ["w"]]);
    isOnline = false;
    await app.remove(walk);
    expect(app.told()).toEqual([app.t.unsent.notSent("1"), app.t.unsent.deletedThoughMoved("2")]);
    await app.hideBar();
    expect((await start()).told()).toEqual([app.t.unsent.deletedThoughMoved("2")]);
  });

  it("the cross holds no longer than the rows it was pressed over", async () => {
    const app = await start();
    const [dentist, lunch] = [app.find("Dentist"), app.find("Lunch")];
    isOnline = false;
    await app.remove(dentist);
    await app.hideBar();
    isOnline = true;
    await app.refresh();
    expect(app.rows()).toMatchObject({ unsent: [], ended: [] });
    Object.assign(google[A][0], { start: time(13, 12), end: time(13, 13) });
    await app.remove(lunch);
    expect(app.told()).toEqual([app.t.errors.deletedThoughMoved("Lunch", whenOf(13, 12))]);
  });
});

describe("a sign-out", () => {
  beforeEach(() => void (google[A] = [event("d", "Dentist", 9)]));

  it("happens at once when nothing is under the bar", async () => {
    const app = await start();
    const signedOut = app.count(app.auth.signOutFx);
    await app.run(app.auth.signOutClicked, A);
    expect([signedOut.mock.calls, writes()]).toEqual([[[A]], []]);
  });

  it("waits for the deletion under the bar", async () => {
    const app = await start();
    await app.choose(app.find("Dentist"));
    const signedOut = app.count(app.auth.signOutFx);
    signedOut.mockImplementation(() => expect(google[A]).toEqual([]));
    await app.run(app.auth.signOutClicked, A);
    expect([signedOut.mock.calls, app.scope.getState(app.bar.$undo), records()]).toEqual([[[A]], null, []]);
  });


  it("would lose a deletion that has not reached Google: the person is asked first", async () => {
    const app = await start();
    await app.choose(app.find("Dentist"));
    isOnline = false;
    const signedOut = app.count(app.auth.signOutFx);
    await app.run(app.auth.signOutClicked, A);
    expect([signedOut.mock.calls, question(app)]).toEqual([[], { account: A, titles: ["Dentist"], ended: [] }]);
    await app.run(app.sending.signOutCancelled);
    expect([signedOut.mock.calls, question(app), app.shown(), records().length]).toEqual([[], null, [], 1]);
    await app.run(app.auth.signOutClicked, A);
    await app.run(app.sending.signOutConfirmed);
    expect([signedOut.mock.calls, question(app), disk.size]).toEqual([[[A]], null, 0]);
    isOnline = true;
    await app.signIn(A);
    expect([app.shown(), writes()]).toEqual([["Dentist 9"], []]);
  });

  /** the first DELETE is on its way when `next` is pressed, and is answered after it */
  const whileItGoes = async (app: Awaited<ReturnType<typeof start>>, next: () => Promise<unknown>) => {
    const answers = mocks.google.getMockImplementation() as (...args: unknown[]) => Promise<unknown>;
    let answer!: () => void;
    const slow = new Promise<void>((done) => (answer = done));
    let isHeld = false;
    mocks.google.mockImplementation(async (...args) => {
      if (args[1] === "DELETE" && !isHeld) {
        isHeld = true;
        await slow;
      }
      return answers(...args);
    });
    const gone = app.dismiss();
    await vi.waitFor(() => expect(isHeld).toBe(true));
    const pressed = next();
    await new Promise((done) => setTimeout(done, 20));
    answer();
    await Promise.all([gone, pressed]);
  };

  it("pressed while the deletion is on its way does not make it a refused one: deleted, though it had been moved", async () => {
    const app = await start();
    const dentist = app.find("Dentist");
    Object.assign(google[A][0], { start: time(10), end: time(10, 10) });
    await app.choose(dentist);
    await whileItGoes(app, () => app.run(app.auth.signOutClicked, A));
    expect([writes(), app.rows().unsent, question(app)]).toEqual([["DELETE d of a@x"], [], { account: A, titles: [], ended: [app.t.errors.deletedThoughMoved("Dentist", whenOf(10, 9))] }]);
  });

  it("pressed while the deletion is on its way, with the second account refusing: its copy is seen", async () => {
    [google[A], google[B]] = [[event("m", "Planning", 11)], [event("m", "Planning", 11, { organizer: { email: A } })]];
    refusals = { "m of b@x": FORBIDDEN };
    const app = await start();
    await app.choose({ ...app.find("Planning"), alsoIn: [{ calendarId: CALENDARS[2].id, id: "m", own: true, notifiesGuests: false }] });
    await whileItGoes(app, () => app.run(app.auth.signOutClicked, A));
    expect([app.shown(), app.rows().unsent, question(app)?.ended]).toEqual([["Planning 11 of b@x"], [], [app.t.errors.deletedInPart("Planning", A, B)]]);
  });

  it("nor does a save of its series pressed at that moment", async () => {
    google[A] = [yoga(), { ...event(idOf(14), "Yoga", 14), start: time(14, 12), end: time(14, 13), recurringEventId: "s", originalStartTime: time(14) }];
    const app = await start();
    const [first, day] = [app.find("Yoga", 7), app.find("Yoga", 14)];
    await app.choose(day);
    Object.assign(google[A][1], { start: time(15, 12), end: time(15, 13) });
    const recurrence = yoga().recurrence as string[];
    await whileItGoes(app, () => app.save(first, { title: "Later", recurrence, originalRecurrence: recurrence }, "following"));
    expect(app.scope.getState(app.editor.$editorError)).toBeNull();
    expect([app.rows().unsent, app.rows().ended.length, writes()[0]]).toEqual([[], 1, `DELETE ${idOf(14)} of a@x`]);
  });

  it("sends what waits first: nothing is asked with the network back, or while the request is on its way", async () => {
    const app = await start();
    const dentist = app.find("Dentist");
    isOnline = false;
    await app.remove(dentist);
    isOnline = true;
    await app.run(app.auth.signOutClicked, A);
    expect([question(app), writes(), disk.size]).toEqual([null, ["DELETE d of a@x"], 0]);

    google[A] = [event("l", "Lunch", 10)];
    const other = await start();
    await other.choose(other.find("Lunch"));
    const answers = mocks.google.getMockImplementation() as (...args: unknown[]) => Promise<unknown>;
    let answer!: () => void;
    const slow = new Promise<void>((done) => (answer = done));
    mocks.google.mockImplementation(async (...args) => {
      if (args[1] === "DELETE") await slow;
      return answers(...args);
    });
    const gone = other.dismiss();
    await vi.waitFor(() => expect(writes()).toContain("DELETE l of a@x"));
    const signedOut = other.run(other.auth.signOutClicked, A);
    expect(question(other)).toBeNull();
    answer();
    await Promise.all([gone, signedOut]);
    expect([question(other), writes().slice(1), disk.size]).toEqual([null, ["DELETE l of a@x"], 0]);
  });

  it("without a network asks Google about the first alone", async () => {
    google[A].push(event("l", "Lunch", 10));
    const app = await start();
    const [dentist, lunch] = [app.find("Dentist"), app.find("Lunch")];
    isOnline = false;
    await app.remove(dentist);
    await app.remove(lunch);
    mocks.google.mockClear();
    await app.run(app.auth.signOutClicked, A);
    expect([question(app)?.titles, mocks.google.mock.calls.length]).toEqual([["Dentist", "Lunch"], 1]);
  });

  it("is not asked about a meeting whose organizer's account stays: it goes from there for all", async () => {
    [google[A], google[B]] = [[event("m", "Planning", 11, { organizer: { email: B } })], [event("m", "Planning", 11)]];
    const app = await start();
    const meeting = app.find("Planning");
    isOnline = false;
    await app.remove({ ...meeting, organizerSelf: false, alsoIn: [{ calendarId: CALENDARS[2].id, id: "m", own: true, notifiesGuests: true }] });
    await app.run(app.auth.signOutClicked, A);
    expect(question(app)).toBeNull();
    isOnline = true;
    await app.refresh();
    expect([writes(), disk.size]).toEqual([["DELETE m of b@x"], 0]);
  });

  it("is asked about a meeting the organizer's account that stays was refused to delete", async () => {
    [google[A], google[B]] = [[event("m", "Planning", 11, { organizer: { email: B } })], [event("m", "Planning", 11)]];
    refusals = { "m of b@x": FORBIDDEN };
    const app = await start();
    const meeting = app.find("Planning");
    await app.remove({ ...meeting, organizerSelf: false, alsoIn: [{ calendarId: CALENDARS[2].id, id: "m", own: true, notifiesGuests: true }] });
    await app.run(app.auth.signOutClicked, A);
    expect(question(app)?.titles).toEqual(["Planning"]);
  });

  it("of another account leaves the open question as it is", async () => {
    const app = await start();
    const dentist = app.find("Dentist");
    isOnline = false;
    await app.remove(dentist);
    await app.run(app.auth.signOutClicked, A);
    await app.run(app.auth.signOutClicked, B);
    expect(question(app)).toEqual({ account: A, titles: ["Dentist"], ended: [] });
    await app.run(app.sending.signOutCancelled);
    await app.run(app.auth.signOutClicked, A);
    isOnline = true;
    await app.run(app.auth.signOutClicked, A);
    expect(question(app)).toBeNull();
  });

  it("asks about one Google has refused too, and not about another account's or how others ended", async () => {
    refusals = { d: FORBIDDEN };
    const app = await start();
    await app.remove(app.find("Dentist"));
    await app.run(app.auth.signOutClicked, B);
    expect(question(app)).toBeNull();
    await app.run(app.auth.signOutClicked, "A@x");
    expect(question(app)?.titles).toEqual(["Dentist"]);
  });

  it("takes the lines of the account along, without a question", async () => {
    const app = await start();
    const dentist = app.find("Dentist");
    google[A][0].recurrence = ["RRULE:FREQ=WEEKLY;COUNT=2"];
    await app.remove(dentist);
    expect(lines()).toEqual(["series"]);
    await app.run(app.auth.signOutClicked, A);
    expect([question(app), disk.size]).toEqual([null, 0]);
  });

  it("tells how the one under the bar ended when it was sent for it: the event stays", async () => {
    const app = await start();
    await app.choose(app.find("Dentist"));
    google[A][0].recurrence = ["RRULE:FREQ=WEEKLY;COUNT=2"];
    const signedOut = app.count(app.auth.signOutFx);
    await app.run(app.auth.signOutClicked, A);
    expect([question(app), signedOut.mock.calls]).toEqual([{ account: A, titles: [], ended: [app.t.errors.deleteDroppedAsSeries("Dentist")] }, []]);
    await app.run(app.sending.signOutConfirmed);
    expect([signedOut.mock.calls, disk.size]).toEqual([[[A]], 0]);
  });

  it("asks though the app itself fails to send", async () => {
    vi.doMock("@/shared/api/deletion-send", () => ({ sendDeletion: () => Promise.reject(new Error("a bug")) }));
    onTestFinished(() => void vi.doUnmock("@/shared/api/deletion-send"));
    const app = await start();
    await app.choose(app.find("Dentist"));
    await app.run(app.auth.signOutClicked, A);
    expect(question(app)).toEqual({ account: A, titles: ["Dentist"], ended: [] });
    expect(mocks.logError).toHaveBeenCalledWith("a deletion is not sent before a sign-out", expect.objectContaining({ message: "a bug" }));
  });

  it("tells once of two days that ended with the same words", async () => {
    google[A] = [yoga()];
    const app = await start();
    const days = [14, 21].map((day) => app.find("Yoga", day));
    isOnline = false;
    for (const day of days) await app.remove(day);
    delete google[A][0].recurrence;
    isOnline = true;
    await app.run(app.auth.signOutClicked, A);
    expect(question(app)).toEqual({ account: A, titles: [], ended: [app.t.errors.deleteDroppedAsSingle("Yoga")] });
  });

  it("ends the bar of a deletion that goes on from the organizer's account: without a network it has its row", async () => {
    [google[A], google[B]] = [[event("m", "Planning", 11, { organizer: { email: B } })], [event("m", "Planning", 11)]];
    const app = await start();
    const meeting = app.find("Planning");
    isOnline = false;
    await app.choose({ ...meeting, organizerSelf: false, alsoIn: [{ calendarId: CALENDARS[2].id, id: "m", own: true, notifiesGuests: true }] });
    await app.run(app.auth.signOutClicked, A);
    expect([question(app), app.scope.getState(app.bar.$undo)]).toEqual([null, null]);
    expect(app.rows().unsent).toMatchObject([{ title: "Planning", text: app.t.unsent.waitsForNetwork, canReturn: true }]);
    isOnline = true;
    await app.refresh();
    expect([writes(), app.rows().unsent]).toEqual([["DELETE m of b@x"], []]);
  });

  it("leaves the bar of another account's deletion alone: it can still be undone", async () => {
    google[B] = [event("w", "Walk", 11)];
    const app = await start();
    await app.choose(app.find("Dentist"));
    await app.run(app.auth.signOutClicked, B);
    expect([writes(), app.scope.getState(app.bar.$undo)?.title]).toEqual([[], "Dentist"]);
    await app.undo();
    expect([app.shown(), writes()]).toEqual([["Dentist 9"], []]);
  });

  it("does not name what was taken back, though the disk is full", async () => {
    const app = await start();
    const dentist = app.find("Dentist");
    isOnline = false;
    await app.remove(dentist);
    diskFails = { write: true };
    await app.run(app.deletions.deletionTakenBack, app.rows().unsent[0].id);
    await app.run(app.auth.signOutClicked, A);
    expect(question(app)).toBeNull();
  });

  it("of all accounts at once asks about all", async () => {
    const app = await start();
    const dentist = app.find("Dentist");
    isOnline = false;
    await app.remove(dentist);
    await app.run(app.auth.signOutClicked);
    expect(question(app)).toEqual({ account: undefined, titles: ["Dentist"], ended: [] });
    await app.run(app.sending.signOutConfirmed);
    expect(disk.size).toBe(0);
  });

  it("while the deletion is on its way: the answer brings nothing of the account back", async () => {
    const meeting = event("m", "Planning", 11, { organizer: { email: "boss@x" } });
    [google[A], google[B]] = [[meeting], [{ ...meeting }]];
    refusals = { "m of a@x": BUSY };
    const app = await start();
    const chosen = app.find("Planning");
    const answers = mocks.google.getMockImplementation() as (...args: unknown[]) => Promise<unknown>;
    mocks.google.mockImplementationOnce(async (...args) => {
      void allSettled(app.auth.signOutFx, { scope: app.scope, params: A });
      await vi.waitFor(() => expect(JSON.stringify(app.scope.getState(app.deletions.$waiting))).not.toContain(A));
      return answers(...args);
    });
    await app.remove({ ...chosen, alsoIn: [{ calendarId: CALENDARS[2].id, id: "m", own: true, notifiesGuests: false }] });
    expect(JSON.stringify([...disk.values()])).not.toContain(A);
    expect(JSON.stringify(app.scope.getState(app.deletions.$waiting))).not.toContain(A);
  });

  it("whose record could not be erased: it is gone after the next start, and what waits in the others is not", async () => {
    google[B] = [event("l", "Lunch", 10)];
    const app = await start();
    const lunch = app.find("Lunch", 10, B);
    const dentist = app.find("Dentist");
    isOnline = false;
    await app.remove(dentist);
    await app.remove(lunch);
    const again = await start([B]);
    expect([again.scope.getState(again.deletions.$deletions).map(({ before }) => before.title), records().length]).toEqual([["Lunch"], 1]);
  });

  it("is not asked about what is gone from its account and waits in another", async () => {
    const meeting = event("m", "Planning", 11, { organizer: { email: "boss@x" } });
    [google[A], google[B]] = [[meeting], [{ ...meeting }]];
    refusals = { "m of b@x": BUSY };
    const app = await start();
    await app.remove({ ...app.find("Planning"), alsoIn: [{ calendarId: CALENDARS[2].id, id: "m", own: true, notifiesGuests: false }] });
    await app.run(app.auth.signOutClicked, B);
    expect(question(app)?.titles).toEqual(["Planning"]);
    await app.run(app.sending.signOutCancelled);
    await app.run(app.auth.signOutClicked, A);
    expect([question(app), records().length]).toEqual([null, 1]);
  });

  it("alone loses what waits: a later list of accounts without one of them does not", async () => {
    const accounts = [A, B];
    const app = await start(accounts);
    const dentist = app.find("Dentist");
    isOnline = false;
    await app.remove(dentist);
    accounts.shift();
    await app.signIn(B);
    expect(records().length).toBe(1);
    // the same account, however Google writes its address now
    await start(["A@x"]);
    expect(records().length).toBe(1);
  });

  it("that failed loses nothing", async () => {
    const app = await start();
    const dentist = app.find("Dentist");
    isOnline = false;
    await app.remove(dentist);
    await app.run(app.auth.signOutClicked, A);
    signOutFails = true;
    await app.run(app.sending.signOutConfirmed);
    expect([records().length, app.shown()]).toEqual([1, []]);
  });

  it("with a full disk: the record is erased later, and nothing of the account is hidden meanwhile", async () => {
    const app = await start();
    const dentist = app.find("Dentist");
    isOnline = false;
    await app.remove(dentist);
    await app.run(app.auth.signOutClicked, A);
    diskFails = { write: true };
    await app.run(app.sending.signOutConfirmed);
    expect([app.scope.getState(app.deletions.$deletions), disk.size]).toEqual([[], 1]);
    [diskFails, isOnline] = [{}, true];
    await app.refresh();
    expect(disk.size).toBe(0);
  });

  it.each([["someone else's meeting goes from the other account all the same", "boss@x", ["DELETE m of b@x"]], ["the organizer's account left: the meeting stays for all", A, []]])("one of two accounts: %s", async (_, organizer, sent) => {
    const seenBy = (me: string) => event("m", "Planning", 11, { organizer: { email: organizer, ...(me === organizer ? { self: true } : {}) } });
    [google[A], google[B]] = [[seenBy(A)], [seenBy(B)]];
    const app = await start();
    const meeting = app.find("Planning");
    isOnline = false;
    await app.remove({ ...meeting, organizerSelf: organizer === A, alsoIn: [{ calendarId: CALENDARS[2].id, id: "m", own: true, notifiesGuests: false }] });
    await app.run(app.auth.signOutClicked, A);
    await app.run(app.sending.signOutConfirmed);
    expect([JSON.stringify([...disk.values()]).includes(A), disk.size]).toEqual([false, sent.length]);
    isOnline = true;
    await app.refresh();
    expect([writes(), disk.size]).toEqual([sent, 0]);
  });
});

describe("the statistics", () => {
  const counted = () => mocks.track.mock.calls.filter(([name]) => name === "event_deleted" || name === "pending_delete");

  it("count what is gone once, and nothing that was taken back, waits or was refused", async () => {
    google[A] = [event("d", "Dentist", 9), event("l", "Lunch", 10)];
    refusals = { l: FORBIDDEN };
    const app = await start();
    await app.choose(app.find("Dentist"));
    await app.undo();
    await app.remove(app.find("Lunch"));
    isOnline = false;
    const dentist = app.find("Dentist");
    await app.remove(dentist);
    expect(counted()).toEqual([]);
    isOnline = true;
    await app.refresh();
    await app.refresh();
    expect(counted()).toEqual([["event_deleted", {}]]);
  });

  it("count a meeting that is gone though its copy in another account was refused", async () => {
    const meeting = event("m", "Planning", 9, { organizer: { email: "boss@x" } });
    [google[A], google[B]] = [[meeting], [{ ...meeting }]];
    refusals = { "m of b@x": FORBIDDEN };
    const app = await start();
    await app.remove({ ...app.find("Planning"), alsoIn: [{ calendarId: CALENDARS[2].id, id: "m", own: true }] });
    expect(counted()).toEqual([["event_deleted", {}]]);
  });

  it("count one that was deleted on the phone too, and one of two accounts once, however late the second answers", async () => {
    google[A] = [event("d", "Dentist", 9), event("m", "Planning", 10, { organizer: { email: "boss@x" } })];
    google[B] = [event("m", "Planning", 10, { organizer: { email: "boss@x" } })];
    const app = await start();
    const [dentist, meeting] = [app.find("Dentist"), app.find("Planning")];
    google[A][0] = { id: "d", status: "cancelled" };
    await app.remove(dentist);
    expect(counted()).toEqual([["event_deleted", {}]]);
    await app.signIn(A);
    await app.remove({ ...meeting, alsoIn: [{ calendarId: CALENDARS[2].id, id: "m", own: true }] });
    await app.signIn(A, B);
    expect([counted().length, google[B]]).toEqual([2, []]);
  });

  it("count one that would have to be cut at another place, as dates were added before it", async () => {
    google[A] = [yoga()];
    const app = await start();
    const first = app.find("Yoga", 7);
    google[A][0].recurrence = [...(google[A][0].recurrence as string[]), "RDATE:20300102T090000Z"];
    await app.remove(first, "following");
    expect([counted(), writes()]).toEqual([[["pending_delete", { outcome: "dropped_series_cut" }]], []]);
  });

  it("count a deletion that met a series changed since, with nothing of the event", async () => {
    google[A] = [yoga()];
    const app = await start();
    const day = app.find("Yoga", 14);
    Object.assign(google[A][0], { start: time(7, 12), end: time(7, 13) });
    await app.remove(day);
    expect([counted(), app.told()]).toEqual([[["pending_delete", { outcome: "dropped_series_cut" }]], [app.t.errors.deleteDroppedAsMoved("Yoga", WHEN)]]);
    expect(app.shown()).toContain("Yoga 14");
  });
});

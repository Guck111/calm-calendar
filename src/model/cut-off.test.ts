// A change of an event and the end of the app before Google has answered: what is on the disk, what the next start tells,
// and that it sends nothing. Google and the disk outlive a start here; the modules of a page do not
import { allSettled, type EventCallable, fork } from "effector";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flatten, memoryEvents } from "@/shared/api/memory";
import { DEMO } from "@/shared/api/demo";
import { mineOn } from "@/shared/api/mine.test-utils";
import { calendarRef } from "@/shared/api/ref";
import type { AppError, CalendarEvent, EventDraft, MeetingCopy } from "@/shared/api/types";

const mocks = vi.hoisted(() => ({ google: vi.fn(), mineRead: vi.fn(), mineWrite: vi.fn(), logError: vi.fn(), quitAsked: undefined as (() => void) | undefined }));
vi.mock("@/shared/api/bridge", async (original) => ({
  ...(await original<typeof import("@/shared/api/bridge")>()), googleRequest: mocks.google, mineRead: mocks.mineRead, mineWrite: mocks.mineWrite,
}));
vi.mock("@/shared/api/bus", async (original) => ({
  ...(await original<object>()),
  subscribe: (name: string, hear: () => void) => {
    if (name === "quit-asked") mocks.quitAsked = hear;
    return () => {};
  },
}));
vi.mock("@/shared/lib/log", async (original) => ({ ...(await original<object>()), logError: mocks.logError }));
vi.mock("@/shared/telemetry", async (original) => ({ ...(await original<object>()), track: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: async () => undefined }));

type Json = Record<string, unknown>;
const ME = "me@x";
const [HOME, SPORT, OFFICE] = [calendarRef(ME, "home"), calendarRef(ME, "sport"), calendarRef("work@x", "office")];
const PATH = /^\/calendar\/v3\/calendars\/([^/]+)\/events(?:\/([^/?]+))?(\/instances|\/move)?$/;
const OFFLINE: AppError = { kind: "network", message: "offline" };
const at = (hour: number, day = 11) => ({ dateTime: new Date(Date.UTC(2027, 0, day, hour)).toISOString(), timeZone: "UTC" });
const NOW = new Date(2027, 0, 11, 9);
const DAY = 24 * 60 * 60_000;

let google: Record<string, Json[]>;
let disk: Map<string, string>;
/** The app ends at a write to Google: before it got there or after. skip: writes that go through first */
let end: { when: "before" | "after"; skip: number } | undefined;
let isOnline: boolean;
/** each request that is to change something, also one that did not get there, with its fields */
let writes: string[];
/** the page that ended waits for ever */
const never = () => new Promise<never>(() => {});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], now: NOW });
  google = { home: [{ id: "e", summary: "Dentist", start: at(15), end: at(16), attendees: [{ email: "anna@x" }], organizer: { self: true } }], office: [] };
  [disk, end, isOnline, writes] = [new Map(), undefined, true, []];
  mocks.google.mockReset().mockImplementation(async (...request: [account: string, method: string, path: string, query?: Record<string, string>, body?: Json]) => {
    const [account, method, path, query = {}, body] = request;
    const parts = PATH.exec(path) as RegExpExecArray;
    if (method !== "GET") writes.push(`${account} ${method} ${parts[1]}/${parts[2] ?? ""}${parts[3] ?? ""} ${Object.keys(body ?? {}).join()}`.trim());
    if (!isOnline) throw OFFLINE;
    const answer = () => {
      try {
        return memoryEvents(google, decodeURIComponent(parts[1]), parts, () => "made", method, query, body);
      } catch (e) {
        throw { ...(e as AppError), status: Number((e as AppError).message.slice(0, 3)) };
      }
    };
    if (method === "GET") return answer();
    if (!end || end.skip-- > 0) return answer();
    if (end.when === "after") answer();
    return never();
  });
  mocks.logError.mockReset();
  mocks.mineRead.mockReset().mockImplementation(async () => mineOn(disk).mineRead());
  mocks.mineWrite.mockReset().mockImplementation(async (put: [string, string][], remove: string[]) => mineOn(disk).mineWrite(put, remove));
});
afterEach(() => void vi.useRealTimers());

/** the main window starts, as after the end of the app */
const start = async (accounts = [ME, "work@x"]) => {
  vi.resetModules();
  end = undefined;
  const [{ t }, save, attendance, { bodyBaseline }, auth, calendars, deletions, unsent, quit, view, { inWords }] = await Promise.all([
    import("@/shared/i18n"), import("@/shared/api/event-save"), import("@/shared/api/attendance"), import("@/shared/api/google-events"),
    import("./auth"), import("./calendars"), import("./deletions"), import("./unsent"), import("@/shared/api/quit"), import("./view"), import("./deletion-text"),
  ]);
  quit.answerQuit();
  const scope = fork({
    handlers: [
      [auth.fetchStatusFx, async () => ({ clientSource: "file" as const, accounts: accounts.map((email) => ({ email, signedIn: true, features: [] })) })],
      [auth.signOutFx, async () => undefined],
      [calendars.fetchCalendarsFx, async () => ({ calendars: [], failed: [], lost: [] })],
    ],
  });
  await allSettled(deletions.readMineFx, { scope });
  const run = <T,>(unit: EventCallable<T>, params?: T) => allSettled(unit as EventCallable<unknown>, { scope, params });
  await allSettled(auth.fetchStatusFx, { scope });
  /** the form of the event as it stood at 15:00 */
  const opened = (more: Partial<EventDraft> = {}): EventDraft & { id: string } => {
    const draft = {
      id: "e", originalCalendarId: HOME, calendarId: HOME, title: "Dentist", allDay: false, startDate: "2027-01-11", startTime: "15:00", endDate: "2027-01-11", endTime: "16:00",
      timeZone: "UTC", location: "", description: "", recurrence: [], guests: [{ email: "anna@x" }], ...more,
    };
    return { ...draft, baseline: bodyBaseline(draft) };
  };
  return {
    t, save, attendance, opened, inWords,
    lines: () => scope.getState(unsent.$unsentList).ended.map(({ text }) => text),
    words: () => scope.getState(unsent.$unsentList).words,
    close: (nth = 0) => run(deletions.lineClosed, scope.getState(unsent.$unsentList).ended[nth].id),
    hide: () => run(unsent.barHidden),
    use: () => run(unsent.windowUsed),
    minute: () => run(view.minuteTicked, new Date()),
    signOut: (account: string) => allSettled(auth.signOutFx, { scope, params: account }),
  };
};
type App = Awaited<ReturnType<typeof start>>;
const settle = (ms = 5) => vi.advanceTimersByTimeAsync(ms);
/** the press, and the app ends at the write: nothing more of that page runs */
const cutOff = async (when: "before" | "after", press: (app: App) => Promise<unknown>, skip = 0) => {
  const app = await start();
  end = { when, skip };
  void press(app).catch(() => {});
  await settle();
  return app;
};
/** what the next start tells once the calendars had their time; it asks Google nothing and writes nothing there */
const told = async (accounts?: string[]) => {
  writes = [];
  mocks.google.mockClear();
  const app = await start(accounts);
  await settle(10_000);
  expect(mocks.google).not.toHaveBeenCalled();
  return app;
};
const drag = (app: App) => app.save.moveEvent({ ...app.opened(), ...LATER });
const LATER = { startTime: "17:00", endTime: "18:00" };
const fresh = (app: App): EventDraft => {
  const { id: _id, originalCalendarId: _in, baseline: _before, ...draft } = app.opened({ title: "Lunch" });
  return draft;
};
const invited = { id: "e", calendarId: HOME, title: "Dentist", start: new Date(Date.UTC(2027, 0, 11, 15)), attendees: [{ email: ME, self: true }] } as CalendarEvent;
const COPY: MeetingCopy = { id: "copy", calendarId: OFFICE };

/** each road of a change, and the title in the line */
const ROADS: [string, (app: App) => Promise<unknown>, string][] = [
  ["a new event", (app) => app.save.saveEditedEvent(fresh(app)), "Lunch"],
  ["a new event of quick add", (app) => app.save.saveEvent(fresh(app)), "Lunch"],
  ["a save of the form", (app) => app.save.saveEditedEvent({ ...app.opened(), ...LATER, location: "Room 1" }), "Dentist"],
  ["a drag", (app) => drag(app), "Dentist"],
  ["a color", (app) => app.save.patchEvent({ ...app.opened(), colorId: "5" }, ["colorId"]), "Dentist"],
  ["an answer to an invitation", (app) => app.attendance.respondToEvent(invited, "accepted"), "Dentist"],
];

describe("the app ends before Google has answered", () => {
  beforeEach(() => void (google.home[0].attendees = [{ email: "anna@x" }, { email: ME, responseStatus: "needsAction" }]));

  it.each(ROADS.flatMap(([name, press, title]) => (["before", "after"] as const).map((when) => [name, when, press, title] as const)))(
    "%s, %s Google did it: each next start tells, until the line is closed", async (_, when, press, title) => {
      await cutOff(when, press);
      expect(disk.size).toBe(1);
      const app = await told();
      expect(app.lines()).toEqual([expect.stringContaining(title)]);
      expect((await told()).lines()).toHaveLength(1);
      await app.close();
      expect([app.lines(), disk.size]).toEqual([[], 0]);
    });

  it.each(ROADS)("%s with an answer, a good or a bad one, leaves nothing on the disk", async (_, press) => {
    await press(await start());
    await settle();
    expect(disk.size).toBe(0);
    isOnline = false;
    await press(await start()).catch(() => {});
    await settle();
    expect(disk.size).toBe(0);
  });

  it("the line names the event, the time asked for and what happened", async () => {
    await cutOff("before", drag);
    const app = await told();
    const [line] = app.lines();
    expect(line).toMatch(/^«Dentist», .+: изменение могло не дойти до Google\. Посмотрите в календаре/);
    expect(line).toContain(app.inWords({ at: Date.parse(at(17).dateTime) }));
    expect(app.words()).toEqual({ unsent: undefined, refused: undefined, ended: line });
  });

  it("the disk has which event it was, and nothing of its guests, place or text", async () => {
    await cutOff("before", (app) => app.save.saveEditedEvent({ ...app.opened({ guests: [{ email: "anna@x" }] }), ...LATER, location: "Room 1", description: "Bring the card" }));
    expect([...disk.values()].map((body) => JSON.parse(body) as Json)).toEqual([
      { id: expect.any(String) as string, kind: "change", title: "Dentist", from: { at: Date.parse(at(17).dateTime) }, calendarId: HOME, eventId: "e" },
    ]);
  });

  it("a color given, its answer lost, taken back and cut off: the line is there, though the event is as it was opened", async () => {
    await cutOff("before", (app) => app.save.saveEditedEvent({ ...app.opened(), unanswered: { colorId: JSON.stringify("11") }, location: "Room 1" }));
    expect((await told()).lines()).toHaveLength(1);
  });

  it("nothing is told for ten seconds, with a network or without: the calendar may not show yet what did arrive", async () => {
    await cutOff("after", (app) => app.save.saveEvent(fresh(app)));
    for (isOnline of [true, false]) {
      const app = await start();
      await settle(9_990);
      expect([app.lines(), app.words()]).toEqual([[], {}]);
      await settle(10);
      expect(app.lines()).toHaveLength(1);
    }
  });

  const later = (days: number) => void vi.setSystemTime(Date.now() + days * DAY);

  it("the line goes by itself seven days after the window was first used with it, in an open app and at a start", async () => {
    await cutOff("before", (app) => Promise.all([drag(app), app.save.patchEvent({ ...app.opened(), colorId: "5" }, ["colorId"])]));
    const app = await told();
    await app.use();
    const [noted, erased] = mocks.mineWrite.mock.lastCall as [unknown[], string[]];
    expect([noted.length, erased]).toEqual([2, []]);
    later(6.9);
    await app.use();
    await app.minute();
    expect([app.lines().length, disk.size]).toEqual([1, 2]);
    const kept = new Map(disk);
    later(0.2);
    await app.minute();
    expect([app.lines(), disk.size]).toEqual([[], 0]);
    disk = kept;
    expect([(await told()).lines(), disk.size]).toEqual([[], 0]);
  });

  it("the line waits for the person, however long the app was closed or in the tray", async () => {
    await cutOff("before", drag);
    later(30);
    const app = await told();
    await app.minute();
    later(30);
    await app.minute();
    expect(app.lines()).toHaveLength(1);
    expect((await told()).lines()).toHaveLength(1);
  });

  it("the window used before the line is there does not begin its days", async () => {
    await cutOff("before", drag);
    const app = await start();
    await app.use();
    await settle(10_000);
    later(8);
    await app.minute();
    expect(app.lines()).toHaveLength(1);
  });

  it("the days of each line are its own: one seen before keeps its first time", async () => {
    await cutOff("before", drag);
    await (await told()).use();
    await cutOff("before", (app) => app.save.saveEvent(fresh(app)));
    later(5);
    const app = await told();
    expect(app.lines()).toHaveLength(2);
    await app.use();
    later(3);
    await app.minute();
    expect(app.lines()).toEqual([expect.stringContaining("Lunch")]);
    mocks.mineWrite.mockClear();
    await app.use();
    await app.minute();
    expect(mocks.mineWrite).not.toHaveBeenCalled();
  });

  it("a line closed while another one is seen for the first time does not come back", async () => {
    await cutOff("before", (app) => Promise.all([drag(app), app.save.saveEvent(fresh(app))]));
    const app = await told();
    await Promise.all([app.close(1), app.use()]);
    expect((await told()).lines()).toEqual([expect.stringContaining("Dentist")]);
  });

  it("the cross of the bar closes the line that stands there alone: the next start does not tell it again", async () => {
    await cutOff("before", drag);
    const app = await told();
    await app.hide();
    expect([app.words(), app.lines(), disk.size]).toEqual([{}, [], 0]);
    expect((await told()).lines()).toEqual([]);
  });

  it("the cross of the bar only hides what the bar counts: two lines, or one beside a deletion", async () => {
    const deletion = { id: "d", kind: "delete", scope: "this", before: { title: "Review", from: { day: "2027-01-12" } }, copies: [{ calendarId: HOME, id: "d", state: "needs_you" }] };
    for (const more of [
      () => cutOff("before", (app) => app.save.saveEvent(fresh(app))),
      async () => void disk.set("d", JSON.stringify({ ...deletion, copies: [{ ...deletion.copies[0], state: "waiting" }], over: { at: NOW.getTime(), why: "series" } })),
      async () => void disk.set("d", JSON.stringify(deletion)),
    ]) {
      disk.clear();
      await cutOff("before", drag);
      await more();
      const app = await told();
      await app.hide();
      expect([app.words(), disk.size]).toEqual([{}, 2]);
      expect((await told()).lines()).toContainEqual(expect.stringContaining("Dentist"));
    }
  });

  it("the cross of the bar leaves a note of a deletion that stands there alone", async () => {
    const over = { id: "d", kind: "delete", scope: "this", before: { title: "Review", from: { day: "2027-01-12" } }, copies: [{ calendarId: HOME, id: "d", state: "waiting" }], over: { at: NOW.getTime(), why: "series" } };
    disk.set("d", JSON.stringify(over));
    const app = await told();
    await app.hide();
    expect([app.words(), app.lines().length, disk.size]).toEqual([{}, 1, 1]);
  });

  it("a bar hidden before the line was there is back with it", async () => {
    await cutOff("before", drag);
    const ended = { id: "d", kind: "delete", scope: "this", before: { title: "Review", from: { day: "2027-01-12" } }, copies: [{ calendarId: HOME, id: "d", state: "waiting" }], over: { at: NOW.getTime(), why: "series" } };
    disk.set("d", JSON.stringify(ended));
    const app = await start();
    await app.hide();
    expect(app.words()).toEqual({});
    await settle(10_000);
    expect(app.words().ended).toBeTruthy();
  });

  it("closed while the disk was busy with the first time it was seen, it is not there at the next start", async () => {
    await cutOff("before", drag);
    const app = await told();
    await Promise.all([app.use(), app.close()]);
    expect([app.lines(), disk.size]).toEqual([[], 0]);
  });

  it("its cross leaves a change of the same event that is on its way: cut off too, it is told of", async () => {
    await cutOff("before", drag);
    const app = await told();
    end = { when: "before", skip: 0 };
    void app.save.patchEvent({ ...app.opened({ title: "Color" }), colorId: "5" }, ["colorId"]);
    await settle();
    await app.close();
    expect((await told()).lines()).toEqual([expect.stringContaining("Color")]);
  });

  it("several changes of one event are one line with the last of them, and its cross takes all", async () => {
    await cutOff("before", (app) => Promise.all([drag(app), app.save.patchEvent({ ...app.opened({ title: "Color" }), colorId: "5" }, ["colorId"]), app.save.saveEvent(fresh(app))]));
    expect(disk.size).toBe(3);
    const app = await told();
    expect(app.lines()).toEqual([expect.stringContaining("Color"), expect.stringContaining("Lunch")]);
    expect(app.words().ended).toBe(app.t.unsent.changesMayBeLost("2"));
    await app.close();
    expect([app.lines(), disk.size]).toEqual([[expect.stringContaining("Lunch")], 1]);
  });

  it("two changes of one event, the app ends between them: only the second is told of", async () => {
    await cutOff("before", (app) => Promise.all([drag(app), app.save.patchEvent({ ...app.opened({ title: "Color" }), colorId: "5" }, ["colorId"])]), 1);
    expect((await told()).lines()).toEqual([expect.stringContaining("Color")]);
  });

  it("whatever was pressed and answered: each event with a change that had no answer has one line, and no other has", async () => {
    let state = 2027;
    // the same numbers each time
    const random = () => (state = (state * 48_271) % 2_147_483_647) / 2_147_483_647;
    for (let run = 0; run < 25; run++) {
      disk.clear();
      const names = ["A", "B", "C", "D"];
      google.home = names.map((id) => ({ id, summary: id, start: at(15), end: at(16) }));
      const app = await start();
      const cut = new Set<string>();
      for (let press = 0; press < 8; press++) {
        const id = names[Math.floor(random() * names.length)];
        end = random() < 0.25 ? { when: random() < 0.5 ? "before" : "after", skip: 0 } : undefined;
        // the changes of an event after one without an answer wait for it
        if (end) cut.add(id);
        const hour = 8 + Math.floor(random() * 10);
        void app.save.moveEvent({ ...app.opened({ title: id }), id, startTime: `${hour}:00`.padStart(5, "0"), endTime: `${hour + 1}:00`.padStart(5, "0") });
        await settle();
      }
      const lines = (await told()).lines().map((line) => /«(.)»/.exec(line)?.[1]);
      expect(lines.sort()).toEqual([...cut].sort());
    }
  });

  it("signed out of the account, its lines and records go, those of the others stay", async () => {
    google.office = [{ id: "w", summary: "Review", start: at(15), end: at(16) }];
    await cutOff("before", (app) => Promise.all([drag(app), app.save.moveEvent({ ...app.opened({ id: "w", title: "Review", calendarId: OFFICE, originalCalendarId: OFFICE }), id: "w", ...LATER })]));
    const app = await told();
    await app.signOut(ME);
    await settle();
    expect(app.lines()).toEqual([expect.stringContaining("Review")]);
    expect(disk.size).toBe(1);
    // an account that is not in the list any more at a start
    expect((await told([ME])).lines()).toEqual([]);
  });

  it("events of the same id in two calendars have a line each, and the cross of one leaves the other", async () => {
    google.office = [{ id: "e", summary: "Review", start: at(15), end: at(16) }];
    await cutOff("before", (app) => Promise.all([drag(app), app.save.moveEvent({ ...app.opened({ title: "Review", calendarId: OFFICE, originalCalendarId: OFFICE }), ...LATER })]));
    const app = await told();
    expect(app.lines()).toEqual([expect.stringContaining("Dentist"), expect.stringContaining("Review")]);
    await app.close();
    expect(app.lines()).toEqual([expect.stringContaining("Review")]);
  });

  it("an all-day event is named by its day", async () => {
    await cutOff("before", (app) => app.save.saveEditedEvent({ ...app.opened({ allDay: true }), startDate: "2027-01-12", endDate: "2027-01-12" }));
    const app = await told();
    expect(app.lines()).toEqual([expect.stringContaining(app.inWords({ day: "2027-01-12" }))]);
  });

  it.each<[string, Partial<EventDraft>, string]>([
    ["a move whose answer was lost is taken back", { movingTo: SPORT }, "move"],
    ["the new series of an earlier try is taken out", { creation: { id: "abc12", calendarId: HOME, tried: [{}] } }, "DELETE"],
  ])("a save with no field changed may still send, and is told of: %s", async (_, left, sent) => {
    google.sport = [{ ...google.home[0] }];
    google.home.push({ id: "abc12", summary: "Dentist", start: at(15), end: at(16) });
    await cutOff("before", (app) => app.save.saveEditedEvent(app.opened(left)));
    expect(writes).toEqual([expect.stringContaining(sent)]);
    expect((await told()).lines()).toHaveLength(1);
  });

  it.each(["before", "after"] as const)("moved to another calendar, and cut off %s its own reminder got there: the line is there", async (when) => {
    const own = (minutes: number) => ({ useDefault: false, overrides: [{ method: "popup", minutes }] });
    google.sport = [];
    google.home[0].reminders = own(20);
    await cutOff(when, (app) => app.save.saveEditedEvent({ ...app.opened({ reminders: [45] }), calendarId: SPORT }), 1);
    expect(writes).toEqual([`${ME} POST home/e/move`, `${ME} PATCH sport/e reminders`]);
    expect([google.home, google.sport.map(({ id }) => id)]).toEqual([[], ["e"]]);
    // set on the phone since the form was opened
    if (when === "after") expect(google.sport[0].reminders).toEqual(own(20));
    const app = await told();
    expect(app.lines()).toEqual([expect.stringContaining("Dentist")]);
  });

  it("a day of a series saved alone is kept, by its title without the spaces around", async () => {
    google.home.push({ id: "s", summary: "Yoga", start: at(9), end: at(10), recurrence: ["RRULE:FREQ=DAILY"] }, { id: "s_1", recurringEventId: "s", summary: "Yoga", start: at(15), end: at(16) });
    await cutOff("before", (app) => app.save.saveEditedEvent({ ...app.opened({ id: "s_1", recurringEventId: "s", originalStart: at(15) }), title: " Pool " }));
    expect((await told()).lines()).toEqual([expect.stringContaining("«Pool»")]);
    expect(mocks.logError).not.toHaveBeenCalled();
  });

  it("an example never leaves the memory", async () => {
    const app = await start();
    const demo = calendarRef(DEMO, "home");
    await app.save.moveEvent({ ...app.opened({ calendarId: demo, originalCalendarId: demo }), ...LATER });
    expect(mocks.mineWrite).not.toHaveBeenCalled();
  });

  it("'This and following' is not kept", async () => {
    google.home.push({ id: "s", summary: "Yoga", start: at(9), end: at(10), recurrence: ["RRULE:FREQ=DAILY"] });
    await cutOff("before", (app) => app.save.saveEditedEvent({ ...app.opened({ id: "s_1", recurringEventId: "s", originalStart: at(15) }), title: "Pool" }, "following"));
    expect(disk.size).toBe(0);
  });
});

describe("a change made again after the app was cut off", () => {
  it("of the event as the old screen shows it: Google has it already, so its guests get no second email", async () => {
    await cutOff("after", drag);
    isOnline = false;
    const app = await told();
    isOnline = true;
    await drag(app);
    expect(writes).toEqual([]);
  });

  it("that did not arrive is sent, once", async () => {
    await cutOff("before", drag);
    await drag(await told());
    expect(writes).toEqual(["me@x PATCH home/e start,end"]);
    expect(google.home[0].start).toMatchObject(at(17));
  });

  it("of a day whose series was split just before: it has another id by now, and still no second email goes", async () => {
    google.home = [{ id: "s", summary: "Yoga", start: at(15), end: at(16), recurrence: ["RRULE:FREQ=DAILY;COUNT=5"], attendees: [{ email: "anna@x" }], organizer: { self: true } }];
    const dayOn = (day: number) => flatten(google.home).find((e) => e.recurringEventId && (e.start as Json).dateTime === at(15, day).dateTime) as Json;
    const openedDay = (app: App, day: number, e: Json) => app.opened({
      id: e.id as string, recurringEventId: e.recurringEventId as string, originalStart: at(15, day), title: "Yoga", startDate: `2027-01-${day}`, endDate: `2027-01-${day}`, recurrence: ["RRULE:FREQ=DAILY;COUNT=5"],
    });
    const old = dayOn(13);
    let now: Json = {};
    await cutOff("after", async (app) => {
      const cut = end;
      end = undefined;
      await app.save.saveEditedEvent({ ...openedDay(app, 12, dayOn(12)), location: "Room 1" }, "following");
      now = dayOn(13);
      end = cut;
      await app.save.moveEvent({ ...openedDay(app, 13, old), ...LATER });
    });
    await settle(1_000);
    expect(now.id).not.toBe(old.id);
    expect(google.home.find(({ id }) => id === now.id)).toMatchObject({ start: at(17, 13) });
    const app = await told();
    expect(app.lines()).toHaveLength(1);
    await app.save.moveEvent({ ...openedDay(app, 13, now), ...LATER });
    expect(writes).toEqual([]);
  });

  it("that cannot be read in Google first is not sent, and the person is told why", async () => {
    await cutOff("after", drag);
    const app = await told();
    isOnline = false;
    await expect(drag(app)).rejects.toEqual(OFFLINE);
    await expect(app.save.saveEditedEvent({ ...app.opened(), ...LATER })).rejects.toMatchObject(OFFLINE);
    expect(writes).toEqual([]);
  });

  it("reads nothing first when nothing was cut off", async () => {
    await drag(await told());
    expect(mocks.google.mock.calls.map(([, method]) => method as string)).toEqual(["PATCH"]);
  });
});

describe("Quit in the tray", () => {
  it("Google refuses while the windows are gone from the screen: the next start tells", async () => {
    const app = await start();
    mocks.quitAsked?.();
    isOnline = false;
    await expect(drag(app)).rejects.toEqual(OFFLINE);
    isOnline = true;
    expect((await told()).lines()).toHaveLength(1);
  });

  it("the other account refuses the Do not disturb mark of its copy: the next start tells", async () => {
    const save = (app: App) => app.save.saveEditedEvent({ ...app.opened({ alsoIn: [COPY] }), remindInQuiet: true });
    expect(await save(await start())).toMatchObject({ notMarked: [{ account: "work@x" }] });
    await settle();
    expect(disk.size).toBe(0);
    const app = await start();
    google.home[0].extendedProperties = undefined;
    mocks.quitAsked?.();
    await save(app);
    expect((await told()).lines()).toHaveLength(1);
  });

  it("a form saved in time leaves nothing", async () => {
    const app = await start();
    mocks.quitAsked?.();
    await app.save.saveEditedEvent({ ...app.opened(), ...LATER });
    await settle();
    expect(disk.size).toBe(0);
  });

  it("Google answers in time: nothing is left", async () => {
    const app = await start();
    mocks.quitAsked?.();
    await drag(app);
    await settle();
    expect(disk.size).toBe(0);
  });

  it("called off by a new start, a later refusal is told at once again and leaves nothing", async () => {
    const app = await start();
    mocks.quitAsked?.();
    vi.setSystemTime(Date.now() + 10_000);
    isOnline = false;
    await expect(drag(app)).rejects.toEqual(OFFLINE);
    await settle();
    expect(disk.size).toBe(0);
  });
});

describe("the disk", () => {
  it("has the change before Google is asked, however slow it is", async () => {
    const app = await start();
    const write = mocks.mineWrite.getMockImplementation() as (...args: unknown[]) => Promise<void>;
    let release = () => {};
    mocks.mineWrite.mockImplementationOnce((...args: unknown[]) => new Promise<void>((done) => void (release = done)).then(() => write(...args)));
    const dragged = drag(app);
    await settle(1_000);
    expect(mocks.google).not.toHaveBeenCalled();
    release();
    await dragged;
    expect(writes).toEqual(["me@x PATCH home/e start,end"]);
  });

  it("keeps nothing of an account signed out of while its change is on its way, and the others stay", async () => {
    google.office = [{ id: "w", summary: "Review", start: at(15), end: at(16) }];
    const app = await cutOff("before", (one) => Promise.all([drag(one), one.save.moveEvent({ ...one.opened({ id: "w", title: "Review", calendarId: OFFICE, originalCalendarId: OFFICE }), id: "w", ...LATER })]));
    expect(disk.size).toBe(2);
    await app.signOut(ME);
    await settle();
    expect([...disk.values()]).toEqual([expect.stringContaining("Review")]);
    mocks.mineWrite.mockClear();
    await app.signOut("nobody@x");
    expect(mocks.mineWrite).not.toHaveBeenCalled();
  });

  it("has nothing left to erase for an account whose changes have their answers", async () => {
    const app = await start();
    await drag(app);
    await settle();
    mocks.mineWrite.mockClear();
    await app.signOut(ME);
    expect(mocks.mineWrite).not.toHaveBeenCalled();
  });

  it.each(["read", "write"] as const)("that cannot be used (%s) does not stop the change", async (what) => {
    (what === "read" ? mocks.mineRead : mocks.mineWrite).mockRejectedValue({ kind: "unavailable", message: "shut" });
    const app = await start();
    await drag(app);
    expect(google.home[0].start).toMatchObject(at(17));
  });

  it("shut at the start is not asked again for each change", async () => {
    mocks.mineRead.mockRejectedValue({ kind: "unavailable", message: "shut" });
    const app = await start();
    await drag(app);
    expect(mocks.mineWrite).not.toHaveBeenCalled();
  });

  it.each([
    ["a day that is none", { from: { day: "2027-02-31" } }],
    ["a damaged day beside a time", { from: { day: null, at: 1 } }],
    ["the id of another record", { from: {}, id: null }],
  ])("a damaged record is left out, the others are told of: %s", async (_, damage) => {
    await cutOff("before", drag);
    const [[id, body]] = [...disk];
    disk.set("bad", JSON.stringify({ ...(JSON.parse(body) as Json), ...damage, ...("id" in damage ? { id } : {}) }));
    const app = await told();
    expect(app.lines()).toHaveLength(1);
    await settle();
    expect([...disk.keys()]).toEqual([id]);
    expect(mocks.logError.mock.calls).toEqual([["a change kept on the disk is damaged"]]);
  });

  it("a damaged record the disk refuses to erase is not shown either", async () => {
    await cutOff("before", drag);
    const [[, body]] = [...disk];
    disk.set("bad", JSON.stringify({ ...(JSON.parse(body) as Json), eventId: "other", from: { day: "2027-02-31" } }));
    mocks.mineWrite.mockRejectedValue({ kind: "other", message: "13" });
    expect((await told()).lines()).toHaveLength(1);
  });

  it("that refuses to erase is asked again each minute: a line closed, an account signed out of", async () => {
    await cutOff("before", drag);
    for (const leave of [(app: App) => app.close(), (app: App) => app.signOut(ME)]) {
      const kept = new Map(disk);
      const app = await told();
      const real = mocks.mineWrite.getMockImplementation() as (...args: unknown[]) => Promise<unknown>;
      mocks.mineWrite.mockRejectedValue({ kind: "other", message: "13" });
      await leave(app);
      expect([app.lines(), disk.size]).toEqual([[], 1]);
      mocks.mineWrite.mockImplementation(real);
      await app.minute();
      expect(disk.size).toBe(0);
      disk = kept;
    }
  });

  it("that refuses the time the line was first seen is not asked again by each key", async () => {
    await cutOff("before", drag);
    const app = await told();
    mocks.mineWrite.mockClear().mockRejectedValue({ kind: "other", message: "13" });
    await app.use();
    await app.use();
    expect(mocks.mineWrite).toHaveBeenCalledTimes(1);
    expect(app.lines()).toHaveLength(1);
  });

  it("is read once, before the window is shown", async () => {
    await cutOff("before", drag);
    mocks.mineRead.mockClear();
    await told();
    expect(mocks.mineRead).toHaveBeenCalledTimes(1);
  });
});

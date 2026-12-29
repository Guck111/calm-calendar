// A deletion that did not reach Google before the app closed goes at the next start, read back from the disk
import { allSettled, fork } from "effector";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppError, CalendarEvent, Scope } from "@/shared/api/types";
import type { RawEvent } from "@/shared/api/google-events";
import { computerWith } from "@/shared/lib/storage.test-utils";

const googleRequest = vi.hoisted(() => vi.fn());
vi.mock("@/shared/api/bridge", async (original) => ({ ...(await original<typeof import("@/shared/api/bridge")>()), googleRequest }));
const logError = vi.hoisted(() => vi.fn());
vi.mock("@/shared/lib/log", async (original) => ({ ...(await original<typeof import("@/shared/lib/log")>()), logError }));

const ME = "me@example.com";
const CAL = `${ME}\u0000primary`;
const LOG = "calm.pendingDeletes";
const OFFLINE: AppError = { kind: "network", message: "offline" };

let computer: ReturnType<typeof computerWith>;
/** the log an earlier run left on the disk */
const leftBefore = (log: unknown) => void (computer = computerWith({ [LOG]: JSON.stringify(log) }));
beforeEach(() => {
  computer = computerWith();
  googleRequest.mockReset();
  logError.mockReset();
});
afterEach(() => vi.unstubAllGlobals());

type Google = Record<string, RawEvent>;
const offline = async () => Promise.reject(OFFLINE);
const online = (events: Google) => async (_account: string, method: string, path: string) => {
  if (method !== "GET") return {};
  const id = decodeURIComponent(path.split("/").at(-1) as string);
  return events[id] ?? { items: [] };
};
const writes = () =>
  googleRequest.mock.calls.filter(([, method]) => method !== "GET").map(([, method, path, , body]) => [method, path.split("/").at(-1), body]);

/** the app started anew: only what the previous run left in the storage is there. It was closed, unless told otherwise */
const start = async (emails: string[] = [ME], endOfPrevious = computer.quit) => {
  endOfPrevious();
  const page = computer.open();
  vi.stubGlobal("localStorage", page);
  vi.resetModules();
  const [undo, bar, editor, events, auth, calendars, google] = await Promise.all([
    import("./undo"), import("./undo-bar"), import("./editor"), import("./events"), import("./auth"), import("./calendars"), import("@/shared/api/google-events"),
  ]);
  const scope = fork({
    handlers: [
      [bar.undoTimerFx, () => -1],
      [auth.fetchStatusFx, async () => ({ clientSource: "file" as const, accounts: emails.map((email) => ({ email, signedIn: true, features: [] })) })],
      [calendars.fetchCalendarsFx, async () => ({ calendars: [], failed: [], lost: [] })],
      [events.fetchEventsFx, async ({ id }: { id: number }) => ({ events: [], failed: [], lost: false, id })],
    ],
  });
  const choose = async (raw: RawEvent, chosen: Scope) => {
    const event = google.toCalendarEvent(CAL, raw) as CalendarEvent;
    await allSettled(events.$events, { scope, params: [event] });
    await allSettled(editor.eventOpened, { scope, params: event });
    await allSettled(editor.deleteClicked, { scope });
    if (event.recurring) await allSettled(editor.scopeChosen, { scope, params: chosen });
  };
  return {
    page,
    choose,
    dismiss: () => allSettled(bar.undoDismissed, { scope }),
    undo: () => allSettled(bar.undoClicked, { scope }),
    signIn: () => allSettled(auth.fetchStatusFx, { scope }),
    delete: async (raw: RawEvent, chosen: Scope) => {
      await choose(raw, chosen);
      await allSettled(bar.undoDismissed, { scope });
    },
    waiting: () => scope.getState(undo.$deleteJournal).map(({ draft }) => draft.id),
    error: () => scope.getState(events.$actionError),
  };
};
const onDisk = () => JSON.parse(computer.read(LOG) ?? "[]") as { draft: { originalTimes?: unknown } }[];

const timed = (day: number) => ({
  start: { dateTime: `2026-11-0${day}T09:00:00Z`, timeZone: "UTC" },
  end: { dateTime: `2026-11-0${day}T10:00:00Z`, timeZone: "UTC" },
});
const allDay = (day: number) => ({ start: { date: `2026-11-0${day}` }, end: { date: `2026-11-0${day + 1}` } });

describe.each([
  { kind: "timed", at: timed, id: (day: number) => `s_2026110${day}T090000Z`, until: "20261104T085959Z" },
  { kind: "all-day", at: allDay, id: (day: number) => `s_2026110${day}`, until: "20261103" },
])("a deletion chosen without network goes at the next start: $kind", ({ kind, at, id, until }) => {
  const series: RawEvent = { id: "s", summary: "Yoga", ...at(1), recurrence: ["RRULE:FREQ=DAILY;COUNT=6"] };
  const day = (n: number): RawEvent => ({ id: id(n), summary: "Yoga", ...at(n), recurringEventId: "s", originalStartTime: at(n).start });
  const events: Google = { s: series, e: { id: "e", summary: "Dentist", ...at(4) }, [id(1)]: day(1), [id(4)]: day(4) };

  it.each([
    { what: "a single event", chosen: events.e, scope: "this", sent: [["DELETE", "e", undefined]] },
    { what: "only this day", chosen: day(4), scope: "this", sent: [["DELETE", id(4), undefined]] },
    { what: "this and following", chosen: day(4), scope: "following", sent: [["PATCH", "s", { recurrence: [`RRULE:FREQ=DAILY;UNTIL=${until}`] }]] },
    { what: "the whole series, from its first day", chosen: day(1), scope: "following", sent: [["DELETE", "s", undefined]] },
  ] as const)("$what", async ({ chosen, scope, sent }) => {
    googleRequest.mockImplementation(offline);
    await (await start()).delete(chosen, scope);
    expect(onDisk()).toHaveLength(1);
    expect(typeof (onDisk()[0].draft.originalTimes as { start: unknown } | undefined)?.start).toBe(kind === "timed" ? "string" : "undefined");
    googleRequest.mockReset().mockImplementation(online(events));

    const next = await start();
    await next.signIn();
    expect(next.error()).toBeNull();
    expect(writes()).toEqual(sent);
    expect(onDisk()).toEqual([]);
  });
});

describe("the previous run did not end by itself", () => {
  const dentist: RawEvent = { id: "e", summary: "Dentist", ...timed(4) };
  /** what goes to Google at the next start; the run before must have sent nothing, and the start after it finds nothing */
  const restarted = async (endOfPrevious: () => void) => {
    expect(writes()).toEqual([]);
    googleRequest.mockReset().mockImplementation(online({ e: dentist }));
    const next = await start([ME], endOfPrevious);
    await next.signIn();
    expect([next.error(), next.waiting(), onDisk()]).toEqual([null, [], []]);
    return writes();
  };

  it("the page crashed right after the deletion was chosen: it goes at the next start", async () => {
    const app = await start();
    await app.choose(dentist, "this");
    expect(await restarted(() => computer.crash(app.page))).toEqual([["DELETE", "e", undefined]]);
  });

  it("the page crashed right after Undo: nothing goes", async () => {
    const app = await start();
    await app.choose(dentist, "this");
    await app.undo();
    expect(await restarted(() => computer.crash(app.page))).toEqual([]);
  });

  it("the engine was killed once the deletion was on the disk: it goes at the next start", async () => {
    const app = await start();
    await app.choose(dentist, "this");
    computer.arrive();
    computer.flush();
    expect(await restarted(computer.kill)).toEqual([["DELETE", "e", undefined]]);
  });

  it("the engine was killed before the disk heard that Google has deleted it: asked once more, and no error is shown", async () => {
    googleRequest.mockImplementation(online({ e: dentist }));
    const app = await start();
    await app.choose(dentist, "this");
    computer.arrive();
    computer.flush();
    await app.dismiss();
    expect(writes()).toEqual([["DELETE", "e", undefined]]);
    googleRequest.mockReset().mockRejectedValue({ kind: "google", status: 410, message: "410: Resource has been deleted" } satisfies AppError);
    const next = await start([ME], computer.kill);
    await next.signIn();
    expect(writes()).toEqual([["DELETE", "e", undefined]]);
    expect([next.error(), next.waiting(), onDisk()]).toEqual([null, [], []]);
  });
});

describe("the log of deletions on the disk", () => {
  const draft = {
    id: "s_20261104T090000Z", originalCalendarId: CAL, calendarId: CAL, title: "Yoga", allDay: false,
    startDate: "2026-11-04", startTime: "09:00", endDate: "2026-11-04", endTime: "10:00", timeZone: "UTC",
    location: "", description: "", recurrence: [], recurringEventId: "s", originalStart: { dateTime: "2026-11-04T09:00:00Z", timeZone: "UTC" },
  };
  const series: RawEvent = { id: "s", ...timed(1), recurrence: ["RRULE:FREQ=DAILY;COUNT=6"] };
  const trimmed = [["PATCH", "s", { recurrence: ["RRULE:FREQ=DAILY;UNTIL=20261104T085959Z"] }]];

  it("written by 0.20.8, with its dates as texts, is sent after the update", async () => {
    const originalTimes = { zone: "UTC", start: "2026-11-04T09:00:00.000Z", end: "2026-11-04T10:00:00.000Z" };
    leftBefore([{ draft: { ...draft, originalTimes }, scope: "following" }]);
    googleRequest.mockImplementation(online({ s: series }));
    const app = await start();
    await app.signIn();
    expect(writes()).toEqual(trimmed);
    expect(app.waiting()).toEqual([]);
  });

  it("written by 0.21.0 tells the guests of one's own meetings, whoever they are by now, in both accounts", async () => {
    const [work, other] = ["work@example.com\u0000primary", "other@example.com\u0000primary"];
    const copies = [{ calendarId: work, id: "w", own: true }, { calendarId: other, id: "o", own: true }];
    const alone = { ...draft, id: "e", recurringEventId: undefined, originalStart: undefined };
    leftBefore([{ draft: { ...alone, guests: [] }, scope: "this" }, { draft: { ...alone, id: "f", alsoIn: copies }, scope: "this" }]);
    const organizer = { email: "work@example.com" };
    googleRequest.mockImplementation(online({ w: { id: "w", ...timed(4), organizer: { ...organizer, self: true } }, o: { id: "o", ...timed(4), organizer } }));
    const app = await start([ME, "work@example.com", "other@example.com"]);
    await app.signIn();
    const emails = googleRequest.mock.calls.filter(([, method]) => method === "DELETE").map(([, , path, query]) => [path.split("/").at(-1), query?.sendUpdates]);
    expect(emails.sort()).toEqual([["e", "all"], ["f", undefined], ["o", undefined], ["w", "all"]]);
    expect(onDisk()).toEqual([]);
  });

  const copy = { calendarId: "work@example.com\u0000primary", id: "w", own: true };
  it.each<[string, unknown]>([
    ["null", null],
    ["without an event", { scope: "this" }],
    ["without how much of the series goes", { draft }],
    ["with a damaged word for it", { draft, scope: null }],
    ["with an unknown word for it", { draft, scope: "all" }],
    ["of an event without an id", { draft: { ...draft, id: undefined }, scope: "this" }],
    ["of an event with an empty id", { draft: { ...draft, id: "" }, scope: "this" }],
    ["of an event without a calendar", { draft: { ...draft, calendarId: 5 }, scope: "this" }],
    ["of an event with an empty calendar", { draft: { ...draft, calendarId: "" }, scope: "this" }],
    ["with damaged guests", { draft: { ...draft, guests: null }, scope: "this" }],
    ["with a damaged guest", { draft: { ...draft, guests: [null] }, scope: "this" }],
    ["with damaged copies", { draft: { ...draft, alsoIn: {} }, scope: "this" }],
    ["with an empty copy", { draft: { ...draft, alsoIn: [null] }, scope: "this" }],
    ["with a copy that says in a text whether to write to the guests", { draft: { ...draft, alsoIn: [{ ...copy, notifiesGuests: "false" }] }, scope: "this" }],
    ["with a copy that says in a text whose calendar it is in", { draft: { ...draft, alsoIn: [{ ...copy, own: "false" }] }, scope: "this" }],
    ["with a copy that says in a text whether it can be changed", { draft: { ...draft, alsoIn: [{ ...copy, readOnly: "false" }] }, scope: "this" }],
    ["with a copy of a damaged series", { draft: { ...draft, alsoIn: [{ ...copy, recurringEventId: 5 }] }, scope: "this" }],
    ["of a damaged series", { draft: { ...draft, recurringEventId: 5 }, scope: "this" }],
    ["in a damaged calendar before", { draft: { ...draft, originalCalendarId: 5 }, scope: "this" }],
    ["moving to a damaged calendar", { draft: { ...draft, movingTo: 5 }, scope: "this" }],
    ["of a day with a number for its time", { draft: { ...draft, originalStart: { dateTime: 1, timeZone: "UTC" } }, scope: "following" }],
    ["of a day with a number for its date", { draft: { ...draft, originalStart: { date: 1 } }, scope: "following" }],
    ["of a day with a damaged zone", { draft: { ...draft, originalStart: { ...draft.originalStart, timeZone: 5 } }, scope: "following" }],
    ["of a day with a text that is no time, but is read as 2001", { draft: { ...draft, originalStart: { dateTime: "1", timeZone: "UTC" } }, scope: "following" }],
    ["of a day whose time stands after other text", { draft: { ...draft, originalStart: { dateTime: "x2026-11-04T09:00:00Z" } }, scope: "following" }],
    ["of a day with a date cut short", { draft: { ...draft, originalStart: { date: "2026" } }, scope: "following" }],
    ["of a day with a time in place of its date", { draft: { ...draft, originalStart: { date: "2026-11-04T09:00:00Z" } }, scope: "following" }],
    ["of a day with a damaged start of its date", { draft: { ...draft, originalStart: { date: "02026-11-04" } }, scope: "following" }],
    ["of a day with its date in a list", { draft: { ...draft, originalStart: { date: ["2026-11-04"] } }, scope: "following" }],
    ["with times that cannot be read at all", { draft: { ...draft, originalTimes: { zone: "UTC", start: { toString: null }, end: "2026-11-04T10:00:00.000Z" } }, scope: "following" }],
    ["with a damaged end", { draft: { ...draft, originalTimes: { zone: "UTC", start: "2026-11-04T09:00:00.000Z", end: { toString: null } } }, scope: "following" }],
    ["with a start that is read as 1970", { draft: { ...draft, originalTimes: { zone: "UTC", start: null, end: "2026-11-04T10:00:00.000Z" } }, scope: "following" }],
    ["with times in a damaged zone", { draft: { ...draft, originalTimes: { zone: 5, start: "2026-11-04T09:00:00.000Z", end: "2026-11-04T10:00:00.000Z" } }, scope: "following" }],
    ["of a day that is in no month", { draft: { ...draft, originalStart: { date: "2026-11-00" } }, scope: "following" }],
    ["of a day whose time is in no month", { draft: { ...draft, originalStart: { dateTime: "2026-11-00T09:00:00", timeZone: "UTC" } }, scope: "following" }],
    ["of a day that February does not have", { draft: { ...draft, originalStart: { dateTime: "2026-02-30T09:00:00Z" } }, scope: "following" }],
    ["of a day at an hour no clock shows", { draft: { ...draft, originalStart: { dateTime: "2026-11-04T25:00:00Z" } }, scope: "following" }],
    ["of a day with a time cut to its date", { draft: { ...draft, originalStart: { dateTime: "2026-11-04", timeZone: "UTC" } }, scope: "following" }],
    ["with a number for the repeats of its series", { draft: { ...draft, originalRecurrence: 5 }, scope: "following" }],
    ["with a damaged line of its repeats", { draft: { ...draft, originalRecurrence: [5] }, scope: "following" }],
    ["with a number for its zone", { draft: { ...draft, timeZone: 5 }, scope: "following" }],
    ["without its first day in the form", { draft: { ...draft, startDate: undefined }, scope: "following" }],
    ["with a number for its hour in the form", { draft: { ...draft, startTime: 9 }, scope: "following" }],
    ["with an empty answer to give back", { draft: { ...draft, answersBack: [{}] }, scope: "following" }],
    ["with an answer to give back without its series", { draft: { ...draft, answersBack: [{ id: "d", guests: [] }] }, scope: "following" }],
    ["with an answer to give back without its guests", { draft: { ...draft, answersBack: [{ id: "d", series: [] }] }, scope: "following" }],
    ["with an answer to give back without its day", { draft: { ...draft, answersBack: [{ guests: [], series: [] }] }, scope: "following" }],
    ["of a day that is no time", { draft: { ...draft, originalStart: "2026-11-04" }, scope: "following" }],
    ["with damaged answers to give back", { draft: { ...draft, answersBack: "false" }, scope: "following" }],
    ["with a damaged answer to give back", { draft: { ...draft, answersBack: [null] }, scope: "following" }],
    ["with a copy that says nothing of it", { draft: { ...draft, alsoIn: [copy, { ...copy, notifiesGuests: null }] }, scope: "this" }],
  ])("loses only an entry that is no deletion: %s", async (_, damaged) => {
    leftBefore([damaged, { draft, scope: "following" }]);
    googleRequest.mockImplementation(online({ s: series }));
    const app = await start();
    await app.signIn();
    expect(writes()).toEqual(trimmed);
    expect(logError.mock.calls).toEqual([["a waiting deletion is damaged and is not sent"]]);
  });

  const guest = { email: "a@x" };
  it.each<[string, object, unknown, unknown]>([
    ["with guests, times and a new calendar", { guests: [guest], movingTo: CAL, originalTimes: { zone: "UTC", start: "2026-11-04T09:00:00.000Z", end: "2026-11-04T10:00:00.000Z" }, originalRecurrence: series.recurrence }, [["DELETE", draft.id, "all"]], [["PATCH", "s", "all"]]],
    ["of a single event", { recurringEventId: undefined, originalStart: undefined, originalRecurrence: [] }, [["DELETE", draft.id, undefined]], [["DELETE", draft.id, undefined]]],
    ["of a series taken back whole, all-day, with an answer to give back", { allDay: true, originalStart: { date: "2026-11-04" }, answersBack: [{ id: "d", guests: [guest], series: [] }] }, [["DELETE", draft.id, undefined]], [["DELETE", "s", undefined]]],
    ["without guests and copies", { guests: [], alsoIn: [] }, [["DELETE", draft.id, "all"]], [["PATCH", "s", "all"]]],
    ["with copies in other accounts", { alsoIn: [{ ...copy, recurringEventId: "ws", notifiesGuests: true }, { ...copy, id: "x", readOnly: true, notifiesGuests: false }] }, [["DELETE", draft.id, undefined], ["DELETE", "w", "all"], ["DELETE", "x", undefined]], [["DELETE", "x", undefined], ["PATCH", "s", undefined], ["PATCH", "ws", "all"]]],
  ])("a whole entry %s is sent, and nothing is said", async (_, fields, day, following) => {
    for (const [scope, sent] of [["this", day], ["following", following]]) {
      leftBefore([{ draft: { ...draft, ...fields }, scope }]);
      googleRequest.mockReset().mockImplementation(online({ s: series, ws: { ...series, id: "ws" } }));
      const app = await start([ME, "work@example.com"]);
      await app.signIn();
      const requests = googleRequest.mock.calls.filter(([, method]) => method !== "GET");
      expect(requests.map(([, method, path, query]) => [method, path.split("/").at(-1), query?.sendUpdates]).sort()).toEqual(sent);
      expect([app.waiting(), app.error()]).toEqual([[], null]);
    }
    expect(logError).not.toHaveBeenCalled();
  });

  it("that is no list counts as empty", async () => {
    leftBefore({ draft, scope: "following" });
    expect((await start()).waiting()).toEqual([]);
  });

  it("keeps a deletion that an error of the app itself stopped, says so, and sends it at the next start", async () => {
    leftBefore([{ draft, scope: "following" }]);
    googleRequest.mockImplementation(async () => { throw new TypeError("r.getTime is not a function"); });
    const broken = await start();
    await broken.signIn();
    expect(broken.error()).toContain("r.getTime is not a function");
    expect(broken.waiting()).toEqual([draft.id]);
    expect(onDisk()).toHaveLength(1);
    // the bar waits for no timer: it was tried once, not in a circle
    expect(googleRequest).toHaveBeenCalledTimes(1);
    googleRequest.mockReset().mockImplementation(online({ s: series }));

    const fixed = await start();
    await fixed.signIn();
    expect(writes()).toEqual(trimmed);
    expect(onDisk()).toEqual([]);
  });

  it("drops a deletion Google refused for good", async () => {
    leftBefore([{ draft, scope: "following" }]);
    googleRequest.mockRejectedValue({ kind: "google", status: 403, message: "403: Forbidden" } satisfies AppError);
    const app = await start();
    await app.signIn();
    expect(app.waiting()).toEqual([]);
    expect(onDisk()).toEqual([]);
  });
});

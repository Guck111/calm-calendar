// A deletion that did not reach Google before the app closed goes at the next start, read back from the disk
import { allSettled, fork } from "effector";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppError, CalendarEvent, Scope } from "@/shared/api/types";
import type { RawEvent } from "@/shared/api/google-events";
import { computerWith } from "@/shared/lib/storage.test-utils";

const [googleRequest, mineWrite] = vi.hoisted(() => [vi.fn(), vi.fn()]);
vi.mock("@/shared/api/bridge", async (original) => ({ ...(await original<typeof import("@/shared/api/bridge")>()), googleRequest, mineWrite, mineRead: async () => [...disk] }));
const logError = vi.hoisted(() => vi.fn());
vi.mock("@/shared/lib/log", async (original) => ({ ...(await original<typeof import("@/shared/lib/log")>()), logError }));

const ME = "me@example.com";
const CAL = `${ME}\u0000primary`;
const LOG = "calm.pendingDeletes";
const OFFLINE: AppError = { kind: "network", message: "offline" };

let computer: ReturnType<typeof computerWith>;
/** mine.db */
let disk: Map<string, string>;
/** the list an earlier version left in the browser storage */
const leftBefore = (log: unknown) => void (computer = computerWith({ [LOG]: JSON.stringify(log) }));
beforeEach(() => {
  // nobody is written to about a meeting that is over
  vi.setSystemTime(new Date("2026-11-01T12:00:00Z"));
  [computer, disk] = [computerWith(), new Map()];
  googleRequest.mockReset();
  logError.mockReset();
  mineWrite.mockReset().mockImplementation(async (put: [string, string][], remove: string[]) => {
    for (const [id, body] of put) disk.set(id, body);
    for (const id of remove) disk.delete(id);
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

type Google = Record<string, RawEvent>;
const offline = async () => Promise.reject(OFFLINE);
const online = (events: Google) => async (_account: string, method: string, path: string) => {
  if (method !== "GET") return {};
  const id = decodeURIComponent(path.split("/").at(-1) as string);
  if (events[id]) return events[id];
  // the day this file deletes, of any series: an all-day one tells it by its date
  const [, series, date, hour] = /^(\w+?)_(\d{8})(T\d{6}Z)?$/.exec(id) ?? [];
  if (series) return { id, recurringEventId: events[`${series}`] ? series : "s", originalStartTime: hour ? { dateTime: `${date}${hour}` } : { date } };
  return (["events", "instances"].includes(id) ? { items: [] } : { id });
};
const writes = () =>
  googleRequest.mock.calls.filter(([, method]) => method !== "GET").map(([, method, path, , body]) => [method, path.split("/").at(-1), body]);

/** the app started anew: only what the previous run left in the storage is there. It was closed, unless told otherwise */
const start = async (emails: string[] = [ME], endOfPrevious = computer.quit) => {
  endOfPrevious();
  vi.stubGlobal("localStorage", computer.open());
  vi.resetModules();
  const [deletions, bar, editor, events, auth, calendars, google] = await Promise.all([
    import("./deletions"), import("./undo-bar"), import("./editor"), import("./events"), import("./auth"), import("./calendars"), import("@/shared/api/google-events"), import("./deletions-send"),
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
    await allSettled(events.$loadedEvents, { scope, params: [event] });
    await allSettled(editor.eventOpened, { scope, params: event });
    await allSettled(editor.deleteClicked, { scope });
    if (event.recurring) await allSettled(editor.scopeChosen, { scope, params: chosen });
  };
  await allSettled(deletions.readDeletionsFx, { scope });
  return {
    choose,
    dismiss: () => allSettled(bar.undoDismissed, { scope }),
    undo: () => allSettled(bar.undoClicked, { scope }),
    signIn: () => allSettled(auth.fetchStatusFx, { scope }),
    delete: async (raw: RawEvent, chosen: Scope) => {
      await choose(raw, chosen);
      await allSettled(bar.undoDismissed, { scope });
    },
    waiting: () => scope.getState(deletions.$waiting).map(({ deletion }) => deletion.copies[0].id),
    error: () => scope.getState(events.$actionError),
  };
};
const onDisk = () => [...disk.keys()];

const timed = (day: number) => ({
  start: { dateTime: `2026-11-0${day}T09:00:00Z`, timeZone: "UTC" },
  end: { dateTime: `2026-11-0${day}T10:00:00Z`, timeZone: "UTC" },
});
const allDay = (day: number) => ({ start: { date: `2026-11-0${day}` }, end: { date: `2026-11-0${day + 1}` } });

describe.each([
  { kind: "timed", at: timed, id: (day: number) => `s_2026110${day}T090000Z`, until: "20261104T085959Z" },
  { kind: "all-day", at: allDay, id: (day: number) => `s_2026110${day}`, until: "20261103" },
])("a deletion chosen without network goes at the next start: $kind", ({ at, id, until }) => {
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
    expect(await restarted(computer.crash)).toEqual([["DELETE", "e", undefined]]);
  });

  it("the page crashed right after Undo: nothing goes", async () => {
    const app = await start();
    await app.choose(dentist, "this");
    await app.undo();
    expect(await restarted(computer.crash)).toEqual([]);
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
    await app.signIn();
    await app.choose(dentist, "this");
    mineWrite.mockRejectedValue({ kind: "other", message: "killed" } satisfies AppError);
    await app.dismiss();
    expect(writes()).toEqual([["DELETE", "e", undefined]]);
    mineWrite.mockReset().mockImplementation(async (_, remove: string[]) => remove.forEach((id) => disk.delete(id)));
    googleRequest.mockReset().mockRejectedValue({ kind: "google", status: 410, message: "410: Resource has been deleted" } satisfies AppError);
    const next = await start([ME], computer.kill);
    await next.signIn();
    expect(writes()).toEqual([]);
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
  const guest = { email: "a@x" };
  it.each<[string, object, unknown, unknown]>([
    ["with guests, times and a new calendar", { guests: [guest], movingTo: CAL, originalTimes: { zone: "UTC", start: "2026-11-04T09:00:00.000Z", end: "2026-11-04T10:00:00.000Z" }, originalRecurrence: series.recurrence }, [["DELETE", draft.id, "all"]], [["PATCH", "s", "all"]]],
    ["of a single event", { recurringEventId: undefined, originalStart: undefined, originalRecurrence: [] }, [["DELETE", draft.id, undefined]], [["DELETE", draft.id, undefined]]],
    ["with an answer to give back", { answersBack: [{ id: "d", guests: [guest], series: [] }] }, [["DELETE", draft.id, undefined]], [["PATCH", "s", undefined]]],
    ["without guests and copies", { guests: [], alsoIn: [] }, [["DELETE", draft.id, "all"]], [["PATCH", "s", "all"]]],
    ["with copies in other accounts", { alsoIn: [{ ...copy, id: "ws_20261104T090000Z", recurringEventId: "ws", notifiesGuests: true }, { ...copy, id: "x", readOnly: true, notifiesGuests: false }] }, [["DELETE", draft.id, undefined], ["DELETE", "ws_20261104T090000Z", "all"], ["DELETE", "x", undefined]], [["DELETE", "x", undefined], ["PATCH", "s", undefined], ["PATCH", "ws", "all"]]],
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

  it("keeps a deletion that an error of the app itself stopped, notes it, and sends it at the next start", async () => {
    leftBefore([{ draft, scope: "following" }]);
    googleRequest.mockImplementation(async () => { throw new TypeError("r.getTime is not a function"); });
    const broken = await start();
    await broken.signIn();
    expect(logError).toHaveBeenCalledWith("delete event failed", expect.objectContaining({ message: "r.getTime is not a function" }));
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
});

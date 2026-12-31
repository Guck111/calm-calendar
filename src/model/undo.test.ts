// "Undo" after move and delete: deletion goes to Google not immediately, but when the "Undo" bar has disappeared
import { allSettled, fork, scopeBind, type Scope as AppScope } from "effector";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { toCalendarEvent } from "@/shared/api/google-events";
import { googleThatKeeps } from "@/shared/api/memory.test-utils";
import { mineOn } from "@/shared/api/mine.test-utils";
import type { CalendarEvent } from "@/shared/api/types";
import { $status } from "./auth";
import { deleteClicked, eventMoved, eventOpened, moveFx, scopeChosen } from "./editor";
import { $actionError, $events, $loadedEvents, actionFailed, fetchEventsFx } from "./events";
import "./deletions-send";
import { $undo, undoClicked, undoDismissed, undoExpired, undoPaused, undoResumed, undoTimerFx } from "./undo-bar";
import { restoreMoveFx } from "./undo-move";

const googleRequest = vi.hoisted(() => vi.fn());
vi.mock("@/shared/api/bridge", async (original) => ({ ...(await original<typeof import("@/shared/api/bridge")>()), ...mineOn(new Map()), googleRequest }));
const ME = "me@example.com";
const CAL = `${ME}\u0000primary`;
let google: ReturnType<typeof googleThatKeeps>;
beforeEach(() => {
  google = googleThatKeeps();
  googleRequest.mockImplementation(google.request);
});

const raw = (id: string, summary: string, start: string, end: string, extra: object = {}) =>
  ({ id, summary, start: { dateTime: start, timeZone: "Europe/Warsaw" }, end: { dateTime: end, timeZone: "Europe/Warsaw" }, organizer: { email: ME, self: true }, ...extra });
const DENTIST = raw("e1", "Dentist", "2026-11-11T16:00:00+01:00", "2026-11-11T16:45:00+01:00");
const LUNCH = raw("e2", "Lunch", "2026-11-12T13:00:00+01:00", "2026-11-12T14:00:00+01:00");
/** on the 11th, 12th and 13th */
const YOGA = raw("y", "Yoga", "2026-11-11T07:00:00+01:00", "2026-11-11T08:00:00+01:00", { recurrence: ["RRULE:FREQ=DAILY;COUNT=3"] });
const yogaId = (day: number) => `y_202611${day}T060000Z`;
/** a day of it moved to another one */
const movedYoga = (from: number, to: number) =>
  raw(yogaId(from), "Yoga", `2026-11-${to}T07:00:00+01:00`, `2026-11-${to}T08:00:00+01:00`, { recurringEventId: "y", originalStartTime: { dateTime: `2026-11-${from}T07:00:00+01:00` } });

/** the app with what Google has on the screen */
const appWith = (events: object[], handlers: [unknown, unknown][] = []) => {
  google.calendars[CAL] = [...events] as Record<string, unknown>[];
  return fork({
    values: [[$status, { clientSource: "file", accounts: [{ email: ME, signedIn: true, features: [] }] }], [$loadedEvents, google.events()]],
    handlers: [
      [fetchEventsFx, async ({ id }: { id: number }) => ({ events: google.events(), failed: [], lost: false, id })],
      // the timer doesn't fire by itself: the test decides when "Undo" disappears
      [undoTimerFx, () => -1],
      ...handlers,
    ] as never,
  });
};
const [dentist, lunch] = [DENTIST, LUNCH].map((e) => toCalendarEvent(CAL, e) as CalendarEvent);
const yogaOn = (scope: AppScope, day: number) => scope.getState($events).find((e) => e.id === yogaId(day)) as CalendarEvent;

const setup = (events: object[] = [DENTIST, LUNCH]) => {
  const timers: number[] = [];
  const scope = appWith(events, [[undoTimerFx, ({ ms }: { ms: number }) => (timers.push(ms), -1)]]);
  const titles = () => scope.getState($events).map((e) => e.title);
  const expire = () => allSettled(undoExpired, { scope, params: scope.getState($undo)?.id ?? -1 });
  return { scope, timers, titles, expire };
};

/** delete right away, without waiting for requests already in flight */
const removeNow = (scope: AppScope, e: CalendarEvent) => {
  scopeBind(eventOpened, { scope })(e);
  scopeBind(deleteClicked, { scope })();
};

const remove = async (scope: AppScope, e: CalendarEvent) => {
  await allSettled(eventOpened, { scope, params: e });
  await allSettled(deleteClicked, { scope });
};

describe("undo delete", () => {
  it("the event disappears from the screen right away and is deleted in Google when 'Undo' has disappeared", async () => {
    const { scope, timers, titles, expire } = setup();
    await remove(scope, dentist);
    expect(titles()).toEqual(["Lunch"]);
    expect(scope.getState($undo)).toMatchObject({ kind: "deleted", title: "Dentist" });
    expect(timers).toEqual([8000]);
    expect(google.writes).toEqual([]);

    await expire();
    expect(google.writes).toEqual(["DELETE e1"]);
    expect(scope.getState($undo)).toBeNull();
  });

  it("asking to delete takes the previous action error out of the bar", async () => {
    const { scope } = setup();
    await allSettled(actionFailed, { scope, params: "Couldn't save the task: Offline" });
    await remove(scope, dentist);
    expect(scope.getState($actionError)).toBeNull();
  });

  it("the deletion that goes to Google by itself keeps the error of an action made meanwhile", async () => {
    const { scope, expire } = setup();
    await remove(scope, dentist);
    await allSettled(actionFailed, { scope, params: "Couldn't save the task: Offline" });
    await expire();
    expect(google.writes).toEqual(["DELETE e1"]);
    expect(scope.getState($actionError)).toBe("Couldn't save the task: Offline");
  });

  it("'Undo' brings the event back, and nothing goes to Google", async () => {
    const { scope, titles, expire } = setup();
    await remove(scope, dentist);
    const id = scope.getState($undo)?.id;
    await allSettled(undoClicked, { scope });
    expect(titles()).toEqual(["Dentist", "Lunch"]);
    expect(scope.getState($undo)).toBeNull();
    // the old bar's timer fired later — deletes nothing
    await allSettled(undoExpired, { scope, params: id ?? -1 });
    await expire();
    expect(google.writes).toEqual([]);
  });

  it("while the mouse is over the bar it doesn't disappear; then 4 more seconds", async () => {
    const { scope, timers, expire } = setup();
    await remove(scope, dentist);
    const first = scope.getState($undo)?.id ?? -1;
    await allSettled(undoPaused, { scope });
    await allSettled(undoExpired, { scope, params: first });
    expect(google.writes).toEqual([]);
    expect(scope.getState($undo)).not.toBeNull();
    await allSettled(undoResumed, { scope });
    expect(timers).toEqual([8000, 4000]);
    await expire();
    expect(google.writes).toEqual(["DELETE e1"]);
  });

  it("× closes the bar and sends the deletion right away", async () => {
    const { scope } = setup();
    await remove(scope, dentist);
    await allSettled(undoDismissed, { scope });
    expect(google.writes).toEqual(["DELETE e1"]);
    expect(scope.getState($undo)).toBeNull();
  });

  it("the next deletion sends the previous one right away", async () => {
    const { scope, titles } = setup();
    await remove(scope, dentist);
    await remove(scope, lunch);
    expect(google.writes).toEqual(["DELETE e1"]);
    expect(titles()).not.toContain("Lunch");
    expect(scope.getState($undo)).toMatchObject({ title: "Lunch" });
  });

  it("a refresh from Google while 'Undo' is visible doesn't bring the event back to the screen", async () => {
    // replace the load with a Google response where the event still exists
    const reloaded = appWith([DENTIST, LUNCH]);
    await remove(reloaded, dentist);
    await allSettled(fetchEventsFx, {
      scope: reloaded,
      params: { calendars: [], range: { start: new Date(2026, 10, 9), end: new Date(2026, 10, 16) }, id: 0 },
    });
    expect(reloaded.getState($events).map((e) => e.title)).toEqual(["Lunch"]);
  });

  it("'this and following' on a series hides occurrences from this day, 'this' — only one", async () => {
    const { scope, titles, expire } = setup([YOGA, LUNCH]);
    await allSettled(eventOpened, { scope, params: yogaOn(scope, 12) });
    await allSettled(deleteClicked, { scope });
    await allSettled(scopeChosen, { scope, params: "following" });
    expect(titles()).toEqual(["Yoga", "Lunch"]);
    await expire();
    expect(google.writes).toEqual(["PATCH y"]);
    expect(google.events().map((e) => e.id)).toEqual([yogaId(11), "e2"]);

    const single = setup([YOGA]);
    await allSettled(eventOpened, { scope: single.scope, params: yogaOn(single.scope, 12) });
    await allSettled(deleteClicked, { scope: single.scope });
    await allSettled(scopeChosen, { scope: single.scope, params: "this" });
    expect(single.scope.getState($events).map((e) => e.id)).toEqual([yogaId(11), yogaId(13)]);
    await single.expire();
    expect(google.writes).toEqual(["PATCH y", `DELETE ${yogaId(12)}`]);
    expect(google.events().map((e) => e.id)).toEqual([yogaId(11), yogaId(13)]);
  });
});

describe("undo move", () => {
  const start = new Date(2026, 10, 13, 10, 0);
  const end = new Date(2026, 10, 13, 10, 45);

  it("'Undo' restores the previous time and doesn't offer to undo the undo itself", async () => {
    const { scope } = setup();
    const inGoogle = () => google.events().filter((e) => e.id === "e1").map((e) => ({ start: e.start, end: e.end }));
    await allSettled(eventMoved, { scope, params: { event: dentist, start, end } });
    expect(scope.getState($undo)).toMatchObject({ kind: "moved", title: "Dentist" });
    expect(scope.getState($events).find((e) => e.id === "e1")?.start).toEqual(start);
    expect(inGoogle()).toEqual([{ start, end }]);

    let answer = () => {};
    google.onTheWay = () => new Promise<void>((done) => (answer = done));
    const undoing = allSettled(undoClicked, { scope });
    // on the screen at once, before Google answers
    expect(scope.getState($events).find((e) => e.id === "e1")?.start).toEqual(dentist.start);
    await vi.waitFor(() => expect(google.writes).toEqual(["PATCH e1", "PATCH e1"]));
    answer();
    await undoing;
    expect(inGoogle()).toEqual([{ start: dentist.start, end: dentist.end }]);
    expect(scope.getState($events).find((e) => e.id === "e1")?.start).toEqual(dentist.start);
    expect(scope.getState($undo)).toBeNull();
  });

  it("undo changes only the time: an edit made after the move stays", async () => {
    const restored: { event: CalendarEvent; start: Date; end: Date }[] = [];
    const scope = appWith([DENTIST, LUNCH], [[restoreMoveFx, (r: (typeof restored)[number]) => void restored.push(r)]]);
    await allSettled(eventMoved, { scope, params: { event: dentist, start, end } });
    // while the bar is visible, the event's color was changed (Ctrl+K)
    const recolored = scope.getState($events).map((e) => (e.id === "e1" ? { ...e, colorId: "11" } : e));
    await allSettled($loadedEvents, { scope, params: recolored });
    await allSettled(undoClicked, { scope });
    expect(restored[0].event).toMatchObject({ colorId: "11" });
    expect(restored[0]).toMatchObject({ start: dentist.start, end: dentist.end });
  });

  it("undo restores the time zones too, when they were changed after the move", async () => {
    const { scope } = setup([DENTIST]);
    await allSettled(eventMoved, { scope, params: { event: dentist, start, end } });
    const zones = () => ["start", "end"].map((bound) => (google.calendars[CAL][0][bound] as { timeZone: string }).timeZone);
    google.calendars[CAL] = [{ ...google.calendars[CAL][0], start: { dateTime: start.toISOString(), timeZone: "Asia/Tokyo" }, end: { dateTime: end.toISOString(), timeZone: "Asia/Dubai" } }];
    await allSettled($loadedEvents, { scope, params: google.events() });
    await allSettled(undoClicked, { scope });
    expect(zones()).toEqual(["Europe/Warsaw", "Europe/Warsaw"]);
    expect(google.events()).toMatchObject([{ start: dentist.start, end: dentist.end }]);
  });

  it("the bar appears only when Google confirmed the move: the undo doesn't overtake it", async () => {
    let done = () => {};
    const scope = appWith([DENTIST], [[moveFx, () => new Promise<void>((r) => (done = r))]]);
    const moving = allSettled(eventMoved, { scope, params: { event: dentist, start, end } });
    await Promise.resolve();
    expect(scope.getState($undo)).toBeNull();
    done();
    await moving;
    expect(scope.getState($undo)).toMatchObject({ kind: "moved" });
  });

  it("a move sends the pending deletion right away", async () => {
    const { scope } = setup();
    await remove(scope, lunch);
    await allSettled(eventMoved, { scope, params: { event: dentist, start, end } });
    expect(google.writes).toContain("DELETE e2");
    expect(scope.getState($undo)).toMatchObject({ kind: "moved" });
  });

  it("the move failed — nothing to undo", async () => {
    const scope = appWith([DENTIST], [[moveFx, () => Promise.reject({ kind: "network", message: "нет сети" })]]);
    await allSettled(eventMoved, { scope, params: { event: dentist, start: new Date(2026, 10, 13, 10), end: new Date(2026, 10, 13, 11) } });
    expect(scope.getState($undo)).toBeNull();
  });
});

describe("moves and deletions mixed", () => {
  it("a slow move doesn't overwrite a newer deletion", async () => {
    let saved = () => {};
    const scope = appWith([DENTIST, LUNCH], [[moveFx, () => new Promise<void>((r) => (saved = r))]]);
    const moving = allSettled(eventMoved, {
      scope,
      params: { event: dentist, start: new Date(2026, 10, 13, 10), end: new Date(2026, 10, 13, 11) },
    });
    removeNow(scope, lunch);
    saved();
    await moving;
    expect(scope.getState($undo)).toMatchObject({ kind: "deleted", title: "Lunch" });
    await allSettled(undoExpired, { scope, params: scope.getState($undo)?.id ?? -1 });
    expect(google.writes).toEqual(["DELETE e2"]);
  });
});

describe("series deletion and undo: more precisely", () => {
  it("'this and following' counts from the occurrence's day by the rule, not from the moved time", async () => {
    // the occurrence on the 11th moved to the 14th, the one on the 14th to the 10th; delete from the 12th
    const { scope } = setup([{ ...YOGA, recurrence: ["RRULE:FREQ=DAILY;COUNT=4"] }, movedYoga(11, 14), movedYoga(14, 10)]);
    await allSettled(eventOpened, { scope, params: yogaOn(scope, 12) });
    await allSettled(deleteClicked, { scope });
    await allSettled(scopeChosen, { scope, params: "following" });
    expect(scope.getState($events).map((e) => e.id)).toEqual([yogaId(11)]);
  });
});

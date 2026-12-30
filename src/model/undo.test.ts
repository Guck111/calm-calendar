// "Undo" after move and delete: deletion goes to Google not immediately, but when the "Undo" bar has disappeared
import { allSettled, fork, scopeBind, type Scope as AppScope } from "effector";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CalendarEvent, Scope } from "@/shared/api/types";

import { toCalendarEvent } from "@/shared/api/google-events";
import { deleteClicked, eventMoved, eventOpened, moveFx, scopeChosen } from "./editor";
import { $actionError, $events, $loadedEvents, actionFailed, fetchEventsFx } from "./events";
import "./deletions-send";
import { $undo, undoClicked, undoDismissed, undoExpired, undoPaused, undoResumed, undoTimerFx } from "./undo-bar";
import { restoreMoveFx } from "./undo-move";

const { sendDeletion } = vi.hoisted(() => ({ sendDeletion: vi.fn() }));
vi.mock("@/shared/api/deletion-send", async (original) => ({ ...(await original<typeof import("@/shared/api/deletion-send")>()), sendDeletion }));
vi.mock("@/shared/api/bridge", async (original) => ({ ...(await original<typeof import("@/shared/api/bridge")>()), mineWrite: async () => {} }));
/** the deletions that went to Google, by the event and how much of its series */
let deleted: string[];
beforeEach(() => {
  deleted = [];
  sendDeletion.mockReset().mockImplementation(async ({ copies, scope }: { copies: { id: string }[]; scope: Scope }) => {
    deleted.push(`${copies[0].id} ${scope}`);
    return { done: copies, refused: [], waits: [] };
  });
});

const make = (id: string, summary: string, start: string, end: string, extra: object = {}) =>
  toCalendarEvent("me@example.com\u0000primary", {
    id,
    summary,
    start: { dateTime: start },
    end: { dateTime: end },
    organizer: { email: "me@example.com", self: true },
    ...extra,
  }) as CalendarEvent;

const dentist = make("e1", "Dentist", "2026-11-11T16:00:00+01:00", "2026-11-11T16:45:00+01:00");
const lunch = make("e2", "Lunch", "2026-11-12T13:00:00+01:00", "2026-11-12T14:00:00+01:00");
const yoga = (day: number) =>
  make(`y_2026111${day}`, "Yoga", `2026-11-1${day}T07:00:00+01:00`, `2026-11-1${day}T08:00:00+01:00`, {
    recurringEventId: "y",
    originalStartTime: { dateTime: `2026-11-1${day}T07:00:00+01:00` },
  });

const setup = (events: CalendarEvent[] = [dentist, lunch]) => {
  const moved: { start: Date; end: Date }[] = [];
  const restored: { event: CalendarEvent; start: Date; end: Date }[] = [];
  const timers: number[] = [];
  const scope = fork({
    values: [[$loadedEvents, events]],
    handlers: [
      [moveFx, ({ start, end }: { start: Date; end: Date }) => void moved.push({ start, end })],
      [restoreMoveFx, (r: { event: CalendarEvent; start: Date; end: Date }) => void restored.push(r)],
      // the timer doesn't fire by itself: the test decides when "Undo" disappears
      [undoTimerFx, ({ ms }: { ms: number }) => (timers.push(ms), -1)],
    ],
  });
  const titles = () => scope.getState($events).map((e) => e.title);
  const expire = () => allSettled(undoExpired, { scope, params: scope.getState($undo)?.id ?? -1 });
  return { scope, moved, restored, timers, titles, expire };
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
    expect(deleted).toEqual([]);

    await expire();
    expect(deleted).toEqual(["e1 this"]);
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
    expect(deleted).toHaveLength(1);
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
    expect(deleted).toEqual([]);
  });

  it("while the mouse is over the bar it doesn't disappear; then 4 more seconds", async () => {
    const { scope, timers, expire } = setup();
    await remove(scope, dentist);
    const first = scope.getState($undo)?.id ?? -1;
    await allSettled(undoPaused, { scope });
    await allSettled(undoExpired, { scope, params: first });
    expect(deleted).toEqual([]);
    expect(scope.getState($undo)).not.toBeNull();
    await allSettled(undoResumed, { scope });
    expect(timers).toEqual([8000, 4000]);
    await expire();
    expect(deleted).toHaveLength(1);
  });

  it("× closes the bar and sends the deletion right away", async () => {
    const { scope } = setup();
    await remove(scope, dentist);
    await allSettled(undoDismissed, { scope });
    expect(deleted).toHaveLength(1);
    expect(scope.getState($undo)).toBeNull();
  });

  it("the next deletion sends the previous one right away", async () => {
    const { scope, titles } = setup();
    await remove(scope, dentist);
    await remove(scope, lunch);
    expect(deleted).toEqual(["e1 this"]);
    expect(titles()).not.toContain("Lunch");
    expect(scope.getState($undo)).toMatchObject({ title: "Lunch" });
  });

  it("a refresh from Google while 'Undo' is visible doesn't bring the event back to the screen", async () => {
    // replace the load with a Google response where the event still exists
    const reloaded = fork({
      values: [[$loadedEvents, [dentist, lunch]]],
      handlers: [
        [fetchEventsFx, async () => ({ events: [dentist, lunch], failed: [], lost: false, id: 0 })],
        [undoTimerFx, () => -1],
      ],
    });
    await remove(reloaded, dentist);
    await allSettled(fetchEventsFx, {
      scope: reloaded,
      params: { calendars: [], range: { start: new Date(2026, 10, 9), end: new Date(2026, 10, 16) }, id: 0 },
    });
    expect(reloaded.getState($events).map((e) => e.title)).toEqual(["Lunch"]);
  });

  it("'this and following' on a series hides occurrences from this day, 'this' — only one", async () => {
    const { scope, titles, expire } = setup([yoga(1), yoga(2), yoga(3), lunch]);
    await allSettled(eventOpened, { scope, params: yoga(2) });
    await allSettled(deleteClicked, { scope });
    await allSettled(scopeChosen, { scope, params: "following" });
    expect(titles()).toEqual(["Yoga", "Lunch"]);
    await expire();
    expect(deleted).toEqual(["y_20261112 following"]);

    const single = setup([yoga(1), yoga(2), yoga(3)]);
    await allSettled(eventOpened, { scope: single.scope, params: yoga(2) });
    await allSettled(deleteClicked, { scope: single.scope });
    await allSettled(scopeChosen, { scope: single.scope, params: "this" });
    expect(single.scope.getState($events).map((e) => e.id)).toEqual(["y_20261111", "y_20261113"]);
  });
});

describe("undo move", () => {
  const start = new Date(2026, 10, 13, 10, 0);
  const end = new Date(2026, 10, 13, 10, 45);

  it("'Undo' restores the previous time and doesn't offer to undo the undo itself", async () => {
    const { scope, moved, restored } = setup();
    await allSettled(eventMoved, { scope, params: { event: dentist, start, end } });
    expect(scope.getState($undo)).toMatchObject({ kind: "moved", title: "Dentist" });
    expect(scope.getState($events).find((e) => e.id === "e1")?.start).toEqual(start);

    await allSettled(undoClicked, { scope });
    expect(moved).toEqual([{ start, end }]);
    expect(restored.map((r) => ({ start: r.start, end: r.end }))).toEqual([{ start: dentist.start, end: dentist.end }]);
    expect(scope.getState($events).find((e) => e.id === "e1")?.start).toEqual(dentist.start);
    expect(scope.getState($undo)).toBeNull();
  });

  it("undo changes only the time: an edit made after the move stays", async () => {
    const { scope, restored } = setup();
    await allSettled(eventMoved, { scope, params: { event: dentist, start, end } });
    // while the bar is visible, the event's color was changed (Ctrl+K)
    const recolored = scope.getState($events).map((e) => (e.id === "e1" ? { ...e, colorId: "11" } : e));
    await allSettled($loadedEvents, { scope, params: recolored });
    await allSettled(undoClicked, { scope });
    expect(restored[0].event).toMatchObject({ colorId: "11" });
    expect(restored[0]).toMatchObject({ start: dentist.start, end: dentist.end });
  });

  it("the bar appears only when Google confirmed the move: the undo doesn't overtake it", async () => {
    let done = () => {};
    const scope = fork({
      values: [[$loadedEvents, [dentist]]],
      handlers: [
        [moveFx, () => new Promise<void>((r) => (done = r))],
        [undoTimerFx, () => -1],
      ],
    });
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
    expect(deleted).toEqual(["e2 this"]);
    expect(scope.getState($undo)).toMatchObject({ kind: "moved" });
  });

  it("the move failed — nothing to undo", async () => {
    const scope = fork({
      values: [[$loadedEvents, [dentist]]],
      handlers: [
        [moveFx, () => Promise.reject({ kind: "network", message: "нет сети" })],
        [undoTimerFx, () => -1],
      ],
    });
    await allSettled(eventMoved, { scope, params: { event: dentist, start: new Date(2026, 10, 13, 10), end: new Date(2026, 10, 13, 11) } });
    expect(scope.getState($undo)).toBeNull();
  });
});

describe("moves and deletions mixed", () => {
  it("a slow move doesn't overwrite a newer deletion", async () => {
    let saved = () => {};
      const scope = fork({
      values: [[$loadedEvents, [dentist, lunch]]],
      handlers: [
        [moveFx, () => new Promise<void>((r) => (saved = r))],
        [undoTimerFx, () => -1],
      ],
    });
    const moving = allSettled(eventMoved, {
      scope,
      params: { event: dentist, start: new Date(2026, 10, 13, 10), end: new Date(2026, 10, 13, 11) },
    });
    removeNow(scope, lunch);
    saved();
    await moving;
    expect(scope.getState($undo)).toMatchObject({ kind: "deleted", title: "Lunch" });
    await allSettled(undoExpired, { scope, params: scope.getState($undo)?.id ?? -1 });
    expect(deleted).toEqual(["e2 this"]);
  });
});

describe("series deletion and undo: more precisely", () => {
  // a series occurrence moved from one day to another: originalStart is its day by the rule
  const moved = (origDay: number, day: number) =>
    make(`y_2026111${origDay}`, "Yoga", `2026-11-1${day}T07:00:00+01:00`, `2026-11-1${day}T08:00:00+01:00`, {
      recurringEventId: "y",
      originalStartTime: { dateTime: `2026-11-1${origDay}T07:00:00+01:00` },
    });

  it("'this and following' counts from the occurrence's day by the rule, not from the moved time", async () => {
    // the occurrence on the 11th moved to the 14th, the one on the 14th to the 10th; delete from the 12th
    const { scope } = setup([moved(1, 4), yoga(2), yoga(3), moved(4, 0)]);
    await allSettled(eventOpened, { scope, params: yoga(2) });
    await allSettled(deleteClicked, { scope });
    await allSettled(scopeChosen, { scope, params: "following" });
    expect(scope.getState($events).map((e) => e.id)).toEqual(["y_20261111"]);
  });
});

import { allSettled, fork } from "effector";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Calendar, CalendarEvent, EventDraft } from "../shared/api/types";

const track = vi.hoisted(() => vi.fn());
vi.mock("../shared/telemetry", async (real) => ({ ...(await real<object>()), track }));
vi.mock("../shared/api/bus", async (real) => ({ ...(await real<object>()), broadcast: vi.fn() }));

const { deleteClicked, deleteFx, eventMoved, eventOpened, eventPatched, fromEvent, moveFx, patchFx, saveFx } = await import("./editor");
const { quickCreateFx } = await import("./quick");
const { $events, fetchEventsFx } = await import("./events");
const { $deleteJournal, $leftoverDeletes, persistDeleteFx, restoreMoveFx, undoClicked, undoDismissed, undoTimerFx } = await import("./undo");
const { fetchStatusFx } = await import("./auth");
const { toCalendarEvent } = await import("../shared/api/calendar");

const draft: EventDraft = {
  calendarId: "primary",
  title: "Dentist",
  allDay: false,
  startDate: "2026-11-04",
  startTime: "09:00",
  endDate: "2026-11-04",
  endTime: "10:30",
  location: "",
  description: "",
  recurrence: [],
};

const saved = () => fork({ handlers: [[saveFx, async () => {}], [quickCreateFx, async () => {}]] });
const failing = () => {
  const fail = () => Promise.reject({ kind: "network", message: "offline" });
  return fork({ handlers: [[saveFx, fail], [quickCreateFx, fail]] });
};

beforeEach(() => {
  track.mockReset();
});

describe("usage statistics: a created event", () => {
  it("counts an event created in the form, without anything from the event itself", async () => {
    await allSettled(saveFx, { scope: saved(), params: { draft, scope: "this" } });
    expect(track.mock.calls).toEqual([["event_created", { via: "form" }]]);
  });

  it("does not count a saved change of an existing event as a created one", async () => {
    await allSettled(saveFx, { scope: saved(), params: { draft: { ...draft, id: "e1" }, scope: "this" } });
    expect(track.mock.calls).not.toContainEqual(["event_created", { via: "form" }]);
  });

  it("counts an event created by quick add", async () => {
    await allSettled(quickCreateFx, { scope: saved(), params: draft });
    expect(track.mock.calls).toEqual([["event_created", { via: "quick_add" }]]);
  });

  it("does not count an event that Google did not save", async () => {
    const scope = failing();
    await allSettled(saveFx, { scope, params: { draft, scope: "this" } });
    await allSettled(quickCreateFx, { scope, params: draft });
    expect(track).not.toHaveBeenCalled();
  });
});

const dentist = toCalendarEvent("me@example.com\u0000primary", {
  id: "e1",
  summary: "Dentist",
  start: { dateTime: "2026-11-11T16:00:00+01:00" },
  end: { dateTime: "2026-11-11T16:45:00+01:00" },
  organizer: { email: "me@example.com", self: true },
}) as CalendarEvent;

const editing = () =>
  fork({
    values: [[$events, [dentist]]],
    handlers: [
      [saveFx, async () => {}],
      [moveFx, async () => {}],
      [patchFx, async () => {}],
      [deleteFx, async () => {}],
      [restoreMoveFx, async () => {}],
      [undoTimerFx, () => -1],
      [persistDeleteFx, () => undefined],
    ],
  });

const changed = () => track.mock.calls.filter(([name]) => name === "event_changed");
const deleted = () => track.mock.calls.filter(([name]) => name === "event_deleted");
const later = { start: new Date("2026-11-11T17:00:00+01:00"), end: new Date("2026-11-11T17:45:00+01:00") };

describe("usage statistics: a changed event", () => {
  it("counts a saved change of an existing event once, without anything from the event itself", async () => {
    await allSettled(saveFx, { scope: editing(), params: { draft: { ...draft, id: "e1" }, scope: "following" } });
    expect(track.mock.calls).toEqual([["event_changed", {}]]);
  });

  it("does not count a save that sent nothing to Google", async () => {
    const scope = editing();
    await allSettled(saveFx, { scope, params: { draft: fromEvent(dentist), scope: "this" } });
    expect(changed()).toEqual([]);
    await allSettled(saveFx, { scope, params: { draft: { ...fromEvent(dentist), title: "Doctor" }, scope: "this" } });
    expect(changed()).toEqual([["event_changed", {}]]);
  });

  it("counts an event dragged or moved from the command menu", async () => {
    await allSettled(eventMoved, { scope: editing(), params: { event: dentist, ...later } });
    expect(changed()).toEqual([["event_changed", {}]]);
  });

  it("counts a field changed from the command menu", async () => {
    await allSettled(eventPatched, { scope: editing(), params: { event: dentist, patch: { colorId: "5" } } });
    expect(changed()).toEqual([["event_changed", {}]]);
  });

  it("does not count undoing a move as another change", async () => {
    const scope = editing();
    await allSettled(eventMoved, { scope, params: { event: dentist, ...later } });
    await allSettled(undoClicked, { scope });
    expect(changed()).toEqual([["event_changed", {}]]);
  });

  it("does not count a change that Google did not save", async () => {
    const fail = () => Promise.reject({ kind: "network", message: "offline" });
    const scope = fork({ handlers: [[saveFx, fail], [moveFx, fail], [patchFx, fail]] });
    await allSettled(saveFx, { scope, params: { draft: { ...draft, id: "e1" }, scope: "this" } });
    await allSettled(eventMoved, { scope, params: { event: dentist, ...later } });
    await allSettled(eventPatched, { scope, params: { event: dentist, patch: { colorId: "5" } } });
    expect(track).not.toHaveBeenCalled();
  });
});

describe("usage statistics: a deleted event", () => {
  const remove = async (scope: ReturnType<typeof editing>) => {
    await allSettled(eventOpened, { scope, params: dentist });
    await allSettled(deleteClicked, { scope });
  };

  it("counts a deletion only once it went to Google, after the Undo bar closed", async () => {
    const scope = editing();
    await remove(scope);
    expect(deleted()).toEqual([]);
    await allSettled(undoDismissed, { scope });
    expect(deleted()).toEqual([["event_deleted", {}]]);
  });

  it("counts nothing for a deletion that was undone", async () => {
    const scope = editing();
    await remove(scope);
    await allSettled(undoClicked, { scope });
    expect(track).not.toHaveBeenCalled();
  });

  it("counts a deletion left from the last run once, when it reaches Google after the sign-in", async () => {
    const me = { email: "me@example.com", signedIn: true, features: [] };
    let accounts = [me];
    const leftover = { draft: { ...draft, id: "e1", calendarId: "me@example.com\u0000primary" }, scope: "this" as const };
    const scope = fork({
      values: [
        [$leftoverDeletes, [leftover]],
        [$deleteJournal, [leftover]],
      ],
      handlers: [
        [deleteFx, async () => {}],
        [persistDeleteFx, () => undefined],
        [fetchStatusFx, () => ({ clientSource: "file", accounts })],
      ],
    });
    await allSettled(fetchStatusFx, { scope });
    accounts = [me, { email: "work@example.com", signedIn: true, features: [] }];
    await allSettled(fetchStatusFx, { scope });
    expect(deleted()).toEqual([["event_deleted", {}]]);
  });

  it("counts a deletion that removed the event though a copy of the meeting in another account refused it", async () => {
    const refusing = (error: object) =>
      fork({ handlers: [[deleteFx, () => Promise.reject(error)], [persistDeleteFx, () => undefined]] });
    const remove = (error: object) =>
      allSettled(deleteFx, { scope: refusing(error), params: { draft: { ...draft, id: "e1" }, scope: "this" } });
    await remove({ kind: "network", message: "offline", account: "work@example.com" });
    await remove({ kind: "google", message: "403: Forbidden", status: 403 });
    expect(deleted()).toEqual([]);
    await remove({ kind: "google", message: "403: Forbidden", status: 403, account: "work@example.com" });
    expect(deleted()).toEqual([["event_deleted", {}]]);
  });

  it("does not count a deletion that Google refused", async () => {
    const scope = fork({
      handlers: [
        [deleteFx, () => Promise.reject({ kind: "network", message: "offline" })],
        [persistDeleteFx, () => undefined],
      ],
    });
    await allSettled(deleteFx, { scope, params: { draft: { ...draft, id: "e1" }, scope: "this" } });
    expect(track).not.toHaveBeenCalled();
  });
});

describe("usage statistics: the first load of the calendar", () => {
  const calendars = [{ id: "me@example.com\u0000primary", name: "Me" }] as Calendar[];
  const range = { start: new Date("2026-11-09"), end: new Date("2026-11-16") };
  const loading = (result: { failed: string[]; lost: boolean }) =>
    fork({ handlers: [[fetchEventsFx, async ({ id }: { id: number }) => ({ events: [], ...result, id })]] });
  const load = (scope: ReturnType<typeof loading>, list = calendars) =>
    allSettled(fetchEventsFx, { scope, params: { calendars: list, range, id: 1 } });

  it("counts the first load of the events of this run once", async () => {
    const scope = loading({ failed: [], lost: false });
    await load(scope);
    await load(scope);
    expect(track.mock.calls).toEqual([["calendar_loaded", {}]]);
  });

  it("waits for a load in which at least one calendar answered", async () => {
    const scope = loading({ failed: ["Me"], lost: false });
    await load(scope);
    await load(loading({ failed: [], lost: true }));
    await load(loading({ failed: [], lost: false }), []);
    expect(track).not.toHaveBeenCalled();
  });

  it("counts a load in which one calendar keeps failing while another answered", async () => {
    const work = { id: "me@example.com\u0000work", name: "Work" } as Calendar;
    await load(loading({ failed: ["Work"], lost: false }), [...calendars, work]);
    expect(track.mock.calls).toEqual([["calendar_loaded", {}]]);
  });
});

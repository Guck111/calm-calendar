import { allSettled, createWatch, fork } from "effector";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Calendar, CalendarEvent, EventDraft } from "@/shared/api/types";

const track = vi.hoisted(() => vi.fn());
vi.mock("@/shared/telemetry", async (real) => ({ ...(await real<object>()), track }));
vi.mock("@/shared/api/bus", async (real) => ({ ...(await real<object>()), broadcast: vi.fn() }));

const { deleteClicked, deleteFx, deleteRequested, eventMoved, eventOpened, eventPatched, moveFx, patchFx, saveFx } = await import("./editor");
const { fromEvent } = await import("./event-draft");
const { quickCreateFx } = await import("./quick");
const { $actionError, $events, actionFailed, fetchEventsFx } = await import("./events");
const { $deleteJournal, $leftoverDeletes, persistDeleteFx } = await import("./undo");
const { $undo, undoClicked, undoDismissed, undoTimerFx } = await import("./undo-bar");
const { restoreMoveFx } = await import("./undo-move");
const { fetchStatusFx } = await import("./auth");
const { toCalendarEvent } = await import("@/shared/api/google-events");
const { t } = await import("@/shared/i18n");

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

it("deleting and undoing an example leaves the existing disk journal untouched", async () => {
  const demo = { ...dentist, calendarId: "demo\u0000sample", account: "demo" };
  const existing = [{ draft: { ...draft, id: "real" }, scope: "this" as const }];
  const persist = vi.fn(() => { throw new Error("storage full"); });
  const scope = fork({
    values: [[$events, [demo]], [$deleteJournal, existing]],
    handlers: [[undoTimerFx, () => -1], [persistDeleteFx, persist]],
  });
  await allSettled(eventOpened, { scope, params: demo });
  await allSettled(deleteClicked, { scope });
  expect(scope.getState($events)).toHaveLength(0);
  await allSettled(undoClicked, { scope });
  expect(scope.getState($deleteJournal)).toEqual(existing);
  expect(persist).not.toHaveBeenCalled();
});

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

  it("does not count 'this and following' that changed nothing, from any day of a series", async () => {
    const scope = editing();
    for (const day of ["2026-11-04", "2026-11-11"]) {
      const occurrence = { ...dentist, id: `s_${day}`, recurringEventId: "s", originalStart: { dateTime: `${day}T16:00:00+01:00` } };
      await allSettled(saveFx, { scope, params: { draft: fromEvent(occurrence, ["RRULE:FREQ=WEEKLY"]), scope: "following" } });
    }
    expect(changed()).toEqual([]);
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

describe("usage statistics: a pending deletion meets a changed series", () => {
  const yoga = (day: number): EventDraft => ({
    ...draft,
    id: `y_${day}`,
    recurringEventId: "y",
    originalStart: { dateTime: `2026-11-${day}T07:00:00+01:00` },
  });
  const outcomes = () => track.mock.calls.filter(([name]) => name === "pending_delete");
  const journaled = (deleteAnswer: () => unknown, journal: { draft: EventDraft; scope: "this" | "following" }[] = []) =>
    fork({
      values: [
        [$deleteJournal, journal],
        [$leftoverDeletes, journal],
      ],
      handlers: [
        [deleteFx, deleteAnswer],
        [saveFx, async () => ({ newSeries: true })],
        [persistDeleteFx, () => undefined],
      ],
    });

  it("counts each pending deletion a split from an earlier day drops, with nothing from the deletion", async () => {
    const scope = journaled(async () => undefined, [
      { draft: yoga(15), scope: "this" },
      { draft: yoga(16), scope: "following" },
      { draft: yoga(10), scope: "following" },
    ]);
    await allSettled(saveFx, { scope, params: { draft: { ...yoga(12), title: "Yoga at 8" }, scope: "following" } });
    expect(outcomes()).toEqual([
      ["pending_delete", { outcome: "dropped_after_split" }],
      ["pending_delete", { outcome: "dropped_after_split" }],
    ]);
  });

  it("a split of an example's series takes off the Deleted bar of a later day deleted meanwhile and says that the day is back", async () => {
    const DEMO_CAL = "demo\u0000sample";
    const inDemo = (d: EventDraft): EventDraft => ({ ...d, calendarId: DEMO_CAL, originalCalendarId: DEMO_CAL });
    const deleted = vi.fn();
    let split: () => void = () => undefined;
    const scope = fork({ values: [[$events, []]], handlers: [
      [deleteFx, deleted], [saveFx, () => new Promise((done) => { split = () => done({ newSeries: true }); })], [undoTimerFx, () => new Promise(() => {})], [persistDeleteFx, () => undefined],
    ] });
    const remove = (day: number) => void allSettled(deleteRequested, { scope, params: { draft: inDemo(yoga(day)), scope: "this", event: { ...dentist, calendarId: DEMO_CAL } } });
    void allSettled(saveFx, { scope, params: { draft: inDemo(yoga(10)), scope: "following" } });
    remove(20);
    expect(scope.getState($undo)?.kind).toBe("deleted");
    split();
    await vi.waitFor(() => expect(scope.getState($undo)).toBeNull());
    expect(scope.getState($actionError)).toBe(t.errors.occurrenceDeleteDroppedBySplit(draft.title));
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    void allSettled(saveFx, { scope, params: { draft: inDemo(yoga(10)), scope: "following" } });
    remove(5);
    split();
    await new Promise((done) => setTimeout(done));
    expect(scope.getState($undo)?.kind).toBe("deleted");
    expect(deleted).not.toHaveBeenCalled();
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });

  it("counts a deletion that found its series cut elsewhere, not one that failed otherwise, only in a copy, or found an event of another kind", async () => {
    const refused = (error: object) =>
      allSettled(deleteFx, { scope: journaled(() => Promise.reject(error)), params: { draft: yoga(15), scope: "this" } });
    await refused({ kind: "series_changed", message: "cut", account: "work@example.com" });
    await refused({ kind: "google", message: "403: Forbidden", status: 403 });
    await refused({ kind: "series_changed", message: "made a series", otherKind: true });
    expect(outcomes()).toEqual([]);
    await refused({ kind: "series_changed", message: "cut" });
    expect(outcomes()).toEqual([["pending_delete", { outcome: "dropped_series_cut" }]]);
  });

  it("counts a deletion sent to a series changed since it was chosen", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await allSettled(deleteFx, { scope: journaled(async () => undefined), params: { draft: yoga(15), scope: "following" } });
    expect(outcomes()).toEqual([]);
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
    await allSettled(deleteFx, { scope: journaled(async () => ({ seriesChanged: true })), params: { draft: yoga(15), scope: "following" } });
    expect(outcomes()).toEqual([["pending_delete", { outcome: "sent_to_changed_series" }]]);
  });

  it("does not count a series this app trimmed itself from a later day while an earlier deletion waited", async () => {
    let answer: unknown;
    const scope = journaled(async () => answer, [{ draft: yoga(10), scope: "this" }]);
    const send = (day: number, scope_: "this" | "following") => allSettled(deleteFx, { scope, params: { draft: yoga(day), scope: scope_ } });
    await send(20, "this");
    await send(12, "following");
    answer = { seriesChanged: true };
    await send(15, "following");
    expect(outcomes()).toEqual([["pending_delete", { outcome: "sent_to_changed_series" }]]);
    answer = undefined;
    await send(18, "following");
    answer = { seriesChanged: true };
    await send(14, "following");
    expect(outcomes()).toHaveLength(1);
  });

  it("counts once, as dropped by the split, a deletion that waited for this app's split of its series", async () => {
    const splitHere = { kind: "series_changed", message: "not deleted", splitHere: true };
    const scope = journaled(() => Promise.reject(splitHere), [{ draft: yoga(25), scope: "this" }]);
    const banners: string[] = [];
    createWatch({ unit: actionFailed, scope, fn: (text) => banners.push(text) });
    await allSettled(saveFx, { scope, params: { draft: { ...yoga(11), title: "Yoga at 8" }, scope: "following" } });
    await allSettled(deleteFx, { scope, params: { draft: yoga(25), scope: "this" } });
    expect(outcomes()).toEqual([["pending_delete", { outcome: "dropped_after_split" }]]);
    expect(banners).toHaveLength(1);
  });

  it("does not count a series this app split itself from a later day", async () => {
    const scope = journaled(async () => ({ seriesChanged: true }), [{ draft: yoga(10), scope: "following" }]);
    await allSettled(saveFx, { scope, params: { draft: { ...yoga(18), title: "Yoga at 8" }, scope: "following" } });
    await allSettled(deleteFx, { scope, params: { draft: yoga(10), scope: "following" } });
    expect(outcomes()).toEqual([]);
  });

  it("counts a change met by a deletion chosen after this app's own trim of a later day", async () => {
    let answer: unknown;
    const scope = journaled(async () => answer);
    await allSettled(deleteFx, { scope, params: { draft: yoga(18), scope: "following" } });
    answer = { seriesChanged: true };
    await allSettled(deleteFx, { scope, params: { draft: yoga(10), scope: "following" } });
    expect(outcomes()).toEqual([["pending_delete", { outcome: "sent_to_changed_series" }]]);
  });

  it("counts a change met by a deletion chosen after this app's own split of a later day", async () => {
    const scope = journaled(async () => ({ seriesChanged: true }));
    await allSettled(saveFx, { scope, params: { draft: { ...yoga(18), title: "Yoga at 8" }, scope: "following" } });
    await allSettled(deleteFx, { scope, params: { draft: yoga(10), scope: "following" } });
    expect(outcomes()).toEqual([["pending_delete", { outcome: "sent_to_changed_series" }]]);
  });
});

describe("usage statistics: the first load of the calendar", () => {
  const calendars = [{ id: "me@example.com\u0000primary", name: "Me" }] as Calendar[];
  const range = { start: new Date("2026-11-09"), end: new Date("2026-11-16") };
  const loading = (result: { failed: string[]; lost: boolean }) =>
    fork({ handlers: [[fetchEventsFx, async ({ id }: { id: number }) => ({ events: [], ...result, id })]] });
  const load = (scope: ReturnType<typeof loading>, list = calendars) =>
    allSettled(fetchEventsFx, { scope, params: { calendars: list, range, id: 1 } });

  it("does not count the preview as the first successful load of the account", async () => {
    const scope = loading({ failed: [], lost: false });
    await load(scope, [{ ...calendars[0], id: "demo\u0000sample", account: "demo" }]);
    expect(track).not.toHaveBeenCalled();
    await load(scope);
    expect(track.mock.calls).toEqual([["calendar_loaded", {}]]);
  });

  it("does not count a load with no calendars to read", async () => {
    const scope = loading({ failed: [], lost: false });
    await load(scope, []);
    expect(track).not.toHaveBeenCalled();
  });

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

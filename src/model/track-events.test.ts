import { allSettled, fork } from "effector";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { googleThatKeeps } from "@/shared/api/memory.test-utils";
import { mineOn } from "@/shared/api/mine.test-utils";
import type { AppError, Calendar, CalendarEvent, EventDraft } from "@/shared/api/types";

const track = vi.hoisted(() => vi.fn());
vi.mock("@/shared/telemetry", async (real) => ({ ...(await real<object>()), track }));
const googleRequest = vi.hoisted(() => vi.fn());
const disk = new Map<string, string>();
const mineWrite = vi.fn(mineOn(disk).mineWrite);
vi.mock("@/shared/api/bridge", async (real) => ({ ...(await real<object>()), googleRequest, mineWrite }));
vi.mock("@/shared/api/bus", async (real) => ({ ...(await real<object>()), broadcast: vi.fn() }));

const { $status } = await import("./auth");
const { deleteClicked, eventMoved, eventOpened, eventPatched, moveFx, patchFx, saveFx } = await import("./editor");
const { fromEvent } = await import("./event-draft");
const { quickCreateFx } = await import("./quick");
const { $events, $loadedEvents, fetchEventsFx } = await import("./events");
await import("./deletions-send");
const { undoClicked, undoDismissed, undoTimerFx } = await import("./undo-bar");
const { restoreMoveFx } = await import("./undo-move");
const { toCalendarEvent } = await import("@/shared/api/google-events");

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

let google: ReturnType<typeof googleThatKeeps>;
beforeEach(() => {
  track.mockReset();
  mineWrite.mockClear();
  disk.clear();
  google = googleThatKeeps();
  googleRequest.mockReset().mockImplementation(google.request);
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

const CAL = "me@example.com\u0000primary";
const DENTIST = {
  id: "e1",
  summary: "Dentist",
  start: { dateTime: "2026-11-11T16:00:00+01:00" },
  end: { dateTime: "2026-11-11T16:45:00+01:00" },
  organizer: { email: "me@example.com", self: true },
};
const dentist = toCalendarEvent(CAL, DENTIST) as CalendarEvent;

it("an example deleted, with Undo or without it, writes nothing to the disk", async () => {
  google.calendars[CAL] = [DENTIST];
  const SAMPLE = "demo\u0000sample";
  google.calendars[SAMPLE] = [DENTIST];
  const demo = toCalendarEvent(SAMPLE, DENTIST) as CalendarEvent;
  const scope = fork({ values: [[$loadedEvents, [demo]]], handlers: [[undoTimerFx, () => -1]] });
  const remove = async () => {
    await allSettled(eventOpened, { scope, params: demo });
    await allSettled(deleteClicked, { scope });
    expect(scope.getState($events)).toEqual([]);
  };
  await remove();
  await allSettled(undoClicked, { scope });
  expect(scope.getState($events)).toEqual([demo]);
  await remove();
  await allSettled(undoDismissed, { scope });
  expect(google.writes).toEqual(["DELETE e1"]);
  expect(google.calendars[SAMPLE]).toEqual([]);
  expect(mineWrite).not.toHaveBeenCalled();
  // nobody is signed in: a deletion of a real account asks nothing of it
  await allSettled($loadedEvents, { scope, params: [dentist] });
  await allSettled(eventOpened, { scope, params: dentist });
  await allSettled(deleteClicked, { scope });
  await allSettled(undoDismissed, { scope });
  expect(new Set(googleRequest.mock.calls.map(([account]) => account))).toEqual(new Set(["demo"]));
  expect(google.calendars[CAL]).toEqual([DENTIST]);
});

const editing = () => {
  google.calendars[CAL] = [DENTIST];
  return fork({
    values: [[$status, { clientSource: "file" as const, accounts: [{ email: "me@example.com", signedIn: true, features: [] }] }], [$loadedEvents, [dentist]]],
    handlers: [
      [saveFx, async () => {}],
      [moveFx, async () => {}],
      [patchFx, async () => {}],
      [restoreMoveFx, async () => {}],
      [undoTimerFx, () => -1],
    ],
  });
};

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

  it("does not count a deletion that Google refused, or that got no answer", async () => {
    const answers: AppError[] = [{ kind: "google", status: 403, message: "403" }, { kind: "network", message: "offline" }];
    for (const answer of answers) {
      google.onTheWay = () => {
        throw answer;
      };
      const scope = editing();
      await remove(scope);
      await allSettled(undoDismissed, { scope });
    }
    expect(google.writes).toEqual(["DELETE e1", "DELETE e1"]);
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

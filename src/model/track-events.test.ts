import { allSettled, fork } from "effector";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EventDraft } from "../shared/api/types";

const track = vi.hoisted(() => vi.fn());
vi.mock("../shared/telemetry", async (real) => ({ ...(await real<object>()), track }));
vi.mock("../shared/api/bus", async (real) => ({ ...(await real<object>()), broadcast: vi.fn() }));

const { saveFx } = await import("./editor");
const { quickCreateFx } = await import("./quick");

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

  it("does not count a saved change of an existing event", async () => {
    await allSettled(saveFx, { scope: saved(), params: { draft: { ...draft, id: "e1" }, scope: "this" } });
    expect(track).not.toHaveBeenCalled();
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

// Quit in the tray menu: a page answers once its changes have reached Google
import { beforeEach, describe, expect, it, vi } from "vitest";
import { moveEvent, saveEvent } from "./event-save";
import { answerQuit } from "./quit";
import { calendarRef } from "./ref";
import { createTask, patchTask, type Task } from "./tasks";
import type { AppError, EventDraft } from "./types";

const mocks = vi.hoisted(() => ({ google: vi.fn(), invoke: vi.fn(async () => undefined), asked: undefined as (() => void) | undefined }));
vi.mock("./bridge", async (original) => ({ ...(await original<typeof import("./bridge")>()), googleRequest: mocks.google }));
vi.mock("./invoke", () => ({ inTauri: true, invoke: mocks.invoke }));
vi.mock("./bus", async (original) => ({
  ...(await original<typeof import("./bus")>()),
  subscribe: (name: string, handler: () => void) => {
    if (name === "quit-asked") mocks.asked = handler;
    return () => {};
  },
}));

const OFFLINE: AppError = { kind: "network", message: "offline" };
const task: Task = { key: "me@x\u0000list\u0000t", id: "t", listId: "me@x\u0000list", account: "me@x", title: "Bank", completed: false, position: "1" };
const event: EventDraft = {
  calendarId: calendarRef("me@x", "primary"), title: "Lunch", allDay: false, startDate: "2026-11-04", startTime: "09:00", endDate: "2026-11-04", endTime: "10:00",
  timeZone: "UTC", location: "", description: "", recurrence: [],
};
const settle = () => new Promise((done) => setTimeout(done));

/** the answers of Google wait for the test */
let waiting: { answer: () => void; fail: () => void }[];
beforeEach(() => {
  waiting = [];
  mocks.invoke.mockClear();
  mocks.google.mockReset().mockImplementation(() => new Promise((done, fail) => waiting.push({ answer: () => done({ id: "e" }), fail: () => fail(OFFLINE) })));
  answerQuit();
});
const quit = async () => {
  mocks.asked?.();
  await settle();
};
const answers = () => mocks.invoke.mock.calls;

describe("a quit", () => {
  it("is answered at once when nothing waits", async () => {
    await quit();
    expect(answers()).toEqual([["quit_ready"]]);
  });

  it.each(["answer", "fail"] as const)("waits for the second of two quick changes, the first one ends with %s", async (end) => {
    void patchTask(task, { completed: true }).catch(() => {});
    void patchTask(task, { completed: false });
    await quit();
    expect([mocks.google.mock.calls.length, answers()]).toEqual([1, []]);
    waiting[0][end]();
    await settle();
    expect([mocks.google.mock.calls.length, answers()]).toEqual([2, []]);
    waiting[1].answer();
    await settle();
    expect(answers()).toEqual([["quit_ready"]]);
  });

  it.each([
    ["a new event", () => saveEvent(event)],
    ["a new task", () => createTask({ id: "me@x\u0000list", googleId: "list", account: "me@x", title: "My Tasks" }, { title: "Bank" })],
    ["a moved event", () => moveEvent({ ...event, id: "e" })],
  ])("waits for %s on its way", async (_, change) => {
    void change().catch(() => {});
    await quit();
    expect(answers()).toEqual([]);
    waiting[0].answer();
    await settle();
    expect(answers()).toEqual([["quit_ready"]]);
  });

  it("two new events go at once, none waits for the other", async () => {
    void saveEvent(event);
    void saveEvent(event);
    await quit();
    expect(waiting).toHaveLength(2);
    waiting[0].answer();
    await settle();
    expect(answers()).toEqual([]);
    waiting[1].answer();
    await settle();
    expect(answers()).toEqual([["quit_ready"]]);
  });
});

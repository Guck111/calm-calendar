// Two changes of one event, or of one task, reach Google in the order the person made them
import { beforeEach, describe, expect, it, vi } from "vitest";
import { respondToEvent } from "./attendance";
import { deleteNow } from "./deletion-send.test-utils";
import { moveEvent, patchEvent, saveEditedEvent, saveEvent } from "./event-save";
import { bodyBaseline } from "./google-events";
import { calendarRef } from "./ref";
import { clearCompleted, deleteTask, moveTask, patchTask, taskKey, type Task } from "./tasks";
import { forgetMovesOfOthers } from "./write-queue";
import type { AppError, CalendarEvent, EventDraft, MeetingCopy } from "./types";

const googleRequest = vi.hoisted(() => vi.fn());
vi.mock("./bridge", async (original) => ({ ...(await original<typeof import("./bridge")>()), googleRequest }));

const ME = "me@x";
const PRIMARY = calendarRef(ME, "primary");
const TIMEOUT: AppError = { kind: "timeout", message: "no answer" };

type Request = [account: string, method: string, path: string, query?: Record<string, string>, body?: Record<string, unknown>];
const requests = () => googleRequest.mock.calls as Request[];
const writes = () => requests().filter(([, method]) => method !== "GET").map(([, method, path]) => `${method} ${decodeURIComponent(path.split("/").slice(-1)[0])}`);

const SERIES = { id: "s", start: { dateTime: "2026-11-02T09:00:00Z", timeZone: "UTC" }, end: { dateTime: "2026-11-02T10:00:00Z", timeZone: "UTC" }, recurrence: ["RRULE:FREQ=DAILY"] };
const answer = async (_account: string, method: string, path: string) => {
  const id = path.split("/").at(-1) as string;
  if (method !== "GET") return { id: "e" };
  if (id === "s") return SERIES;
  const [, day] = /^s_202611(\d\d)T/.exec(id) ?? [];
  return { id, ...(day ? { recurringEventId: "s", originalStartTime: { dateTime: `2026-11-${day}T09:00:00Z` } } : {}) };
};

/** the first request gets no answer until it is let go */
const holdFirst = () => {
  let answered!: (value: unknown) => void;
  let failed!: (e: AppError) => void;
  googleRequest.mockImplementationOnce((...asked: [string, string, string]) => new Promise((resolve, reject) => {
    answered = () => resolve(answer(...asked));
    failed = reject;
  }));
  return { answer: () => answered(undefined), fail: () => failed(TIMEOUT) };
};
const settle = () => new Promise((done) => setTimeout(done));

beforeEach(() => {
  forgetMovesOfOthers([]);
  googleRequest.mockReset();
  googleRequest.mockImplementation(answer);
});

const draftOf = (over: Partial<EventDraft> & { id: string }): EventDraft & { id: string } => {
  const opened = {
    calendarId: PRIMARY, title: "Dentist", allDay: false, startDate: "2026-11-04", startTime: "09:00", endDate: "2026-11-04", endTime: "10:00",
    timeZone: "UTC", location: "", description: "", recurrence: [], ...over,
  };
  return { ...opened, baseline: bodyBaseline(opened) };
};

type Kinds = Record<string, () => Promise<unknown>>;
const kindsOf = (day: Partial<EventDraft> & { id: string }): Kinds => {
  const opened = draftOf(day);
  const changed = { ...opened, title: "Dentist, room 5" };
  const invitation = { ...opened, start: new Date("2026-11-04T09:00:00Z"), attendees: [{ email: ME, self: true }] } as unknown as CalendarEvent;
  return {
    "a drag": () => moveEvent({ ...opened, startTime: "11:00", endTime: "12:00" }),
    "a color by Ctrl+K": () => patchEvent({ ...opened, colorId: "5" }, ["colorId"]),
    "a save of the form": () => saveEditedEvent(changed),
    "an answer to the invitation": () => respondToEvent(invitation, "accepted"),
    "a deletion": () => deleteNow(opened, "this"),
  };
};
const pairsOf = (first: Kinds, second = first) =>
  Object.entries(first).flatMap(([a, runFirst]) => Object.entries(second).map(([b, runSecond]) => [a, b, runFirst, runSecond] as const));

const inOrder = async (runFirst: () => Promise<unknown>, runSecond: () => Promise<unknown>, fails: boolean) => {
  await runSecond();
  const alone = writes();
  googleRequest.mockClear();

  const held = holdFirst();
  const first = runFirst().catch((e: AppError) => e.kind);
  const second = runSecond();
  await settle();
  const whileHeld = requests().length;
  if (fails) held.fail();
  else held.answer();
  const [outcome] = await Promise.all([first, second]);
  expect(whileHeld).toBe(1);
  expect(typeof outcome === "string" ? outcome : "done").toBe(fails ? "timeout" : "done");
  expect(writes().slice(-alone.length)).toEqual(alone);
};

describe("an event: while the first change has no answer, the second is not sent", () => {
  const single = kindsOf({ id: "e" });
  it.each(pairsOf(single))("%s, then %s", (_a, _b, first, second) => inOrder(first, second, false));
  it.each(pairsOf(single))("%s that fails, then %s, which goes all the same", (_a, _b, first, second) => inOrder(first, second, true));

  const day = { id: "s_20261104T090000Z", recurringEventId: "s", originalStart: { dateTime: "2026-11-04T09:00:00Z", timeZone: "UTC" } };
  const ofDay = kindsOf(day);
  const following: Kinds = {
    "\"This and following\"": () => saveEvent({ ...draftOf(day), title: "Dentist, room 5" }, "following"),
    "a deletion of this and following": () => deleteNow(draftOf(day), "following"),
  };
  it.each([...pairsOf(ofDay), ...pairsOf(ofDay, following), ...pairsOf(following, ofDay)])("a day of a series: %s, then %s", (_a, _b, first, second) =>
    inOrder(first, second, false));

  it("another day of the series dragged at once goes right after the first, another event without waiting", async () => {
    const held = holdFirst();
    const first = ofDay["a drag"]();
    await settle();
    const second = kindsOf({ ...day, id: "s_20261105T090000Z" })["a drag"]();
    await single["a drag"]();
    expect(writes()).toEqual(["PATCH s_20261104T090000Z", "PATCH e"]);
    held.answer();
    await Promise.all([first, second]);
    expect(writes()).toEqual(["PATCH s_20261104T090000Z", "PATCH e", "PATCH s_20261105T090000Z"]);
  });

  it("an event of a calendar two accounts have waits for its change made from the other account", async () => {
    const held = holdFirst();
    const drags = [ME, "work@x"].map((account) => moveEvent({ ...draftOf({ id: "e" }), calendarId: calendarRef(account, "team@group.calendar.google.com") }));
    await settle();
    expect(writes()).toHaveLength(1);
    held.answer();
    await Promise.all(drags);
    expect(requests().map(([account]) => account)).toEqual([ME, "work@x"]);
  });

  it("a change made alone takes one request and waits for nothing; a deletion first reads what it deletes", async () => {
    for (const [kind, change] of Object.entries(single)) {
      googleRequest.mockClear();
      await change();
      expect(requests().map(([, method]) => method === "GET")).toEqual(kind === "a deletion" ? [true, false] : [false]);
    }
  });

  it("a deletion of a meeting waits until its changed Do not disturb mark has reached its copy", async () => {
    const copy = { calendarId: calendarRef("work@x", "office"), id: "copy", own: true, attendance: "possible" } as unknown as MeetingCopy;
    const meeting = { ...draftOf({ id: "e" }), alsoIn: [copy] };
    let marked!: () => void;
    googleRequest.mockImplementation(async (_account: string, method: string, path: string) => {
      if (method === "PATCH" && path.endsWith("/copy")) await new Promise<void>((done) => (marked = done));
      return answer(_account, method, path);
    });
    const saved = saveEditedEvent({ ...meeting, remindInQuiet: true });
    await settle();
    const deleted = deleteNow(meeting, "this");
    await settle();
    expect(writes()).toEqual(["PATCH e", "PATCH copy"]);
    marked();
    await Promise.all([saved, deleted]);
    expect(writes()).toEqual(["PATCH e", "PATCH copy", "DELETE e", "DELETE copy"]);
  });
});

describe("a task: while the first change has no answer, the second is not sent", () => {
  const LIST = calendarRef(ME, "list");
  const task: Task = { key: taskKey(LIST, "t"), id: "t", listId: LIST, account: ME, title: "Call the bank", completed: false, position: "1" };
  const kinds: Kinds = {
    "a tick": () => patchTask(task, { completed: true }),
    "a new title": () => patchTask(task, { title: "Call the bank today" }),
    "a move under another task": () => moveTask(task, { parent: "p" }),
    "a deletion": () => deleteTask(task),
    "a clearing of the completed ones": () => clearCompleted([task]),
  };
  it.each(pairsOf(kinds))("%s, then %s", (_a, _b, first, second) => inOrder(first, second, false));
  it.each(pairsOf(kinds))("%s that fails, then %s, which goes all the same", (_a, _b, first, second) => inOrder(first, second, true));
});

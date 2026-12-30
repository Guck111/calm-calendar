// @vitest-environment jsdom
// Quit in the tray menu: a page answers once its changes have reached Google
import { allSettled, fork } from "effector";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fetchStatusFx } from "@/model/auth";
import { deleteClicked, draftChanged, draftOpened, eventOpened, scopeChosen } from "@/model/editor";
import { $taskLists, $tasks } from "@/model/tasks";
import { taskChanged, taskMoved } from "@/model/tasks-changes";
import { deletionChosen, deletionTakenBack } from "@/model/deletions";
import "@/model/deletions-send";
import { $undo, undoClicked } from "@/model/undo-bar";
import { saveRequested, shareAnswered, uploadClicked } from "@/model/upload";
import { nextTask } from "@/shared/lib/slices";
import { moveEvent, saveEvent } from "./event-save";
import { answerQuit } from "./quit";
import { calendarRef } from "./ref";
import { clearCompleted, createTask, patchTask, type Task } from "./tasks";
import type { AppError, CalendarEvent, EventDraft } from "./types";

const mocks = vi.hoisted(() => ({ google: vi.fn(), invoke: vi.fn(async (_command: string) => undefined), asked: undefined as (() => void) | undefined }));
vi.mock("./bridge", async (original) => ({ ...(await original<typeof import("./bridge")>()), googleRequest: mocks.google, pickAndUpload: async () => ({ id: "f1", name: "Report.pdf", web_view_link: "https://drive.google.com/file/d/f1/view" }) }));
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
/** the pages answer Quit a task or two after the last change, by the same clock */
const settle = async () => {
  for (let i = 0; i < 4; i++) await nextTask();
  await new Promise((done) => setTimeout(done));
};

/** the answers of Google wait for the test */
const SERIES = { id: "s", recurrence: ["RRULE:FREQ=DAILY"], start: { dateTime: "2026-11-03T09:00:00Z", timeZone: "UTC" } };
const answerTo = (method: string, id: string) => {
  if (method !== "GET") return { id: "e" };
  return id === "s" ? SERIES : { id, ...(id.startsWith("s_") ? { recurringEventId: "s" } : {}) };
};
let waiting: { answer: () => void; fail: () => void }[];
beforeEach(() => {
  waiting = [];
  mocks.invoke.mockClear();
  mocks.google.mockReset().mockImplementation((_account: string, method: string, path: string) =>
    new Promise((done, fail) => waiting.push({ answer: () => done(answerTo(method, path.split("/").at(-1) as string)), fail: () => fail(OFFLINE) })));
  answerQuit();
});
const quit = async () => {
  mocks.asked?.();
  await settle();
};
const answers = () => mocks.invoke.mock.calls.filter(([command]) => command === "quit_ready");
const sent = () => mocks.google.mock.calls.filter(([, method]) => method !== "GET").map(([, method, path]) => `${method} ${path.split("/").slice(-2).join("/")}`);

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

  it("waits for all the completed tasks that are deleted one by one", async () => {
    void clearCompleted(["a", "b", "c"].map((id) => ({ ...task, id, completed: true })));
    await quit();
    for (const [i, { length }] of [[0, waiting], [1, waiting], [2, waiting]] as const) {
      expect([length, answers()]).toEqual([i + 1, []]);
      waiting[i].answer();
      await settle();
    }
    expect(answers()).toEqual([["quit_ready"]]);
  });

  it("waits for the move of a task that waits for its new title", async () => {
    const above = { ...task, key: `${task.listId}\u0000above`, id: "above", position: "0" };
    const scope = fork({ values: [[$tasks, [above, task]], [$taskLists, [{ id: task.listId, googleId: "list", account: "me@x", title: "My Tasks" }]]] });
    void allSettled(taskChanged, { scope, params: { key: task.key, changes: { title: "Bank today" } } });
    void allSettled(taskMoved, { scope, params: { key: task.key, to: "in" } });
    await quit();
    expect([waiting.length, answers()]).toEqual([1, []]);
    waiting[0].answer();
    await settle();
    expect([mocks.google.mock.calls.map(([, method]) => method), answers()]).toEqual([["PATCH", "POST"], []]);
    waiting[1].answer();
    await settle();
    expect(answers()).toEqual([["quit_ready"]]);
  });

  describe("while the bar offers to undo a deletion", () => {
    const lunch: CalendarEvent = {
      key: "me@x\u0000primary\u0000lunch", id: "lunch", calendarId: event.calendarId, account: "me@x", title: "Lunch", allDay: false,
      start: new Date(2026, 10, 4, 9), end: new Date(2026, 10, 4, 10),
    } as CalendarEvent;
    const day = { ...lunch, key: "me@x\u0000primary\u0000s_2", id: "s_2", recurringEventId: "s", originalStart: { dateTime: "2026-11-04T09:00:00Z" } } as CalendarEvent;
    const remove = async (shown: CalendarEvent) => {
      fetchStatusFx.use(async () => ({ clientSource: "file", accounts: [{ email: "me@x", signedIn: true, features: [] }] }));
      await fetchStatusFx();
      waiting.splice(0);
      mocks.google.mockClear();
      eventOpened(shown);
      deleteClicked();
      if (shown.recurringEventId) scopeChosen("this");
      await settle();
      expect([$undo.getState()?.kind, sent()]).toEqual(["deleted", []]);
    };

    it.each([["an event", lunch, "DELETE events/lunch"], ["a day of a series", day, "DELETE events/s_2"]])("sends the deletion of %s and waits for it", async (_, shown, request) => {
      await remove(shown);
      await quit();
      while (!sent().length) {
        expect(answers()).toEqual([]);
        waiting.splice(0).forEach(({ answer }) => answer());
        await settle();
      }
      expect([$undo.getState(), sent(), answers()]).toEqual([null, [request], []]);
      waiting.splice(0).forEach(({ answer }) => answer());
      await settle();
      expect([sent(), answers()]).toEqual([[request], [["quit_ready"]]]);
    });

    it("leaves an event taken back by Undo in Google", async () => {
      await remove(lunch);
      undoClicked();
      await quit();
      expect([sent(), answers()]).toEqual([[], [["quit_ready"]]]);
    });
  });

  it("waits until the guests have access to the file of an event saved before", async () => {
    draftOpened({ ...event, guests: [{ email: "ann@x" }, { email: "bob@x" }], attachments: [] });
    uploadClicked();
    await settle();
    draftChanged({ title: "Planning" });
    saveRequested();
    shareAnswered(true);
    await quit();
    for (const requests of [["events"], ["permissions"], ["permissions"]]) {
      expect([waiting.length, sent().slice(-1).map((r) => r.split("/")[1]), answers()]).toEqual([1, requests, []]);
      waiting.splice(0).forEach(({ answer }) => answer());
      await settle();
    }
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

  it("tries once more to write what the disk did not take: an event taken back must not go at the next start", async () => {
    const id = "taken-back";
    deletionChosen({ id, kind: "delete", scope: "this", before: { title: "Lunch", from: { at: Date.UTC(2026, 10, 4, 9) } }, copies: [{ calendarId: calendarRef("me@x", "primary"), id: "e", state: "waiting" }] });
    await settle();
    mocks.invoke.mockImplementation(async (command: string) => {
      if (command === "mine_write") throw { kind: "not_saved", message: "13" };
      return undefined;
    });
    deletionTakenBack(id);
    await settle();
    let written!: () => void;
    mocks.invoke.mockClear().mockImplementation(async (command: string) => (command === "mine_write" ? new Promise<undefined>((done) => (written = () => done(undefined))) : undefined));
    await quit();
    expect([mocks.invoke.mock.calls, answers()]).toEqual([[["mine_write", { put: [], remove: [id] }]], []]);
    written();
    await settle();
    expect(answers()).toHaveLength(1);
    mocks.invoke.mockImplementation(async () => undefined);
  });
});

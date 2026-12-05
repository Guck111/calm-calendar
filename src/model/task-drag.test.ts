import { allSettled, fork, type Scope } from "effector";
import { describe, expect, it } from "vitest";
import type { Task, TaskList } from "../shared/api/tasks";
import type { Account, Calendar, EventDraft } from "../shared/api/types";
import { t } from "../shared/i18n";
import type { Drop } from "../shared/lib/task-drop";
import { fetchStatusFx } from "./auth";
import { fetchCalendarsFx } from "./calendars";
import { $actionError, actionFailed, fetchEventsFx } from "./events";
import { $taskDrag, scheduleTaskFx, taskDragCancelled, taskDragMoved, taskDragStarted, taskDropped } from "./task-drag";
import { $tasks, fetchTasksFx, patchTaskFx } from "./tasks";

const ME = "me@gmail.com";
const me: Account = { email: ME, signedIn: true, features: ["tasks"] };
const mine: TaskList = { id: "mine", googleId: "mine", account: ME, title: "My Tasks" };
const tap: Task = { key: "mine\u0000tap", id: "tap", listId: "mine", account: ME, title: "Fix the tap", completed: false, position: "1" };
const bank: Task = { ...tap, key: "mine\u0000bank", id: "bank", title: "Call the bank", due: "2026-11-09" };
const personal = { id: "personal", googleId: ME, account: ME, name: "Personal", accessRole: "owner", primary: true, selected: true } as Calendar;

type Sent = { patches: unknown[]; drafts: EventDraft[]; reloads: number };

const started = async (calendars: Calendar[] = [personal], schedule?: () => Promise<void>): Promise<{ scope: Scope; sent: Sent }> => {
  const sent: Sent = { patches: [], drafts: [], reloads: 0 };
  const scope = fork({
    handlers: [
      [fetchStatusFx, async () => ({ clientSource: "file" as const, accounts: [me] })],
      [fetchCalendarsFx, async () => ({ calendars, failed: [], lost: [] })],
      [fetchEventsFx, async ({ id }: { id: number }) => (sent.reloads++, { events: [], failed: [], lost: false, id })],
      [fetchTasksFx, async ({ id }: { id: number }) => ({ lists: [mine], tasks: [tap, bank], failed: [], id })],
      [patchTaskFx, async ({ task, changes }: { task: Task; changes: object }) => (sent.patches.push(changes), { ...task, ...changes })],
      [scheduleTaskFx, schedule ?? (async ({ draft }: { draft: EventDraft }) => void sent.drafts.push(draft))],
    ] as Parameters<typeof fork>[0] extends { handlers?: infer H } | undefined ? H : never,
  });
  await allSettled(fetchStatusFx, { scope });
  sent.reloads = 0;
  return { scope, sent };
};

const drag = async (scope: Scope, task: Task, drop: Drop | null) => {
  await allSettled(taskDragStarted, { scope, params: task });
  await allSettled(taskDragMoved, { scope, params: { x: 10, y: 20, drop } });
};

describe("dragging a task", () => {
  it("is on the way from the first move until it is dropped", async () => {
    const { scope } = await started();
    expect(scope.getState($taskDrag)).toBeNull();
    await drag(scope, tap, { kind: "day", day: "2026-11-12" });
    expect(scope.getState($taskDrag)).toEqual({ task: tap, x: 10, y: 20, drop: { kind: "day", day: "2026-11-12" } });
    await allSettled(taskDropped, { scope });
    expect(scope.getState($taskDrag)).toBeNull();
  });

  it("onto a day gives the task that day", async () => {
    const { scope, sent } = await started();
    await drag(scope, tap, { kind: "day", day: "2026-11-12" });
    await allSettled(taskDropped, { scope });
    expect(sent.patches).toEqual([{ due: "2026-11-12" }]);
    expect(scope.getState($tasks).find((x) => x.id === "tap")?.due).toBe("2026-11-12");
    expect(sent.drafts).toEqual([]);
  });

  it("back onto its own day, outside every day, or cancelled changes nothing", async () => {
    const { scope, sent } = await started();
    await drag(scope, bank, { kind: "day", day: "2026-11-09" });
    await allSettled(taskDropped, { scope });
    await drag(scope, bank, null);
    await allSettled(taskDropped, { scope });
    await drag(scope, bank, { kind: "day", day: "2026-11-12" });
    await allSettled(taskDragCancelled, { scope });
    await allSettled(taskDropped, { scope });
    expect(sent.patches).toEqual([]);
    expect(sent.drafts).toEqual([]);
    expect(scope.getState($taskDrag)).toBeNull();
  });

  it("into the time grid makes an hour-long event in the account's main calendar and gives the task that day", async () => {
    const { scope, sent } = await started();
    await drag(scope, tap, { kind: "time", day: "2026-11-11", minutes: 14 * 60 });
    await allSettled(taskDropped, { scope });
    expect(sent.drafts).toHaveLength(1);
    expect(sent.drafts[0]).toMatchObject({
      calendarId: "personal",
      title: "Fix the tap",
      startDate: "2026-11-11",
      startTime: "14:00",
      endTime: "15:00",
    });
    expect(sent.patches).toEqual([{ due: "2026-11-11" }]);
    // the new event is read from Google
    expect(sent.reloads).toBe(1);
  });

  it("when the event cannot be created the task keeps its day and the reason is shown", async () => {
    const { scope, sent } = await started([personal], () => Promise.reject({ kind: "network", message: "Can't reach Google" }));
    await allSettled(actionFailed, { scope, params: "Couldn't move the event: Offline" });
    await drag(scope, bank, { kind: "time", day: "2026-11-11", minutes: 600 });
    await allSettled(taskDropped, { scope });
    expect(sent.patches).toEqual([]);
    expect(scope.getState($tasks).find((x) => x.id === "bank")?.due).toBe("2026-11-09");
    expect(scope.getState($actionError)).toBe(`${t.errors.createFailed}: Can't reach Google`);
  });

  it("the day the app gives the task once its event is made keeps an error that came meanwhile", async () => {
    let made!: () => void;
    const { scope, sent } = await started([personal], () => new Promise<void>((ok) => (made = ok)));
    await drag(scope, tap, { kind: "time", day: "2026-11-11", minutes: 600 });
    const dropping = allSettled(taskDropped, { scope });
    await new Promise((done) => setTimeout(done, 0));
    void allSettled(actionFailed, { scope, params: "Couldn't save the task: Google returned error 400" });
    made();
    await dropping;
    expect(sent.patches).toEqual([{ due: "2026-11-11" }]);
    expect(scope.getState($actionError)).toBe("Couldn't save the task: Google returned error 400");
  });

  it("an account with no calendar to write to gets an explanation instead of an event", async () => {
    const { scope, sent } = await started([{ ...personal, accessRole: "reader" }]);
    await allSettled(actionFailed, { scope, params: "Couldn't move the event: Offline" });
    await drag(scope, tap, { kind: "time", day: "2026-11-11", minutes: 600 });
    await allSettled(taskDropped, { scope });
    expect(sent.drafts).toEqual([]);
    expect(sent.patches).toEqual([]);
    expect(scope.getState($actionError)).toBe(t.tasks.noCalendar);
  });
});

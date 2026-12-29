// Every action the person starts on events and tasks takes the error of the previous one out of the bar when it starts
import { allSettled, fork, type Effect, type EventCallable, type Scope } from "effector";
import { describe, expect, it } from "vitest";
import { moveFx, patchFx, rsvpFx, saveFx } from "./editor";
import { $actionError, actionFailed } from "./events";
import { quickCreateFx } from "./quick";
import { $tasks } from "./tasks";
import { completedCleared, taskChanged, taskCreated, taskDeleted, taskMoved, taskToggled } from "./tasks-changes";
import type { Task } from "@/shared/api/tasks";
import { restoreMoveFx } from "./undo-move";
import "./tasks-reading";
import "./tasks-shared";

const actions = {
  saveFx,
  moveFx,
  patchFx,
  rsvpFx,
  restoreMoveFx,
  quickCreateFx,
} as unknown as Record<string, Effect<void, unknown, unknown>>;

const sent =
  <T>(event: EventCallable<T>, params: T) =>
  (scope: Scope) =>
    allSettled(event, { scope, params });

const bank: Task = { key: "mine\u0000bank", id: "bank", listId: "mine", account: "me@x", title: "Call the bank", completed: false, position: "1" };
const withBank = () => fork({ values: [[$tasks, [bank]]] });
const nextTurn = () => new Promise((done) => setTimeout(done, 0));

const taskActions = [
  ["ticking a task", sent(taskToggled, bank.key)],
  ["changing a task", sent(taskChanged, { key: bank.key, changes: { title: "Bank" } })],
  ["adding a task", sent(taskCreated, { listId: "mine", title: "Bank" })],
  ["moving a task under the one above", sent(taskMoved, { key: bank.key, to: "in" as const })],
  ["deleting a task", sent(taskDeleted, bank.key)],
  ["clearing the completed tasks of a list", sent(completedCleared, "mine")],
] as const;

describe("an action that starts", () => {
  it.each(Object.keys(actions))("%s takes the previous action error out of the bar", async (name) => {
    const fx = actions[name];
    const scope = fork({ handlers: [[fx, () => new Promise(() => {})]] });
    await allSettled(actionFailed, { scope, params: "Couldn't delete the event" });
    void allSettled(fx, { scope });
    await Promise.resolve();
    expect(scope.getState($actionError)).toBeNull();
  });

  it.each(taskActions)("%s takes the previous action error out of the bar", async (_, send) => {
    const scope = withBank();
    await allSettled(actionFailed, { scope, params: "Couldn't save the task" });
    void send(scope);
    await nextTurn();
    expect(scope.getState($actionError)).toBeNull();
  });

  it("leaving an open task without a change keeps the previous action error", async () => {
    const scope = withBank();
    await allSettled(actionFailed, { scope, params: "Couldn't delete the event" });
    await allSettled(taskChanged, { scope, params: { key: bank.key, changes: { title: "Call the bank", notes: "", due: null } } });
    expect(scope.getState($actionError)).toBe("Couldn't delete the event");
  });
});

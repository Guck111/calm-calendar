// Every action the person starts on events and tasks takes the error of the previous one out of the bar when it starts
import { allSettled, fork, type Effect, type EventCallable, type Scope } from "effector";
import { describe, expect, it } from "vitest";
import { moveFx, patchFx, rsvpFx, saveFx } from "./editor";
import { $actionError, actionFailed } from "./events";
import { quickCreateFx } from "./quick";
import { completedCleared, taskChanged, taskCreated, taskDeleted, taskMoved, taskToggled } from "./tasks";
import { restoreMoveFx } from "./undo";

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

const taskActions = [
  ["ticking", sent(taskToggled, "mine\u0000bank")],
  ["changing", sent(taskChanged, { key: "mine\u0000bank", changes: { title: "Bank" } })],
  ["adding", sent(taskCreated, { listId: "mine", title: "Bank" })],
  ["moving", sent(taskMoved, { key: "mine\u0000bank", to: "in" as const })],
  ["deleting", sent(taskDeleted, "mine\u0000bank")],
  ["clearing the completed of a list,", sent(completedCleared, "mine")],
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

  it.each(taskActions)("%s a task takes the previous action error out of the bar", async (_, send) => {
    const scope = fork();
    await allSettled(actionFailed, { scope, params: "Couldn't save the task" });
    await send(scope);
    expect(scope.getState($actionError)).toBeNull();
  });
});

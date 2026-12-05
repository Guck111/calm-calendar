// Every action on events, tasks and files takes the error of the previous one out of the bar when it starts
import { allSettled, fork, type Effect } from "effector";
import { describe, expect, it } from "vitest";
import { deleteFx, moveFx, patchFx, rsvpFx, saveFx } from "./editor";
import { $actionError, actionFailed } from "./events";
import { clearCompletedFx, createTaskFx, deleteTaskFx, moveTaskFx, patchTaskFx } from "./tasks";
import { scheduleTaskFx } from "./task-drag";
import { restoreMoveFx } from "./undo";
import { shareFx } from "./upload";

const actions = {
  saveFx,
  deleteFx,
  moveFx,
  patchFx,
  rsvpFx,
  restoreMoveFx,
  patchTaskFx,
  createTaskFx,
  moveTaskFx,
  deleteTaskFx,
  clearCompletedFx,
  scheduleTaskFx,
  shareFx,
} as unknown as Record<string, Effect<void, unknown, unknown>>;

describe("an action that starts", () => {
  it.each(Object.keys(actions))("%s takes the previous action error out of the bar", async (name) => {
    const fx = actions[name];
    const scope = fork({ handlers: [[fx, () => new Promise(() => {})]] });
    await allSettled(actionFailed, { scope, params: "Couldn't delete the event" });
    void allSettled(fx, { scope });
    await Promise.resolve();
    expect(scope.getState($actionError)).toBeNull();
  });
});

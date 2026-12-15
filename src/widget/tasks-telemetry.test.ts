// @vitest-environment jsdom
import { allSettled, fork } from "effector";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Task } from "../shared/api/tasks";

const track = vi.hoisted(() => vi.fn());
vi.mock("../shared/telemetry", async (real) => ({ ...(await real<object>()), track }));
vi.mock("../shared/api/bus", async (real) => ({ ...(await real<object>()), broadcast: vi.fn() }));

const { completeTaskFx } = await import("./model");
await import("./tasks-telemetry");

const bank: Task = { key: "mine\u0000bank", id: "bank", listId: "mine", account: "me@gmail.com", title: "bank", completed: false, position: "1" };

beforeEach(() => {
  track.mockReset();
});

describe("usage statistics: a task ticked in the widget or the tray agenda", () => {
  it("counts the tick Google took, without anything from the task", async () => {
    await allSettled(completeTaskFx, { scope: fork({ handlers: [[completeTaskFx, async () => ({ ...bank, completed: true })]] }), params: bank });
    expect(track.mock.calls).toEqual([["task_completed", {}]]);
  });

  it("does not count a tick Google refused", async () => {
    const refused = () => Promise.reject({ kind: "google", message: "quota" });
    await allSettled(completeTaskFx, { scope: fork({ handlers: [[completeTaskFx, refused]] }), params: bank });
    expect(track).not.toHaveBeenCalled();
  });
});

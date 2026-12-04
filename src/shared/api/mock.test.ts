import { beforeEach, describe, expect, it, vi } from "vitest";

type RawTask = { id: string; parent?: string; position: string; status: string };

let mockInvoke: (cmd: string, args: Record<string, unknown>) => Promise<unknown>;

beforeEach(async () => {
  vi.resetModules();
  ({ mockInvoke } = await import("./mock"));
});

const request = async (method: string, path: string, query: [string, string][] = []) => {
  vi.useFakeTimers();
  const answer = mockInvoke("google_request", { account: "me@example.com", method, path, query });
  await vi.runAllTimersAsync();
  vi.useRealTimers();
  return answer;
};

const move = (id: string, place: [string, string][]) => request("POST", `/tasks/v1/lists/mine/tasks/${id}/move`, place);

const orderUnder = async (parent?: string) => {
  const { items } = (await request("GET", "/tasks/v1/lists/mine/tasks")) as { items: RawTask[] };
  return items
    .filter((t) => t.parent === parent && t.status !== "completed")
    .sort((a, b) => (a.position < b.position ? -1 : 1))
    .map((t) => t.id);
};

describe("moving a demo Google task", () => {
  it("under a task after its last subtask puts it last there", async () => {
    await move("t1", [["parent", "t4"], ["previous", "t6"]]);
    expect(await orderUnder("t4")).toEqual(["t5", "t6", "t1"]);
  });

  it("under a task between two subtasks puts it between them", async () => {
    await move("t1", [["parent", "t4"], ["previous", "t5"]]);
    expect(await orderUnder("t4")).toEqual(["t5", "t1", "t6"]);
  });

  it("under a task with no previous puts it first there", async () => {
    await move("t1", [["parent", "t4"]]);
    expect(await orderUnder("t4")).toEqual(["t1", "t5", "t6"]);
  });

  it("out of its task puts it right after the task named previous", async () => {
    await move("t5", [["previous", "t4"]]);
    expect(await orderUnder()).toEqual(["t1", "t2", "t3", "t4", "t5"]);
    expect(await orderUnder("t4")).toEqual(["t6"]);
  });

  it("out of its task with no previous puts it first in the list", async () => {
    await move("t5", []);
    expect(await orderUnder()).toEqual(["t5", "t1", "t2", "t3", "t4"]);
  });

  it("with no previous puts it first even before a task just added", async () => {
    const { id } = (await request("POST", "/tasks/v1/lists/mine/tasks")) as { id: string };
    await move("t5", []);
    expect(await orderUnder()).toEqual(["t5", id, "t1", "t2", "t3", "t4"]);
  });
});

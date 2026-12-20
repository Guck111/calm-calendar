import { beforeEach, expect, it, vi } from "vitest";
import { clearDemo, demoRequest, enterDemo } from "./demo";

const invoke = vi.hoisted(() => vi.fn());
const app = vi.hoisted(() => ({ tauri: true }));
vi.mock("./invoke", () => ({
  get inTauri() {
    return app.tauri;
  },
  invoke,
}));

beforeEach(() => {
  app.tauri = true;
  invoke.mockReset();
});

const create = () => demoRequest("POST", "/calendar/v3/calendars/sample/events", {}, { summary: "Private" });

it("does not retry a delayed write in the next session", async () => {
  invoke.mockResolvedValueOnce(0);
  await enterDemo();
  invoke.mockResolvedValueOnce([0, null, 0]).mockResolvedValueOnce(false)
    .mockResolvedValueOnce([1, null, 1]);
  await expect(create()).rejects.toEqual({ kind: "cancelled", message: "Demo ended" });
  expect(invoke.mock.calls.filter(([name]) => name === "demo_write")).toHaveLength(1);
});

it("retains another window's concurrent changes in the same session", async () => {
  const other = JSON.stringify({ seq: 100, first: "2026-11-01", days: 1e6, events: { sample: [{ id: "other", summary: "Concurrent" }] }, tasks: { sample: [] } });
  invoke.mockResolvedValueOnce(1);
  await enterDemo();
  invoke.mockResolvedValueOnce([0, null, 1]).mockResolvedValueOnce(false)
    .mockResolvedValueOnce([1, other, 1]).mockResolvedValueOnce(true);
  await create();
  expect(JSON.parse(invoke.mock.calls.at(-1)![1].data).events.sample.map((e: { summary: string }) => e.summary)).toEqual(["Concurrent", "Private"]);
});

it("keeps the examples in the app, writes them once and reads without writing", async () => {
  const tasks = () => demoRequest("GET", "/tasks/v1/lists/sample/tasks");
  invoke.mockResolvedValueOnce(3);
  await enterDemo();
  invoke.mockResolvedValueOnce([5, null, 3]).mockResolvedValueOnce(true);
  const first = await tasks();
  const { data } = invoke.mock.calls[2][1];
  expect(invoke.mock.calls).toEqual([["demo_generation"], ["demo_read"], ["demo_write", { revision: 5, data: expect.any(String) }]]);
  invoke.mockClear();
  invoke.mockResolvedValueOnce([6, data, 3]);
  expect(await tasks()).toEqual(first);
  expect(invoke.mock.calls).toEqual([["demo_read"]]);
});

it("clears the examples of its own session once", async () => {
  invoke.mockResolvedValueOnce(4);
  await enterDemo();
  invoke.mockReset();
  await clearDemo();
  await clearDemo();
  expect(invoke.mock.calls).toEqual([["demo_clear", { generation: 4 }]]);
});

it("in a browser needs no app behind the page", async () => {
  app.tauri = false;
  await enterDemo();
  const { id } = await create() as { id: string };
  expect(await demoRequest("GET", `/calendar/v3/calendars/sample/events/${id}`)).toMatchObject({ summary: "Private" });
  await clearDemo();
  expect(invoke).not.toHaveBeenCalled();
});

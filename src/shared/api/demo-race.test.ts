import { expect, it, vi } from "vitest";
import { demoRequest, enterDemo } from "./demo";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("./invoke", () => ({ inTauri: true, invoke }));

const create = () => demoRequest("POST", "/calendar/v3/calendars/sample/events", {}, { summary: "Private" });

it("does not retry a delayed write in the next session", async () => {
  invoke.mockResolvedValueOnce(0);
  await enterDemo();
  invoke.mockResolvedValueOnce([0, null, 0]).mockResolvedValueOnce(false)
    .mockResolvedValueOnce([1, null, 1]);
  await expect(create()).rejects.toMatchObject({ kind: "cancelled" });
  expect(invoke.mock.calls.filter(([name]) => name === "demo_write")).toHaveLength(1);
});

it("retains another window's concurrent changes in the same session", async () => {
  const other = JSON.stringify({ seq: 100, events: { sample: [{ id: "other", summary: "Concurrent" }] }, tasks: { sample: [] } });
  invoke.mockResolvedValueOnce(1);
  await enterDemo();
  invoke.mockResolvedValueOnce([0, null, 1]).mockResolvedValueOnce(false)
    .mockResolvedValueOnce([1, other, 1]).mockResolvedValueOnce(true);
  await create();
  expect(JSON.parse(invoke.mock.calls.at(-1)![1].data).events.sample.map((e: { summary: string }) => e.summary)).toEqual(["Concurrent", "Private"]);
});

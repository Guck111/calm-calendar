import { afterEach, expect, it, vi } from "vitest";
import { inPortions } from "./slices";

afterEach(() => vi.restoreAllMocks());

function* work(steps: number): Generator<undefined, string> {
  for (let i = 0; i < steps; i++) yield;
  return "done";
}

it("work of 40 steps of a millisecond pauses every 8 ms, and asks then whether it is wanted", async () => {
  let now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now++);
  const isWanted = vi.fn(() => true);
  expect(await inPortions(work(40), isWanted)).toBe("done");
  expect(isWanted).toHaveBeenCalledTimes(5);
});

it("short work does not pause", async () => {
  vi.spyOn(performance, "now").mockReturnValue(5);
  const isWanted = vi.fn(() => false);
  expect(await inPortions(work(1000), isWanted)).toBe("done");
  expect(isWanted).not.toHaveBeenCalled();
});

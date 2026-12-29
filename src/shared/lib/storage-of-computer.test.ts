// The localStorage the tests write to behaves like the one of the windows (src/shared/lib/storage.test-utils.ts)
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { computerWith } from "./storage.test-utils";

const FULL = expect.objectContaining({ name: "QuotaExceededError" });

describe("the storage of the tests, like the one of the windows", () => {
  it("gives the page its own write at once, and the disk only what has reached the engine", () => {
    const computer = computerWith({ a: "old" });
    const page = computer.open();
    page.setItem("a", "new");
    expect([page.getItem("a"), computer.read("a")]).toEqual(["new", "new"]);
    computer.flush();
    computer.kill();
    expect(computer.open().getItem("a")).toBe("old");
  });

  it("keeps what the page wrote before it crashed, and nothing it would write after", () => {
    const computer = computerWith();
    const page = computer.open();
    page.setItem("a", "1");
    computer.crash();
    page.setItem("a", "2");
    computer.arrive();
    expect(computer.open().getItem("a")).toBe("1");
  });

  it("whatever is written, a killed engine has the last flush, a closed app everything", async () => {
    const step = fc.oneof(
      fc.record({ does: fc.constant("write" as const), key: fc.constantFrom("a", "b"), value: fc.option(fc.string({ maxLength: 2 })) }),
      fc.record({ does: fc.constantFrom("arrive" as const, "flush" as const) }),
    );
    await fc.assert(fc.property(fc.array(step, { maxLength: 30 }), fc.boolean(), (steps, isClosed) => {
      const computer = computerWith();
      const page = computer.open();
      const now = (from = page) => ["a", "b"].map((key) => from.getItem(key));
      let [arrived, flushed] = [now(), now()];
      for (const s of steps) {
        if (s.does === "write") {
          if (s.value === null) page.removeItem(s.key);
          else page.setItem(s.key, s.value);
          expect(page.getItem(s.key)).toBe(s.value);
        } else {
          computer[s.does]();
          if (s.does === "arrive") arrived = now();
          else flushed = arrived;
        }
      }
      const last = now();
      if (isClosed) computer.quit();
      computer.kill();
      // nothing is on its way any more
      computer.arrive();
      expect(now(computer.open())).toEqual(isClosed ? last : flushed);
    }));
  });

  it("when full, takes no longer value and keeps the old one; a shorter one and a removal always go", () => {
    const computer = computerWith({ a: "123" });
    const page = computer.open();
    computer.fill(1);
    page.setItem("a", "1234");
    expect(() => page.setItem("a", "12345")).toThrow(FULL);
    expect(() => page.setItem("b", "")).toThrow(FULL);
    expect(page.getItem("a")).toBe("1234");
    page.setItem("a", "12");
    page.removeItem("a");
    page.setItem("b", "1234");
    expect(computer.read("b")).toBe("1234");
  });

  it("is filled anew each time, whatever was free before", () => {
    const computer = computerWith();
    const page = computer.open();
    for (const [before, free] of [[10, 0], [0, 100], [100, 1]]) {
      computer.fill(before);
      computer.fill(free);
      expect(() => page.setItem("a", "x".repeat(free))).toThrow(FULL);
      if (free > 0) page.setItem("a", "x".repeat(free - 1));
      page.removeItem("a");
    }
  });
});

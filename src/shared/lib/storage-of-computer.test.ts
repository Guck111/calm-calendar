// The localStorage the tests write to behaves like the one of the windows (src/shared/lib/storage.test-utils.ts)
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { computerWith } from "./storage.test-utils";

describe("the storage of the tests, like the one of the windows", () => {
  it("gives a page its own write at once, the other window only once it has arrived", () => {
    const computer = computerWith({ a: "old" });
    const [main, widget] = [computer.open(), computer.open()];
    main.setItem("a", "new");
    expect([main.getItem("a"), widget.getItem("a")]).toEqual(["new", "old"]);
    computer.arrive();
    expect(widget.getItem("a")).toBe("new");
    widget.removeItem("a");
    expect([main.getItem("a"), widget.getItem("a")]).toEqual(["new", null]);
    computer.arrive();
    expect(main.getItem("a")).toBeNull();
  });

  it("of two windows writing at once, the write that arrives last stays in both", () => {
    for (const [first, last] of [[0, 1], [1, 0]]) {
      const computer = computerWith();
      const windows = [computer.open(), computer.open()];
      windows.forEach((page, i) => page.setItem("a", `window ${i}`));
      computer.arrive(windows[first]);
      // the other one has not heard of its own write yet, and keeps it
      expect(windows[last].getItem("a")).toBe(`window ${last}`);
      computer.arrive();
      expect(windows.map((page) => page.getItem("a"))).toEqual([`window ${last}`, `window ${last}`]);
      expect(computer.read("a")).toBe(`window ${last}`);
    }
  });

  it("a window that wrote twice keeps its last write until both have arrived", () => {
    const computer = computerWith();
    const [main, widget] = [computer.open(), computer.open()];
    main.setItem("a", "1");
    widget.setItem("a", "other");
    main.setItem("a", "2");
    computer.arrive(widget);
    expect(main.getItem("a")).toBe("2");
    computer.arrive();
    expect([main, widget].map((page) => page.getItem("a"))).toEqual(["2", "2"]);
  });

  it("keeps what a page wrote before it crashed, and nothing it would write after", () => {
    const computer = computerWith();
    const page = computer.open();
    page.setItem("a", "1");
    computer.crash(page);
    page.setItem("a", "2");
    expect(computer.open().getItem("a")).toBe("1");
  });

  it("loses what was not on the disk yet when the engine is killed, removals too", () => {
    const computer = computerWith({ gone: "1" });
    const page = computer.open();
    page.setItem("a", "1");
    computer.arrive();
    computer.flush();
    page.setItem("a", "2");
    page.removeItem("gone");
    computer.arrive();
    computer.kill();
    const next = computer.open();
    expect([next.getItem("a"), next.getItem("gone")]).toEqual(["1", "1"]);
  });

  it("puts on the disk only what has reached the engine; a crash of one page brings nothing of another", () => {
    const computer = computerWith();
    const [main, widget] = [computer.open(), computer.open()];
    main.setItem("a", "main");
    widget.setItem("b", "widget");
    computer.crash(main);
    computer.flush();
    computer.kill();
    const next = computer.open();
    expect([next.getItem("a"), next.getItem("b")]).toEqual(["main", null]);
  });

  it("whatever is written and in whatever order it arrives, the windows end up alike, and a killed engine has the last flush", async () => {
    const key = fc.constantFrom("a", "b");
    const step = fc.oneof(
      fc.record({ does: fc.constant("write" as const), by: fc.nat(2), key, value: fc.option(fc.string({ maxLength: 2 })) }),
      fc.record({ does: fc.constant("arrive" as const), by: fc.nat(2) }),
      fc.record({ does: fc.constant("flush" as const) }),
    );
    await fc.assert(fc.property(fc.array(step, { maxLength: 30 }), (steps) => {
      const computer = computerWith();
      const windows = [0, 1, 2].map(() => computer.open());
      const all = (page: (typeof windows)[number]) => ["a", "b"].map((k) => page.getItem(k));
      let flushed: (string | null)[] = [null, null];
      for (const s of steps) {
        if (s.does === "arrive") computer.arrive(windows[s.by]);
        else if (s.does === "flush") {
          computer.flush();
          flushed = all(computer.open());
        } else {
          if (s.value === null) windows[s.by].removeItem(s.key);
          else windows[s.by].setItem(s.key, s.value);
          expect(windows[s.by].getItem(s.key)).toBe(s.value);
        }
      }
      const later = ["a", "b"].map(computer.read);
      computer.arrive();
      expect(windows.map(all)).toEqual([later, later, later]);
      computer.kill();
      expect(all(computer.open())).toEqual(flushed);
    }));
  });

  it("keeps everything when the app is closed", () => {
    const computer = computerWith();
    computer.open().setItem("a", "1");
    computer.quit();
    computer.kill();
    expect(computer.open().getItem("a")).toBe("1");
  });

  it("when full, takes no longer value and keeps the old one; a shorter one and a removal always go", () => {
    const computer = computerWith({ a: "123" });
    const page = computer.open();
    computer.fill(1);
    computer.fill(1);
    page.setItem("a", "1234");
    expect(() => page.setItem("a", "12345")).toThrow(expect.objectContaining({ name: "QuotaExceededError" }));
    expect(() => page.setItem("b", "")).toThrow(expect.objectContaining({ name: "QuotaExceededError" }));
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
      expect(() => page.setItem("a", "x".repeat(free))).toThrow(expect.objectContaining({ name: "QuotaExceededError" }));
      if (free > 0) page.setItem("a", "x".repeat(free - 1));
      page.removeItem("a");
    }
  });

  it("when switched off, refuses to read, write and remove", () => {
    const page = computerWith({ a: "1" }, { refused: true }).open();
    for (const use of [() => page.getItem("a"), () => page.setItem("a", "2"), () => page.removeItem("a")]) {
      expect(use).toThrow(expect.objectContaining({ name: "SecurityError" }));
    }
  });
});

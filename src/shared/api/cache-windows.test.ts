// The main window and the widget share one saved copy of responses in localStorage
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** localStorage shared by "windows": each window is its own copy of the module with its own memory */
const shared = new Map<string, string>();
const fakeStorage = {
  getItem: (k: string) => shared.get(k) ?? null,
  setItem: (k: string, v: string) => void shared.set(k, v),
  removeItem: (k: string) => void shared.delete(k),
};

const openWindow = async () => {
  vi.resetModules();
  return import("./cache");
};

beforeEach(() => {
  shared.clear();
  vi.stubGlobal("localStorage", fakeStorage);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("saved responses in two windows", () => {
  it("a write from one window keeps what the other one saved", async () => {
    const main = await openWindow();
    const widget = await openWindow();
    main.remember("a", "main", 1);
    widget.recall("a");
    // the widget's memory now holds "a"; the main window adds "b", then the widget writes "c"
    main.remember("b", "main", 2);
    widget.remember("c", "widget", 3);
    expect(main.recall("b")?.body).toBe("main");
    expect(main.recall("c")?.body).toBe("widget");
  });

  it("an older read in the widget cannot replace a fresher page from the main window", async () => {
    const widget = await openWindow();
    const main = await openWindow();
    vi.spyOn(Date, "now").mockReturnValue(3);
    widget.remember("page", "first", 1);
    main.remember("page", "fresh", 3);
    widget.remember("page", "late", 2);
    expect(main.recall("page")).toEqual({ at: 3, body: "fresh" });
  });

  it("accepts a newer request when the clock rolled back or two reads share the same timestamp", async () => {
    const cache = await openWindow();
    const now = Date.now();
    cache.remember("page", "future", now + 60_000);
    cache.remember("page", "corrected", now);
    expect(cache.recall("page")?.body).toBe("corrected");
    cache.remember("page", "latest", now);
    expect(cache.recall("page")?.body).toBe("latest");
  });

  it("a cache cleared in one window doesn't come back from the other window's copy", async () => {
    const main = await openWindow();
    const widget = await openWindow();
    const clock = vi.spyOn(Date, "now").mockReturnValue(2);
    main.remember("old", "data", 1);
    widget.recall("old");
    main.clearCache();
    clock.mockReturnValue(3);
    widget.remember("new", "data", 3);
    expect(main.recall("old")).toBeUndefined();
    expect(main.recall("new")?.body).toBe("data");
  });

  it("a read the widget sent before the main window cleared the cache saves nothing when it answers", async () => {
    const main = await openWindow();
    const widget = await openWindow();
    const clock = vi.spyOn(Date, "now").mockReturnValue(1);
    let answer = (_body: string) => {};
    const reading = widget.rememberResponse("page", () => new Promise<string>((resolve) => (answer = resolve)));
    clock.mockReturnValue(2);
    main.clearCache();
    answer("signed out account's page");
    await reading;
    expect(main.recall("page")).toBeUndefined();
    expect(widget.recall("page")).toBeUndefined();
  });

  describe("a change made in the main window while the widget reads", () => {
    const reading = (cache: typeof import("./cache"), key = "page") => {
      let answer = (_: string) => {};
      const read = cache.rememberResponse(key, () => new Promise<string>((done) => (answer = done)));
      return (body: string) => (answer(body), read);
    };
    const change = (_: string, body: unknown) => `${body}, changed`;

    it("is not replaced by the widget's answer from before it, nor is that answer saved where there was none", async () => {
      const [main, widget] = [await openWindow(), await openWindow()];
      main.remember("page", "saved", 1);
      const [answer, answerNew] = [reading(widget), reading(widget, "new page")];
      main.amendSaved(change);
      expect(await answer("old")).toBe("old");
      await answerNew("old");
      expect(main.recall("page")).toEqual({ at: 1, body: "saved, changed" });
      expect(main.recall("new page")).toBeUndefined();
      expect(shared.get("calm.cache.changes")).toBe("1");
    });

    it("does not stop what is read after it, nor the main window's own read, saved with the change", async () => {
      const [main, widget] = [await openWindow(), await openWindow()];
      const own = reading(main);
      main.amendSaved(change);
      await own("own");
      expect(widget.recall("page")?.body).toBe("own, changed");
      await reading(widget)("fresh");
      expect(main.recall("page")?.body).toBe("fresh");
    });

    it("also counts when the widget makes a change of its own meanwhile", async () => {
      const [main, widget] = [await openWindow(), await openWindow()];
      const answer = reading(widget);
      main.amendSaved(change);
      widget.amendSaved(change);
      await answer("old");
      expect(main.recall("page")).toBeUndefined();
    });

    it("does not fail when the storage takes nothing more", async () => {
      const main = await openWindow();
      vi.stubGlobal("localStorage", { ...fakeStorage, setItem: () => { throw new Error("full"); } });
      expect(() => main.amendSaved(change)).not.toThrow();
    });

    it("without a storage there is no other window, so the answer is saved with the change", async () => {
      vi.stubGlobal("localStorage", undefined);
      const main = await openWindow();
      const own = reading(main);
      main.amendSaved(change);
      await own("own");
      expect(main.recall("page")?.body).toBe("own, changed");
    });
  });

  it("a clear the clock now puts in the future does not stop new writes", async () => {
    const main = await openWindow();
    const widget = await openWindow();
    const clock = vi.spyOn(Date, "now").mockReturnValue(10);
    main.clearCache();
    clock.mockReturnValue(5);
    widget.remember("page", "after the clock went back", 5);
    expect(main.recall("page")?.body).toBe("after the clock went back");
  });
});

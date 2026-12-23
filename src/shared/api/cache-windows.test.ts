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

  it("are parsed again only after another window changed them", async () => {
    const [main, widget] = [await openWindow(), await openWindow()];
    main.remember("a", "main", 1);
    const parse = vi.spyOn(JSON, "parse");
    for (let i = 0; i < 20; i++) expect(main.recall("a")?.body).toBe("main");
    expect(parse).not.toHaveBeenCalled();
    widget.remember("a", "widget", 2);
    parse.mockClear();
    for (let i = 0; i < 20; i++) expect(main.recall("a")?.body).toBe("widget");
    expect(parse).toHaveBeenCalledTimes(1);
    shared.clear();
    expect(main.recall("a")).toBeUndefined();
  });

  it("that did not fit are not taken for saved ones", async () => {
    const main = await openWindow();
    main.remember("a", "old", 1);
    const write = vi.spyOn(fakeStorage, "setItem").mockImplementation(() => { throw new Error("quota"); });
    main.remember("a", "new", 2);
    expect(main.recall("a")?.body).toBe("old");
    write.mockRestore();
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

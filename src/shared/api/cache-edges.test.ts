// Saved responses when storage is broken, full or missing, and the offline notice
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const KEY = "calm.cache.v1";
let stored: Map<string, string>;

const storageWith = (over: Partial<Storage> = {}) => ({
  getItem: (k: string) => stored.get(k) ?? null,
  setItem: (k: string, v: string) => void stored.set(k, v),
  removeItem: (k: string) => void stored.delete(k),
  ...over,
});

const freshCache = async () => {
  vi.resetModules();
  return import("./cache");
};

const savedKeys = () => Object.keys(JSON.parse(stored.get(KEY) ?? "{}")).sort();

beforeEach(() => {
  stored = new Map();
});
afterEach(() => vi.unstubAllGlobals());

describe("saved responses in storage", () => {
  it("survive a restart", async () => {
    vi.stubGlobal("localStorage", storageWith());
    (await freshCache()).remember("a", { items: [1] }, 10);
    expect((await freshCache()).recall("a")).toEqual({ at: 10, body: { items: [1] } });
  });

  it("over the limit the oldest responses go first, not the first written", async () => {
    vi.stubGlobal("localStorage", storageWith());
    const cache = await freshCache();
    for (let i = 0; i < 79; i++) cache.remember(`k${i}`, i, 100 + i);
    cache.remember("stale", "old", 1);
    cache.remember("fresh", "new", 500);
    expect(cache.recall("stale")).toBeUndefined();
    expect(cache.recall("k0")?.body).toBe(0);
    expect(cache.recall("fresh")?.body).toBe("new");
  });

  it("broken saved data counts as empty", async () => {
    stored.set(KEY, "{not json");
    vi.stubGlobal("localStorage", storageWith());
    const cache = await freshCache();
    expect(cache.recall("a")).toBeUndefined();
    cache.remember("a", 1, 1);
    expect(cache.recall("a")?.body).toBe(1);
  });

  it("when storage is full, the newer half is kept", async () => {
    let room = Infinity;
    vi.stubGlobal(
      "localStorage",
      storageWith({
        setItem: (k: string, v: string) => {
          if (Object.keys(JSON.parse(v)).length > room) throw new Error("QuotaExceededError");
          stored.set(k, v);
        },
      }),
    );
    const cache = await freshCache();
    for (let i = 1; i <= 6; i++) cache.remember(`k${i}`, i, i);
    room = 4;
    cache.remember("k7", 7, 7);
    expect(savedKeys()).toEqual(["k5", "k6", "k7"]);
    expect(cache.recall("k4")).toBeUndefined();
    expect(cache.recall("k7")?.body).toBe(7);
  });

  it("when nothing fits, saving gives up without an error", async () => {
    vi.stubGlobal(
      "localStorage",
      storageWith({
        setItem: () => {
          throw new Error("QuotaExceededError");
        },
      }),
    );
    const cache = await freshCache();
    expect(() => cache.remember("a", 1, 1)).not.toThrow();
    expect(stored.has(KEY)).toBe(false);
  });

  it("without storage responses live in memory", async () => {
    vi.stubGlobal("localStorage", undefined);
    const cache = await freshCache();
    cache.remember("a", 1, 1);
    expect(cache.recall("a")?.body).toBe(1);
    cache.clearCache();
    expect(cache.recall("a")).toBeUndefined();
  });

  it("storage that throws on access works like no storage", async () => {
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      get: () => {
        throw new Error("SecurityError");
      },
    });
    try {
      const cache = await freshCache();
      cache.remember("a", 1, 1);
      expect(cache.recall("a")?.body).toBe(1);
      expect(() => cache.clearCache()).not.toThrow();
      expect(cache.recall("a")).toBeUndefined();
    } finally {
      delete (globalThis as { localStorage?: unknown }).localStorage;
    }
  });

  it("clearing works even if storage refuses to remove", async () => {
    vi.stubGlobal(
      "localStorage",
      storageWith({
        removeItem: () => {
          throw new Error("SecurityError");
        },
      }),
    );
    const cache = await freshCache();
    cache.remember("a", 1, 1);
    expect(() => cache.clearCache()).not.toThrow();
  });
});

describe("offline notice", () => {
  it("tells listeners the time of the oldest shown data, once per change", async () => {
    const cache = await freshCache();
    const seen: (number | null)[] = [];
    const off = cache.onConnectionChange((at) => seen.push(at));
    cache.savedAnswerShown("me@x", 500, true);
    cache.savedAnswerShown("me@x", 700, true);
    cache.savedAnswerShown("me@x", 300, true);
    cache.markOnline();
    cache.markOnline();
    off();
    cache.savedAnswerShown("me@x", 100, true);
    expect(seen).toEqual([500, 300, null]);
  });

  it("keeps the oldest time of every account until a sign-out takes that account's away", async () => {
    const cache = await freshCache();
    const seen: (number | null)[] = [];
    cache.onConnectionChange((at) => seen.push(at));
    cache.savedAnswerShown("work@x", 500, true);
    cache.savedAnswerShown("home@x", 700, true);
    cache.savedAnswerShown("home@x", 900, true);
    expect(seen).toEqual([500]);
    cache.keepOfflineOf((account) => account === "home@x");
    cache.keepOfflineOf(() => false);
    expect(seen).toEqual([500, 700, null]);
  });

  it("takes no time of a copy saved before the cache was cleared, as for a read begun before a sign-out", async () => {
    vi.stubGlobal("localStorage", storageWith());
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(1000);
    const cache = await freshCache();
    const seen: (number | null)[] = [];
    cache.onConnectionChange((at) => seen.push(at));
    cache.clearCache();
    cache.savedAnswerShown("work@x", 500, true);
    cache.savedAnswerShown("work@x", 1000, true);
    vi.useRealTimers();
    expect(seen).toEqual([1000]);
  });

  it("an answer asked for before a sign-out of another account is saved, one of the account gone is not, also in a window that has not read the accounts since", async () => {
    vi.stubGlobal("localStorage", storageWith());
    vi.useFakeTimers({ toFake: ["Date"] });
    const open = async () => ({ cache: await freshCache(), session: await import("./active-account") });
    const windows = [await open(), await open()];
    vi.setSystemTime(1000);
    windows[0].cache.remember("Home@x|old", "home", 500);
    windows[0].cache.remember("work@x|old", "work", 500);
    const reads = windows.flatMap(({ cache, session }, i) => {
      session.setCurrent({ clientSource: "file", accounts: ["home@x", "work@x"].map((email) => ({ email, signedIn: true, features: [] })) });
      return ["home@x", "work@x"].map((account) => {
        let answer = () => {};
        const done = cache.rememberResponse(`${account}|${i}`, () => new Promise<string>((ok) => (answer = () => ok("fresh"))));
        return { answer: () => answer(), done };
      });
    });
    vi.setSystemTime(2000);
    windows[0].cache.clearCache("work@x");
    vi.setSystemTime(3000);
    reads.forEach((read) => read.answer());
    await Promise.all(reads.map((read) => read.done));
    vi.useRealTimers();
    expect(savedKeys()).toEqual(["Home@x|old", "home@x|0", "home@x|1"]);
  });

  it("a sign-out of one account forgets its answers alone, and takes the time of a copy of another saved before it", async () => {
    vi.stubGlobal("localStorage", storageWith());
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(1000);
    const cache = await freshCache();
    const seen: (number | null)[] = [];
    cache.onConnectionChange((at) => seen.push(at));
    cache.remember("work@x|k", "work", 500);
    cache.remember("home@x|k", "home", 600);
    let answer = (_body: string) => {};
    const reading = cache.rememberResponse("work@x|late", () => new Promise<string>((done) => (answer = done)));
    let answerOther = (_body: string) => {};
    const readingOther = cache.rememberResponse("home@x|late", () => new Promise<string>((done) => (answerOther = done)));
    cache.clearCache("Work@x");
    answer("late");
    answerOther("late");
    await Promise.all([reading, readingOther]);
    cache.savedAnswerShown("work@x", 500, true);
    expect(seen).toEqual([]);
    cache.savedAnswerShown("home@x", 600, true);
    vi.useRealTimers();
    expect(seen).toEqual([600]);
    expect(savedKeys()).toEqual(["home@x|k", "home@x|late"]);
    expect(cache.recall("work@x|k")).toBeUndefined();
    cache.clearCache();
    expect(stored.has(KEY)).toBe(false);
  });

  it("saves no answer of a read begun before a sign-out, also after a read begun as the cache was cleared saved its own", async () => {
    vi.stubGlobal("localStorage", storageWith());
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(1000);
    const cache = await freshCache();
    cache.clearCache();
    cache.remember("home@x|k", "home", 1000);
    cache.remember("work@x|k", "work", 900);
    vi.useRealTimers();
    expect(cache.recall("home@x|k")?.body).toBe("home");
    expect(cache.recall("work@x|k")).toBeUndefined();
  });

  it("keeps the answers of every read begun after the clock was put back past a sign-out, whichever answers first", async () => {
    vi.stubGlobal("localStorage", storageWith());
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(2000);
    const cache = await freshCache();
    cache.clearCache();
    vi.setSystemTime(1515);
    cache.remember("home@x|k", "home", 1510);
    cache.remember("work@x|k", "work", 1500);
    vi.setSystemTime(2010);
    cache.remember("late@x|k", "late", 1990);
    vi.useRealTimers();
    expect(cache.recall("work@x|k")?.body).toBe("work");
    expect(cache.recall("late@x|k")?.body).toBe("late");
  });

  it("saves an answer after the clock was put back even when storage refuses to forget the time of the sign-out", async () => {
    let broken = false;
    const refusing = (k: string) => {
      if (broken && k === "calm.cache.cleared") throw new Error("storage refused");
    };
    vi.stubGlobal("localStorage", storageWith({
      setItem: (k, v) => { refusing(k); stored.set(k, v); },
      removeItem: (k) => { refusing(k); stored.delete(k); },
    }));
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(2000);
    const cache = await freshCache();
    cache.clearCache();
    broken = true;
    vi.setSystemTime(1500);
    expect(() => cache.remember("work@x|k", "work", 1500)).not.toThrow();
    vi.useRealTimers();
    expect(cache.recall("work@x|k")?.body).toBe("work");
  });

  it("takes the time of a copy saved after the clock was put back past a sign-out", async () => {
    vi.stubGlobal("localStorage", storageWith());
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(2000);
    const cache = await freshCache();
    const seen: (number | null)[] = [];
    cache.onConnectionChange((at) => seen.push(at));
    cache.clearCache();
    vi.setSystemTime(1500);
    cache.remember("work@x|k", "saved", 1500);
    vi.setSystemTime(2100);
    cache.savedAnswerShown("work@x", 1500, true);
    vi.useRealTimers();
    expect(cache.recall("work@x|k")?.at).toBe(1500);
    expect(seen).toEqual([1500]);
  });
});

describe("a change made while a read is on its way", () => {
  it.each([["with a storage", true], ["without one", false]])("goes into the answer it brings, which may be from before it (%s)", async (_, storage) => {
    vi.stubGlobal("localStorage", storage ? storageWith() : undefined);
    const cache = await freshCache();
    let answer = (_: string) => {};
    const read = cache.rememberResponse("page", () => new Promise<string>((done) => (answer = done)));
    cache.amendSaved((_, body) => `${body}, changed`);
    answer("before");
    expect(await read).toBe("before");
    expect(cache.recall("page")?.body).toBe("before, changed");
  });

  it("does not fail when the storage takes nothing more", async () => {
    vi.stubGlobal("localStorage", storageWith({ setItem: () => { throw new Error("full"); } }));
    const cache = await freshCache();
    expect(() => cache.amendSaved((_, body) => body)).not.toThrow();
  });
});

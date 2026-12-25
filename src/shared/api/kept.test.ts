// Settings are on the disk at once, in the file Rust writes; the windows read them from localStorage, which a crash
// takes back by a minute
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ tauri: true, invoke: vi.fn() }));
vi.mock("./invoke", () => ({ get inTauri() { return mocks.tauri; }, invoke: mocks.invoke }));

type Kept = { n: number; value: string };
let page: Map<string, string>;
let file: Record<string, Kept>;
let broken: "read" | "write" | undefined;

const storageIs = (storage: Partial<Storage>) => vi.stubGlobal("localStorage", storage);
beforeEach(() => {
  page = new Map();
  file = {};
  broken = undefined;
  mocks.tauri = true;
  storageIs({ getItem: (k) => page.get(k) ?? null, setItem: (k, v) => void page.set(k, v), removeItem: (k) => void page.delete(k) });
  mocks.invoke.mockReset().mockImplementation(async (command: string, args?: { key: string; kept: Kept }) => {
    if (command === "kept_values") return broken === "read" ? Promise.reject(new Error("locked")) : structuredClone(file);
    if (broken === "write") throw new Error("disk full");
    if (args && args.kept.n > (file[args.key]?.n ?? 0)) file[args.key] = args.kept;
    return undefined;
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** a window that opens: its modules are loaded anew */
const open = async () => {
  vi.resetModules();
  return import("@/shared/lib/storage");
};
const theme = async () => (await open()).readJson<unknown>("calm.theme", null);
const writes = () => mocks.invoke.mock.calls.filter(([command]) => command === "keep_value").map(([, { key }]) => key as string);

describe("a setting changed right before a crash", () => {
  it.each([
    "lang", "theme", "appearance", "weekStart", "timeFormat", "weekNumbers", "secondZone", "view", "sidebar", "sidebarMode", "holidays", "feeds",
    "calendarVisibility", "taskListVisibility", "freeSlots", "uiSound", "widgetCompact", "widgetPlace", "calmHint", "koreanHint", "welcome", "rating",
    "updateLater", "updateLaterDay",
  ])("is there at the next start: %s", async (name) => {
    const key = `calm.${name}`;
    (await open()).writeJson(key, { chosen: 1 });
    const before = new Map(page);
    (await open()).writeJson(key, { chosen: 2 });
    page = before;
    expect((await open()).readJson(key, null)).toEqual({ chosen: 2 });
    // and stays there for the windows opened later and for an older version of the app
    expect(page.get(key)).toBe('{"chosen":2}');
  });

  it("is there for the parts that read it while the page loads", async () => {
    (await open()).writeJson("calm.view", "month");
    page.clear();
    vi.resetModules();
    const { $view } = await import("@/model/view");
    expect($view.getState()).toBe("month");
  });
});

it.each(["calm.cache.v1", "calm.feedCache.1", "calm.demoIntro", "calm.formKept"])("%s stays in localStorage only", async (key) => {
  (await open()).writeJson(key, 1);
  expect([page.get(key), writes()]).toEqual(["1", []]);
});

describe("which choice counts at the start", () => {
  it("the one made in an older version of the app after this one", async () => {
    (await open()).writeJson("calm.theme", "dark");
    page.set("calm.theme", '"light"');
    expect(await theme()).toBe("light");
  });

  it("the one in localStorage when the file could not be written", async () => {
    (await open()).writeJson("calm.theme", "dark");
    broken = "write";
    (await open()).writeJson("calm.theme", "light");
    broken = undefined;
    expect([file["calm.theme"].value, await theme()]).toEqual(['"dark"', "light"]);
  });

  it("the one in localStorage when the file is not read, and the next choice is written all the same", async () => {
    (await open()).writeJson("calm.theme", "dark");
    page.clear();
    broken = "read";
    const window = await open();
    expect(window.readJson("calm.theme", null)).toBeNull();
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 1);
    window.writeJson("calm.theme", "light");
    expect(file["calm.theme"].value).toBe('"light"');
  });

  it("the last one of two windows, also with a clock that was set back", async () => {
    const [settings, main] = [await open(), await open()];
    settings.writeJson("calm.theme", "dark");
    settings.writeJson("calm.theme", "light");
    vi.spyOn(Date, "now").mockReturnValue(1);
    main.writeJson("calm.theme", "system");
    await new Promise((done) => setTimeout(done));
    expect(writes()).toHaveLength(3);
    page.clear();
    expect(await theme()).toBe("system");
  });

  it("the later of two made in the same moment after a crash", async () => {
    vi.spyOn(Date, "now").mockReturnValue(1);
    const window = await open();
    window.writeJson("calm.theme", "dark");
    window.writeJson("calm.theme", "light");
    page.clear();
    storageIs({ getItem: () => null, setItem: () => { throw new Error("full"); }, removeItem: () => {} });
    const next = await open();
    next.writeJson("calm.theme", "system");
    expect(file["calm.theme"].value).toBe('"system"');
    next.writeJson("calm.theme", "dark");
    expect(file["calm.theme"].value).toBe('"dark"');
  });
});

it("two windows with a full localStorage: the later choice is in the file, whichever of them comes to it first", async () => {
  (await open()).writeJson("calm.theme", "dark");
  storageIs({ getItem: (k) => page.get(k) ?? null, setItem: () => { throw new Error("full"); }, removeItem: () => {} });
  const [settings, main] = [await open(), await open()];
  let late = () => {};
  const inOrder = mocks.invoke.getMockImplementation() as (...args: unknown[]) => Promise<unknown>;
  mocks.invoke.mockImplementationOnce((...args) => new Promise((done) => (late = () => done(inOrder(...args)))));
  const now = Date.now();
  vi.spyOn(Date, "now").mockReturnValue(now + 1000);
  settings.writeJson("calm.theme", "light");
  vi.spyOn(Date, "now").mockReturnValue(now + 2000);
  main.writeJson("calm.theme", "system");
  late();
  await new Promise((done) => setTimeout(done));
  expect(file["calm.theme"].value).toBe('"system"');
});

it("the same value is not written again: many parts of a page write theirs as it loads", async () => {
  const window = await open();
  window.writeJson("calm.theme", "dark");
  window.writeJson("calm.theme", "dark");
  expect(writes()).toEqual(["calm.theme"]);
});

describe("localStorage without room for a longer list of subscriptions", () => {
  beforeEach(async () => {
    (await open()).writeJson("calm.feeds", ["one"]);
    const room = [...page].join().length;
    storageIs({
      getItem: (k) => page.get(k) ?? null,
      setItem: (k, v) => {
        if ([...new Map([...page, [k, v]])].join().length > room) throw new Error("QuotaExceededError");
        page.set(k, v);
      },
      removeItem: (k) => void page.delete(k),
    });
  });
  const roomAgain = () => storageIs({ getItem: (k) => page.get(k) ?? null, setItem: (k, v) => void page.set(k, v) });
  const feeds = async () => (await open()).readJson<unknown>("calm.feeds", null);

  it("keeps the one before it, now and at the next start, until there is room", async () => {
    const window = await open();
    window.writeJson("calm.feeds", ["one", "two"]);
    expect(window.readJson("calm.feeds", null)).toEqual(["one"]);
    expect(await feeds()).toEqual(["one"]);
    roomAgain();
    expect(await feeds()).toEqual(["one", "two"]);
  });

  it.each(["at once", "after a new start"])("does not bring back a subscription removed %s", async (when) => {
    const window = await open();
    window.writeJson("calm.feeds", ["one", "two"]);
    (when === "at once" ? window : await open()).writeJson("calm.feeds", ["one"]);
    roomAgain();
    expect(await feeds()).toEqual(["one"]);
  });
});

it("a choice whose write failed is written when it is chosen again, and then no more", async () => {
  const window = await open();
  broken = "write";
  window.writeJson("calm.theme", "dark");
  await new Promise((done) => setTimeout(done));
  broken = undefined;
  window.writeJson("calm.theme", "dark");
  window.writeJson("calm.theme", "dark");
  expect([file["calm.theme"].value, writes()]).toEqual(['"dark"', ["calm.theme", "calm.theme"]]);
});

describe("the same choice made again after a new start", () => {
  it.each(["the first one", "a later one"])("reaches the file when %s did not", async (which) => {
    if (which === "a later one") (await open()).writeJson("calm.theme", "light");
    broken = "write";
    (await open()).writeJson("calm.theme", "dark");
    await new Promise((done) => setTimeout(done));
    broken = undefined;
    (await open()).writeJson("calm.theme", "dark");
    expect(file["calm.theme"].value).toBe('"dark"');
  });

  it("is not written when the file has it, was not read, or the choice is of a version without the file", async () => {
    const again = async () => {
      mocks.invoke.mockClear();
      (await open()).writeJson("calm.theme", "dark");
      return writes();
    };
    page.set("calm.theme", '"dark"');
    expect(await again()).toEqual([]);
    page.clear();
    (await open()).writeJson("calm.theme", "dark");
    expect(await again()).toEqual([]);
    broken = "read";
    expect(await again()).toEqual([]);
  });
});

it("a storage that is full or switched off does not stop the page, and the file keeps the choice", async () => {
  (await open()).writeJson("calm.theme", "dark");
  storageIs({ getItem: () => { throw new Error("SecurityError"); }, setItem: () => { throw new Error("SecurityError"); }, removeItem: () => {} });
  const window = await open();
  window.writeJson("calm.theme", "light");
  expect(file["calm.theme"].value).toBe('"light"');
});

it("in a browser a setting is only in localStorage", async () => {
  mocks.tauri = false;
  (await open()).writeJson("calm.theme", "dark");
  expect([[...page], mocks.invoke.mock.calls]).toEqual([[["calm.theme", '"dark"']], []]);
});

// A deletion the person chose is on the disk at once, in the file Rust writes. The engine of the windows writes
// localStorage about once a minute: after a crash it is as it was before
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEMO } from "@/shared/api/active-account";
import type { AppError } from "@/shared/api/types";
import { t } from "@/shared/i18n";
import { CAL, ME, start } from "./restart.test-utils";

const googleRequest = vi.hoisted(() => vi.fn());
vi.mock("@/shared/api/bridge", async (original) => ({ ...(await original<typeof import("@/shared/api/bridge")>()), googleRequest }));
const logError = vi.hoisted(() => vi.fn());
vi.mock("@/shared/lib/log", async (original) => ({ ...(await original<typeof import("@/shared/lib/log")>()), logError }));
const invoke = vi.hoisted(() => vi.fn());
vi.mock("@/shared/api/invoke", async (original) => ({ ...(await original<typeof import("@/shared/api/invoke")>()), inTauri: true, invoke }));
vi.mock("@tauri-apps/api/event", () => ({ emit: async () => {}, listen: async () => () => {} }));

const LOG = "calm.pendingDeletes";
const WORK = "work@example.com";
const OFFLINE: AppError = { kind: "network", message: "offline" };

type Kept = { n: number; value: string };
let page: Map<string, string>;
let file: Record<string, Kept>;
let broken: "read" | "write" | undefined;
let full: boolean;

beforeEach(() => {
  page = new Map();
  file = {};
  broken = undefined;
  full = false;
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => page.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (full) throw new Error("QuotaExceededError");
      page.set(key, value);
    },
    removeItem: (key: string) => void page.delete(key),
  });
  logError.mockReset();
  googleRequest.mockReset().mockRejectedValue(OFFLINE);
  invoke.mockReset().mockImplementation(async (command: string, args?: { key: string; kept: Kept }) => {
    if (command === "kept_values") return broken === "read" ? Promise.reject({ kind: "other", message: "locked" }) : structuredClone(file);
    if (command !== "keep_value" || !args) return undefined;
    if (broken === "write") throw { kind: "other", message: "disk full" };
    if (args.kept.n > (file[args.key]?.n ?? 0)) file[args.key] = args.kept;
    return undefined;
  });
});
afterEach(() => vi.unstubAllGlobals());

const at = (day: number) => ({ start: { dateTime: `2026-11-0${day}T09:00:00Z` }, end: { dateTime: `2026-11-0${day}T10:00:00Z` } });
const dentist = { id: "dentist", summary: "Dentist", ...at(4) };
const lunch = { id: "lunch", summary: "Lunch", ...at(5) };

const online = () => googleRequest.mockReset().mockImplementation(async (_: string, method: string) => (method === "GET" ? { items: [] } : {}));
const sent = () => googleRequest.mock.calls.filter(([, method]) => method === "DELETE").map(([, , path]) => path.split("/").at(-1));
const idsIn = (text: string | null | undefined) => (JSON.parse(text ?? "[]") as { draft: { id: string } }[]).map(({ draft }) => draft.id);
const inFile = () => idsIn(file[LOG]?.value);
const inPage = () => idsIn(page.get(LOG));
/** a run of the app that ends with a crash: localStorage goes back to what it was at `since` */
const crash = (since: Map<string, string>) => void (page = new Map(since));
/** a version before the file: it reads and writes only its own key */
const olderVersionLeaves = (text: string) => void page.set(LOG, text);

describe("a deletion chosen right before a crash", () => {
  it("is still there at the next start and goes to Google", async () => {
    const before = new Map(page);
    await (await start()).choose(dentist);
    crash(before);
    online();
    const next = await start();
    expect(next.waiting()).toEqual(["dentist"]);
    await next.signIn();
    expect(sent()).toEqual(["dentist"]);
    expect([inFile(), inPage()]).toEqual([[], []]);
  });

  it("is not there when it was taken back, and does not go twice when Google has deleted the event", async () => {
    const app = await start();
    await app.choose(dentist);
    const chosen = new Map(page);
    await app.undo();
    crash(chosen);
    expect((await start()).waiting()).toEqual([]);

    online();
    const again = await start();
    await again.choose(lunch);
    const waiting = new Map(page);
    await again.delete(dentist);
    expect(sent()).toEqual(["lunch", "dentist"]);
    crash(waiting);
    const next = await start();
    await next.signIn();
    expect(sent()).toEqual(["lunch", "dentist"]);
  });

  it("is kept with each one chosen after it, over several starts", async () => {
    await (await start()).delete(dentist);
    const before = new Map(page);
    await (await start()).delete(lunch);
    crash(before);
    expect((await start()).waiting()).toEqual(["dentist", "lunch"]);
  });
});

it("a clock that stands still or was set back does not make a later write look older", async () => {
  vi.spyOn(Date, "now").mockReturnValue(1);
  const before = new Map(page);
  const app = await start();
  await app.delete(dentist);
  await app.delete(lunch);
  expect(inFile()).toEqual(["dentist", "lunch"]);
  crash(before);
  await (await start()).delete({ ...lunch, id: "later" });
  expect(inFile()).toEqual(["dentist", "lunch", "later"]);
  vi.restoreAllMocks();
});

describe("an update from a version that kept the deletions in the pages only", () => {
  const left = async () => {
    await (await start()).delete(dentist);
    const text = page.get(LOG) as string;
    page = new Map([[LOG, text]]);
    file = {};
    return text;
  };

  it("takes them over into the file, once", async () => {
    await left();
    const app = await start();
    await app.takeOver();
    expect(inFile()).toEqual(["dentist"]);
    const { n } = file[LOG];
    await (await start()).takeOver();
    expect(file[LOG].n).toBe(n);
  });

  it("writes no file when there is nothing to take over", async () => {
    await (await start()).takeOver();
    expect(file).toEqual({});
  });

  it.each([["none", "[]"], ["one", undefined]])("a crash in its first minute loses no deletion: %s waited before", async (_, text) => {
    const old = text ?? (await left());
    page = new Map([[LOG, old]]);
    const before = new Map(page);
    const app = await start();
    await app.takeOver();
    await app.delete(lunch);
    crash(before);
    expect((await start()).waiting()).toEqual([...idsIn(old), "lunch"]);
    // and once more, before localStorage has reached the disk
    crash(before);
    const again = await start();
    await again.takeOver();
    await again.delete({ ...lunch, id: "later" });
    crash(before);
    expect((await start()).waiting()).toEqual([...idsIn(old), "lunch", "later"]);
  });
});

describe("a return to an older version", () => {
  it("finds the deletions where it keeps them", async () => {
    await (await start()).delete(dentist);
    expect(inPage()).toEqual(["dentist"]);
    expect(page.has(`${LOG}.kept`)).toBe(true);
    expect(JSON.parse(page.get(LOG) as string)).toEqual([{ draft: expect.objectContaining({ id: "dentist" }), scope: "this" }]);
  });

  it("and the update after it: what the older version sent does not go again, what was chosen in it goes", async () => {
    await (await start()).delete(dentist);
    olderVersionLeaves("[]");
    expect((await start()).waiting()).toEqual([]);

    await (await start()).delete(lunch);
    const lunchLeft = page.get(LOG) as string;
    await (await start()).delete(dentist);
    olderVersionLeaves(lunchLeft);
    const app = await start();
    expect(app.waiting()).toEqual(["lunch"]);
    await app.takeOver();
    expect(inFile()).toEqual(["lunch"]);
  });

  it("what the older version sent does not go again when it leaves the same text as before the first update", async () => {
    olderVersionLeaves("[]");
    await (await start()).delete(dentist);
    olderVersionLeaves("[]");
    expect((await start()).waiting()).toEqual([]);
  });
});

describe("a file that was not written or not read", () => {
  it("is told to the person, and the deletion goes at the next start if the pages have kept it", async () => {
    broken = "write";
    const app = await start();
    await app.choose(dentist);
    expect(app.error()).toBe(t.errors.deleteNotSaved);
    broken = undefined;
    const next = await start();
    expect(next.waiting()).toEqual(["dentist"]);
    await next.takeOver();
    expect(inFile()).toEqual(["dentist"]);
  });

  it("does not bring back a deletion taken back meanwhile", async () => {
    page.set(LOG, "[]");
    const app = await start();
    await app.choose(dentist);
    broken = "write";
    await app.undo();
    expect([inFile(), inPage()]).toEqual([["dentist"], []]);
    expect((await start()).waiting()).toEqual([]);
  });

  it("no room left in the pages is no loss: the file has the deletion", async () => {
    await (await start()).delete(dentist);
    full = true;
    const app = await start();
    await app.delete(lunch);
    expect(app.error()).not.toBe(t.errors.deleteNotSaved);
    expect((await start()).waiting()).toEqual(["dentist", "lunch"]);
  });

  it("a storage of the pages that is switched off does not hide the file", async () => {
    await (await start()).delete(dentist);
    vi.stubGlobal("localStorage", { getItem: () => { throw new Error("SecurityError"); } });
    expect((await start()).waiting()).toEqual(["dentist"]);
  });

  it("not read: the app starts with what the pages have, and says so in the log", async () => {
    await (await start()).delete(dentist);
    broken = "read";
    expect((await start()).waiting()).toEqual(["dentist"]);
    expect(logError).toHaveBeenCalledWith("reading what the pages keep failed", { kind: "other", message: "locked" });
  });

  it("not read after a crash: the older list of the pages does not take its place", async () => {
    await (await start()).delete(lunch);
    const before = new Map(page);
    await (await start()).delete(dentist);
    crash(before);
    broken = "read";
    await (await start()).takeOver();
    broken = undefined;
    expect((await start()).waiting()).toEqual(["lunch", "dentist"]);
  });

  it("a list that is damaged is told in the log, without its text", async () => {
    file[LOG] = { n: 1, value: '[{"draft":{"title":"Dentist"' };
    expect((await start()).waiting()).toEqual([]);
    expect(logError.mock.calls).toEqual([["the log of waiting deletions is damaged"]]);
  });

  it("not read after a crash: a deletion chosen then is written all the same", async () => {
    const before = new Map(page);
    const app = await start();
    await app.delete(dentist);
    await app.delete({ ...dentist, id: "second" });
    crash(before);
    broken = "read";
    await (await start()).delete(lunch);
    broken = undefined;
    crash(before);
    expect((await start()).waiting()).toEqual(["lunch"]);
  });

  it("put aside as damaged: the next deletions are written again", async () => {
    await (await start()).delete(dentist);
    file = {};
    const app = await start();
    expect(app.waiting()).toEqual(["dentist"]);
    await app.delete(lunch);
    expect(inFile()).toEqual(["dentist", "lunch"]);
  });
});

it("a sign-out of one of two accounts: its deletion waits for its next sign-in, the one of the other account goes", async () => {
  const app = await start([ME, WORK]);
  await app.signIn();
  await app.delete(dentist);
  await app.delete(lunch, "this", `${WORK}\u0000primary`);
  await app.signOut(WORK);
  expect(inFile()).toEqual(["dentist", "lunch"]);
  online();
  await (await start([ME])).signIn();
  expect(sent()).toEqual(["dentist"]);
  expect(inFile()).toEqual(["lunch"]);
  await (await start([ME, WORK])).signIn();
  expect(sent()).toEqual(["dentist", "lunch"]);
  expect(inFile()).toEqual([]);
});

it("the deletion of an example never reaches the file", async () => {
  const app = await start([]);
  await app.choose(dentist, "this", CAL.replace(ME, DEMO));
  await app.undo();
  expect([file, page.get(LOG)]).toEqual([{}, undefined]);
});

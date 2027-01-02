import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { computerWith } from "@/shared/lib/storage.test-utils";
import type { AppError } from "./types";

const invoke = vi.hoisted(() => vi.fn());
const logError = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("./bus", () => ({ inTauri: true }));
vi.mock("@/shared/lib/log", () => ({ logError, logWarn: vi.fn() }));
const { readMine, writeMine } = await import("./mine");

beforeEach(() => {
  invoke.mockReset();
  logError.mockReset();
});

describe("what waits for Google", () => {
  it("is written under its id and read back in its order", async () => {
    invoke.mockResolvedValueOnce(null);
    await writeMine([{ id: "b", title: "Dentist" } as { id: string }], ["a"]);
    expect(invoke.mock.calls).toEqual([["mine_write", { put: [["b", '{"id":"b","title":"Dentist"}']], remove: ["a"] }]]);
    invoke.mockResolvedValueOnce([["b", '{"id":"b"}'], ["a", '{"id":"a"}']]);
    expect(await readMine()).toEqual([{ id: "b" }, { id: "a" }]);
    expect(invoke.mock.lastCall?.[0]).toBe("mine_read");
  });

  it("a damaged record is left out, the others are read", async () => {
    invoke.mockResolvedValueOnce([["a", '{"id":'], ["b", '{"id":"b"}']]);
    expect(await readMine()).toEqual([{ id: "b" }]);
    expect(logError.mock.calls).toEqual([["a record of mine.db is damaged"]]);
  });

  it("a record whose text has the id of another one goes by its own", async () => {
    invoke.mockResolvedValueOnce([["a", '{"id":"a"}'], ["b", '{"id":"a"}'], ["c", "null"]]);
    expect(await readMine()).toEqual([{ id: "a" }, { id: "b" }, { id: "c" }]);
  });

  it("goes one after another, also after one that was not written, which its writer is told", async () => {
    const answers: { done: (v: unknown) => void; fail: (e: AppError) => void }[] = [];
    invoke.mockImplementation(() => new Promise((done, fail) => answers.push({ done, fail })));
    const [first, second] = [writeMine([{ id: "a" }], []), writeMine([], ["a"])];
    const refused = expect(first).rejects.toMatchObject({ kind: "not_saved" });
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    await new Promise((later) => setTimeout(later));
    expect(answers).toHaveLength(1);
    answers[0].fail({ kind: "not_saved", message: "mine.db: SQLite 13" });
    await refused;
    await vi.waitFor(() => expect(answers).toHaveLength(2));
    answers[1].done(null);
    await second;
  });
});

describe("the mock the interface is tested on", () => {
  it("keeps the records as mine.rs does: a known id keeps its place, one taken out and put in is the last", async () => {
    vi.stubGlobal("localStorage", computerWith().open());
    onTestFinished(() => void vi.unstubAllGlobals());
    const { mockInvoke } = await import("./mock");
    const write = (put: [string, string][], remove: string[] = []) => mockInvoke("mine_write", { put, remove });
    await write([["a", "1"], ["b", "2"], ["c", "3"]]);
    await write([["b", "changed"], ["a", "new"]], ["a"]);
    expect(await mockInvoke("mine_read")).toEqual([["b", "changed"], ["c", "3"], ["a", "new"]]);
  });
});

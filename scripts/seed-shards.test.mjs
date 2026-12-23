import { describe, expect, it } from "vitest";
import { seed } from "./seed-shards.mjs";

const report = (...files) => ({ files: Object.fromEntries(files.map(([name, id]) => [name, { source: "x", mutants: [{ id, status: "Killed", killedBy: [], coveredBy: [] }] }])), testFiles: {} });
const UI = "src/ui/EventEditor.tsx";
const MODEL = "src/model/editor.ts";

describe("the results of the four old shards as a start for the new ones", () => {
  it("take a file from the old shard that owned it, not a stale copy in another", () => {
    const { files } = seed([report([UI, "1"], [MODEL, "stale"]), report([MODEL, "2"])]);

    expect(Object.keys(files)).toEqual([UI, MODEL]);
    expect(files[MODEL].mutants.map(({ id }) => id)).toEqual(["2"]);
  });

  it("go on without an old shard whose results are gone", () => {
    expect(Object.keys(seed([report([UI, "1"]), undefined]).files)).toEqual([UI]);
    expect(seed([undefined, undefined])).toBeUndefined();
  });
});

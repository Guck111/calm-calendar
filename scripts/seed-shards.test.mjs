import { describe, expect, it } from "vitest";
import { seeds } from "./seed-shards.mjs";
import { SHARDS, shardOf } from "./stryker-shard.mjs";

const mutant = (id, killedBy, coveredBy = [killedBy]) => ({ id, status: "Killed", killedBy: [killedBy], coveredBy });
const file = (...mutants) => ({ language: "typescript", source: "x", mutants });
const tests = (...ids) => ({ source: "test", tests: ids.map((id) => ({ id, name: `test ${id}` })) });

const report = (files, testFiles) => ({ schemaVersion: "2", thresholds: { high: 80, low: 60 }, files, testFiles });
const UI = "src/ui/EventEditor.tsx";
const MODEL = "src/model/editor.ts";
const old = [
  report({ [UI]: file(mutant("1", "0")), [MODEL]: file(mutant("9", "1")) }, { "src/ui/a.test.tsx": tests("0", "1", "2") }),
  report({ [MODEL]: file(mutant("1", "0", ["0", "5"])) }, { "src/model/a.test.ts": tests("0", "5"), "src/ui/a.test.tsx": tests("7") }),
];

describe("the results of the four old shards as a start for the new ones", () => {
  it("gives every shard the results of its files and nothing else", () => {
    const seeded = seeds(old);

    expect(seeded).toHaveLength(SHARDS.length);
    expect(Object.keys(seeded[shardOf(UI)].files)).toContain(UI);
    expect(seeded.flatMap(({ files }) => Object.keys(files)).toSorted()).toEqual([MODEL, UI]);
  });

  it("takes a file from the old shard that owned it, not a stale copy in another", () => {
    expect(seeds(old)[shardOf(MODEL)].files[MODEL].mutants).toHaveLength(1);
    expect(seeds(old)[shardOf(MODEL)].files[MODEL].mutants[0].id).toBe("1");
  });

  it("keeps the tests of two old shards apart, though both number them from zero, and leaves out those no mutant needs", () => {
    const nameOf = (seed, id) => Object.values(seed.testFiles).flatMap((testFile) => testFile.tests).find((test) => test.id === id)?.name;
    const model = seeds(old)[shardOf(MODEL)];
    const [killed] = model.files[MODEL].mutants;

    expect(killed.killedBy.map((id) => nameOf(model, id))).toEqual(["test 0"]);
    expect(killed.coveredBy.map((id) => nameOf(model, id))).toEqual(["test 0", "test 5"]);
    expect(Object.keys(model.testFiles)).toEqual(["src/model/a.test.ts"]);
    expect(killed.killedBy).not.toEqual(seeds(old)[shardOf(UI)].files[UI].mutants[0].killedBy);
  });

  it("does not take a test for unchanged when two old shards saved different versions of its file", () => {
    const shared = SHARDS.find((files) => ["src/ui/", "src/model/"].every((folder) => files.some((name) => name.startsWith(folder))));
    const [ui, model] = ["src/ui/", "src/model/"].map((folder) => shared.find((name) => name.startsWith(folder)));
    const at = (source, name) => report({ [name]: file(mutant("1", "0")) }, { "src/a.test.ts": { ...tests("0"), source } });

    const seed = seeds([at("strong", ui), at("weakened", model)])[shardOf(ui)];

    expect(Object.keys(seed.files)).toEqual([ui, model]);
    expect(seed.testFiles["src/a.test.ts"]).toMatchObject({ source: "strong", tests: [{ id: "0-0" }] });
  });

  it("goes on without an old shard whose results are gone", () => {
    expect(seeds([old[0], undefined]).flatMap(({ files }) => Object.keys(files))).toEqual([UI]);
  });
});

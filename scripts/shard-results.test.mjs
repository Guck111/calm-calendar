import { describe, expect, it } from "vitest";
import { merged, only } from "./shard-results.mjs";

const mutant = (id, killedBy, coveredBy = [killedBy]) => ({ id, status: "Killed", killedBy: [killedBy], coveredBy });
const file = (...mutants) => ({ language: "typescript", source: "x", mutants });
const tests = (source, ...ids) => ({ source, tests: ids.map((id) => ({ id, name: `test ${id}` })) });
const report = (files, testFiles) => ({ schemaVersion: "2", thresholds: { high: 80, low: 60 }, files, testFiles });

const reports = [
  report({ "src/a.ts": file(mutant("1", "0")) }, { "src/a.test.ts": tests("test", "0", "1") }),
  report({ "src/b.ts": file(mutant("1", "0", ["0", "5"])) }, { "src/b.test.ts": tests("test", "0", "5"), "src/a.test.ts": tests("test", "7") }),
];
const nameOf = ({ testFiles }, id) => Object.values(testFiles).flatMap((testFile) => testFile.tests).find((test) => test.id === id)?.name;

describe("the results of all shards in one file", () => {
  it("have the files of every shard, with the tests of each kept apart though all number them from zero", () => {
    const all = merged(reports);
    const [a, b] = ["src/a.ts", "src/b.ts"].map((name) => all.files[name].mutants[0]);

    expect(a.killedBy).not.toEqual(b.killedBy);
    expect(a.killedBy.map((id) => nameOf(all, id))).toEqual(["test 0"]);
    expect(b.coveredBy.map((id) => nameOf(all, id))).toEqual(["test 0", "test 5"]);
  });

  it("leave out the tests no mutant needs", () => {
    expect(Object.values(merged(reports).testFiles).flatMap((testFile) => testFile.tests)).toHaveLength(3);
  });

  it("do not take a test for unchanged when two shards saved different versions of its file", () => {
    const strong = report({ "src/a.ts": file(mutant("1", "0")) }, { "src/a.test.ts": tests("strong", "0") });
    const weakened = report({ "src/b.ts": file(mutant("1", "0")) }, { "src/a.test.ts": tests("weakened", "0") });

    const all = merged([strong, weakened]);

    expect(Object.keys(all.files)).toEqual(["src/a.ts", "src/b.ts"]);
    expect(all.testFiles["src/a.test.ts"].source).toBe("strong");
    expect(nameOf(all, all.files["src/b.ts"].mutants[0].killedBy[0])).toBeUndefined();
  });
});

describe("the results one shard starts from", () => {
  it("are those of its files with the tests they need, so another number of shards loses nothing", () => {
    const own = only(merged(reports), (name) => name === "src/b.ts");

    expect(Object.keys(own.files)).toEqual(["src/b.ts"]);
    expect(Object.keys(own.testFiles)).toEqual(["src/b.test.ts"]);
  });
});

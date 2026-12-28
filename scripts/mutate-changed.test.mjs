import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { keepOnly, strykerPlugins } from "./changed-lines-only.mjs";
import { changedSince } from "./changed-since.mjs";
import { nearestTests, testChangedLines } from "./mutate-changed.mjs";

let folder;
const write = (file, text) => {
  mkdirSync(join(folder, file, ".."), { recursive: true });
  writeFileSync(join(folder, file), text);
};
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "mutate-changed-"));
});
afterEach(() => rmSync(folder, { recursive: true }));

const git = (...args) => {
  const { status, stderr } = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: folder, encoding: "utf8" });
  if (status !== 0) throw new Error(stderr);
};

describe("the changed lines", () => {
  it("are those of the branch, of files not committed yet and of files git does not know yet, but not those of the base", () => {
    write("src/a.ts", "1\n2\n3\n");
    write("src/b.ts", "1\n2\n");
    git("init", "-q", "-b", "base");
    git("add", ".");
    git("commit", "-qm", "start");
    git("switch", "-qc", "branch");
    write("src/a.ts", "1\nnew\n3\n");
    git("commit", "-qam", "change");
    git("switch", "-q", "base");
    write("src/b.ts", "1\nof the base\n");
    git("commit", "-qam", "base goes on");
    git("switch", "-q", "branch");
    write("src/a.ts", "1\nnew\n3\nnot committed\n");
    write("src/c.ts", "1\n2\n");
    write("other/d.ts", "1\n");

    const changed = changedSince("base", folder);

    expect([...changed].map(([file, lines]) => [file, [...lines]])).toEqual([["src/a.ts", [2, 4]], ["src/c.ts", [1, 2]]]);
  });

  it("are an error when the base is unknown, not an empty change", () => {
    git("init", "-q");

    expect(() => changedSince("origin/main", folder)).toThrow(/origin\/main/);
  });
});

describe("the nearest tests of a changed file", () => {
  it("are those that import its code, not only its types", () => {
    write("src/lib/a.ts", "");
    write("src/lib/a.test.ts", 'import { a } from "./a";');
    write("src/ui/View.test.tsx", 'const { a } = await import("../lib/a");');
    write("src/ui/mocked.test.ts", 'vi.mock("../lib/a", () => ({}));');
    write("src/lib/types.test.ts", 'import type { A } from "./a";\nimport { b } from "./b";');
    write("src/ui/Short.test.tsx", 'import { a } from "@/lib/a";');
    write("src/ui/other.test.ts", 'import { a } from "@/ui/lib/a";');
    write("src/lib/ab.test.ts", 'import { ab } from "./ab";');

    expect(nearestTests(["src/lib/a.ts"], folder)).toEqual(["src/lib/a.test.ts", "src/ui/Short.test.tsx", "src/ui/View.test.tsx"]);
  });

  it("are also those that import it by its folder or with its extension", () => {
    write("src/lib/dir/index.test.ts", 'import { a } from ".";');
    write("src/lib/folder.test.ts", 'import { a } from "./dir";');
    write("src/lib/named.test.ts", 'import { a } from "./dir/index.ts";');

    expect(nearestTests(["src/lib/dir/index.ts"], folder).sort()).toEqual(["src/lib/dir/index.test.ts", "src/lib/folder.test.ts", "src/lib/named.test.ts"]);
  });
});

describe("the run over the changed lines", () => {
  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    write("stryker.config.json", JSON.stringify({ mutate: ["src/**/*.ts", "!src/**/*.test.ts"], thresholds: {} }));
    write("src/a.test.ts", 'import { a } from "./a";');
    git("init", "-q", "-b", "main");
    git("add", ".");
    git("commit", "-qm", "start");
  });
  afterEach(() => vi.restoreAllMocks());

  /** Stryker, giving the one mutant of src/a.ts the next status at each run */
  const stryker = (...statuses) => {
    const runs = [];
    const run = async (options) => {
      const start = existsSync(options.incrementalFile) ? JSON.parse(readFileSync(options.incrementalFile, "utf8")) : undefined;
      runs.push({ options, start });
      const status = statuses[runs.length - 1];
      if (!status) throw new Error("Stryker failed");
      const mutant = { status, static: true, mutatorName: "M", replacement: "x", location: { start: { line: 1, column: 1 }, end: { line: 1, column: 6 } } };
      writeFileSync(options.incrementalFile, JSON.stringify({ files: { "src/a.ts": { source: "a > 0;\n", mutants: [mutant] } } }));
    };
    return { runs, code: () => testChangedLines(["--since", "main"], folder, run) };
  };
  const leftovers = ({ runs }) => runs.filter(({ options }) => existsSync(dirname(options.incrementalFile)));

  it("passes after the nearest tests alone when they catch every mutant", async () => {
    write("src/a.ts", "1\n");
    const run = stryker("Killed");

    expect(await run.code()).toBe(0);
    expect(run.runs.map(({ options }) => [options.mutate, options.testFiles])).toEqual([[["src/a.ts"], ["src/a.test.ts"]]]);
    expect(leftovers(run)).toEqual([]);
  });

  it("tries a survivor again on all the related tests, not trusting its first result, and passes when they catch it", async () => {
    write("src/a.ts", "1\n");
    const run = stryker("Survived", "Killed");

    expect(await run.code()).toBe(0);
    expect(run.runs[1].options.testFiles).toBeUndefined();
    expect(run.runs[1].start.files["src/a.ts"].mutants).toEqual([]);
  });

  it("fails and names the mutant that survived them all", async () => {
    write("src/a.ts", "1\n");
    const run = stryker("Survived", "Survived");

    expect(await run.code()).toBe(1);
    expect(console.log).toHaveBeenCalledWith("src/a.ts:1 M: x");
    expect(leftovers(run)).toEqual([]);
  });

  it("passes with a survivor that is on the list of allowed mutants", async () => {
    write("src/a.ts", "a > 0;\n");
    write("scripts/allowed-mutants.json", JSON.stringify([{ line: "a > 0;", mutator: "M", original: "a > 0", replacement: "x", times: 1, why: "nobody sees it" }]));
    const { runs, code } = stryker("Survived");

    expect(await code()).toBe(0);
    expect(runs).toHaveLength(1);
  });

  it("runs the tests in UTC, as CI does: another time zone here can catch what lives there", async () => {
    write("src/a.ts", "1\n");
    const zones = [];
    const seen = () => spawnSync(process.execPath, ["-p", "Intl.DateTimeFormat().resolvedOptions().timeZone + new Date(0).getHours()"], { encoding: "utf8" }).stdout.trim();
    const before = process.env.NODE_OPTIONS;
    const run = async (options) => {
      zones.push(seen());
      writeFileSync(options.incrementalFile, JSON.stringify({ files: {} }));
    };

    expect(await testChangedLines(["--since", "main"], folder, run)).toBe(0);
    expect(zones).toEqual(["UTC0"]);
    expect(process.env.NODE_OPTIONS).toBe(before);
  });

  it("leaves nothing behind when Stryker fails, and does not pass", async () => {
    write("src/a.ts", "1\n");
    const run = stryker();

    await expect(run.code()).rejects.toThrow("Stryker failed");
    expect(leftovers(run)).toEqual([]);
  });

  it("does not start Stryker when only files that are not mutated changed", async () => {
    write("src/b.test.ts", "1\n");
    const run = stryker("Survived");

    expect(await run.code()).toBe(0);
    expect(run.runs).toEqual([]);
  });
});

describe("the code left out of the run", () => {
  const [{ value: ignorer }] = strykerPlugins;
  const reason = (file, start, end) =>
    ignorer.shouldIgnore({ node: { loc: { start: { line: start }, end: { line: end } } }, hub: { file: { opts: { filename: join(process.cwd(), file) } } } });

  it("is what has no changed line inside, while a block that only contains one is tested, as in CI", () => {
    keepOnly(new Map([["src/a.ts", new Set([5])]]));

    expect(reason("src/a.ts", 1, 9)).toBeUndefined();
    expect(reason("src/a.ts", 5, 5)).toBeUndefined();
    expect(reason("src/a.ts", 6, 9)).toBe("No changed line");
  });
});

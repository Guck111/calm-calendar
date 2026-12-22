import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { keepOnly, strykerPlugins } from "./changed-lines-only.mjs";
import { changedSince } from "./changed-since.mjs";
import { nearestTests } from "./mutate-changed.mjs";

let folder;
const write = (file, text) => {
  mkdirSync(join(folder, file, ".."), { recursive: true });
  writeFileSync(join(folder, file), text);
};
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "mutate-changed-"));
});
afterEach(() => rmSync(folder, { recursive: true }));

describe("the changed lines", () => {
  const git = (...args) => {
    const { status, stderr } = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: folder, encoding: "utf8" });
    if (status !== 0) throw new Error(stderr);
  };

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
    write("src/lib/ab.test.ts", 'import { ab } from "./ab";');

    expect(nearestTests(["src/lib/a.ts"], folder)).toEqual(["src/lib/a.test.ts", "src/ui/View.test.tsx"]);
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

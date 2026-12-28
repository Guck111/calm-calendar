import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { testZones, vitest as realRun } from "./test-zones.mjs";

let folder;
const write = (file, text) => {
  mkdirSync(join(folder, file, ".."), { recursive: true });
  writeFileSync(join(folder, file), text);
};
const git = (...args) => {
  const { status, stderr } = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: folder, encoding: "utf8" });
  if (status !== 0) throw new Error(stderr);
};
const commit = (message) => {
  git("add", "-A");
  git("commit", "-qm", message);
};
/** What is written so far is not part of the change */
const onBase = () => {
  commit("base");
  git("switch", "-q", "main");
  git("merge", "-q", "branch");
  git("switch", "-q", "branch");
};

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "test-zones-"));
  vi.spyOn(console, "log").mockImplementation(() => {});
  write("src/lib/a.ts", "1\n");
  write("src/lib/a.test.ts", 'import { a } from "./a";');
  write("src/lib/other.test.ts", 'import { other } from "./other";');
  write("src/lib/gone.test.ts", "1\n");
  write("scripts/tool.mjs", "1\n");
  write("scripts/tool.test.mjs", 'import { tool } from "./tool.mjs";');
  write("analytics/test/own.test.ts", "1\n");
  git("init", "-q", "-b", "main");
  commit("start");
  git("switch", "-qc", "branch");
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(folder, { recursive: true });
});

// as Intl names them: Asia/Kolkata is Asia/Calcutta there
const ZONES = ["UTC", "America/Los_Angeles", "Asia/Kolkata", "Pacific/Auckland"].map((timeZone) => new Intl.DateTimeFormat("en", { timeZone }).resolvedOptions().timeZone);
const zoneOf = (env) =>
  spawnSync(process.execPath, ["-p", "Intl.DateTimeFormat().resolvedOptions().timeZone"], { env, encoding: "utf8" }).stdout.trim();

/** Vitest, failing in the given zones */
const vitest = (...failing) => {
  const runs = [];
  const run = (files, env) => {
    const zone = zoneOf(env);
    runs.push({ zone, files });
    return failing.includes(zone) ? 1 : 0;
  };
  return { runs, code: () => testZones(["--since", "main"], folder, run) };
};
const printed = () => console.log.mock.calls.join("\n");

describe("the tests of a change in other time zones", () => {
  it("are those changed or new, committed or not, and those that import changed code, in UTC and the zones of CI", async () => {
    write("src/lib/a.ts", "2\n");
    write("scripts/tool.mjs", "2\n");
    commit("code");
    write("src/ui/New.test.tsx", "1\n");
    write("analytics/test/own.test.ts", "2\n");
    rmSync(join(folder, "src/lib/gone.test.ts"));
    const run = vitest();

    expect(await run.code()).toBe(0);
    expect(run.runs.map(({ zone }) => zone)).toEqual(ZONES);
    expect(run.runs[0].files).toEqual(["scripts/tool.test.mjs", "src/lib/a.test.ts", "src/ui/New.test.tsx"]);
  });

  it("run a changed test file that imports nothing changed", async () => {
    write("src/lib/other.test.ts", "changed\n");
    const run = vitest();

    expect(await run.code()).toBe(0);
    expect(run.runs[0].files).toEqual(["src/lib/other.test.ts"]);
  });

  it("are also those that reach changed code through other modules, a re-export included", async () => {
    write("src/lib/deep.ts", "1\n");
    write("src/lib/middle.ts", 'export * from "./deep";\nexport { b } from "./b";');
    write("src/lib/top.ts", 'import { a } from "./middle";');
    write("src/lib/top.test.ts", 'import { top } from "./top";');
    write("src/lib/typed.test.ts", 'export type { A } from "./deep";');
    onBase();
    write("src/lib/deep.ts", "2\n");
    const run = vitest();

    await run.code();

    expect(run.runs[0].files).toEqual(["src/lib/top.test.ts"]);
  });

  it("are also those that import a changed file as raw text or from the root", async () => {
    write("src/text.test.ts", 'import text from "./lib/a.ts?raw";');
    write("src/version.test.ts", 'import config from "@root/src-tauri/conf.json";');
    write("src-tauri/conf.json", "{}");
    onBase();
    write("src-tauri/conf.json", "[]");
    write("src/lib/a.ts", "2\n");
    const run = vitest();

    await run.code();

    expect(run.runs[0].files).toEqual(["src/lib/a.test.ts", "src/text.test.ts", "src/version.test.ts"]);
  });

  it("are those that still import a removed file", async () => {
    rmSync(join(folder, "src/lib/a.ts"));
    const run = vitest();

    await run.code();

    expect(run.runs[0].files).toEqual(["src/lib/a.test.ts"]);
  });

  it("run once and end, not waiting for changes", () => {
    const spawn = vi.fn(() => ({ status: 3 }));

    expect(realRun(["src/a.test.ts"], {}, spawn)).toBe(3);
    const [, args] = spawn.mock.calls[0];
    expect(args.slice(1)).toEqual(["run", "--reporter=dot", "src/a.test.ts"]);
  });

  it("fail when one zone fails, name it and still try the others", async () => {
    write("src/lib/a.ts", "2\n");
    const run = vitest("Pacific/Auckland", "America/Los_Angeles");

    expect(await run.code()).toBe(1);
    expect(run.runs).toHaveLength(4);
    expect(printed()).toContain("Failed in America/Los_Angeles, Pacific/Auckland");
  });

  it("are not run when nothing changed", async () => {
    const run = vitest("UTC");

    expect(await run.code()).toBe(0);
    expect(run.runs).toEqual([]);
    expect(printed()).toContain("No tests of a change since main");
  });
});

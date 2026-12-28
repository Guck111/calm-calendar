import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { badge, latestRunOfMain } from "./badges.mjs";

const SCRIPT = fileURLToPath(new URL("./badges.mjs", import.meta.url));

const run = (command, input) => {
  const folder = mkdtempSync(join(tmpdir(), "badges-"));
  const [from, to] = [join(folder, "in.json"), join(folder, "out.json")];
  writeFileSync(from, JSON.stringify(input));
  const { status, stdout } = spawnSync(process.execPath, [SCRIPT, command, from, to], { encoding: "utf8" });
  const written = command === "coverage" && status === 0 ? JSON.parse(readFileSync(to, "utf8")) : null;
  rmSync(folder, { recursive: true });
  return { status, stdout, written };
};

const artifact = (id, created, over = {}) => ({
  expired: false,
  created_at: created,
  workflow_run: { id, head_branch: "main", repository_id: 1, head_repository_id: 1, ...over },
});

describe("badges", () => {
  it("is the JSON of a shields.io endpoint, never rounded up", () => {
    expect(badge("line coverage", 99.96)).toEqual({ schemaVersion: 1, label: "line coverage", message: "99.9%", color: "brightgreen" });
    expect(badge("x", 98).message).toBe("98.0%");
    expect(badge("x", 100).message).toBe("100.0%");
    expect([90, 89.99, 75, 74.99].map((percent) => badge("x", percent).color)).toEqual(["brightgreen", "yellow", "yellow", "red"]);
  });

  it("refuses a number that is not a percentage", () => {
    for (const percent of [Number.NaN, undefined, "99", -1, 101]) expect(() => badge("x", percent)).toThrow("percentage");
  });

  it("writes the line coverage of a vitest summary", () => {
    expect(run("coverage", { total: { lines: { pct: 99.86 } } }).written).toMatchObject({ label: "line coverage", message: "99.8%" });
    expect(run("coverage", { total: { lines: { pct: "Unknown" } } }).status).not.toBe(0);
  });

  it("takes the newest artifact of main of this repository", () => {
    const artifacts = [
      artifact(1, "2026-12-01T00:00:00Z"),
      artifact(2, "2026-12-03T00:00:00Z"),
      artifact(3, "2026-12-04T00:00:00Z", { head_repository_id: 2 }),
      artifact(4, "2026-12-05T00:00:00Z", { head_branch: "topic" }),
      { ...artifact(5, "2026-12-06T00:00:00Z"), expired: true },
    ];
    expect(latestRunOfMain(artifacts)).toBe(2);
    expect(run("run", { artifacts }).stdout.trim()).toBe("2");
  });

  it("prints nothing when main has no artifact", () => {
    expect(latestRunOfMain([])).toBeUndefined();
    expect(run("run", { artifacts: [] })).toMatchObject({ status: 0, stdout: "" });
  });
});

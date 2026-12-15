import { readdirSync } from "node:fs";
import { posix } from "node:path";
import { describe, expect, it } from "vitest";
import { SHARDS, shardOf, shardOptions } from "./stryker-shard.mjs";

const BASE = {
  testRunner: "vitest",
  mutate: ["src/**/*.ts", "src/ui/App.tsx", "!src/**/*.test.ts"],
  thresholds: { high: 80, low: 60, break: 87 },
};

const sourceFiles = () =>
  readdirSync("src", { recursive: true })
    .map((file) => posix.join("src", file.replaceAll("\\", "/")))
    .filter((file) => /\.tsx?$/.test(file) && !/\.(test|d)\.tsx?$/.test(file));

describe("stryker shard", () => {
  it("mutates the configured files minus the files of every other shard", () => {
    const others = SHARDS.filter((_, shard) => shard !== 1).flat();

    expect(shardOptions(BASE, 1).mutate).toEqual([...BASE.mutate, ...others.map((glob) => `!${glob}`)]);
  });

  it("never breaks on its own score: the overall score decides", () => {
    expect(shardOptions(BASE, 0).thresholds).toEqual({ high: 80, low: 60, break: null });
    expect(shardOptions(BASE, 0).testRunner).toBe("vitest");
  });

  it("refuses a shard that does not exist", () => {
    expect(() => shardOptions(BASE, SHARDS.length)).toThrow();
    expect(() => shardOptions(BASE, Number.NaN)).toThrow();
  });

  it("puts every source file in exactly one shard", () => {
    const unplaced = sourceFiles().filter(
      (file) => SHARDS.filter((globs) => globs.some((glob) => posix.matchesGlob(file, glob))).length !== 1,
    );

    expect(sourceFiles().length).toBeGreaterThan(100);
    expect(unplaced).toEqual([]);
  });

  it("spreads the quick-add language files over the shards the weekly full run left room in", () => {
    const shards = (langs) => langs.map((lang) => shardOf(`src/shared/lib/quick-${lang}.ts`));

    expect(shards(["ar", "es", "pt", "hi"])).toEqual([0, 0, 0, 0]);
    expect(shards(["bn", "fr"])).toEqual([2, 2]);
    expect(shards(["en", "ru", "detect"])).toEqual([3, 3, 3]);
  });
});

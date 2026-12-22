import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isMutated, mutatedFiles, PULL_REQUEST_SHARDS, SHARDS, shardOf, shardOptions } from "./stryker-shard.mjs";

const BASE = JSON.parse(readFileSync("stryker.config.json", "utf8"));

describe("which files are mutated", () => {
  const MUTATE = ["src/**/*.ts", "src/ui/App.tsx", "!src/**/*.test.ts", "!src/i18n/!(index).ts"];

  it("follows the patterns of the config, where a later one takes back what an earlier one gave", () => {
    const files = ["src/a.ts", "src/lib/b.ts", "src/ui/App.tsx", "src/i18n/index.ts"];

    expect(files.filter((file) => isMutated(file, MUTATE))).toEqual(files);
    expect(["src/a.test.ts", "src/ui/Other.tsx", "src/i18n/de.ts"].filter((file) => isMutated(file, MUTATE))).toEqual([]);
  });

  it("finds the mutated files of the app, without tests, dictionaries and mock data", () => {
    const files = mutatedFiles(BASE.mutate);

    expect(files.length).toBeGreaterThan(100);
    expect(files).toEqual(expect.arrayContaining(["src/shared/api/calendar.ts", "src/ui/EventEditor.tsx", "src/shared/i18n/index.ts"]));
    expect(files.filter((file) => /\.test\.|\.d\.ts$|api\/(mock|types)\.ts$|i18n\/de\.ts$/.test(file))).toEqual([]);
  });
});

describe("stryker shard", () => {
  it("tests every mutated file in exactly one shard", () => {
    const tested = SHARDS.flatMap((_, shard) => shardOptions(BASE, shard).mutate);

    expect(tested.toSorted()).toEqual(mutatedFiles(BASE.mutate).toSorted());
  });

  it("gives a file that no shard lists to one of them, always the same", () => {
    const added = Array.from({ length: 200 }, (_, i) => `src/shared/api/new-module-${i}.ts`);
    const shards = added.map(shardOf);

    expect(shards.every((shard) => shard in SHARDS)).toBe(true);
    expect(added.map(shardOf)).toEqual(shards);
    expect(new Set(shards).size).toBe(SHARDS.length);
  });

  it("tests every mutated file in exactly one of the fewer shards of a pull request, whole batches together", () => {
    const shards = Array.from({ length: PULL_REQUEST_SHARDS }, (_, shard) => shardOptions(BASE, shard, PULL_REQUEST_SHARDS).mutate);

    expect(shards.flat().toSorted()).toEqual(mutatedFiles(BASE.mutate).toSorted());
    for (const batch of SHARDS) expect(shards.filter((files) => batch.some((file) => files.includes(file)))).toHaveLength(1);
  });

  it("lists no file twice", () => {
    expect(new Set(SHARDS.flat()).size).toBe(SHARDS.flat().length);
  });

  it("has work for every shard, since Stryker fails on nothing to mutate", () => {
    expect(SHARDS.filter((_, shard) => shardOptions(BASE, shard).mutate.length === 0)).toEqual([]);
  });

  it("never breaks on its own score: the overall score decides", () => {
    expect(shardOptions(BASE, 0).thresholds).toEqual({ ...BASE.thresholds, break: null });
    expect(shardOptions(BASE, 0).testRunner).toBe("vitest");
  });

  it("refuses a shard that does not exist", () => {
    expect(() => shardOptions(BASE, SHARDS.length)).toThrow();
    expect(() => shardOptions(BASE, Number.NaN)).toThrow();
    expect(() => shardOptions(BASE, 6, 6)).toThrow();
    expect(() => shardOptions(BASE, 0, Number.NaN)).toThrow();
  });
});

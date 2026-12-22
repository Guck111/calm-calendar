import { readdirSync, readFileSync } from "node:fs";
import { posix } from "node:path";

/** The files of each shard of a full run, balanced by scripts/balance-shards.mjs */
export const SHARDS = JSON.parse(readFileSync(new URL("./stryker-shards.json", import.meta.url), "utf8"));

/** A shard first runs almost all the tests, about 3 minutes, so a run with few mutants to test takes several batches into each */
export const PULL_REQUEST_SHARDS = 6;

const listed = new Map(SHARDS.flatMap((files, shard) => files.map((file) => [file, shard])));
const hash = (text) => [...text].reduce((sum, char) => (sum * 31 + char.codePointAt(0)) >>> 0, 0);

/** A file that no shard lists, such as a new one, goes by its name, so it always stays in the same shard */
export const shardOf = (file) => listed.get(file) ?? hash(file) % SHARDS.length;

export const isInShard = (file, shard, count) => shardOf(file) % count === shard;

/** As Stryker reads the `mutate` list: the last pattern that matches decides */
export const isMutated = (file, mutate) =>
  mutate.findLast((pattern) => posix.matchesGlob(file, pattern.replace(/^!/, "")))?.startsWith("!") === false;

export const sourceFiles = (root = ".") =>
  readdirSync(posix.join(root, "src"), { recursive: true })
    .map((file) => posix.join("src", file.replaceAll("\\", "/")))
    .filter((file) => /\.tsx?$/.test(file));

// Node reads a glob anew for every file: a third of a second for the whole list on a CI runner, asked for once per shard
const found = new WeakMap();
export function mutatedFiles(mutate) {
  if (!found.has(mutate)) found.set(mutate, sourceFiles().filter((file) => isMutated(file, mutate)));
  return found.get(mutate);
}

export function shardOptions(base, shard, count = SHARDS.length) {
  if (!(shard >= 0 && shard < count && count <= SHARDS.length)) throw new Error(`No Stryker shard ${shard} of ${count}`);
  return {
    ...base,
    mutate: mutatedFiles(base.mutate).filter((file) => isInShard(file, shard, count)),
    thresholds: { ...base.thresholds, break: null },
  };
}

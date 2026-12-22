import { readdirSync, readFileSync } from "node:fs";
import { posix } from "node:path";

/** The files of each shard, balanced by scripts/balance-shards.mjs */
export const SHARDS = JSON.parse(readFileSync(new URL("./stryker-shards.json", import.meta.url), "utf8"));

const listed = new Map(SHARDS.flatMap((files, shard) => files.map((file) => [file, shard])));
const hash = (text) => [...text].reduce((sum, char) => (sum * 31 + char.codePointAt(0)) >>> 0, 0);

/** A file that no shard lists, such as a new one, goes by its name, so it always stays in the same shard */
export const shardOf = (file) => listed.get(file) ?? hash(file) % SHARDS.length;

/** As Stryker reads the `mutate` list: the last pattern that matches decides */
export const isMutated = (file, mutate) =>
  mutate.findLast((pattern) => posix.matchesGlob(file, pattern.replace(/^!/, "")))?.startsWith("!") === false;

export const sourceFiles = (root = ".") =>
  readdirSync(posix.join(root, "src"), { recursive: true })
    .map((file) => posix.join("src", file.replaceAll("\\", "/")))
    .filter((file) => /\.tsx?$/.test(file));

export const mutatedFiles = (mutate) => sourceFiles().filter((file) => isMutated(file, mutate));

export function shardOptions(base, shard) {
  if (!SHARDS[shard]) throw new Error(`No Stryker shard ${shard}: expected 0 to ${SHARDS.length - 1}`);
  return {
    ...base,
    mutate: mutatedFiles(base.mutate).filter((file) => shardOf(file) === shard),
    thresholds: { ...base.thresholds, break: null },
  };
}

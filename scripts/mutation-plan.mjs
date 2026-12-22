import { existsSync, readFileSync } from "node:fs";
import { changedLines } from "./mutants-in-diff.mjs";
import { SHARDS } from "./stryker-shard.mjs";

const WHOLE_CRATE = 8;
// About 20 mutants, 10 minutes of a runner: a new runner needs 3 minutes before its first mutant
const LINES_OF_A_RUNNER = 300;

const numbers = (count) => Array.from({ length: count }, (_, i) => i);

/** Without a diff the whole crate is tested */
export function rustShards(diff) {
  if (diff === undefined) return numbers(WHOLE_CRATE);
  const changed = [...changedLines(diff)].filter(([file]) => file.endsWith(".rs"));
  if (changed.length === 0) return [];
  const lines = changed.reduce((sum, [, { size }]) => sum + size, 0);
  return numbers(Math.min(Math.max(Math.ceil(lines / LINES_OF_A_RUNNER), 1), WHOLE_CRATE));
}

if (process.argv[1]?.endsWith("mutation-plan.mjs")) {
  const diffFile = process.argv[2];
  const diff = existsSync(diffFile) ? readFileSync(diffFile, "utf8") : undefined;
  console.log(`ts=${JSON.stringify(numbers(SHARDS.length))}`);
  console.log(`rust=${JSON.stringify(rustShards(diff))}`);
}

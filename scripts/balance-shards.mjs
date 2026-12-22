import { readFileSync, writeFileSync } from "node:fs";
import { readReports } from "./mutation-score.mjs";
import { mutatedFiles, SHARDS } from "./stryker-shard.mjs";

const PROCESSES = 4;
// The part of a full run that is not in the durations of the mutants, on average for one mutant (run of 2026-12-21)
const START_OF_A_MUTANT = 2300;

export const measuredMinutes = (reports) =>
  new Map(
    reports.flatMap(({ files }) =>
      Object.entries(files).map(([file, { mutants }]) => [
        file,
        mutants.reduce((sum, { duration = 0 }) => sum + duration + START_OF_A_MUTANT, 0) / PROCESSES / 60_000,
      ]),
    ),
  );

export function balance(minutes, count) {
  const shards = Array.from({ length: count }, () => ({ files: [], total: 0 }));
  for (const [file, time] of [...minutes].sort(([, a], [, b]) => b - a)) {
    const shortest = shards.reduce((least, shard) => (shard.total < least.total ? shard : least));
    shortest.files.push(file);
    shortest.total += time;
  }
  return shards.map(({ files }) => files);
}

if (process.argv[1]?.endsWith("balance-shards.mjs")) {
  const { mutate } = JSON.parse(readFileSync(new URL("../stryker.config.json", import.meta.url), "utf8"));
  const current = new Set(mutatedFiles(mutate));
  const minutes = new Map([...measuredMinutes(readReports(process.argv[2]))].filter(([file]) => current.has(file)));
  const shards = balance(minutes, SHARDS.length);
  writeFileSync(new URL("./stryker-shards.json", import.meta.url), `${JSON.stringify(shards, null, 2)}\n`);
  const total = (files) => files.reduce((sum, file) => sum + minutes.get(file), 0);
  console.log(`Minutes of the shards: ${shards.map((files) => Math.round(total(files))).join(", ")}`);
}

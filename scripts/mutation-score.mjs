import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { SHARDS, shardOf } from "./stryker-shard.mjs";

const DETECTED = ["Killed", "Timeout"];
export const UNDETECTED = ["Survived", "NoCoverage"];

export function mutationScore(reports) {
  const statuses = reports.flatMap((report) =>
    Object.values(report.files).flatMap((file) => file.mutants.map((mutant) => mutant.status)),
  );
  const detected = statuses.filter((status) => DETECTED.includes(status)).length;
  const valid = detected + statuses.filter((status) => UNDETECTED.includes(status)).length;
  return valid > 0 ? (detected / valid) * 100 : Number.NaN;
}

const SHARD_REPORT = /stryker-report-(\d+)[\\/]mutation\.json$/;

const ownFiles = (report, shard) => ({
  files: Object.fromEntries(Object.entries(report.files).filter(([file]) => shardOf(file) === shard)),
});

export const readReports = (folder) =>
  readdirSync(folder, { recursive: true }).flatMap((file) => {
    const shard = file.match(SHARD_REPORT)?.[1];
    return shard === undefined ? [] : [ownFiles(JSON.parse(readFileSync(join(folder, file), "utf8")), Number(shard))];
  });

if (process.argv[1]?.endsWith("mutation-score.mjs")) {
  const folder = process.argv[2];
  const reports = readReports(folder);
  if (reports.length !== SHARDS.length) {
    console.error(`Expected ${SHARDS.length} Stryker reports in ${folder}, found ${reports.length}`);
    process.exit(1);
  }
  const breaking = JSON.parse(readFileSync(new URL("../stryker.config.json", import.meta.url), "utf8")).thresholds.break;
  const score = mutationScore(reports);
  console.log(`Overall mutation score ${score.toFixed(2)}, break threshold ${breaking}`);
  if (!(score >= breaking)) process.exit(1);
}

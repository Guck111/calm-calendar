import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isInShard } from "./stryker-shard.mjs";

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

const SHARD_REPORT = /stryker-report-(\d+)-of-(\d+)[\\/]mutation\.json$/;

const ownFiles = (report, shard, count) => ({
  ...report,
  files: Object.fromEntries(Object.entries(report.files).filter(([file]) => isInShard(file, shard, count))),
});

const reportFiles = (folder) => readdirSync(folder, { recursive: true }).filter((file) => SHARD_REPORT.test(file));

/** How many shards the run had, by the names of its reports */
export const shardCount = (folder) => Math.max(0, ...reportFiles(folder).map((file) => Number(file.match(SHARD_REPORT)[2])));

export const readReports = (folder) =>
  reportFiles(folder).map((file) => {
    const [shard, count] = file.match(SHARD_REPORT).slice(1).map(Number);
    return ownFiles(JSON.parse(readFileSync(join(folder, file), "utf8")), shard, count);
  });

if (process.argv[1]?.endsWith("mutation-score.mjs")) {
  const folder = process.argv[2];
  const reports = readReports(folder);
  const count = shardCount(folder);
  if (count === 0 || reports.length !== count) {
    console.error(`Expected ${count} Stryker reports in ${folder}, found ${reports.length}`);
    process.exit(1);
  }
  const breaking = JSON.parse(readFileSync(new URL("../stryker.config.json", import.meta.url), "utf8")).thresholds.break;
  const score = mutationScore(reports);
  console.log(`Overall mutation score ${score.toFixed(2)}, break threshold ${breaking}`);
  if (!(score >= breaking)) process.exit(1);
}

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, posix } from "node:path";
import { merged, only } from "./shard-results.mjs";

/** The four shards the workflow had before: the saved results of a file are those of the shard that owned it */
const OLD_SHARDS = [
  ["src/ui/**", "src/shared/lib/quick-@(ar|es|pt|hi).ts"],
  ["src/model/**", "src/shared/lib/ics.ts"],
  ["src/shared/lib/!(quick-*|ics.ts)", "src/shared/lib/quick-@(bn|fr).ts", "src/shared/telemetry/**", "src/widget/**", "src/app/**"],
  [
    "src/shared/lib/quick-!(ar|es|pt|hi|bn|fr).ts",
    "src/shared/api/**",
    "src/shared/i18n/**",
    "src/alert/**",
    "src/agenda/**",
    "src/quick/**",
    "src/settings/**",
    "src/*",
  ],
];
const ownedBy = (file, shard) => OLD_SHARDS[shard].some((glob) => posix.matchesGlob(file, glob));

export function seed(oldReports) {
  const own = oldReports.flatMap((report, shard) => (report ? [only(report, (file) => ownedBy(file, shard))] : []));
  return own.length > 0 ? merged(own) : undefined;
}

if (process.argv[1]?.endsWith("seed-shards.mjs")) {
  const [from, to] = process.argv.slice(2);
  const old = OLD_SHARDS.map((_, shard) => {
    const file = join(from, `stryker-incremental-${shard}.json`);
    return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : undefined;
  });
  const results = seed(old);
  console.log(`${old.filter(Boolean).length} of ${old.length} old shards have saved results`);
  if (results) writeFileSync(to, JSON.stringify(results));
}

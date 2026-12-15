import { posix } from "node:path";

export const SHARDS = [
  ["src/ui/**", "src/shared/lib/quick-@(ar|es|pt|hi).ts"],
  ["src/model/**", "src/shared/lib/ics.ts"],
  [
    "src/shared/lib/!(quick-*|ics.ts)",
    "src/shared/lib/quick-@(bn|fr).ts",
    "src/shared/telemetry/**",
    "src/widget/**",
    "src/app/**",
  ],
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

export const shardOf = (file) => SHARDS.findIndex((globs) => globs.some((glob) => posix.matchesGlob(file, glob)));

export function shardOptions(base, shard) {
  if (!SHARDS[shard]) throw new Error(`No Stryker shard ${shard}: expected 0 to ${SHARDS.length - 1}`);
  const otherShards = SHARDS.filter((_, index) => index !== shard).flat();
  return {
    ...base,
    mutate: [...base.mutate, ...otherShards.map((glob) => `!${glob}`)],
    thresholds: { ...base.thresholds, break: null },
  };
}

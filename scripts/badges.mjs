// The numbers of the two README badges, as JSON files a shields.io endpoint badge reads from the website.
// node scripts/badges.mjs coverage <coverage-summary.json> <out.json>: the line coverage of a vitest run.
// node scripts/badges.mjs run <artifacts.json>: the run whose artifact of a name is the newest one made on main,
// from the answer of the artifacts API of GitHub. Prints nothing when there is none.
import { readFileSync, writeFileSync } from "node:fs";

const COLORS = [[90, "brightgreen"], [75, "yellow"], [0, "red"]];

export function badge(label, percent) {
  if (typeof percent !== "number" || !(percent >= 0 && percent <= 100)) throw new Error(`Not a percentage: ${percent}`);
  // cut, not rounded: 99.96 must not show as 100
  const shown = Math.floor(Number((percent * 10).toFixed(6))) / 10;
  return { schemaVersion: 1, label, message: `${shown.toFixed(1)}%`, color: COLORS.find(([from]) => percent >= from)[1] };
}

export const writeBadge = (file, label, percent) => writeFileSync(file, JSON.stringify(badge(label, percent)));

/** A pull request from a fork can upload an artifact of any name, also from a branch called main */
export const latestRunOfMain = (artifacts) =>
  artifacts
    .filter(({ expired, workflow_run: run }) => !expired && run.head_branch === "main" && run.head_repository_id === run.repository_id)
    .sort((a, b) => b.created_at.localeCompare(a.created_at))[0]?.workflow_run.id;

if (process.argv[1]?.endsWith("badges.mjs")) {
  const [command, input, output] = process.argv.slice(2);
  const data = JSON.parse(readFileSync(input, "utf8"));
  if (command === "coverage") writeBadge(output, "line coverage", data.total.lines.pct);
  else if (command === "run") process.stdout.write(String(latestRunOfMain(data.artifacts) ?? ""));
  else throw new Error(`Unknown command: ${command}`);
}

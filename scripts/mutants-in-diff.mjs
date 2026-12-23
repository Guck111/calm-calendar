import { readFileSync } from "node:fs";
import { readReports, UNDETECTED } from "./mutation-score.mjs";

export function changedLines(diff) {
  const changed = new Map();
  let lines;
  for (const row of diff.split(/\r?\n/)) {
    if (row.startsWith("diff --git ")) lines = undefined;
    const file = row.match(/^\+\+\+ b\/(.+?)\t?$/);
    if (file) {
      lines = new Set();
      changed.set(file[1], lines);
      continue;
    }
    const hunk = row.match(/^@@ -\S+ \+(\d+)(?:,(\d+))? @@/);
    if (hunk && lines) {
      const start = Number(hunk[1]);
      for (let line = start; line < start + Number(hunk[2] ?? 1); line++) lines.add(line);
    }
  }
  return changed;
}

export function touches({ start, end }, lines) {
  for (let line = start.line; line <= end.line; line++) if (lines.has(line)) return true;
  return false;
}

export function mutantsInDiff(reports, changed) {
  return reports.flatMap((report) =>
    Object.entries(report.files).flatMap(([file, { mutants }]) => {
      const lines = changed.get(file);
      if (!lines) return [];
      return mutants
        .filter(({ status, location }) => UNDETECTED.includes(status) && touches(location, lines))
        .map(({ mutatorName, replacement, location }) => ({ file, line: location.start.line, mutatorName, replacement }));
    }),
  );
}

export const describeMutant = ({ file, line, mutatorName, replacement }) => `${file}:${line} ${mutatorName}: ${replacement}`;

if (process.argv[1]?.endsWith("mutants-in-diff.mjs")) {
  const [folder, diffFile] = process.argv.slice(2);
  const survivors = mutantsInDiff(readReports(folder), changedLines(readFileSync(diffFile, "utf8")));
  for (const survivor of survivors) console.log(describeMutant(survivor));
  console.log(`${survivors.length} mutant(s) in the changed lines survived or have no test`);
  if (survivors.length > 0) process.exit(1);
}

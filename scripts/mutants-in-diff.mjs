import { readFileSync } from "node:fs";
import { allowance, readAllowed } from "./allowed-mutants.mjs";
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

/** The mutants of the changed lines no test caught, without the allowed ones. The survivors outside of the changed lines
 *  use the list up first: a second copy of an allowed line is one too many */
export function mutantsInDiff(reports, changed, allowed = []) {
  const undetected = reports.flatMap((report) =>
    Object.entries(report.files).flatMap(([file, { mutants, source }]) =>
      mutants
        .filter(({ status }) => UNDETECTED.includes(status))
        .map((mutant) => ({ file, mutant, source, isChanged: touches(mutant.location, changed.get(file) ?? new Set()) })),
    ),
  );
  const isAllowed = allowance(allowed);
  const inOrder = [...undetected.filter(({ isChanged }) => !isChanged), ...undetected.filter(({ isChanged }) => isChanged)];
  return inOrder
    .filter(({ mutant, source }) => !isAllowed(mutant, source))
    .filter(({ isChanged }) => isChanged)
    .map(({ file, mutant: { mutatorName, replacement, location } }) => ({ file, line: location.start.line, mutatorName, replacement }));
}

export const describeMutant = ({ file, line, mutatorName, replacement }) => `${file}:${line} ${mutatorName}: ${replacement}`;

if (process.argv[1]?.endsWith("mutants-in-diff.mjs")) {
  const [folder, diffFile] = process.argv.slice(2);
  const survivors = mutantsInDiff(readReports(folder), changedLines(readFileSync(diffFile, "utf8")), readAllowed("."));
  for (const survivor of survivors) console.log(describeMutant(survivor));
  console.log(`${survivors.length} mutant(s) in the changed lines survived or have no test`);
  if (survivors.length > 0) process.exit(1);
}

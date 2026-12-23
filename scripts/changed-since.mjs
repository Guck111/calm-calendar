import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { changedLines } from "./mutants-in-diff.mjs";

/** The lines under src/ that differ from the point the branch left the base at, uncommitted ones and new files included */
export function changedSince(base, cwd = process.cwd()) {
  const git = (...args) => {
    const { status, stdout, stderr } = spawnSync("git", ["-c", "core.quotePath=false", ...args], { cwd, encoding: "utf8", maxBuffer: 2 ** 28 });
    if (status !== 0) throw new Error(`git ${args.join(" ")}: ${stderr}`);
    return stdout;
  };
  const changed = changedLines(
    git("diff", "--unified=0", "--no-ext-diff", "--no-color", "--src-prefix=a/", "--dst-prefix=b/", "--merge-base", base, "--", "src"),
  );
  for (const file of git("ls-files", "--others", "--exclude-standard", "--", "src").split("\n").filter(Boolean)) {
    const lines = readFileSync(join(cwd, file), "utf8").replace(/\n$/, "").split("\n");
    changed.set(file, new Set(lines.map((_, i) => i + 1)));
  }
  return changed;
}

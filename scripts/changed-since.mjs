import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { changedLines } from "./mutants-in-diff.mjs";

const gitIn =
  (cwd) =>
  (...args) => {
    const { status, stdout, stderr } = spawnSync("git", ["-c", "core.quotePath=false", ...args], { cwd, encoding: "utf8", maxBuffer: 2 ** 28 });
    if (status !== 0) throw new Error(`git ${args.join(" ")}: ${stderr}`);
    return stdout;
  };
const namesOf = (output) => output.split("\n").filter(Boolean);

/** Every file of the working copy that git does not ignore */
export const repositoryFiles = (cwd) => namesOf(gitIn(cwd)("ls-files", "--cached", "--others", "--exclude-standard")).filter((file) => existsSync(join(cwd, file)));

/** The files changed, added or removed since the branch left the base, uncommitted ones and new ones included */
export function changedFiles(base, cwd) {
  const git = gitIn(cwd);
  return [...namesOf(git("diff", "--name-only", "--no-renames", "--merge-base", base)), ...namesOf(git("ls-files", "--others", "--exclude-standard"))];
}

/** The lines under src/ that differ from the point the branch left the base at, uncommitted ones and new files included */
export function changedSince(base, cwd = process.cwd()) {
  const git = gitIn(cwd);
  const changed = changedLines(
    git("diff", "--unified=0", "--no-ext-diff", "--no-color", "--src-prefix=a/", "--dst-prefix=b/", "--merge-base", base, "--", "src"),
  );
  for (const file of namesOf(git("ls-files", "--others", "--exclude-standard", "--", "src"))) {
    const lines = readFileSync(join(cwd, file), "utf8").replace(/\n$/, "").split("\n");
    changed.set(file, new Set(lines.map((_, i) => i + 1)));
  }
  return changed;
}

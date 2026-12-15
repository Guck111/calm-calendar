// Section of CHANGELOG.md for one version, for the GitHub release page.
// node scripts/release-notes.mjs 0.5.0 > notes.md
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const PLACEHOLDER = "9999-12-31";
export const DATED = ["CHANGELOG.md", "docs/features.md", "site/whats-new.html", "site/sitemap.xml"];

export const undated = (read) => DATED.filter((name) => read(name).includes(PLACEHOLDER));

export const notesFor = (changelog, version) => {
  const lines = changelog.split(/\r?\n/);
  const start = lines.findIndex((l) => l.startsWith(`## ${version} `) || l === `## ${version}`);
  if (start < 0) return null;
  const end = lines.findIndex((l, i) => i > start && l.startsWith("## "));
  return lines
    .slice(start + 1, end < 0 ? undefined : end)
    .join("\n")
    .trim();
};

if (process.argv[1]?.endsWith("release-notes.mjs")) {
  const root = process.env.RELEASE_NOTES_ROOT ?? fileURLToPath(new URL("..", import.meta.url));
  const read = (name) => readFileSync(join(root, name), "utf8");
  const left = undated(read);
  if (left.length) {
    console.error(`The placeholder date ${PLACEHOLDER} is still in ${left.join(", ")}: set the release date first`);
    process.exit(1);
  }
  const version = (process.argv[2] ?? "").replace(/^v/, "");
  const notes = notesFor(read("CHANGELOG.md"), version);
  if (!notes) {
    console.error(`CHANGELOG.md has no section for ${version}`);
    process.exit(1);
  }
  console.log(notes);
}

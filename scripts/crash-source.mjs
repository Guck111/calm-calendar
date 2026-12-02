// Turns the frames of a window crash from the statistics dashboard into lines of our sources:
//   node scripts/crash-source.mjs <folder with the version's source maps> "index-B1a2.js:1:2345,index-B1a2.js:1:99"
// The release keeps the maps of each version: calm-calendar-sourcemaps-<version>.zip in its GitHub release.
// A local build leaves them in sourcemaps/ (vite.config.ts).
import { existsSync, readFileSync } from "node:fs";
import { SourceMap } from "node:module";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const FRAME = /^(.+\.js):(\d+):(\d+)$/;

/** "../../src/ui/App.tsx" → "src/ui/App.tsx" */
const fromRoot = (source) => source.replace(/^(\.\.?\/)+/, "");

/** readMap(file name) gives the parsed map of that built file, or null */
export function crashSource(readMap, frames) {
  if (frames === "none") return [];
  return frames.split(",").map((frame) => {
    const [, file, line, column] = FRAME.exec(frame) ?? [];
    const map = file && readMap(file);
    if (!map) return `${frame} → no source map for this file`;
    const entry = new SourceMap(map).findEntry(Number(line) - 1, Number(column) - 1);
    // findEntry falls back to the last mapping of an earlier line
    if (!entry?.originalSource || entry.generatedLine !== Number(line) - 1) return `${frame} → not in the source map`;
    return `${frame} → ${fromRoot(entry.originalSource)}:${entry.originalLine + 1}:${entry.originalColumn + 1}`;
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [folder, frames] = process.argv.slice(2);
  if (!folder || !frames) {
    console.error('usage: node scripts/crash-source.mjs <source maps folder> "<frames from the dashboard>"');
    process.exit(1);
  }
  const readMap = (file) => {
    const path = join(folder, `${file}.map`);
    return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : null;
  };
  console.log(crashSource(readMap, frames).join("\n"));
}

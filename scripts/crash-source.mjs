// Turns the frames of a window crash from the statistics dashboard into lines of our sources:
//   node scripts/crash-source.mjs --version 0.18.0 "index-B1a2.js:1:2345,index-B1a2.js:1:99"
//   node scripts/crash-source.mjs <folder with the version's source maps> "index-B1a2.js:1:2345"
// The release keeps the maps of each version: calm-calendar-sourcemaps-<version>.zip in its GitHub release, which
// --version downloads and reads in memory. A local build leaves them in sourcemaps/ (vite.config.ts).
import { existsSync, readFileSync } from "node:fs";
import { SourceMap } from "node:module";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { inflateRawSync } from "node:zlib";

/** a built file is a name without a folder: a path could reach out of the folder of maps */
const FRAME = /^([^/\\]+\.js):(\d+):(\d+)$/;
const VERSION = /^\d{1,3}\.\d{1,3}\.\d{1,3}$/;
const END_OF_DIRECTORY = Buffer.from([0x50, 0x4b, 0x05, 0x06]);
const STORED = 0;
const DEFLATED = 8;
/** a source map is a few megabytes: more is a broken archive */
const MAX_MAP_BYTES = 256 * 2 ** 20;
const DOWNLOAD_MS = 60_000;

/** "../../src/ui/App.tsx" → "src/ui/App.tsx" */
const fromRoot = (source) => source.replace(/^(\.\.?\/)+/, "");

/** readMap(file name) gives the parsed map of that built file, or null */
export function crashSource(readMap, frames) {
  if (frames === "none") return [];
  return frames.split(",").map((frame) => {
    const [, file, line, column] = FRAME.exec(frame) ?? [];
    if (!file) return `${frame} → not a frame of a built file`;
    const map = readMap(file);
    if (!map) return `${frame} → no source map for this file`;
    const entry = new SourceMap(map).findEntry(Number(line) - 1, Number(column) - 1);
    // findEntry falls back to the last mapping of an earlier line
    if (!entry?.originalSource || entry.generatedLine !== Number(line) - 1) return `${frame} → not in the source map`;
    return `${frame} → ${fromRoot(entry.originalSource)}:${entry.originalLine + 1}:${entry.originalColumn + 1}`;
  });
}

/** { version, frames } or { folder, frames }; null when the arguments are not one of the two forms */
export function parseArgs(args) {
  if (args[0] === "--version") {
    const [, version, frames] = args;
    return VERSION.test(version ?? "") && frames ? { version, frames } : null;
  }
  const [folder, frames] = args;
  return folder && frames ? { folder, frames } : null;
}

export const sourceMapsUrl = (version) =>
  `https://github.com/Guck111/calm-calendar/releases/download/v${version}/calm-calendar-sourcemaps-${version}.zip`;

/** The files of a zip archive by name, as Compress-Archive packs them: stored or deflated, without zip64 */
export function unzip(zip, maxBytes = MAX_MAP_BYTES) {
  const end = zip.lastIndexOf(END_OF_DIRECTORY);
  if (end < 0) throw new Error("not a zip archive");
  const files = new Map();
  let at = zip.readUInt32LE(end + 16);
  for (let left = zip.readUInt16LE(end + 10); left > 0; left--) {
    const nameLength = zip.readUInt16LE(at + 28);
    const name = zip.toString("utf8", at + 46, at + 46 + nameLength);
    const local = zip.readUInt32LE(at + 42);
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const data = zip.subarray(start, start + zip.readUInt32LE(at + 20));
    const method = zip.readUInt16LE(at + 10);
    if (method !== STORED && method !== DEFLATED) throw new Error(`${name}: compression method ${method} is not supported`);
    files.set(name, method === DEFLATED ? inflateRawSync(data, { maxOutputLength: maxBytes }) : data);
    at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  return files;
}

/** readMap over the maps of a version's release, packed at the top of its archive (.github/workflows/release.yml) */
export async function releaseMaps(version, download = fetch) {
  const response = await download(sourceMapsUrl(version), { signal: AbortSignal.timeout(DOWNLOAD_MS) });
  if (!response.ok) throw new Error(`no source maps for ${version}: ${response.status} from ${sourceMapsUrl(version)}`);
  const files = unzip(Buffer.from(await response.arrayBuffer()));
  return (file) => {
    const map = files.get(`${file}.map`);
    return map ? JSON.parse(map.toString("utf8")) : null;
  };
}

/** readMap over a folder of maps */
const folderMaps = (folder) => (file) => {
  const path = join(folder, `${file}.map`);
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : null;
};

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = parseArgs(process.argv.slice(2));
  if (!args) {
    console.error('usage: node scripts/crash-source.mjs --version <X.Y.Z> | <source maps folder> "<frames from the dashboard>"');
    process.exit(1);
  }
  try {
    const readMap = args.version ? await releaseMaps(args.version) : folderMaps(args.folder);
    console.log(crashSource(readMap, args.frames).join("\n"));
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}

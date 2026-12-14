import { readFileSync, readdirSync } from "node:fs";
import { brotliDecompressSync } from "node:zlib";

// numbers of the known tables in the WOFF2 format
const CMAP_TAG = 0;
const CUSTOM_TAG = 63;
const GLYF_TAG = 10;
const LOCA_TAG = 11;

const readUintBase128 = (bytes, at) => {
  let value = 0;
  let next = at;
  for (let more = true; more; next++) {
    value = value * 128 + (bytes[next] & 0x7f);
    more = (bytes[next] & 0x80) !== 0;
  }
  return [value, next];
};

const cmapTable = (file) => {
  const tables = file.readUInt16BE(12);
  let at = 48;
  let offset = 0;
  let cmap = { start: -1, length: 0 };
  for (let i = 0; i < tables; i++) {
    const flags = file[at++];
    const tag = flags & 0x3f;
    const version = flags >> 6;
    if (tag === CUSTOM_TAG) at += 4;
    let length;
    [length, at] = readUintBase128(file, at);
    const transformed = tag === GLYF_TAG || tag === LOCA_TAG ? version !== 3 : version !== 0;
    if (transformed) [length, at] = readUintBase128(file, at);
    if (tag === CMAP_TAG) cmap = { start: offset, length };
    offset += length;
  }
  const unpacked = brotliDecompressSync(file.subarray(at, at + file.readUInt32BE(20)));
  return unpacked.subarray(cmap.start, cmap.start + cmap.length);
};

const segmentLetters = (table) => {
  const segments = table.readUInt16BE(6) / 2;
  const letters = [];
  for (let i = 0; i < segments; i++) {
    const end = table.readUInt16BE(14 + i * 2);
    const start = table.readUInt16BE(16 + segments * 2 + i * 2);
    for (let code = start; code <= end && code !== 0xffff; code++) letters.push(code);
  }
  return letters;
};

const groupLetters = (table) => {
  const letters = [];
  for (let i = 0; i < table.readUInt32BE(12); i++) {
    const group = 16 + i * 12;
    for (let code = table.readUInt32BE(group); code <= table.readUInt32BE(group + 4); code++) letters.push(code);
  }
  return letters;
};

const lettersIn = (path) => {
  const cmap = cmapTable(readFileSync(path));
  return Array.from({ length: cmap.readUInt16BE(2) }, (_, i) => cmap.subarray(cmap.readUInt32BE(8 + i * 8))).flatMap((table) => {
    const format = table.readUInt16BE(0);
    if (format === 4) return segmentLetters(table);
    if (format === 12) return groupLetters(table);
    return [];
  });
};

/** Letters a @fontsource-variable font has, read from its WOFF2 files: their CSS ranges also claim letters the font lacks */
export const packageLetters = (name) => {
  const dir = `node_modules/@fontsource-variable/${name}/files`;
  const upright = readdirSync(dir).filter((file) => file.endsWith("-wght-normal.woff2"));
  return new Set(upright.flatMap((file) => lettersIn(`${dir}/${file}`)).map((code) => String.fromCodePoint(code)));
};

import { describe, expect, it } from "vitest";
import { deflateRawSync } from "node:zlib";
import { crashSource, parseArgs, sourceMapsUrl, unzip } from "./crash-source.mjs";

/**
 * A zip archive as Compress-Archive and other packers make it: each file deflated (method 8) or stored (method 0),
 * with optional extra fields in its local header and in the directory, and a comment in the directory
 */
const zipOf = (files) => {
  const parts = [];
  const directory = [];
  let offset = 0;
  for (const { name, text, method = 8, localExtra = "", extra = "", comment = "" } of files) {
    const data = method === 8 ? deflateRawSync(Buffer.from(text)) : Buffer.from(text);
    const path = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt16LE(path.length, 26);
    local.writeUInt16LE(localExtra.length, 28);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(Buffer.byteLength(text), 24);
    central.writeUInt16LE(path.length, 28);
    central.writeUInt16LE(extra.length, 30);
    central.writeUInt16LE(comment.length, 32);
    central.writeUInt32LE(offset, 42);
    parts.push(local, path, Buffer.from(localExtra), data);
    directory.push(central, path, Buffer.from(extra), Buffer.from(comment));
    offset += local.length + path.length + localExtra.length + data.length;
  }
  const listing = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(listing.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, listing, end]);
};

// generated line 1: column 1 comes from src/ui/App.tsx 1:1, column 5 from 3:3
const MAP = { version: 3, file: "index-X.js", sources: ["../../src/ui/App.tsx"], names: [], mappings: "AAAA,IAEE" };
const readMap = (file) => (file === "index-X.js" ? MAP : null);

describe("crash source", () => {
  it("turns each frame in a built file into the line and column of our source", () => {
    expect(crashSource(readMap, "index-X.js:1:5,index-X.js:1:1")).toEqual([
      "index-X.js:1:5 → src/ui/App.tsx:3:3",
      "index-X.js:1:1 → src/ui/App.tsx:1:1",
    ]);
  });

  it("says so when there is no map for the file or no place in it", () => {
    expect(crashSource(readMap, "Settings-Y.js:1:1,index-X.js:9:1")).toEqual([
      "Settings-Y.js:1:1 → no source map for this file",
      "index-X.js:9:1 → not in the source map",
    ]);
  });

  it("has nothing to show for a crash without frames", () => {
    expect(crashSource(readMap, "none")).toEqual([]);
  });
});

describe("where the maps come from", () => {
  it("takes a version, whose maps it downloads from the release, or a folder that has them", () => {
    expect(parseArgs(["--version", "0.18.0", "index-X.js:1:5"])).toEqual({ version: "0.18.0", frames: "index-X.js:1:5" });
    expect(parseArgs(["sourcemaps", "index-X.js:1:5"])).toEqual({ folder: "sourcemaps", frames: "index-X.js:1:5" });
  });

  it("takes only a version of three numbers, and the frames", () => {
    expect(parseArgs(["--version", "0.18", "index-X.js:1:5"])).toBeNull();
    expect(parseArgs(["--version", "../0.18.0", "index-X.js:1:5"])).toBeNull();
    expect(parseArgs(["--version", "0.18.0"])).toBeNull();
    expect(parseArgs(["sourcemaps"])).toBeNull();
    expect(parseArgs([])).toBeNull();
  });

  it("reads the maps out of the archive of the release", () => {
    const files = unzip(zipOf([{ name: "index-X.js.map", text: JSON.stringify(MAP) }, { name: "Settings-Y.js.map", text: "{}" }]));
    expect([...files.keys()]).toEqual(["index-X.js.map", "Settings-Y.js.map"]);
    expect(JSON.parse(files.get("index-X.js.map").toString())).toEqual(MAP);
    expect(() => unzip(Buffer.from("not a zip"))).toThrow("not a zip archive");
  });

  it("refuses a file that unpacks to more than the limit", () => {
    const zip = zipOf([{ name: "a.js.map", text: "x".repeat(100) }]);
    expect(unzip(zip, 100).get("a.js.map").length).toBe(100);
    expect(() => unzip(zip, 99)).toThrow("larger than 99 bytes");
  });

  it("reads stored files and skips the extra fields and comments of any length", () => {
    const stored = "PK\u0005\u0006 looks like the end of the directory";
    const files = unzip(
      zipOf([
        { name: "a.js.map", text: stored, method: 0, localExtra: "UT12345", extra: "UT1", comment: "first" },
        { name: "b.js.map", text: JSON.stringify(MAP), localExtra: "x", extra: "NTFS-time", comment: "" },
      ]),
    );
    expect([...files.keys()]).toEqual(["a.js.map", "b.js.map"]);
    expect(files.get("a.js.map").toString()).toBe(stored);
    expect(JSON.parse(files.get("b.js.map").toString())).toEqual(MAP);
  });

  it("refuses a compression method it cannot read", () => {
    const archive = zipOf([{ name: "a.js.map", text: "{}", method: 0 }]);
    archive.writeUInt16LE(12, archive.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02])) + 10);
    expect(() => unzip(archive)).toThrow("a.js.map: compression method 12 is not supported");
  });

  it("downloads the maps of a version from its GitHub release", () => {
    expect(sourceMapsUrl("0.18.0")).toBe(
      "https://github.com/Guck111/calm-calendar/releases/download/v0.18.0/calm-calendar-sourcemaps-0.18.0.zip",
    );
  });
});

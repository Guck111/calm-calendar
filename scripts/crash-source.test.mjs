import { describe, expect, it } from "vitest";
import { deflateRawSync } from "node:zlib";
import { crashSource, parseArgs, sourceMapsUrl, unzip } from "./crash-source.mjs";

/** A zip archive of deflated files, as Compress-Archive makes them */
const zipOf = (files) => {
  const parts = [];
  const directory = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = deflateRawSync(Buffer.from(text));
    const path = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt16LE(path.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt16LE(path.length, 28);
    central.writeUInt32LE(offset, 42);
    parts.push(local, path, data);
    directory.push(central, path);
    offset += local.length + path.length + data.length;
  }
  const listing = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 10);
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
    const files = unzip(zipOf({ "index-X.js.map": JSON.stringify(MAP), "Settings-Y.js.map": "{}" }));
    expect([...files.keys()]).toEqual(["index-X.js.map", "Settings-Y.js.map"]);
    expect(JSON.parse(files.get("index-X.js.map").toString())).toEqual(MAP);
    expect(() => unzip(Buffer.from("not a zip"))).toThrow("not a zip archive");
  });

  it("downloads the maps of a version from its GitHub release", () => {
    expect(sourceMapsUrl("0.18.0")).toBe(
      "https://github.com/Guck111/calm-calendar/releases/download/v0.18.0/calm-calendar-sourcemaps-0.18.0.zip",
    );
  });
});

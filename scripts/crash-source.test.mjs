import { describe, expect, it } from "vitest";
import { crashSource } from "./crash-source.mjs";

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

import { describe, expect, it } from "vitest";
import { rustShards, tsShards } from "./mutation-plan.mjs";

const diff = (file, added) => `diff --git a/${file} b/${file}
--- a/${file}
+++ b/${file}
@@ -5,0 +6,${added} @@
${"+let x = 1;\n".repeat(added)}`;

describe("how many runners the TypeScript mutants get", () => {
  it("is one wave for a pull request and for main, since each runner first runs almost all the tests", () => {
    expect(tsShards("pull_request")).toEqual([0, 1, 2, 3, 4, 5]);
    expect(tsShards("push")).toEqual(tsShards("pull_request"));
  });

  it("is a runner for each batch in the weekly full run", () => {
    expect(tsShards("schedule")).toHaveLength(18);
  });
});

describe("how many runners the Rust mutants get", () => {
  it("is eight for the whole crate", () => {
    expect(rustShards()).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  });

  it("is none for a pull request without Rust code", () => {
    expect(rustShards("")).toEqual([]);
    expect(rustShards(diff("src-tauri/Cargo.toml", 900))).toEqual([]);
  });

  it("is one for a small change, a removed line included", () => {
    expect(rustShards(diff("src-tauri/src/google.rs", 1))).toEqual([0]);
    expect(rustShards(diff("src-tauri/src/google.rs", 0))).toEqual([0]);
  });

  it("grows with the changed lines of all files up to the number of the whole crate", () => {
    expect(rustShards(diff("src-tauri/src/google.rs", 200) + diff("src-tauri/src/oauth.rs", 200))).toEqual([0, 1]);
    expect(rustShards(diff("src-tauri/src/google.rs", 9000))).toEqual(rustShards());
  });
});

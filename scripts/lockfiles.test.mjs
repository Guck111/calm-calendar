import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");

it.each(["package-lock.json", "analytics/package-lock.json"])("%s pins registry packages with SHA-512", (file) => {
  const { packages } = JSON.parse(read(file));
  expect(Object.keys(packages).length).toBeGreaterThan(1);
  for (const [path, entry] of Object.entries(packages)) {
    if (!path) continue; // the local package
    expect(entry.resolved, path).toMatch(/^https:\/\/registry\.npmjs\.org\//);
    expect(entry.integrity, path).toMatch(/^sha512-[A-Za-z0-9+/]{86}==$/);
  }
});

it("tests and builds using the committed Rust dependency graph", () => {
  expect(read(".github/workflows/ci.yml")).toMatch(/run: cargo test --locked\s/);
  expect(read(".github/workflows/release.yml")).toContain("cargo metadata --locked --format-version 1");
});

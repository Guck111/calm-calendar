// The overrides of package.json patch dev dependencies whose own range keeps a vulnerable version
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const readJson = (file) => JSON.parse(readFileSync(new URL(`../${file}`, import.meta.url), "utf8"));
const lock = readJson("package-lock.json");
const manifest = readJson("package.json");

const locked = (name) => lock.packages[`node_modules/${name}`];
const versionOf = (name) => locked(name).version.split(".").map(Number);

describe("the css-what override under cheerio-select", () => {
  it("installs a css-what without the advisory fixed in 8.1.0", () => {
    const [major, minor] = versionOf("css-what");
    expect(manifest.overrides["cheerio-select"]["css-what"]).toBe("^8.1.0");
    expect(major).toBe(8);
    expect(minor).toBeGreaterThanOrEqual(1);
  });

  it.each(["cheerio-select", "css-select"])("is removed once %s stops asking for css-what 6", (name) => {
    expect(locked(name).dependencies["css-what"]).toMatch(/^\^6\./);
  });
});

describe("the minimatch overrides under Stryker and readdir-glob", () => {
  it("install a minimatch without the advisories fixed in 11.0.8", () => {
    const [major, minor, patch] = versionOf("minimatch");
    expect(major).toBe(11);
    expect(minor * 1000 + patch).toBeGreaterThanOrEqual(8);
  });

  it.each(["@stryker-mutator/core", "readdir-glob"])("is removed once %s stops asking for minimatch 10", (name) => {
    expect(manifest.overrides[name].minimatch).toBe("^11.0.8");
    expect(locked(name).dependencies.minimatch).toMatch(/^[~^]10\./);
  });
});

describe("the qs override under typed-rest-client", () => {
  it("installs a qs without the advisories of 6.15.1 and 6.16.0", () => {
    const [major, minor, patch] = lock.packages["node_modules/qs"].version.split(".").map(Number);
    expect(manifest.overrides["typed-rest-client"].qs).toBe("^6.16.1");
    expect(major).toBe(6);
    expect(minor * 1000 + patch).toBeGreaterThanOrEqual(16 * 1000 + 1);
  });

  it("is removed once typed-rest-client stops pinning qs to 6.15.1 (Stryker on typed-rest-client 3)", () => {
    expect(lock.packages["node_modules/typed-rest-client"].dependencies.qs).toBe("6.15.1");
  });
});

// The overrides of package.json patch dev dependencies whose own range keeps a vulnerable version
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const readJson = (file) => JSON.parse(readFileSync(new URL(`../${file}`, import.meta.url), "utf8"));
const lock = readJson("package-lock.json");
const manifest = readJson("package.json");

describe("the qs override under typed-rest-client", () => {
  it("installs a qs without the advisories of 6.15.1 and 6.16.0", () => {
    const [major, minor] = lock.packages["node_modules/qs"].version.split(".").map(Number);
    expect(manifest.overrides["typed-rest-client"].qs).toBe("^6.16.1");
    expect(major === 6 && minor >= 16).toBe(true);
  });

  it("is removed once typed-rest-client stops pinning qs to 6.15.1 (Stryker on typed-rest-client 3)", () => {
    expect(lock.packages["node_modules/typed-rest-client"].dependencies.qs).toBe("6.15.1");
  });
});

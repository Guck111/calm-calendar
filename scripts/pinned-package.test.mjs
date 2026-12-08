// A package of the lock file alone, for the job that signs the updater installers (.github/workflows/release.yml)
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { pinned, writePinned } from "./pinned-package.mjs";

const lock = {
  name: "calm-calendar",
  lockfileVersion: 3,
  requires: true,
  packages: {
    "": { name: "calm-calendar", devDependencies: { "@tauri-apps/cli": "^2.13.0", vitest: "^4.0.0" } },
    "node_modules/@tauri-apps/cli": {
      version: "2.13.0",
      resolved: "https://registry.npmjs.org/@tauri-apps/cli/-/cli-2.13.0.tgz",
      integrity: "sha512-cli",
      dev: true,
      optionalDependencies: { "@tauri-apps/cli-linux-x64-gnu": "2.13.0" },
    },
    "node_modules/@tauri-apps/cli-linux-x64-gnu": {
      version: "2.13.0",
      resolved: "https://registry.npmjs.org/@tauri-apps/cli-linux-x64-gnu/-/cli-linux-x64-gnu-2.13.0.tgz",
      integrity: "sha512-linux",
      dev: true,
      optional: true,
      os: ["linux"],
    },
    "node_modules/@tauri-apps/api": { version: "2.13.0", integrity: "sha512-api" },
    "node_modules/@tauri-apps/client": { version: "1.0.0", integrity: "sha512-client" },
    "node_modules/vitest": { version: "4.0.0", integrity: "sha512-vitest", dev: true },
  },
};

describe("a package of the lock file alone", () => {
  const { manifest, lock: alone } = pinned(lock, "@tauri-apps/cli");

  it("asks for the version the lock file pins", () => {
    expect(manifest.devDependencies).toEqual({ "@tauri-apps/cli": "2.13.0" });
    expect(alone.packages[""].devDependencies).toEqual({ "@tauri-apps/cli": "2.13.0" });
  });

  it("keeps the package and its own optional ones with the hashes the lock file has for them", () => {
    expect(alone.packages["node_modules/@tauri-apps/cli"]).toEqual(lock.packages["node_modules/@tauri-apps/cli"]);
    expect(alone.packages["node_modules/@tauri-apps/cli-linux-x64-gnu"]).toEqual(lock.packages["node_modules/@tauri-apps/cli-linux-x64-gnu"]);
  });

  it("leaves out every other package, also one whose name starts the same", () => {
    expect(Object.keys(alone.packages)).toEqual(["", "node_modules/@tauri-apps/cli", "node_modules/@tauri-apps/cli-linux-x64-gnu"]);
  });

  it("says when the lock file has no such package", () => {
    expect(() => pinned(lock, "@tauri-apps/cli-missing")).toThrow("package-lock.json has no @tauri-apps/cli-missing");
  });

  it("writes both files for npm ci", () => {
    const dir = mkdtempSync(join(tmpdir(), "calm-pinned-"));
    writePinned(lock, "@tauri-apps/cli", dir);
    expect(JSON.parse(readFileSync(join(dir, "package.json"), "utf8"))).toEqual(manifest);
    expect(JSON.parse(readFileSync(join(dir, "package-lock.json"), "utf8"))).toEqual(alone);
  });
});

describe("the signing job of the release workflow", () => {
  const workflow = readFileSync(new URL("../.github/workflows/release.yml", import.meta.url), "utf8").replaceAll("\r\n", "\n");

  it("installs the Tauri CLI from a lock file of its own, which npm checks against the hashes of ours, running no package scripts", () => {
    expect(workflow).toContain('node scripts/pinned-package.mjs package-lock.json @tauri-apps/cli "$RUNNER_TEMP/tauri-cli"');
    expect(workflow).toContain('npm ci --ignore-scripts --no-audit --no-fund --prefix "$RUNNER_TEMP/tauri-cli"');
    expect(workflow).toContain('"$RUNNER_TEMP/tauri-cli/node_modules/.bin/tauri" signer sign --app-version "$version" "$installer"');
    expect(workflow).toContain("/scripts/pinned-package.mjs");
  });
});

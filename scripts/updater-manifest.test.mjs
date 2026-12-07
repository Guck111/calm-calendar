// latest.json for the updater of the GitHub installer builds (src-tauri/src/updater.rs)
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { manifestFor, readBundles } from "./updater-manifest.mjs";

const RELEASE = "https://github.com/Guck111/calm-calendar/releases/download/v0.20.0";

describe("updater manifest", () => {
  const manifest = manifestFor({
    version: "0.20.0",
    notes: "### New\n- Updates",
    date: new Date("2026-12-08T10:00:00Z"),
    nsis: { name: "Calm Calendar_0.20.0_x64-setup.exe", signature: "nsis-sig" },
    msi: { name: "Calm Calendar_0.20.0_x64_en-US.msi", signature: "msi-sig" },
  });

  it("names the version, its notes and the time of the release", () => {
    expect(manifest.version).toBe("0.20.0");
    expect(manifest.notes).toBe("### New\n- Updates");
    expect(manifest.pub_date).toBe("2026-12-08T10:00:00.000Z");
  });

  it("gives each install the installer of its own kind, by the name GitHub gives the release file", () => {
    expect(manifest.platforms["windows-x86_64-nsis"]).toEqual({
      url: `${RELEASE}/Calm.Calendar_0.20.0_x64-setup.exe`,
      signature: "nsis-sig",
    });
    expect(manifest.platforms["windows-x86_64-msi"]).toEqual({
      url: `${RELEASE}/Calm.Calendar_0.20.0_x64_en-US.msi`,
      signature: "msi-sig",
    });
  });

  it("an install of unknown kind gets the per-user installer, which needs no administrator", () => {
    expect(manifest.platforms["windows-x86_64"]).toEqual(manifest.platforms["windows-x86_64-nsis"]);
  });
});

describe("installers of the build", () => {
  const bundle = (files) => {
    const dir = mkdtempSync(join(tmpdir(), "calm-bundle-"));
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(join(dir, path, ".."), { recursive: true });
      writeFileSync(join(dir, path), text);
    }
    return dir;
  };

  it("takes the installers of this version and their signatures", () => {
    const dir = bundle({
      "nsis/Calm Calendar_0.19.1_x64-setup.exe": "",
      "nsis/Calm Calendar_0.19.1_x64-setup.exe.sig": "old",
      "nsis/Calm Calendar_0.20.0_x64-setup.exe": "",
      "nsis/Calm Calendar_0.20.0_x64-setup.exe.sig": "nsis-sig\n",
      "msi/Calm Calendar_0.20.0_x64_en-US.msi": "",
      "msi/Calm Calendar_0.20.0_x64_en-US.msi.sig": "msi-sig",
    });
    expect(readBundles(dir, "0.20.0")).toEqual({
      nsis: { name: "Calm Calendar_0.20.0_x64-setup.exe", signature: "nsis-sig" },
      msi: { name: "Calm Calendar_0.20.0_x64_en-US.msi", signature: "msi-sig" },
    });
  });

  it("refuses a build whose installer was not signed", () => {
    const dir = bundle({
      "nsis/Calm Calendar_0.20.0_x64-setup.exe": "",
      "msi/Calm Calendar_0.20.0_x64_en-US.msi": "",
      "msi/Calm Calendar_0.20.0_x64_en-US.msi.sig": "msi-sig",
    });
    expect(() => readBundles(dir, "0.20.0")).toThrow("no signed nsis installer of 0.20.0");
  });
});

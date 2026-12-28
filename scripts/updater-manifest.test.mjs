// latest.json for the updater of the GitHub installer builds (src-tauri/src/updater.rs)
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse, stringify } from "yaml";
import { describe, expect, it } from "vitest";
import { MANIFEST, manifestFor, REPOSITORY, readBundles } from "./updater-manifest.mjs";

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

describe("where the installed apps look for the manifest", () => {
  const root = new URL("../", import.meta.url);
  const workflow = readFileSync(new URL(".github/workflows/release.yml", root), "utf8");

  it("the app asks for the manifest of the latest release of the repository the installers link to", () => {
    const config = JSON.parse(readFileSync(new URL("src-tauri/tauri.conf.json", root), "utf8"));
    expect(config.plugins.updater.endpoints).toEqual([`${REPOSITORY}/releases/latest/download/${MANIFEST}`]);
  });

  it("the release workflow writes the manifest under that name and attaches it to the release", () => {
    expect(workflow).toContain(`node scripts/updater-manifest.mjs "$version" release-notes.md > ${MANIFEST}`);
    const [release] = parse(workflow).jobs.publish.steps.filter((step) => step.uses?.startsWith("softprops/action-gh-release@"));
    expect(release.with.files.split("\n").map((line) => line.trim())).toContain(MANIFEST);
  });
});

describe("who in the release workflow holds the updater key and the right to publish", () => {
  const parsed = parse(readFileSync(new URL("../.github/workflows/release.yml", import.meta.url), "utf8"));
  const text = (value) => stringify(value, { lineWidth: 0 });
  const jobs = Object.fromEntries(Object.entries(parsed.jobs).map(([name, job]) => [name, text(job)]));
  const steps = (name) => parsed.jobs[name].steps.map(text);

  it("builds, signs and publishes in separate jobs, each after the one before", () => {
    expect(Object.keys(jobs)).toEqual(["build", "inventory", "sign", "attest", "publish"]);
    expect(parsed.jobs.sign.needs).toBe("build");
    expect(parsed.jobs.attest.needs).toEqual(["sign", "inventory"]);
    expect(parsed.jobs.publish.needs).toBe("attest");
  });

  it("includes the npm build tools in the inventory and checks a development-only package", () => {
    const [inventory] = parsed.jobs.inventory.steps.filter((step) => step.run?.includes(" scan dir:. "));
    expect(inventory.env.SYFT_JAVASCRIPT_INCLUDE_DEV_DEPENDENCIES).toBe("true");
    expect(jobs.inventory).toContain('index("@tauri-apps/cli") != null');
  });

  it("makes the inventory with a Syft release of a fixed version and hash, not an installer fetched from a branch", () => {
    const [install] = parsed.jobs.inventory.steps.filter((step) => step.name === "Install Syft");
    expect(install.env.SYFT_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
    expect(install.env.SYFT_SHA256).toMatch(/^[0-9a-f]{64}$/);
    expect(install.run).toContain("https://github.com/anchore/syft/releases/download/v$SYFT_VERSION/");
    expect(install.run).toContain('sha256sum -c -');
    expect(jobs.inventory).not.toMatch(/sbom-action|install\.sh/);
  });

  it("attests a tag, and of manual runs only the rehearsal on main", () => {
    expect(parsed.jobs.attest.if).toBe("startsWith(github.ref, 'refs/tags/v') || github.ref == 'refs/heads/main'");
  });

  it("keeps the release environments and provenance separate from the build and updater key", () => {
    expect(jobs.build).toContain("environment: release-build");
    expect(jobs.sign).toContain("environment: release-signing");
    expect(jobs.publish).toContain("environment: production");
    expect(jobs.inventory).toContain("/package-lock.json");
    expect(jobs.inventory).toContain("/src-tauri/Cargo.lock");
    expect(jobs.inventory).toContain("-o spdx-json=calm-calendar.spdx.json");
    expect(jobs.publish).toContain("calm-calendar.spdx.json");
    expect(jobs.attest).toContain("name: calm-calendar-windows");
    expect(jobs.attest).toContain("name: calm-calendar-sbom");
    expect(jobs.attest).toContain("sbom-path: calm-calendar.spdx.json");
    expect(jobs.attest).not.toMatch(/checkout|secrets\./);
    // the job holds the identity that signs attestations, so all it runs is one copy
    expect(parsed.jobs.attest.steps.filter((step) => step.run).map((step) => step.run)).toEqual(['cp "$BUNDLE" calm-calendar.intoto.jsonl']);
    for (const permission of ["id-token: write", "attestations: write"]) {
      expect(Object.keys(jobs).filter((key) => jobs[key].includes(permission))).toEqual(["attest"]);
    }
    const attestations = steps("attest").filter((step) => /actions\/attest@[a-f0-9]{40}/.test(step));
    expect(attestations).toHaveLength(2);
    for (const step of attestations) expect(step).toContain("env.INSTALLERS");
    expect(attestations[0]).toContain("latest.json");
    expect(attestations[0]).not.toContain("sbom-path:");
  });

  it("puts the provenance of the installers beside them, under the name OpenSSF Scorecard looks for", () => {
    const { steps: attest } = parsed.jobs.attest;
    const [provenance] = attest.filter((step) => step.uses?.startsWith("actions/attest@"));
    const [copy] = attest.filter((step) => step.run);
    expect(copy.env).toEqual({ BUNDLE: `\${{ steps.${provenance.id}.outputs.bundle-path }}` });
    expect(attest.indexOf(copy)).toBeGreaterThan(attest.findIndex((step) => step.with?.["sbom-path"]));
    const upload = attest.find((step) => step.with?.name === "calm-calendar-provenance");
    expect(upload.with).toMatchObject({ path: "calm-calendar.intoto.jsonl", "if-no-files-found": "error" });
    expect(attest.indexOf(upload)).toBeGreaterThan(attest.indexOf(copy));
    expect(parsed.jobs.publish.steps.map((step) => step.with?.name)).toContain("calm-calendar-provenance");
    const [release] = parsed.jobs.publish.steps.filter((step) => step.uses?.startsWith("softprops/action-gh-release@"));
    expect(release.with.files.split("\n").map((line) => line.trim())).toContain("calm-calendar.intoto.jsonl");
  });

  it("the key reaches only the step that signs, in a job that runs no code of the repository or its dependencies", () => {
    const withKey = Object.keys(jobs).flatMap((name) =>
      steps(name)
        .filter((step) => step.includes("TAURI_SIGNING_PRIVATE_KEY"))
        .map((step) => [name, step]),
    );
    expect(withKey).toHaveLength(1);
    const [[job, step]] = withKey;
    expect(job).toBe("sign");
    expect(step).toContain("signer sign");
    for (const dependencies of ["npm install", "npm test", "npx", "tauri build", "cargo"]) {
      expect(jobs.sign).not.toContain(dependencies);
    }
    const installs = jobs.sign.split("\n").filter((line) => line.includes("npm ci"));
    expect(installs.map((line) => line.trim())).toEqual(['npm ci --ignore-scripts --no-audit --no-fund --prefix "$RUNNER_TEMP/tauri-cli"']);
    expect(jobs.sign).toContain("sparse-checkout");
  });

  it("the signing step runs the Tauri CLI of the version the lock file pins, the same that builds", () => {
    const [step] = steps("sign").filter((step) => step.includes("signer sign"));
    expect(step).toContain('"$RUNNER_TEMP/tauri-cli/node_modules/.bin/tauri" signer sign --app-version "$version"');
    expect(step).not.toContain("npm");
  });

  it("only the publishing job may write to the repository, and no job keeps the token in its checkout", () => {
    expect(parsed.permissions).toEqual({ contents: "read" });
    const writers = Object.entries(jobs).filter(([, job]) => job.includes("contents: write"));
    expect(writers.map(([name]) => name)).toEqual(["publish"]);
    expect(jobs.publish).not.toContain("actions/checkout");
    const checkouts = Object.entries(parsed.jobs).flatMap(([name, job]) =>
      job.steps.filter((step) => step.uses?.startsWith("actions/checkout@")).map((step) => [name, step.with?.["persist-credentials"]]),
    );
    expect(checkouts.map(([name]) => name)).toEqual(["build", "inventory", "sign"]);
    for (const [name, persists] of checkouts) expect(persists, name).toBe(false);
  });

  it("a tag makes a draft release, which reaches the installs only once published by hand", () => {
    expect(jobs.publish).toContain("if: startsWith(github.ref, 'refs/tags/v')");
    expect(jobs.publish).toContain("draft: true");
  });
});

describe("files that pass between the jobs of the release workflow", () => {
  const { env, jobs } = parse(readFileSync(new URL("../.github/workflows/release.yml", import.meta.url), "utf8"));
  const lines = (value) =>
    String(value)
      .split("\n")
      .flatMap((line) => (line.trim() === "${{ env.INSTALLERS }}" ? env.INSTALLERS.split("\n") : [line]))
      .map((line) => line.trim())
      .filter(Boolean);
  const using = (steps, action) => steps.filter((step) => step.uses?.startsWith(`actions/${action}@`));
  const stepsOf = (job, action) => using(jobs[job].steps, action);
  const needs = (job) => [jobs[job].needs ?? []].flat();
  const before = (job) => needs(job).flatMap((earlier) => [earlier, ...before(earlier)]);
  const upTo = (parts, end) => (end === -1 ? parts : parts.slice(0, end));
  const folderOf = (pattern) => {
    const parts = pattern.split("/").slice(0, -1);
    return upTo(parts, parts.findIndex((part) => part.includes("*")));
  };
  const commonFolder = (patterns) => patterns.map(folderOf).reduce((common, folder) => upTo(common, common.findIndex((part, i) => folder[i] !== part)));
  const uploads = Object.fromEntries(
    Object.keys(jobs).flatMap((job) => stepsOf(job, "upload-artifact").map((step) => [step.with.name, { job, paths: lines(step.with.path) }])),
  );
  const received = (job, steps = jobs[job].steps) =>
    using(steps, "download-artifact").flatMap((step) => {
      const { paths } = uploads[step.with.name] ?? { paths: [] };
      const root = commonFolder(paths).length;
      const into = step.with.path ? [step.with.path] : [];
      return paths.map((path) => [...into, ...path.split("/").slice(root)].join("/"));
    });

  it.each(Object.keys(jobs))("%s downloads only what a job it waits for uploaded", (job) => {
    for (const step of stepsOf(job, "download-artifact")) {
      expect(uploads[step.with.name], step.with.name).toBeDefined();
      expect(before(job), step.with.name).toContain(uploads[step.with.name].job);
    }
  });

  it("the release gets every file it lists from the artifacts its job downloads", () => {
    const [release] = jobs.publish.steps.filter((step) => step.uses?.startsWith("softprops/action-gh-release@"));
    expect(release.with.fail_on_unmatched_files).toBe(true);
    // only what is downloaded by the time the release is made
    const available = received("publish", upTo(jobs.publish.steps, jobs.publish.steps.indexOf(release)));
    expect(lines(release.with.files).filter((file) => !available.includes(file))).toEqual([]);
    expect(available).toContain(release.with.body_path);
  });

  it("the attestations name the files the attest job downloads", () => {
    const named = stepsOf("attest", "attest").flatMap((step) => [...lines(step.with["subject-path"]), ...(step.with["sbom-path"] ? [step.with["sbom-path"]] : [])]);
    expect(named.length).toBeGreaterThan(0);
    expect(named.filter((file) => !received("attest").includes(file))).toEqual([]);
  });

  it("the provenance covers the installers, the update manifest and the inventory", () => {
    const [provenance] = stepsOf("attest", "attest");
    expect(lines(provenance.with["subject-path"]).sort()).toEqual([...lines(env.INSTALLERS), MANIFEST, "calm-calendar.spdx.json"].sort());
  });

  it("signing finds the unsigned installers where the build left them", () => {
    expect(received("sign")).toEqual(expect.arrayContaining(lines(env.INSTALLERS)));
  });

  it("a missing download leaves a file of the release unmatched", () => {
    const withoutInventory = jobs.publish.steps.filter((step) => step.with?.name !== "calm-calendar-sbom");
    expect(received("publish")).toContain("calm-calendar.spdx.json");
    expect(received("publish", withoutInventory)).not.toContain("calm-calendar.spdx.json");
  });
});

// signed with throwaway keys made for this test by `tauri signer generate`, the file being the text "installer"
const TEST_KEY =
  "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IEY1NDYzRTYxQzIwNDkwMjUKUldRbGtBVENZVDVHOWV0MHdDRXVmSDB6c0J1MCtRNHhoQnhhZ29xUmJLVnRRNmNsaXdOMmRhdzYK";
const SIGNED_0_20_0 =
  "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVRbGtBVENZVDVHOVVlYk1NK2pTR21XV1hRdzM3UkNLY1lOZklyWUFOalVWNlpldkJWY3AxTlZSRkpPdFdrSzdoeVJ4N0FBbEhCY2trZThBdWthbFJlYiswYkI4VHJ5cndRPQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzk2Njg1NjMyCWZpbGU6Q2FsbSBDYWxlbmRhcl8wLjIwLjBfeDY0LXNldHVwLmV4ZQl2ZXJzaW9uOjAuMjAuMApCVFlFOWNGaEZDbEhnVTZid3VPVkFObHh0RkRSSDN4bStUZTR6bzd3aE1tREY0T0NTbGRWd2Y2Qk5HR3J5MVVKdjd5R2xDQlJ1ejRxQytyUFRyaVJEUT09Cg==";
const SIGNED_0_19_2 =
  "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVRbGtBVENZVDVHOVNKc0xtRm5TSFFqMEJPaUhKcDQxSk4vdVJqa1RORUozTjNnNWN3T1RMaFFsT0x5NFFQQUN3cUMxaGMxWXk4SzdxV2xybTROamt2cEhHQnZzUndlb2dvPQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzk2Njg1NjUzCWZpbGU6Q2FsbSBDYWxlbmRhcl8wLjIwLjBfeDY0LXNldHVwLmV4ZQl2ZXJzaW9uOjAuMTkuMgpaalowTEt0OHVuTTZ0U1hEdjNISE8rYWlaeURuZW83eDA4K2Foa3dYcVJVSEVjZGxTOGFNb2RON2ZpVXYwL1FBd2hiWEhGTS9rSnhXOG1wSHViYVNDQT09Cg==";
const SIGNED_WITHOUT_VERSION =
  "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVRbGtBVENZVDVHOWFTcUg4MGNJMjBWVFNBWTBXQXVaYUt3aGxBTzJYTk1qbEpnRWwzMmxqYnM2b0Y5NEFOUC9IdmRPY0dvQndldHhOU3RJbUNMcVdZUHpoMmphVlBxeFEwPQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzk2Njg1NjMzCWZpbGU6cGxhaW4uZXhlCnh5TWdLLzZtWnJXR2YyL1FwbUJoU3dOaWdhOERUN0ZSVEluMjdRMTlQaVRHNWRnNCt3dGFTdXo1aDViQm5yMGoyOXphOU1HVnh4OGJOR0NNTk9NMkN3PT0K";
const SIGNED_BY_ANOTHER_KEY =
  "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVTNTFYUlZaNWVZSVRoNzZIMFNLQk9Nek90bHpOZHJVOFJvUm9GQS9FNXA0WDZuMk1yU0pkcDVhTUVaYmVCRzRZa0hNTUpieDVYODZ2WStmbDBSWm5rZVd2dTRHU3NNc3d3PQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzk2Njg1NjUyCWZpbGU6Q2FsbSBDYWxlbmRhcl8wLjIwLjBfeDY0LXNldHVwLmV4ZQl2ZXJzaW9uOjAuMjAuMApXNHMrZFkyL0owUksxRUV1RDZET1BHdVRiVm1BclNtSWdDY2pCVkdyN0UxbzlhWmRzR3pyUThMUm42S0NoOWdJVGJkRHYrcE50eDI3MElrNlBzNzFBZz09Cg==";

describe("installers of the build", () => {
  const bundle = (files) => {
    const dir = mkdtempSync(join(tmpdir(), "calm-bundle-"));
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(join(dir, path, ".."), { recursive: true });
      writeFileSync(join(dir, path), text);
    }
    return dir;
  };

  const signedBuild = ({ nsis = SIGNED_0_20_0, msi = SIGNED_0_20_0, nsisFile = "installer" } = {}) =>
    bundle({
      "nsis/Calm Calendar_0.19.1_x64-setup.exe": "old",
      "nsis/Calm Calendar_0.19.1_x64-setup.exe.sig": "old",
      "nsis/Calm Calendar_0.20.0_x64-setup.exe": nsisFile,
      "nsis/Calm Calendar_0.20.0_x64-setup.exe.sig": `${nsis}\n`,
      "msi/Calm Calendar_0.20.0_x64_en-US.msi": "installer",
      "msi/Calm Calendar_0.20.0_x64_en-US.msi.sig": msi,
    });

  it("takes the installers of this version and their signatures", () => {
    expect(readBundles(signedBuild(), "0.20.0", TEST_KEY)).toEqual({
      nsis: { name: "Calm Calendar_0.20.0_x64-setup.exe", signature: SIGNED_0_20_0 },
      msi: { name: "Calm Calendar_0.20.0_x64_en-US.msi", signature: SIGNED_0_20_0 },
    });
  });

  it("refuses a build with two installers of one kind: which one an install gets would be a guess", () => {
    const dir = signedBuild();
    writeFileSync(join(dir, "msi/Calm Calendar_0.20.0_x64_ru-RU.msi"), "installer");
    writeFileSync(join(dir, "msi/Calm Calendar_0.20.0_x64_ru-RU.msi.sig"), SIGNED_0_20_0);
    expect(() => readBundles(dir, "0.20.0", TEST_KEY)).toThrow("more than one signed msi installer of 0.20.0");
  });

  it("refuses a build whose installer was not signed", () => {
    const dir = bundle({
      "nsis/Calm Calendar_0.20.0_x64-setup.exe": "installer",
      "msi/Calm Calendar_0.20.0_x64_en-US.msi": "installer",
      "msi/Calm Calendar_0.20.0_x64_en-US.msi.sig": SIGNED_0_20_0,
    });
    expect(() => readBundles(dir, "0.20.0", TEST_KEY)).toThrow("no signed nsis installer of 0.20.0");
  });

  it("refuses an installer signed by another key than the one the installed apps trust", () => {
    expect(() => readBundles(signedBuild({ msi: SIGNED_BY_ANOTHER_KEY }), "0.20.0", TEST_KEY)).toThrow(
      "the signature of Calm Calendar_0.20.0_x64_en-US.msi was not made by the updater key of tauri.conf.json",
    );
  });

  it("refuses a signature that does not belong to the installer next to it", () => {
    expect(() => readBundles(signedBuild({ nsisFile: "another installer" }), "0.20.0", TEST_KEY)).toThrow(
      "the signature of Calm Calendar_0.20.0_x64-setup.exe was not made by the updater key of tauri.conf.json",
    );
  });

  it("refuses a signature whose version was changed after signing", () => {
    const text = Buffer.from(SIGNED_0_19_2, "base64").toString("utf8").replace("version:0.19.2", "version:0.20.0");
    expect(() => readBundles(signedBuild({ nsis: Buffer.from(text).toString("base64") }), "0.20.0", TEST_KEY)).toThrow(
      "the signature of Calm Calendar_0.20.0_x64-setup.exe was not made by the updater key of tauri.conf.json",
    );
  });

  it("refuses a signature that names no version or another one, which the installed apps refuse", () => {
    for (const nsis of [SIGNED_WITHOUT_VERSION, SIGNED_0_19_2]) {
      expect(() => readBundles(signedBuild({ nsis }), "0.20.0", TEST_KEY)).toThrow(
        "the signature of Calm Calendar_0.20.0_x64-setup.exe does not name version 0.20.0",
      );
    }
  });
});

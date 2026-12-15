import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DATED, notesFor, undated } from "./release-notes.mjs";

const PLACEHOLDER = "9999-12-31";

describe("release notes", () => {
  const changelog = "# Changelog\n\n## 0.2.0 — 2026-12-17\n\n- New thing\n\n## 0.1.0 — 2026-11-01\n\n- Old thing\n";

  it("take the section of the version, up to the next one", () => {
    expect(notesFor(changelog, "0.2.0")).toBe("- New thing");
  });

  it("have nothing for a version without a section", () => {
    expect(notesFor(changelog, "0.3.0")).toBeNull();
  });
});

describe("a release with the placeholder date", () => {
  const files = (placeholderIn) => (name) => (name === placeholderIn ? `dated ${PLACEHOLDER}` : "dated 2026-12-17");

  it("names every file that still holds the placeholder", () => {
    for (const name of DATED) expect(undated(files(name))).toEqual([name]);
  });

  it("passes when every file has a real date", () => {
    expect(undated(files(null))).toEqual([]);
  });

  it("covers the changelog, the feature list, What's new and the sitemap", () => {
    expect(DATED).toEqual(["CHANGELOG.md", "docs/features.md", "site/whats-new.html", "site/sitemap.xml"]);
  });

  it("the release workflow checks out each of these files for the step that writes the notes", () => {
    const workflow = readFileSync(new URL("../.github/workflows/release.yml", import.meta.url), "utf8");
    const sign = workflow.slice(workflow.indexOf("\n  sign:"));
    const checkout = sign.slice(sign.indexOf("sparse-checkout: |"), sign.indexOf("- uses:", sign.indexOf("sparse-checkout: |")));
    const lines = checkout.split(/\r?\n/).map((line) => line.trim());
    for (const name of DATED) expect(lines).toContain(`/${name}`);
  });

  let root;
  afterEach(() => root && rmSync(root, { recursive: true, force: true }));

  it("stops the release from the command line, with the files to fix", () => {
    root = mkdtempSync(join(tmpdir(), "release-notes-"));
    const write = (name, text) => {
      mkdirSync(dirname(join(root, name)), { recursive: true });
      writeFileSync(join(root, name), text);
    };
    write("CHANGELOG.md", `## 0.0.1 — ${PLACEHOLDER}\n\n- Thing\n`);
    write("docs/features.md", "Last updated: 2026-12-17");
    write("site/whats-new.html", "2026-12-17");
    write("site/sitemap.xml", `<lastmod>${PLACEHOLDER}</lastmod>`);
    const run = () =>
      execFileSync(process.execPath, ["scripts/release-notes.mjs", "0.0.1"], {
        encoding: "utf8",
        stdio: "pipe",
        env: { ...process.env, RELEASE_NOTES_ROOT: root },
      });
    expect(run).toThrow(/placeholder date 9999-12-31 is still in CHANGELOG\.md, site\/sitemap\.xml/);
    write("CHANGELOG.md", "## 0.0.1 — 2026-12-17\n\n- Thing\n");
    write("site/sitemap.xml", "<lastmod>2026-12-17</lastmod>");
    expect(run().trim()).toBe("- Thing");
  });
});

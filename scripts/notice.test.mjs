// The licence texts of the shipped fonts go with every copy of the app.
// NOTICE keeps the rights to the app's icon and screenshots: it has to name every one of them, and only files there are
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const NOTICE = readFileSync(join(ROOT, "NOTICE"), "utf8");
// a full stop after a path ends the sentence, not the name
const named = NOTICE.match(/(?:[\w.-]+\/)+[\w.*-]*/g).map((path) => path.replace(/\.$/, ""));
const tracked = execFileSync("git", ["ls-files"], { cwd: ROOT, encoding: "utf8" }).split("\n").filter(Boolean);

/** a folder ends with "/", a pattern has "*" for any part of a name */
const covers = (path, file) =>
  path.endsWith("/") ? file.startsWith(path) : new RegExp(`^${path.replace(/[.]/g, "\\.").replace(/\*/g, "[^/]*")}$`).test(file);

describe("NOTICE", () => {
  it("names the icon files, the icon folder of the app and the screenshots", () => {
    expect(named).toEqual(expect.arrayContaining(["assets/icon.png", "src-tauri/icons/", "docs/store/", "site/screenshot-*.png"]));
  });

  it.each(named)("%s is there", (path) => {
    if (path.endsWith("/")) expect(readdirSync(join(ROOT, path)).length).toBeGreaterThan(0);
    else if (path.includes("*")) expect(tracked.filter((file) => covers(path, file))).not.toEqual([]);
    else expect(existsSync(join(ROOT, path))).toBe(true);
  });

  it("names every picture of the repository", () => {
    const pictures = tracked.filter((file) => /\.(png|ico|svg)$/.test(file));
    expect(pictures.length).toBeGreaterThan(10);
    expect(pictures.filter((file) => !named.some((path) => covers(path, file)))).toEqual([]);
  });
});

describe("the licences of the fonts", () => {
  const TEXTS = "FONT-LICENSES.txt";
  const read = (...path) => readFileSync(join(ROOT, ...path), "utf8").replace(/\r\n/g, "\n");
  const fonts = Object.keys(JSON.parse(read("package.json")).dependencies).filter((name) => name.startsWith("@fontsource"));

  it.each(fonts)("%s: its copyright and its licence are in the file", (font) => {
    const [copyright, ...licence] = read("node_modules", font, "LICENSE").trim().split("\n");
    expect(read(TEXTS).split("\n")).toContain(copyright);
    expect(read(TEXTS)).toContain(licence.join("\n").trim());
  });

  it("the file goes into the installers and the Store package, and NOTICE names it", () => {
    expect(JSON.parse(read("src-tauri", "tauri.conf.json")).bundle.resources).toEqual({ [`../${TEXTS}`]: TEXTS });
    expect(read("scripts", "build-msix.ps1")).toContain(`Copy-Item (Join-Path $root '${TEXTS}') $layout\n`);
    expect(NOTICE).toContain(TEXTS);
  });
});

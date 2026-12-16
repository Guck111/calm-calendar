import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseDocument } from "yaml";
import { describe, expect, it } from "vitest";

const GITHUB = join(dirname(fileURLToPath(import.meta.url)), "..", ".github");
const FILES = readdirSync(GITHUB, { recursive: true })
  .filter((file) => /\.ya?ml$/.test(file))
  .map((file) => file.replaceAll("\\", "/"));
const NOT_PRINTABLE = /[^\t\n\r\x20-\x7E\x85\u{A0}-\u{D7FF}\u{E000}-\u{FFFD}\u{10000}-\u{10FFFF}]/u;

const problemsOf = (text) => {
  const document = parseDocument(text);
  const characters = [...text.matchAll(new RegExp(NOT_PRINTABLE, "gu"))].map(({ index }) => {
    const line = text.slice(0, index).split("\n").length;
    return `line ${line}: character U+${text.codePointAt(index).toString(16).toUpperCase().padStart(4, "0")}`;
  });
  return [...document.errors.map((error) => error.message.split("\n")[0]), ...characters];
};

describe("GitHub configuration files", () => {
  it("covers every workflow and the Dependabot settings", () => {
    expect(FILES).toEqual(expect.arrayContaining(["dependabot.yml", "workflows/ci.yml", "workflows/release.yml"]));
  });

  it.each(FILES)("%s is YAML that GitHub can read", (file) => {
    expect(problemsOf(readFileSync(join(GITHUB, file), "utf8"))).toEqual([]);
  });

  it("finds a broken file and a control character in a comment, which YAML forbids even there", () => {
    expect(problemsOf("on:\n  push:\njobs: [build\n")).not.toEqual([]);
    expect(problemsOf("# Actions \x1A release\non: push\n")).toEqual(["line 1: character U+001A"]);
    expect(problemsOf("# Actions → release\non: push\n")).toEqual([]);
  });
});

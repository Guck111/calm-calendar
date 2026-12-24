import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { LANGS } from "../src/shared/i18n/index.ts";
import { releasesOf } from "./lib/changelog.mjs";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const pad = read("site/pad_file.xml");
const field = (name) => pad.match(new RegExp(`<${name}>([^<]*)</${name}>`))?.[1];
const releases = releasesOf(read("CHANGELOG.md"));
const version = field("Program_Version");

describe("the PAD descriptor on the website", () => {
  // the release PR leaves it be: it links installers that exist only once that release is published
  it("describes the newest release in CHANGELOG.md, or the one before until the newest is published", () => {
    expect(releases.slice(0, 2).map((release) => release.version)).toContain(version);
  });

  it("has the release date of that version in CHANGELOG.md", () => {
    const [year, month, day] = releases.find((release) => release.version === version).date.split("-");
    expect([field("Program_Release_Year"), field("Program_Release_Month"), field("Program_Release_Day")]).toEqual([year, month, day]);
  });

  it("links the installers of that version", () => {
    const release = `https://github.com/Guck111/calm-calendar/releases/download/v${version}/`;
    expect(field("Primary_Download_URL")).toBe(`${release}Calm.Calendar_${version}_x64-setup.exe`);
    expect(field("Secondary_Download_URL")).toBe(`${release}Calm.Calendar_${version}_x64_en-US.msi`);
  });

  it("lists the app's languages by their names in the PAD specification", () => {
    const padNames = { en: "English", ru: "Russian", uk: "Ukrainian", be: "Byelorussian", es: "Spanish", fr: "French", pt: "Portuguese", de: "German", ja: "Japanese", zh: "ChineseSimplified", hi: "Hindi", ar: "Arabic", bn: "Bengali" };
    const listed = field("Program_Language").split(",");
    // the file describes the version people download: Korean joins it with the website, on the day of its release
    const released = LANGS.filter((code) => code !== "ko");
    expect(listed.toSorted()).toEqual(released.map((code) => padNames[code]).toSorted());
  });

  it("gives one installer size in bytes, kilobytes and megabytes", () => {
    const bytes = Number(field("File_Size_Bytes"));
    expect(field("File_Size_K")).toBe((bytes / 1024).toFixed(2));
    expect(field("File_Size_MB")).toBe((bytes / 1024 / 1024).toFixed(2));
  });
});

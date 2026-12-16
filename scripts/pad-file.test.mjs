import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { LANGS } from "../src/shared/i18n/index.ts";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const pad = read("site/pad_file.xml");
const field = (name) => pad.match(new RegExp(`<${name}>([^<]*)</${name}>`))?.[1];
const { version } = JSON.parse(read("package.json"));

describe("the PAD descriptor on the website", () => {
  it("describes the version in package.json", () => {
    expect(field("Program_Version")).toBe(version);
  });

  it("has the release date of that version in CHANGELOG.md", () => {
    const date = read("CHANGELOG.md").match(new RegExp(`^## ${version.replaceAll(".", "\\.")} — (\\d{4})-(\\d{2})-(\\d{2})`, "m"));
    expect(date).not.toBeNull();
    const [, year, month, day] = date;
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
    expect(listed.toSorted()).toEqual(LANGS.map((code) => padNames[code]).toSorted());
  });

  it("gives one installer size in bytes, kilobytes and megabytes", () => {
    const bytes = Number(field("File_Size_Bytes"));
    expect(field("File_Size_K")).toBe((bytes / 1024).toFixed(2));
    expect(field("File_Size_MB")).toBe((bytes / 1024 / 1024).toFixed(2));
  });
});

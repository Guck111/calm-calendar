import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { LANGS } from "../src/shared/i18n";
import { STYLES, styleFonts } from "../src/shared/lib/appearance";
import { packageLetters } from "./lib/font-letters.mjs";

const PACKAGES = {
  jost: "jost",
  inter: "inter",
  manrope: "manrope",
  onest: "onest",
  geist: "geist",
  geistMono: "geist-mono",
  unbounded: "unbounded",
  cormorant: "cormorant-garamond",
};

const lettersOf = (lang) => [
  ...new Set(readFileSync(`src/shared/i18n/${lang}.ts`, "utf8").match(/[\p{Script=Latin}\p{Script=Cyrillic}]/gu)),
];

describe("the fonts a style brings", () => {
  it.each(LANGS.flatMap((lang) => STYLES.map((style) => [lang, style])))("%s, %s: have every letter of the language", (lang, style) => {
    const { display, text } = styleFonts(style, lang);
    for (const font of new Set([display, text])) {
      if (font === "segoe") continue;
      const letters = packageLetters(PACKAGES[font]);
      expect(lettersOf(lang).filter((letter) => !letters.has(letter)), font).toEqual([]);
    }
  });
});

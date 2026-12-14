import { describe, expect, it } from "vitest";
import { LANGS } from "../i18n";
import {
  ACCENTS,
  DEFAULT_APPEARANCE,
  DISPLAY_FONTS,
  FONTS,
  STYLES,
  TEXT_FONTS,
  applyAppearance,
  firstAppearance,
  fontStack,
  parseAppearance,
  styleFonts,
} from "./appearance";

// <html> without DOM: only what applyAppearance touches
const fakeRoot = () => {
  const props = new Map<string, string>();
  return {
    dataset: {} as DOMStringMap,
    props,
    style: {
      setProperty: (name: string, value: string | null) => void props.set(name, value ?? ""),
      removeProperty: (name: string) => {
        const old = props.get(name) ?? "";
        props.delete(name);
        return old;
      },
    },
  };
};

describe("parseAppearance", () => {
  it("the default is Calm in yellow with the style's fonts", () => {
    expect(DEFAULT_APPEARANCE).toEqual({ style: "calm", accent: "yellow", display: "auto", text: "auto" });
  });

  it("nothing saved is the default, something saved without a known style is Classic", () => {
    const classic = { style: "classic", accent: "yellow", display: "auto", text: "auto" };
    expect(parseAppearance(null)).toEqual(DEFAULT_APPEARANCE);
    expect(parseAppearance("paper")).toEqual(classic);
    expect(parseAppearance({ style: "neon", accent: "teal", display: "comic-sans", text: 5 })).toEqual(classic);
    expect(parseAppearance({ style: "neon", accent: "violet", display: "inter" })).toEqual({ ...classic, accent: "violet", display: "inter" });
  });

  it("keeps known values and drops unknown ones one by one", () => {
    expect(parseAppearance({ style: "mono", accent: "violet", display: "unbounded", text: "inter" })).toEqual({
      style: "mono",
      accent: "violet",
      display: "unbounded",
      text: "inter",
    });
    expect(parseAppearance({ style: "paper", display: "nope" })).toEqual({
      style: "paper",
      accent: "yellow",
      display: "auto",
      text: "auto",
    });
  });

  it("keeps every palette; one saved before palettes existed is yellow", () => {
    for (const accent of ACCENTS) expect(parseAppearance({ style: "calm", accent }).accent).toBe(accent);
    expect(parseAppearance({ style: "classic", display: "auto", text: "auto" }).accent).toBe("yellow");
  });

  it("does not take a display-only font for text", () => {
    expect(parseAppearance({ text: "cormorant" }).text).toBe("auto");
    expect(parseAppearance({ text: "unbounded" }).text).toBe("auto");
    expect(parseAppearance({ display: "cormorant" }).display).toBe("cormorant");
  });
});

describe("the first start of a version with Calm", () => {
  it("a new install starts on Calm, an update keeps Classic, its default until then", () => {
    expect(firstAppearance(true)).toEqual(DEFAULT_APPEARANCE);
    expect(firstAppearance(false)).toEqual({ ...DEFAULT_APPEARANCE, style: "classic" });
  });
});

describe("fonts", () => {
  it("Calm is set in Jost, headings and text", () => {
    expect(styleFonts("calm", "en")).toEqual({ display: "jost", text: "jost" });
    expect(fontStack("jost")).toBe('"Jost Variable", var(--font-fallback)');
  });

  it("Calm in Ukrainian and Belarusian is set in Manrope, the other styles keep their fonts", () => {
    for (const lang of ["uk", "be"] as const) {
      expect(styleFonts("calm", lang)).toEqual({ display: "manrope", text: "manrope" });
      expect(styleFonts("paper", lang)).toEqual({ display: "cormorant", text: "inter" });
    }
  });

  it("every style names fonts from the lists", () => {
    for (const lang of LANGS) {
      for (const style of STYLES) {
        expect(DISPLAY_FONTS).toContain(styleFonts(style, lang).display);
        expect(TEXT_FONTS).toContain(styleFonts(style, lang).text);
      }
    }
  });

  it("every font has a stack with the language fallback at the end", () => {
    for (const id of FONTS) expect(fontStack(id)).toMatch(/^".+", var\(--font-fallback\)$/);
  });
});

describe("applyAppearance", () => {
  it("classic leaves <html> without data-style and without font overrides", () => {
    const root = fakeRoot();
    root.dataset.style = "paper";
    root.props.set("--font-text", "x");
    applyAppearance({ ...DEFAULT_APPEARANCE, style: "classic" }, root);
    expect(root.dataset.style).toBeUndefined();
    expect(root.props.size).toBe(0);
  });

  it("writes the palette next to the style", () => {
    const root = fakeRoot();
    applyAppearance({ ...DEFAULT_APPEARANCE, accent: "scarlet" }, root);
    expect({ ...root.dataset }).toEqual({ style: "calm", accent: "scarlet" });
    applyAppearance({ ...DEFAULT_APPEARANCE, accent: "violet" }, root);
    expect(root.dataset.accent).toBe("violet");
  });

  it("sets the style and the chosen fonts; the widget clock follows the heading font", () => {
    const root = fakeRoot();
    applyAppearance({ style: "obsidian", accent: "yellow", display: "cormorant", text: "auto" }, root);
    expect(root.dataset.style).toBe("obsidian");
    expect(root.props.get("--font-display")).toBe(fontStack("cormorant"));
    expect(root.props.get("--font-clock")).toBe(fontStack("cormorant"));
    expect(root.props.has("--font-text")).toBe(false);
  });

  it("going back to auto removes the override", () => {
    const root = fakeRoot();
    applyAppearance({ style: "mono", accent: "yellow", display: "inter", text: "inter" }, root);
    applyAppearance({ style: "mono", accent: "yellow", display: "auto", text: "auto" }, root);
    expect(root.props.size).toBe(0);
  });
});

// Visual style and fonts: shared by the main window, the widget and the tray windows, like the theme.
// A style is a set of CSS variables in styles/styles.css (data-style attribute on <html>), each
// style has a light and a dark variant. Default fonts come from the style; a manually chosen
// font is set by the --font-display or --font-text variable directly on <html>.
import { broadcast } from "../api/bus";
import type { Lang } from "../i18n";
import { inTauri, invoke } from "../api/invoke";
import { followStored } from "./follow-stored";
import { readJson, writeJson } from "./storage";

export const STYLES = ["calm", "classic", "paper", "obsidian", "showcase", "mono"] as const;
export type StyleId = (typeof STYLES)[number];

export const ACCENTS = ["yellow", "scarlet", "violet"] as const;
export type AccentId = (typeof ACCENTS)[number];

export const FONTS = ["segoe", "jost", "inter", "manrope", "onest", "geist", "geistMono", "unbounded", "cormorant"] as const;
export type FontId = (typeof FONTS)[number];

/** "auto" — the font set by the style */
export type FontChoice = FontId | "auto";

export type Appearance = { style: StyleId; accent: AccentId; display: FontChoice; text: FontChoice };

export const DEFAULT_APPEARANCE: Appearance = { style: "calm", accent: "yellow", display: "auto", text: "auto" };

export const firstAppearance = (firstRun: boolean): Appearance =>
  firstRun ? DEFAULT_APPEARANCE : { ...DEFAULT_APPEARANCE, style: "classic" };

/** name in the list: font names are not translated */
export const FONT_NAMES: Record<FontId, string> = {
  segoe: "Segoe UI",
  jost: "Jost",
  inter: "Inter",
  manrope: "Manrope",
  onest: "Onest",
  geist: "Geist",
  geistMono: "Geist Mono",
  unbounded: "Unbounded",
  cormorant: "Cormorant Garamond",
};

// families from @fontsource-variable packages (styles/fonts.css), Segoe UI is a system font
const FAMILIES: Record<FontId, string> = {
  segoe: '"Segoe UI Variable Text", "Segoe UI"',
  jost: '"Jost Variable"',
  inter: '"Inter Variable"',
  manrope: '"Manrope Variable"',
  onest: '"Onest Variable"',
  geist: '"Geist Variable"',
  geistMono: '"Geist Mono Variable"',
  unbounded: '"Unbounded Variable"',
  cormorant: '"Cormorant Garamond Variable"',
};

type StyleFonts = { display: FontId; text: FontId };

const STYLE_FONTS: Record<StyleId, StyleFonts> = {
  calm: { display: "jost", text: "jost" },
  classic: { display: "segoe", text: "segoe" },
  paper: { display: "cormorant", text: "inter" },
  obsidian: { display: "manrope", text: "manrope" },
  showcase: { display: "unbounded", text: "onest" },
  mono: { display: "geistMono", text: "geist" },
};

/** Jost has no "і", "ї", "є" and "ґ"; Manrope is the closest to it of the other fonts in thin large text */
const LANGS_WITHOUT_JOST: readonly Lang[] = ["uk", "be"];

/** the fonts of the style in this language; match --font-display and --font-text in styles.css */
export const styleFonts = (style: StyleId, lang: Lang): StyleFonts =>
  style === "calm" && LANGS_WITHOUT_JOST.includes(lang) ? { display: "manrope", text: "manrope" } : STYLE_FONTS[style];

/** for headings and digits — all fonts */
export const DISPLAY_FONTS: readonly FontId[] = FONTS;
/** for text — without the wide Unbounded and thin Cormorant: small text is hard to read in them */
export const TEXT_FONTS: readonly FontId[] = FONTS.filter((f) => f !== "unbounded" && f !== "cormorant");

export const APPEARANCE_KEY = "calm.appearance";

const isStyle = (v: unknown): v is StyleId => STYLES.includes(v as StyleId);
const isAccent = (v: unknown): v is AccentId => ACCENTS.includes(v as AccentId);
const isChoice = (v: unknown, allowed: readonly FontId[]): v is FontChoice =>
  v === "auto" || allowed.includes(v as FontId);

/** setting from storage or another window; anything unknown falls back to the default, a saved style to Classic */
export const parseAppearance = (v: unknown): Appearance => {
  const o = v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  return {
    style: isStyle(o.style) ? o.style : firstAppearance(v === null).style,
    accent: isAccent(o.accent) ? o.accent : DEFAULT_APPEARANCE.accent,
    display: isChoice(o.display, DISPLAY_FONTS) ? o.display : "auto",
    text: isChoice(o.text, TEXT_FONTS) ? o.text : "auto",
  };
};

export const readAppearance = (): Appearance => parseAppearance(readJson<unknown>(APPEARANCE_KEY, null));

export const hasStoredAppearance = (): boolean => readJson<unknown>(APPEARANCE_KEY, null) !== null;

export const startingAppearance = async (firstRun: () => Promise<boolean>): Promise<Appearance> =>
  // Stryker disable next-line ArrowFunction: an empty answer is as false as false, both start an update on Classic
  hasStoredAppearance() ? readAppearance() : firstAppearance(await firstRun().catch(() => false));

/** font-family value; fallback fonts (--font-fallback) depend on the UI language */
export const fontStack = (id: FontId): string => `${FAMILIES[id]}, var(--font-fallback)`;

type Root = {
  dataset: DOMStringMap;
  style: Pick<CSSStyleDeclaration, "setProperty" | "removeProperty">;
};

/** data-style and data-accent attributes and chosen fonts on <html> */
export const applyAppearance = (a: Appearance, root: Root = document.documentElement): void => {
  if (a.style === "classic") delete root.dataset.style;
  else root.dataset.style = a.style;
  root.dataset.accent = a.accent;
  // widget clock uses the heading font (in "Classic" it uses the text font by default)
  const fonts: [string, FontChoice][] = [
    ["--font-display", a.display],
    ["--font-clock", a.display],
    ["--font-text", a.text],
  ];
  for (const [prop, choice] of fonts) {
    if (choice === "auto") root.style.removeProperty(prop);
    else root.style.setProperty(prop, fontStack(choice));
  }
};

/** the tray icon takes the palette only in Calm: the other styles have no palette */
export const trayPalette = (a: Appearance): AccentId => (a.style === "calm" ? a.accent : "yellow");

export const syncTrayIcon = async (a: Appearance): Promise<void> => {
  if (inTauri) await invoke("set_tray_icon", { palette: trayPalette(a) }).catch(() => {});
};

/** Calm draws the main window on its own background: Windows puts no glass under it, only under the widget */
export const syncSolidMain = async (a: Appearance): Promise<void> => {
  if (inTauri) await invoke("set_solid_main", { solid: a.style === "calm" }).catch(() => {});
};

export const saveAppearance = (a: Appearance): void => {
  writeJson(APPEARANCE_KEY, a);
  applyAppearance(a);
  broadcast("appearance-changed");
  void syncTrayIcon(a);
  void syncSolidMain(a);
};

/** style or font chosen in another window */
export const followAppearance = (onChange?: (a: Appearance) => void): (() => void) => {
  const reread = () => {
    if (!hasStoredAppearance()) return;
    const a = readAppearance();
    applyAppearance(a);
    onChange?.(a);
  };
  return followStored("appearance-changed", [{ key: APPEARANCE_KEY, reread }]);
};

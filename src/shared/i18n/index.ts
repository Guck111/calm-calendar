// UI language. The choice is stored in localStorage (shared by the main window and widget)
// and passed to Rust for the tray menu and the sign-in page in the browser.
// The language is chosen once on page load: after the setting changes, windows reload.
// New language: dictionary in ./xx.ts, a line in LANGUAGES below, phrase parsing in lib/quick-xx.ts.
import { broadcast, inTauri, subscribe } from "../api/bus";
import { requestReload } from "../lib/reload";
import { readJson, writeJson } from "../lib/storage";
import { en } from "./en";
import { ru, type Dict } from "./ru";
import { uk } from "./uk";
import { be } from "./be";
import { bn } from "./bn";
import { ar } from "./ar";
import { hi } from "./hi";
import { zh } from "./zh";
import { ja } from "./ja";
import { de } from "./de";
import { pt } from "./pt";
import { fr } from "./fr";
import { es } from "./es";

type LangInfo = {
  /** name in the language itself — that's how people look for it in the list */
  name: string;
  dict: Dict;
  /** region for dates if the system doesn't have this language with a region */
  region: string;
  rtl?: boolean;
};

const LANGUAGES = {
  en: { name: "English", dict: en, region: "en-GB" },
  ru: { name: "Русский", dict: ru, region: "ru-RU" },
  uk: { name: "Українська", dict: uk, region: "uk-UA" },
  be: { name: "Беларуская", dict: be, region: "be-BY" },
  es: { name: "Español", dict: es, region: "es-ES" },
  fr: { name: "Français", dict: fr, region: "fr-FR" },
  pt: { name: "Português", dict: pt, region: "pt-BR" },
  de: { name: "Deutsch", dict: de, region: "de-DE" },
  ja: { name: "日本語", dict: ja, region: "ja-JP" },
  zh: { name: "中文（简体）", dict: zh, region: "zh-CN" },
  hi: { name: "हिन्दी", dict: hi, region: "hi-IN" },
  ar: { name: "العربية", dict: ar, region: "ar-EG", rtl: true },
  bn: { name: "বাংলা", dict: bn, region: "bn-BD" },
} satisfies Record<string, LangInfo>;

export type Lang = keyof typeof LANGUAGES;
export type LangSetting = "system" | Lang;

const info = (l: Lang): LangInfo => LANGUAGES[l];

/** Languages in the order of the settings list */
export const LANGS = Object.keys(LANGUAGES) as Lang[];
export const langName = (l: Lang): string => info(l).name;
export const dictOf = (l: Lang): Dict => info(l).dict;

const isLang = (v: unknown): v is Lang => typeof v === "string" && Object.hasOwn(LANGUAGES, v);

const KEY = "calm.lang";
const isSetting = (v: unknown): v is LangSetting => v === "system" || isLang(v);

export const readLangSetting = (): LangSetting => {
  const v = readJson<unknown>(KEY, "system");
  return isSetting(v) ? v : "system";
};

const systemLanguages = (): readonly string[] => {
  if (typeof navigator === "undefined") return [];
  return navigator.languages?.length ? navigator.languages : [navigator.language];
};

const base = (tag: string): string => tag.toLowerCase().split(/[-_]/)[0];

/** The first system language that has a translation; otherwise English */
export const systemLang = (): Lang => systemLanguages().map(base).find(isLang) ?? "en";

const resolve = (setting: LangSetting): Lang => (setting === "system" ? systemLang() : setting);

/** Events in Google use the Gregorian calendar, even if the region's default is different (ar-SA) */
const gregorian = (tag: string): string => {
  try {
    return new Intl.Locale(tag, { calendar: "gregory" }).toString();
  } catch {
    return tag;
  }
};

/** For dates use the system region if it has this language (en-US — 12-hour clock and week from Sunday,
 *  pt-PT — European Portuguese), otherwise the default region: for English it's the British
 *  variant with 24 hours and Monday. */
const localeFor = (l: Lang): string => gregorian(systemLanguages().find((x) => base(x) === l) ?? info(l).region);

export let lang: Lang = "ru";
export let locale = "ru-RU";
export let t: Dict = ru;

/** Right-to-left script (Arabic) */
export const isRtl = (l: Lang = lang): boolean => info(l).rtl === true;

/** regionLocale — tests only: region regardless of the system */
export const setLang = (l: Lang, regionLocale?: string): void => {
  lang = l;
  locale = regionLocale ?? localeFor(l);
  t = info(l).dict;
  if (typeof document !== "undefined") {
    document.documentElement.lang = l;
    document.documentElement.dir = isRtl(l) ? "rtl" : "ltr";
  }
};

// tests are written against Russian strings; in the app — by setting or system language
setLang(import.meta.env.MODE === "test" ? "ru" : resolve(readLangSetting()));

/** Tell the Rust side the language: tray menu and sign-in page in the browser */
export const syncLangToRust = async (): Promise<void> => {
  if (!inTauri) return;
  const { invoke } = await import("../api/invoke");
  await invoke("set_language", { language: lang }).catch(() => {});
};

/** Language change: remember it, tell the other window and reload */
export const saveLangSetting = (setting: LangSetting): void => {
  writeJson(KEY, setting);
  setLang(resolve(setting));
  void syncLangToRust().finally(() => {
    broadcast("lang-changed", setting);
    requestReload();
  });
};

/** The language was changed in another window — reload with the new one */
export const followLang = (): (() => void) => {
  const reloadIfChanged = () => resolve(readLangSetting()) !== lang && requestReload();
  const onStorage = (e: StorageEvent) => e.key === KEY && reloadIfChanged();
  window.addEventListener("storage", onStorage);
  const off = subscribe("lang-changed", reloadIfChanged);
  return () => {
    window.removeEventListener("storage", onStorage);
    off();
  };
};

// First day of the week and 12 or 24 hours: the region's own by default, or chosen in the settings.
// Like the language, they are read once on page load: after a change, windows reload.

const WEEK_START_KEY = "calm.weekStart";
const TIME_FORMAT_KEY = "calm.timeFormat";

export const WEEK_STARTS = ["system", "monday", "sunday", "saturday"] as const;
export type WeekStartSetting = (typeof WEEK_STARTS)[number];
export const TIME_FORMATS = ["system", "12h", "24h"] as const;
export type TimeFormatSetting = (typeof TIME_FORMATS)[number];

/** Day numbers as Date.getDay() has them */
const FIRST_DAYS: Record<Exclude<WeekStartSetting, "system">, number> = { monday: 1, sunday: 0, saturday: 6 };

const readOneOf = <T extends string>(key: string, values: readonly T[]): T => {
  const v = readJson<unknown>(key, values[0]);
  return values.find((x) => x === v) ?? values[0];
};

export const readWeekStartSetting = (): WeekStartSetting => readOneOf(WEEK_START_KEY, WEEK_STARTS);
export const readTimeFormatSetting = (): TimeFormatSetting => readOneOf(TIME_FORMAT_KEY, TIME_FORMATS);

let weekStartSetting: WeekStartSetting = "system";
let timeFormatSetting: TimeFormatSetting = "system";

/** Applies the format settings without storing them; the ones not given stay as they are */
export const setFormat = (s: { weekStart?: WeekStartSetting; timeFormat?: TimeFormatSetting }): void => {
  weekStartSetting = s.weekStart ?? weekStartSetting;
  timeFormatSetting = s.timeFormat ?? timeFormatSetting;
};

// tests check the region's formats unless a test chooses otherwise
if (import.meta.env.MODE !== "test") setFormat({ weekStart: readWeekStartSetting(), timeFormat: readTimeFormatSetting() });

/** A format setting changed: remember it, apply it, tell the other windows and reload */
export const saveFormatSetting = (s: { weekStart?: WeekStartSetting; timeFormat?: TimeFormatSetting }): void => {
  if (s.weekStart) writeJson(WEEK_START_KEY, s.weekStart);
  if (s.timeFormat) writeJson(TIME_FORMAT_KEY, s.timeFormat);
  setFormat(s);
  broadcast("format-changed");
  requestReload();
};

/** A format setting was changed in another window — reload with the new one */
export const followFormat = (): (() => void) => {
  const reloadIfChanged = () =>
    (readWeekStartSetting() !== weekStartSetting || readTimeFormatSetting() !== timeFormatSetting) &&
    requestReload();
  const onStorage = (e: StorageEvent) => (e.key === WEEK_START_KEY || e.key === TIME_FORMAT_KEY) && reloadIfChanged();
  window.addEventListener("storage", onStorage);
  const off = subscribe("format-changed", reloadIfChanged);
  return () => {
    window.removeEventListener("storage", onStorage);
    off();
  };
};

/** First day of week by region: 1 — Monday, 0 — Sunday, 6 — Saturday */
export const regionWeekStart = (): number => {
  try {
    const l = new Intl.Locale(locale) as Intl.Locale & {
      getWeekInfo?: () => { firstDay: number };
      weekInfo?: { firstDay: number };
    };
    const info = l.getWeekInfo?.() ?? l.weekInfo;
    if (info) return info.firstDay % 7;
  } catch {
    // old engine without weekInfo
  }
  return 1;
};

/** First day of week: the chosen one, otherwise the region's */
export const weekStart = (): number => (weekStartSetting === "system" ? regionWeekStart() : FIRST_DAYS[weekStartSetting]);

/** 12-hour time format in this region (en-US) */
export const regionUses12h = (): boolean => {
  const cycle = new Intl.DateTimeFormat(locale, { hour: "numeric" }).resolvedOptions().hourCycle;
  return cycle === "h11" || cycle === "h12";
};

/** 12-hour time: the chosen format, otherwise the region's */
export const uses12h = (): boolean => (timeFormatSetting === "system" ? regionUses12h() : timeFormatSetting === "12h");

/** The hour cycle to give a date format: none for the region's own, so its usual style stays
 *  (午前0:05 in Japanese); a chosen one overrides the region */
export const hourCycle = (): Pick<Intl.DateTimeFormatOptions, "hourCycle"> =>
  timeFormatSetting === "system" ? {} : { hourCycle: timeFormatSetting === "12h" ? "h12" : "h23" };

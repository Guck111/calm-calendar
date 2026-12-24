// UI language. The choice is stored in localStorage (shared by the main window and widget)
// and passed to Rust for the tray menu and the sign-in page in the browser.
// A changed setting is applied at once, without a reload: a request on its way would be cut off and sent again.
// New language: dictionary in ./xx.ts, a line in LANGUAGES below, phrase parsing in lib/quick-xx.ts.
import { broadcast, inTauri, subscribe } from "@/shared/api/bus";
import { readJson, writeJson } from "@/shared/lib/storage";
import type { OwnWords } from "@/shared/lib/own-words";
import { en } from "./en";
import { ru, type Dict } from "./ru";
import { uk } from "./uk";
import { be, beWords } from "./be";
import { bn } from "./bn";
import { ar } from "./ar";
import { hi } from "./hi";
import { zh } from "./zh";
import { ja } from "./ja";
import { ko } from "./ko";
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
  /** for a language the window has no data for */
  ownWords?: OwnWords;
};

const LANGUAGES = {
  en: { name: "English", dict: en, region: "en-GB" },
  ru: { name: "Русский", dict: ru, region: "ru-RU" },
  uk: { name: "Українська", dict: uk, region: "uk-UA" },
  be: { name: "Беларуская", dict: be, region: "be-BY", ownWords: beWords },
  es: { name: "Español", dict: es, region: "es-ES" },
  fr: { name: "Français", dict: fr, region: "fr-FR" },
  pt: { name: "Português", dict: pt, region: "pt-BR" },
  de: { name: "Deutsch", dict: de, region: "de-DE" },
  ja: { name: "日本語", dict: ja, region: "ja-JP" },
  ko: { name: "한국어", dict: ko, region: "ko-KR" },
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
export { KEY as LANG_KEY };
const isSetting = (v: unknown): v is LangSetting => v === "system" || isLang(v);

export const readLangSetting = (): LangSetting => {
  const v = readJson<unknown>(KEY, "system");
  return isSetting(v) ? v : "system";
};

const systemLanguages = (): readonly string[] => {
  if (typeof navigator === "undefined") return [];
  return navigator.languages?.length ? navigator.languages : [navigator.language];
};

/** The language of a tag without its region: "ko-KR" is "ko" */
export const base = (tag: string): string => tag.toLowerCase().split(/[-_]/)[0];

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
export let ownWords: OwnWords | undefined;

/** Right-to-left script (Arabic) */
export const isRtl = (l: Lang = lang): boolean => info(l).rtl === true;

/** regionLocale — tests only: region regardless of the system */
export const setLang = (l: Lang, regionLocale?: string): void => {
  lang = l;
  locale = regionLocale ?? localeFor(l);
  t = info(l).dict;
  ownWords = info(l).ownWords;
  if (typeof document !== "undefined") {
    document.documentElement.lang = l;
    document.documentElement.dir = isRtl(l) ? "rtl" : "ltr";
  }
};

/** Grows with every change of the language, the first day of the week or the time format: what is measured or kept
 *  from something drawn with them depends on it */
export let localeVersion = 0;

const localeListeners = new Set<() => void>();

/** The language or a format changed: the windows draw themselves again, the stores computed from it follow */
export const onLocaleChange = (listener: () => void): (() => void) => {
  localeListeners.add(listener);
  return () => localeListeners.delete(listener);
};

const localeChanged = (): void => {
  localeVersion += 1;
  localeListeners.forEach((listener) => listener());
};

// tests are written against Russian strings; in the app — by setting or system language
setLang(import.meta.env.MODE === "test" ? "ru" : resolve(readLangSetting()));

/** Tell the Rust side the language: tray menu and sign-in page in the browser */
export const syncLangToRust = async (): Promise<void> => {
  if (!inTauri) return;
  const { invoke } = await import("@/shared/api/invoke");
  await invoke("set_language", { language: lang }).catch(() => {});
};

const applyLangSetting = (setting: LangSetting): void => {
  const next = resolve(setting);
  if (next === lang) return;
  setLang(next);
  localeChanged();
};

/** Language change: remember it, apply it, tell Rust and the other windows */
export const saveLangSetting = (setting: LangSetting): void => {
  writeJson(KEY, setting);
  applyLangSetting(setting);
  void syncLangToRust();
  broadcast("lang-changed", setting);
};

/** The language was changed in another window: take it here too */
export const followLang = (): (() => void) => {
  const follow = () => applyLangSetting(readLangSetting());
  const onStorage = (e: StorageEvent) => e.key === KEY && follow();
  window.addEventListener("storage", onStorage);
  const off = subscribe("lang-changed", follow);
  return () => {
    window.removeEventListener("storage", onStorage);
    off();
  };
};

// First day of the week and 12 or 24 hours: the region's own by default, or chosen in the settings.
// Like the language, a change is applied without a reload.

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

type FormatSettings = { weekStart?: WeekStartSetting; timeFormat?: TimeFormatSetting };

/** Applies the format settings without storing them; the ones not given stay as they are */
export const setFormat = (s: FormatSettings): void => {
  weekStartSetting = s.weekStart ?? weekStartSetting;
  timeFormatSetting = s.timeFormat ?? timeFormatSetting;
};

// tests check the region's formats unless a test chooses otherwise
if (import.meta.env.MODE !== "test") setFormat({ weekStart: readWeekStartSetting(), timeFormat: readTimeFormatSetting() });

const applyFormatSettings = (s: FormatSettings): void => {
  const before = weekStartSetting + timeFormatSetting;
  setFormat(s);
  if (weekStartSetting + timeFormatSetting !== before) localeChanged();
};

/** A format setting changed: remember it, apply it and tell the other windows */
export const saveFormatSetting = (s: FormatSettings): void => {
  if (s.weekStart) writeJson(WEEK_START_KEY, s.weekStart);
  if (s.timeFormat) writeJson(TIME_FORMAT_KEY, s.timeFormat);
  applyFormatSettings(s);
  broadcast("format-changed");
};

/** A format setting was changed in another window: take it here too */
export const followFormat = (): (() => void) => {
  const follow = () => applyFormatSettings({ weekStart: readWeekStartSetting(), timeFormat: readTimeFormatSetting() });
  const onStorage = (e: StorageEvent) => (e.key === WEEK_START_KEY || e.key === TIME_FORMAT_KEY) && follow();
  window.addEventListener("storage", onStorage);
  const off = subscribe("format-changed", follow);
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

const twelveHours = new Map<string, boolean>();
/** 12-hour time format in this region (en-US); asked for every time on screen, so the answer is kept for each region */
export const regionUses12h = (): boolean => {
  const region = ownWords?.dates.pattern ?? locale;
  const known = twelveHours.get(region);
  if (known !== undefined) return known;
  const cycle = new Intl.DateTimeFormat(region, { hour: "numeric" }).resolvedOptions().hourCycle;
  const twelve = cycle === "h11" || cycle === "h12";
  twelveHours.set(region, twelve);
  return twelve;
};

/** 12-hour time: the chosen format, otherwise the region's */
export const uses12h = (): boolean => (timeFormatSetting === "system" ? regionUses12h() : timeFormatSetting === "12h");

/** The hour cycle to give a date format: none for the region's own, so its usual style stays
 *  (午前0:05 in Japanese); a chosen one overrides the region */
export const hourCycle = (): Pick<Intl.DateTimeFormatOptions, "hourCycle"> =>
  timeFormatSetting === "system" ? {} : { hourCycle: timeFormatSetting === "12h" ? "h12" : "h23" };

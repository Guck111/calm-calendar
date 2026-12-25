// What a crash must not take: WebView2 writes localStorage to the disk about once a minute, Rust writes its file at once
// (src-tauri/src/kept.rs). While the app runs the windows share localStorage as before, and an older version of the app
// finds everything there; the file only gives back what a crash took from it
import { readText, removeText, saveText } from "@/shared/lib/page-storage";
import { inTauri, invoke } from "./invoke";

/** What the app remembers of the choices of the person. The saved answers of Google and the texts of subscriptions are
 *  read again after a crash, and the examples of a person without an account end with it: they are not here */
const SETTINGS = [
  "calm.lang", "calm.theme", "calm.appearance", "calm.weekStart", "calm.timeFormat", "calm.weekNumbers", "calm.secondZone",
  "calm.view", "calm.sidebar", "calm.sidebarMode", "calm.holidays", "calm.feeds", "calm.calendarVisibility", "calm.taskListVisibility",
  "calm.freeSlots", "calm.uiSound", "calm.widgetCompact", "calm.widgetPlace", "calm.calmHint", "calm.koreanHint", "calm.welcome",
  "calm.rating", "calm.updateLater", "calm.updateLaterDay",
];
/** in a browser there is no file */
export const isSetting = (key: string): boolean => inTauri && SETTINGS.includes(key);

/** n grows with every write */
type Kept = { n: number; value: string };

/** none: not read, which says nothing about what is in it. Asked by every load of the page, a reload too: a value given
 *  with the window would be as old as the window */
let file: Record<string, Kept> | undefined;
try {
  if (inTauri) file = await invoke<Record<string, Kept>>("kept_values");
} catch {
  // Rust has a line about it in the log
}

let written: Promise<unknown> = Promise.resolve();
/** once Rust has answered every write of this page: an app that ends earlier would start with the value from before */
export const keptOnDisk = (): Promise<unknown> => written;

/** the last write of each key by this page */
const latest = new Map<string, Kept>();

const toFile = (key: string, kept: Kept): Promise<void> => {
  latest.set(key, kept);
  const writing = writeFile(key, kept);
  written = Promise.allSettled([written, writing]);
  return writing;
};

/** Windows know the numbers of each other by localStorage. While that is full, another one may have written with this number
 *  or a later one: Rust then leaves the file and tells the number there. This write came after that one, so it goes again
 *  with a number of its own, unless this page has made a later choice meanwhile, or localStorage shows one of that window */
const writeFile = async (key: string, kept: Kept): Promise<void> => {
  // null: the file has this write
  const there = Number(await invoke<number | null>("keep_value", { key, kept }));
  if (!(there >= kept.n) || latest.get(key) !== kept || numberInPage(key) > kept.n) return;
  last = Math.max(last, there);
  const again = numbered(key, kept.value);
  latest.set(key, again);
  toPage(key, again);
  await writeFile(key, again);
};

const numberKey = (key: string): string => `${key}.n`;
/** An older version of the app writes the value and leaves the number of the write before */
const numberInPage = (key: string): number => Number(readText(numberKey(key)));

/** The value of the file when localStorage has an earlier one: a crash took its last minute. What an older version wrote
 *  is taken to be from before that; wrong only if it ran between that crash and this start */
const takenByCrash = (key: string): Kept | undefined => {
  const inFile = file?.[key];
  return inFile && inFile.n > numberInPage(key) ? inFile : undefined;
};

/** settings whose last write did not reach both places, in the run before too */
const apart = new Set<string>();

/** @returns why there is no place for it */
const toPage = (key: string, { n, value }: Kept): unknown => {
  try {
    // the number last: cut between the two, the value is taken from the file, where it is the same
    saveText(key, value);
    saveText(numberKey(key), String(n));
    apart.delete(key);
    return undefined;
  } catch (e) {
    apart.add(key);
    return e;
  }
};

let last = 0;
/** The time: another window may have written since, and the number in a file that was not read is not known */
const numbered = (key: string, value: string): Kept => {
  last = Math.max(last + 1, numberInPage(key) + 1, (file?.[key]?.n ?? 0) + 1, Date.now());
  return { n: last, value };
};

/** The value the last run left and the way to write the next ones */
export const keptValue = (key: string) => {
  const text = readText(key);
  const value = takenByCrash(key)?.value ?? text;
  return {
    value,
    /** the file does not have this value yet: the first start after an update, or the last write to it failed */
    notInFile: file !== undefined && value !== null && value !== file[key]?.value,
    /** Fails when the value is not on the disk: in the app that is for the file to say */
    keep: async (next: string): Promise<void> => {
      const kept = numbered(key, next);
      // the old value makes room, and without room for the new one it must not stay for the next start
      removeText(key);
      removeText(numberKey(key));
      const noPlace = toPage(key, kept);
      if (inTauri) await toFile(key, kept);
      else if (noPlace) throw noPlace;
    },
  };
};

/** Without room in localStorage the windows keep the choice before, as they always did, and the file has the new one. A
 *  failed write of the file is in the log of Rust */
export const keepSetting = (key: string, value: string): void => {
  if (readText(key) === value && !apart.has(key)) return;
  const kept = numbered(key, value);
  toPage(key, kept);
  toFile(key, kept).catch(() => apart.add(key));
};

// before any module of the page reads its settings: they all import this one
for (const key of SETTINGS) {
  const later = takenByCrash(key);
  if (later) toPage(key, later);
  // the file was not written then: the same choice made again is not one it has
  else if (file && numberInPage(key) > (file[key]?.n ?? 0)) apart.add(key);
}

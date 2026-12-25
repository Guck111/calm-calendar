// What a crash must not take: WebView2 writes localStorage to the disk about once a minute, Rust writes its file at once
// (src-tauri/src/kept.rs). localStorage goes on being written, for a return to an older version of the app
import { logError } from "@/shared/lib/log";
import { readJson, readText, removeJson, saveJson, saveText } from "@/shared/lib/storage";
import { inTauri, invoke } from "./invoke";

/** n grows with every write */
type Kept = { n: number; value: string };

const readFile = async (): Promise<Record<string, Kept> | undefined> => {
  try {
    return await invoke<Record<string, Kept>>("kept_values");
  } catch (e) {
    logError("reading what the pages keep failed", e);
    return undefined;
  }
};
/** none: not read, which says nothing about what is in it. Asked by every load of the page, a reload too: a value given with the window would be as old as the window */
const file = inTauri ? await readFile() : undefined;

let written: Promise<unknown> = Promise.resolve();
/** once Rust has answered every write of this page: an app that ends earlier would start with the value from before */
export const keptOnDisk = (): Promise<unknown> => written;

const toFile = (key: string, kept: Kept): Promise<void> => {
  const writing = invoke<void>("keep_value", { key, kept });
  written = Promise.allSettled([written, writing]);
  return writing;
};

/** The value the last run left and the way to write the next ones */
export const keptValue = (key: string) => {
  // an older version writes only the key itself: where its copy differs, the older version was the last to write
  const copyKey = `${key}.kept`;
  const text = readText(key);
  const copy = readJson<Kept | null>(copyKey, null);
  const inFile = file?.[key];
  const byOlderVersion = text !== copy?.value;
  const inPage = copy?.n ?? 0;
  // a file later than the copy: a crash took the last minute of localStorage. What an older version wrote is taken to be from
  // before that; wrong only if it ran between that crash and this start
  const fromFile = inFile && (byOlderVersion ? inFile.n > inPage : inFile.n >= inPage);
  let last = Math.max(inPage, inFile?.n ?? 0);

  const toPage = (kept: Kept): void => {
    const save = () => {
      saveText(key, kept.value);
      saveJson(copyKey, kept);
    };
    try {
      save();
    } catch {
      // no space: drop the old copies and write again. If that fails too, an old value must not stay for the next start
      removeJson(key);
      removeJson(copyKey);
      save();
    }
  };

  return {
    value: fromFile ? inFile.value : text,
    /** the file does not have this value yet: the first start after an update, or the last write to it failed */
    notInFile: file !== undefined && !fromFile && text !== null,
    /** Fails when the value is not on the disk: in the app that is for the file to say */
    keep: async (value: string): Promise<void> => {
      // the time: also after a file that was not read, whose number is not known, the next write is a later one
      last = Math.max(last + 1, Date.now());
      const kept: Kept = { n: last, value };
      try {
        toPage(kept);
      } catch (e) {
        if (!inTauri) throw e;
      }
      if (inTauri) await toFile(key, kept);
    },
  };
};

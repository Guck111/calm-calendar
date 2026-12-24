// A card that says once, after an update, that the app speaks Korean now: only where Windows has Korean.
import { combine, createEffect, createEvent, createStore, sample } from "effector";
import { readFirstRun, readWindowsLanguages } from "@/shared/api/install";
import { base, LANG_KEY, readLangSetting } from "@/shared/i18n";
import { followStored } from "@/shared/lib/follow-stored";
import { logError } from "@/shared/lib/log";
import { readJson, writeJson } from "@/shared/lib/storage";
import { appStarted } from "./auth";
import { $cornerFree } from "./corner";
import { settingsSectionRequested } from "./settings-window";

const KEY = "calm.koreanHint";

type Asks = { firstRun: () => Promise<boolean>; languages: () => Promise<readonly string[]> };

export const settleKoreanHint = async ({ firstRun, languages }: Asks): Promise<boolean> => {
  const stored = readJson<unknown>(KEY, null);
  const waiting = typeof stored === "boolean" ? stored : !(await firstRun());
  const hasKorean = waiting && (await languages()).some((tag) => base(tag) === "ko");
  const due = hasKorean && readLangSetting() !== "ko";
  writeJson(KEY, due);
  return due;
};

export const koreanHintClosed = createEvent();
export const koreanHintOpened = createEvent();
const languageSaved = createEvent();
const answered = createEvent();

export const settleKoreanFx = createEffect(() => settleKoreanHint({ firstRun: readFirstRun, languages: readWindowsLanguages }));
const forgetFx = createEffect(() => writeJson(KEY, false));

export const $koreanHintDue = createStore(false)
  .on(settleKoreanFx.doneData, (_, due) => due)
  .reset(answered);

/** Whether the card is due is decided, or could not be: until then the rating card would only flash before it */
export const $koreanHintKnown = createStore(false).on(settleKoreanFx.finally, () => true);

export const $koreanHintOpen = combine($koreanHintDue, $cornerFree, (due, free) => due && free);

sample({ clock: appStarted, target: settleKoreanFx });
sample({ clock: koreanHintOpened, fn: () => "calendar" as const, target: settingsSectionRequested });

// whoever chose a language in Settings has seen Korean in the list
followStored("lang-changed", [{ key: LANG_KEY, reread: () => languageSaved() }]);
sample({ clock: languageSaved, filter: $koreanHintDue, target: answered });
sample({ clock: [koreanHintClosed, koreanHintOpened], target: answered });
sample({ clock: answered, target: forgetFx });

settleKoreanFx.failData.watch((e) => logError("whether to tell about Korean was not settled", e));

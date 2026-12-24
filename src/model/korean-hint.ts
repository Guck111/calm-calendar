// A card that says once, after an update, that the app speaks Korean now: only where Windows has Korean.
import { combine, createEffect, createEvent, createStore, sample } from "effector";
import { readFirstRun } from "@/shared/api/install";
import { LANG_KEY, readLangSetting, saveLangSetting, systemHas, systemLang } from "@/shared/i18n";
import { followStored } from "@/shared/lib/follow-stored";
import { logError } from "@/shared/lib/log";
import { readJson, writeJson } from "@/shared/lib/storage";
import { appStarted } from "./auth";
import { $cornerFree } from "./corner";
import { settingsSectionRequested } from "./settings-window";

const KEY = "calm.koreanHint";

/** switched: the app follows Windows and turned Korean by itself; offered: it is in another language */
type Hint = "switched" | "offered";

const hintNow = (): Hint | null => {
  const setting = readLangSetting();
  if (setting === "ko" || !systemHas("ko")) return null;
  return setting === "system" && systemLang() === "ko" ? "switched" : "offered";
};

export const settleKoreanHint = async (firstRun: () => Promise<boolean>): Promise<Hint | null> => {
  const stored = readJson<unknown>(KEY, null);
  const due = typeof stored === "boolean" ? stored : !(await firstRun());
  const hint = due ? hintNow() : null;
  writeJson(KEY, hint !== null);
  return hint;
};

export const koreanHintClosed = createEvent();
export const languageSettingOpened = createEvent();
export const koreanChosen = createEvent();
const languageSaved = createEvent();
const answered = createEvent();

export const settleKoreanFx = createEffect(() => settleKoreanHint(readFirstRun));
const speakKoreanFx = createEffect(() => saveLangSetting("ko"));
const forgetFx = createEffect(() => writeJson(KEY, false));

export const $koreanHint = createStore<Hint | null>(null)
  .on(settleKoreanFx.doneData, (_, hint) => hint)
  .reset(answered);

/** Whether the card is due is decided, or could not be: until then the rating card would only flash before it */
export const $koreanHintKnown = createStore(false).on(settleKoreanFx.finally, () => true);

export const $koreanHintOpen = combine($koreanHint, $cornerFree, (hint, free) => (free ? hint : null));

sample({ clock: appStarted, target: settleKoreanFx });
sample({ clock: languageSettingOpened, fn: () => "calendar" as const, target: settingsSectionRequested });
sample({ clock: koreanChosen, target: speakKoreanFx });

// whoever chose a language in Settings has seen Korean in the list
followStored("lang-changed", [{ key: LANG_KEY, reread: () => languageSaved() }]);
sample({ clock: languageSaved, source: $koreanHint, filter: (hint) => hint !== null, fn: () => undefined, target: answered });
sample({ clock: [koreanHintClosed, languageSettingOpened, koreanChosen], target: answered });
sample({ clock: answered, target: forgetFx });

settleKoreanFx.failData.watch((e) => logError("whether to tell about Korean was not settled", e));

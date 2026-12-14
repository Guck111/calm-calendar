// A change of the language, the first day of the week or the time format for the models: the window stays, so the
// stores computed from them follow it. The components draw everything else again (src/main.tsx).
import { createEvent, createStore } from "effector";
import { lang, onLocaleChange, uses12h, weekStart } from "../shared/i18n";

export const localeChanged = createEvent();
onLocaleChange(localeChanged);

export const $weekStart = createStore(weekStart()).on(localeChanged, weekStart);

export const $uses12h = createStore(uses12h()).on(localeChanged, uses12h);

export const $lang = createStore(lang).on(localeChanged, () => lang);
/** the texts of errors on screen are in the old language: their stores empty on it, as a failed read is asked again */
export const languageChanged = $lang.updates;

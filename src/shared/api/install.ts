import { invoke } from "./invoke";
import { inTauri } from "./bus";
import { readJson } from "@/shared/lib/storage";

const MOCK_KEY = "calm.mockEarlierRun";

/** The languages of Windows, all of them: `navigator.languages` of a window has only the one Windows itself is in */
export const readWindowsLanguages = async (): Promise<readonly string[]> =>
  inTauri ? invoke<string[]>("windows_languages") : navigator.languages;

export const readFirstRun = async (): Promise<boolean> =>
  inTauri ? invoke<boolean>("first_run") : readJson<unknown>(MOCK_KEY, false) !== true;

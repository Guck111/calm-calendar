// Small UI settings (view, hidden calendars). Storage may be unavailable — don't crash.

import { isSetting, keepSetting } from "@/shared/api/kept";
import type { FromJson } from "./json";
import { readText, removeText, saveText } from "./page-storage";

export const readJson = <T>(key: string, fallback: FromJson<T>): FromJson<T> => {
  try {
    const raw = readText(key);
    return raw === null ? fallback : (JSON.parse(raw) as FromJson<T>);
  } catch {
    return fallback;
  }
};

export const writeJson = (key: string, value: unknown): void => {
  const write = isSetting(key) ? keepSetting : saveText;
  try {
    write(key, JSON.stringify(value));
  } catch {
    // no space or storage disabled — the setting just won't be remembered
  }
};

export const removeJson = removeText;

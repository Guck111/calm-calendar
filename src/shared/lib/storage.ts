// Small UI settings (view, hidden calendars). Storage may be unavailable — don't crash.

import type { FromJson } from "./json";

export const readText = (key: string): string | null => {
  let text: string | null = null;
  try {
    text = localStorage.getItem(key);
  } catch {
    // storage disabled — nothing is stored
  }
  return text;
};

export const readJson = <T>(key: string, fallback: FromJson<T>): FromJson<T> => {
  try {
    const raw = readText(key);
    return raw === null ? fallback : (JSON.parse(raw) as FromJson<T>);
  } catch {
    return fallback;
  }
};

export const writeJson = (key: string, value: unknown): void => {
  try {
    saveJson(key, value);
  } catch {
    // no space or storage disabled — the setting just won't be remembered
  }
};

/** Write that must not fail silently: throws when there is no space or storage is disabled */
export const saveText = (key: string, text: string): void => {
  localStorage.setItem(key, text);
};

export const saveJson = (key: string, value: unknown): void => saveText(key, JSON.stringify(value));

export const removeJson = (key: string): void => {
  try {
    localStorage.removeItem(key);
  } catch {
    // storage disabled — nothing is stored either
  }
};

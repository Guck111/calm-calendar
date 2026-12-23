// Color theme: shared by the main window and the widget
import { broadcast, inTauri } from "@/shared/api/bus";
import { followStored } from "./follow-stored";
import { readJson, writeJson } from "./storage";

export type Theme = "system" | "light" | "dark";

export const THEME_KEY = "calm.theme";
const isTheme = (v: unknown): v is Theme => v === "system" || v === "light" || v === "dark";

export const readTheme = (): Theme => {
  const v = readJson<unknown>(THEME_KEY, null);
  return isTheme(v) ? v : "system";
};

export const nextTheme = (t: Theme): Theme => (t === "system" ? "light" : t === "light" ? "dark" : "system");

/** attribute on <html> for CSS and the Windows title bar theme */
export const applyTheme = (t: Theme): void => {
  if (t === "system") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = t;
  if (inTauri) {
    void import("@tauri-apps/api/window").then(({ getCurrentWindow }) =>
      getCurrentWindow()
        .setTheme(t === "system" ? null : t)
        .catch(() => {}),
    );
  }
};

export const saveTheme = (t: Theme): void => {
  writeJson(THEME_KEY, t);
  applyTheme(t);
  broadcast("theme-changed");
};

/** theme chosen in another window */
export const followTheme = (onChange?: (t: Theme) => void): (() => void) => {
  const reread = () => {
    const t = readTheme();
    applyTheme(t);
    onChange?.(t);
  };
  return followStored("theme-changed", [{ key: THEME_KEY, reread }]);
};

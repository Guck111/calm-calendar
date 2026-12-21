// Glass effect. Rust turns on the blur itself (Windows DWM); here only
// the attributes on <html> that CSS uses to make the window background translucent.
import { invoke } from "../api/invoke";
import { inTauri, subscribe } from "../api/bus";
import { DEFAULT_QUICK_HOTKEY } from "./hotkeys";

const root = document.documentElement;

const setAttr = (enabled: boolean) => {
  if (enabled) root.dataset.glass = "";
  else delete root.dataset.glass;
};

/** Prominent reminder: off, video meetings only, all timed events */
export type AlertMode = "off" | "calls" | "all";

/** What plays with a notification and with the prominent reminder: nothing, the Windows notification sound,
 *  a sound built into the app, or the user's own file (src-tauri/src/sound.rs) */
export type ReminderSound = "off" | "windows" | "chime" | "bell" | "marimba" | "custom";

export type AppSettings = {
  glass: boolean;
  widget_glass?: boolean | null;
  notifications: boolean;
  private_notifications: boolean;
  alerts: AlertMode;
  /** hotkey for quick add from anywhere; null — off */
  quick_hotkey: string | null;
  /** anonymous usage statistics are sent (src-tauri/src/telemetry/) */
  usage_stats: boolean;
  sound: ReminderSound;
  /** name of the user's own sound file; null — none was chosen */
  custom_sound: string | null;
};

const OFFLINE_SETTINGS: AppSettings = {
  glass: false,
  notifications: false,
  private_notifications: false,
  alerts: "off",
  quick_hotkey: DEFAULT_QUICK_HOTKEY,
  usage_stats: false,
  sound: "windows",
  custom_sound: null,
};

const loadSettings = async (): Promise<AppSettings | null> => {
  if (!inTauri) return OFFLINE_SETTINGS;
  try {
    return { ...OFFLINE_SETTINGS, ...(await invoke<Partial<AppSettings>>("get_settings")) };
  } catch {
    return null;
  }
};

export const readSettings = async (): Promise<AppSettings> => (await loadSettings()) ?? OFFLINE_SETTINGS;

/** Failed (the hotkey is taken by another program) — an exception, the previous hotkey stays */
export const setQuickHotkey = async (hotkey: string | null): Promise<void> => {
  if (inTauri) await invoke("set_quick_hotkey", { hotkey });
};

export const setAlerts = async (mode: AlertMode): Promise<void> => {
  if (inTauri) await invoke("set_alerts", { mode });
};

/** The app saves the sound and plays it once, so the choice is heard */
export const setReminderSound = async (sound: ReminderSound): Promise<void> => {
  if (inTauri) await invoke("set_reminder_sound", { sound });
};

/** The app opens the file dialog, copies the chosen WAV or MP3 file and makes it the sound.
 *  The file's name; null — the dialog was closed. A file too large or not a sound is an exception */
export const chooseReminderSound = async (): Promise<string | null> =>
  inTauri ? invoke<string | null>("choose_reminder_sound") : null;

export const setPrivateNotifications = async (enabled: boolean): Promise<void> => {
  if (inTauri) await invoke("set_private_notifications", { enabled });
};

/** Where the widget sits: a normal window, above all windows, or on the desktop behind them */
export type WidgetPosition = "normal" | "on_top" | "on_desktop";

/** Desktop widget and autostart: live in Rust (widget window, registry or StartupTask) */
export type DesktopState = { widget: boolean; position: WidgetPosition; autostart: boolean };

const OFFLINE_DESKTOP: DesktopState = { widget: false, position: "normal", autostart: false };

export const readDesktop = async (): Promise<DesktopState> => {
  if (!inTauri) return OFFLINE_DESKTOP;
  try {
    return await invoke<DesktopState>("get_desktop");
  } catch {
    return OFFLINE_DESKTOP;
  }
};

/** whatever isn't passed stays as it was; the tray menu checkboxes follow */
export const setWidget = async (change: { visible?: boolean; position?: WidgetPosition }): Promise<void> => {
  if (inTauri) await invoke("set_widget", { visible: change.visible, position: change.position });
};

/** Returns what actually happened: autostart can be disabled in Task Manager */
export const setAutostart = async (enabled: boolean): Promise<boolean> =>
  inTauri ? invoke<boolean>("set_autostart", { enabled }) : false;

export const setNotifications = async (enabled: boolean): Promise<void> => {
  if (inTauri) await invoke("set_notifications", { enabled });
};

export type GlassTarget = "glass" | "widget_glass";
type GlassState = Record<GlassTarget, boolean>;

export const readGlass = async (): Promise<GlassState | null> => {
  const settings = await loadSettings();
  return settings && { glass: settings.glass, widget_glass: settings.widget_glass ?? settings.glass };
};

export const setGlass = async (enabled: boolean, target: GlassTarget): Promise<void> => {
  const widget = target === "widget_glass";
  if (inTauri) await invoke("set_glass", { enabled, widget });
  if (widget === (root.dataset.window === "widget")) setAttr(enabled);
};

/** Applies the current setting and watches for changes from another window */
export const initGlass = (onChange?: (calendar: boolean, widget: boolean) => void): (() => void) => {
  let pending = true;
  const apply = ({ glass, widget_glass }: GlassState) => {
    pending = false;
    setAttr(root.dataset.window === "widget" ? widget_glass : glass);
    onChange?.(glass, widget_glass);
  };
  // Acrylic in Windows fades without focus — then CSS restores an opaque background
  const onFocus = () => (root.dataset.focused = "");
  const onBlur = () => delete root.dataset.focused;
  if (document.hasFocus()) onFocus();
  window.addEventListener("focus", onFocus);
  window.addEventListener("blur", onBlur);
  const off = subscribe<GlassState>("glass-changed", apply, () => {
    void readGlass().then((state) => {
      if (pending && state) apply(state);
    });
  });
  return () => {
    pending = false;
    window.removeEventListener("focus", onFocus);
    window.removeEventListener("blur", onBlur);
    off();
  };
};

export const glassSupported = inTauri && navigator.userAgent.includes("Windows");

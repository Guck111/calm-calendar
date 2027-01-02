// Events between windows (main window and widget). In a browser without Tauri — quietly do nothing.
import { emit, listen } from "@tauri-apps/api/event";
import type { FromJson } from "@/shared/lib/json";
import { logUnhandled } from "@/shared/lib/log";
import { inTauri, invoke } from "./invoke";

export { inTauri };

export type BusEvent = "open-sign-in" | "events-changed" | "event-asked" | "event-told" | "auth-changed" | "open-date" | "theme-changed" | "appearance-changed" | "glass-changed" | "open-draft" | "lang-changed" | "format-changed" | "alerts-changed" | "agenda-shown" | "quick-shown" | "display-changed" | "stats-notice-answered" | "events-shared" | "events-asked" | "refresh-asked" | "windows-shown" | "tasks-changed" | "tasks-asked" | "tasks-shared" | "open-tasks" | "update-found" | "settings-section" | "ui-sound-changed" | "widget-view-changed" | "quit-asked";

export const broadcast = (name: BusEvent, payload?: unknown): void => {
  if (inTauri) void emit(name, payload);
};

/** listening: called once the listener is registered (isHeard), or Tauri refused it; what was sent before has to be asked for */
export const subscribe = <T>(name: BusEvent, handler: (payload: FromJson<T>) => void, listening?: (isHeard: boolean) => void): (() => void) => {
  if (!inTauri) {
    listening?.(false);
    return () => {};
  }
  // Registration in Tauri is asynchronous: if the component unmounts before it ends, the listener is removed
  // only later, and events in between must not reach the handler of an unmounted component
  let active = true;
  type Payload = FromJson<T>;
  const unlisten = listen<Payload>(name, (e) => active && handler(e.payload));
  const ask = (isHeard: boolean) => {
    if (active) listening?.(isHeard);
  };
  unlisten.then(() => ask(true), (error: unknown) => {
    logUnhandled(`listening to ${name} was refused`, error);
    ask(false);
  });
  return () => {
    active = false;
    unlisten.then((off) => off()).catch(() => {});
  };
};

/** show the main window; date in the "2026-11-04" format opens that day */
export const openMain = (date?: string): void => {
  if (inTauri) {
    void invoke("open_main", { date: date ?? null });
  } else {
    // in the browser the widget is opened via ?window=widget — just go to the calendar
    window.location.href = date ? `/?date=${date}` : "/";
  }
};

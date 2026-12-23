// Anonymous usage statistics. The window only names what happened; Rust checks the name against its list,
// adds the app version and language, queues and sends it (src-tauri/src/telemetry/).
// Nothing from an event or an account goes here: only the names and values below.
import { inDemo } from "@/shared/api/active-account";
import { inTauri, invoke } from "@/shared/api/invoke";
import type { AccentId, StyleId } from "@/shared/lib/appearance";
import { readJson, removeJson } from "@/shared/lib/storage";
import type { Theme } from "@/shared/lib/theme";

/** in the browser (npm run dev, interface tests) the notice after an update is played by this localStorage switch */
const MOCK_NOTICE_KEY = "calm.mockStatsNotice";

type NoProps = Record<string, never>;

type Tracked = {
  demo_closed: NoProps;
  demo_used: NoProps;
  event_created: { via: "form" | "quick_add" };
  event_changed: NoProps;
  event_deleted: NoProps;
  calendar_loaded: NoProps;
  settings_changed: { key: "language" } | { key: "style"; from: StyleId; to: StyleId };
  look: { style: StyleId; palette: AccentId; theme: Theme; sounds: "on" | "off"; widget: "full" | "compact" };
  calm_hint: { action: "shown" | "open" | "close" };
  task_created: { kind: "task" | "subtask" };
  task_completed: NoProps;
  task_changed: NoProps;
  tasks_panel_opened: NoProps;
  tasks_state: { open: "none" | "1-9" | "10+"; panel: "tasks" | "calendars" };
  pending_delete: { outcome: "dropped_after_split" | "dropped_series_cut" | "sent_to_changed_series" };
};

/** Where statistics can be turned on or off */
export type StatsSwitch = "settings" | "notice" | "sign_in";

/** The switch. Turning it off also deletes the events that were waiting to be sent and sends one stats_off */
export const setUsageStats = async (enabled: boolean, from: StatsSwitch): Promise<void> => {
  if (inTauri) await invoke("set_usage_stats", { enabled, from });
};

/** true: the owner has not answered the notice yet, after an update from a version without statistics (the app
 *  sends nothing until then) or from one that sent less */
export const readStatsNotice = async (): Promise<boolean> =>
  inTauri ? invoke<boolean>("stats_notice") : readJson<unknown>(MOCK_NOTICE_KEY, false) === true;

/** The notice was answered, whichever way: it will not show again */
export const answerStatsNotice = async (): Promise<void> => {
  if (inTauri) await invoke("stats_notice_answered");
  else removeJson(MOCK_NOTICE_KEY);
};

let demoUsed = false;

export const track = <N extends keyof Tracked>(name: N, props: Tracked[N]): void => {
  if (inDemo()) {
    if (name === "tasks_state" || name === "calendar_loaded" || name === "pending_delete") return;
    if (name.startsWith("task") || name.startsWith("event_") || name === "demo_used") {
      if (demoUsed) return;
      demoUsed = true;
      if (inTauri) invoke("track", { name: "demo_used", props: {} }).catch(() => {});
      return;
    }
  }
  // counting must never break or slow down what the person is doing
  if (inTauri) invoke("track", { name, props }).catch(() => {});
};

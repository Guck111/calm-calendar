// Anonymous usage statistics. The window only names what happened; Rust checks the name against its list,
// adds the app version and language, queues and sends it (src-tauri/src/telemetry/).
// Nothing from an event or an account goes here: only the names and values below.
import { invoke } from "@tauri-apps/api/core";
import { inTauri } from "../api/bus";
import { readJson, removeJson } from "../lib/storage";

/** in the browser (npm run dev, interface tests) the notice after an update is played by this localStorage switch */
const MOCK_NOTICE_KEY = "calm.mockStatsNotice";

type Tracked = {
  event_created: { via: "form" | "quick_add" };
  settings_changed: { key: "style" | "language" };
};

/** The switch in Settings. Turning it off also deletes the events that were waiting to be sent */
export const setUsageStats = async (enabled: boolean): Promise<void> => {
  if (inTauri) await invoke("set_usage_stats", { enabled });
};

/** true: the app was updated from a version without statistics and its owner has not answered the notice yet.
 *  Until then the app sends nothing */
export const readStatsNotice = async (): Promise<boolean> =>
  inTauri ? invoke<boolean>("stats_notice") : readJson<unknown>(MOCK_NOTICE_KEY, false) === true;

/** The notice was answered, whichever way: it will not show again */
export const answerStatsNotice = async (): Promise<void> => {
  if (inTauri) await invoke("stats_notice_answered");
  else removeJson(MOCK_NOTICE_KEY);
};

export const track = <N extends keyof Tracked>(name: N, props: Tracked[N]): void => {
  // counting must never break or slow down what the person is doing
  if (inTauri) invoke("track", { name, props }).catch(() => {});
};

// Anonymous usage statistics. The window only names what happened; Rust checks the name against its list,
// adds the app version and language, queues and sends it (src-tauri/src/telemetry.rs).
// Nothing from an event or an account goes here: only the names and values below.
import { invoke } from "@tauri-apps/api/core";
import { inTauri } from "../api/bus";

type Tracked = {
  event_created: { via: "form" | "quick_add" };
  settings_changed: { key: "style" | "language" };
};

export const track = <N extends keyof Tracked>(name: N, props: Tracked[N]): void => {
  // counting must never break or slow down what the person is doing
  if (inTauri) invoke("track", { name, props }).catch(() => {});
};

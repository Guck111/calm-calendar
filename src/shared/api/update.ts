// Updates of the installers from GitHub releases (src-tauri/src/updater.rs). The Store build never finds one.
import { invoke } from "./invoke";
import { inTauri } from "./bus";

/** the newer version Rust found on GitHub, if any */
export const foundUpdate = async (): Promise<string | null> => (inTauri ? invoke<string | null>("update_found") : null);

/** downloads the found version and starts its installer, which closes the app and opens the new one */
export const installUpdate = async (): Promise<void> => {
  if (inTauri) await invoke("install_update");
};

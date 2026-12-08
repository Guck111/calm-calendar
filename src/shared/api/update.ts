// Updates of the installers from GitHub releases (src-tauri/src/updater.rs). The Store build never finds one.
import { invoke } from "./invoke";
import { inTauri } from "./bus";
import { readJson } from "../lib/storage";

/** in the browser (npm run dev, interface tests) a version found on GitHub is played by this localStorage switch */
const MOCK_KEY = "calm.mockUpdate";

const mockFound = (): string | null => {
  const version = readJson<unknown>(MOCK_KEY, null);
  return typeof version === "string" ? version : null;
};

/** the newer version Rust found on GitHub, if any */
export const foundUpdate = async (): Promise<string | null> => (inTauri ? invoke<string | null>("update_found") : mockFound());

/** the MSI update started before this run did not install (Windows' request for permission refused) */
export const updateNotInstalled = async (): Promise<boolean> => (inTauri ? invoke<boolean>("update_not_installed") : false);

/** downloads the found version and starts its installer, which closes the app and opens the new one */
export const installUpdate = async (): Promise<void> => {
  if (inTauri) await invoke("install_update");
};

// Updates of the installers from GitHub releases, and of the Store build from Microsoft Store (src-tauri/src/updater.rs)
import { invoke } from "./invoke";
import { inTauri } from "./bus";
import { readJson } from "@/shared/lib/storage";

/** in the browser (npm run dev, interface tests) a version found on GitHub is played by this localStorage switch */
const MOCK_KEY = "calm.mockUpdate";

const mockFound = (): string | null => {
  const version = readJson<unknown>(MOCK_KEY, null);
  return typeof version === "string" ? version : null;
};

/** the newer version Rust found on GitHub, if any. In the Store build only a mark of the update the Store has, to put it
 *  off by: the Store may name the installed version there */
export const foundUpdate = async (): Promise<string | null> => (inTauri ? invoke<string | null>("update_found") : mockFound());

/** the MSI update started before this run did not install: declined, Windows' request for permission refused; failed, anything else */
export type NotInstalled = "declined" | "failed" | null;

export const updateNotInstalled = async (): Promise<NotInstalled> => (inTauri ? invoke<NotInstalled>("update_not_installed") : null);

/** downloads the found version and starts its installer, which closes the app and opens the new one; in the Store build
 *  Windows asks first in its own dialogs, then installs the Store's update, closing and opening the app the same way */
export const installUpdate = async (): Promise<void> => {
  if (inTauri) await invoke("install_update");
};

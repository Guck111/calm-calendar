import { current, inDemo, isDemo, setCurrent } from "./active-account";
import { broadcast } from "./bus";
import type { AuthStatus } from "./types";
import { INTRO_KEY, clearDemo, enterDemo, demoStatus } from "./demo";
import { removeJson } from "../lib/storage";

let expirySent: boolean | undefined;
let reloading = false;
let unsaved: (() => boolean) | undefined;
/** A window with unsaved text does not turn into the preview: it asks to sign in and keeps the text */
export const keepWindowWhile = (busy: () => boolean): void => {
  unsaved = busy;
};

export const sessionStatus = async (raw: AuthStatus): Promise<AuthStatus> => {
  const status = demoStatus(raw);
  if (current && inDemo() !== isDemo(status) && typeof window !== "undefined") {
    if (reloading) return current;
    if (inDemo()) await clearDemo();
    else {
      // The window reporting expiry receives its own broadcast too.
      if (!expirySent) broadcast("auth-changed", { expired: true });
      expirySent = true;
      if (unsaved?.()) return raw;
    }
    reloading = true;
    window.location.reload();
    return current;
  }
  if (!current && isDemo(status)) await enterDemo();
  if (!isDemo(status)) {
    expirySent = false;
    removeJson(INTRO_KEY);
  }
  setCurrent(status);
  return status;
};

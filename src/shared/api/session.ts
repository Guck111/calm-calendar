import { current, inDemo, isDemo, setCurrent } from "./active-account";
import { broadcast } from "./bus";
import type { AuthStatus } from "./types";
import { INTRO_KEY, clearDemo, enterDemo, demoStatus } from "./demo";
import { removeJson } from "../lib/storage";

let reloading = false;
let unsaved: (() => boolean) | undefined;
/** After a sign-out a window with unsaved text does not turn into the preview: it asks to sign in and keeps the text */
export const keepWindowWhile = (busy: () => boolean): void => {
  unsaved = busy;
};

const signedIn = (status: AuthStatus): boolean => !isDemo(status) && status.accounts.some((a) => a.signedIn);

export const sessionStatus = async (raw: AuthStatus): Promise<AuthStatus> => {
  const status = demoStatus(raw);
  if (current && inDemo() !== isDemo(status) && typeof window !== "undefined") {
    if (reloading) return current;
    if (inDemo()) await clearDemo();
    else if (unsaved?.()) return raw;
    reloading = true;
    window.location.reload();
    return current;
  }
  if (!current && isDemo(status)) await enterDemo();
  if (!isDemo(status)) removeJson(INTRO_KEY);
  if (current && signedIn(current) && !signedIn(status)) broadcast("auth-changed", { expired: true });
  setCurrent(status);
  return status;
};

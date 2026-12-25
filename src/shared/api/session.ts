import { current, inDemo, isDemo, setCurrent } from "./active-account";
import { broadcast } from "./bus";
import { forgetOthers } from "./cache";
import type { AuthStatus } from "./types";
import { INTRO_KEY, clearDemo, demoMoved, enterDemo, demoStatus } from "./demo";
import { forgetCalendarsOfOthers } from "./own-calendars";
import { forgetMovesOfOthers } from "./write-queue";
import { readJson, removeJson, writeJson } from "@/shared/lib/storage";

let reloading = false;
let unsaved: (() => boolean) | undefined;
/** After a sign-out a main window with unsaved text does not turn into the preview: it asks to sign in and keeps the text */
export const keepWindowWhile = (busy: () => boolean): void => {
  unsaved = busy;
};

/** the main window keeps unsaved text after the last account signed out: until it is gone no window shows examples,
 *  as nothing done with them would reach the main one */
const KEPT_KEY = "calm.formKept";

/** every window loads the code of the form, only the main one shows it */
const inMain = (): boolean => typeof window === "undefined" || !new URLSearchParams(window.location.search).has("window");

const formKept = (): boolean => {
  const told = readJson(KEPT_KEY, false);
  if (!inMain()) return told;
  const kept = !inDemo() && Boolean(unsaved?.());
  if (kept !== told) {
    if (kept) writeJson(KEPT_KEY, true);
    else removeJson(KEPT_KEY);
    broadcast("auth-changed");
  }
  return kept;
};

const signedIn = (status: AuthStatus): boolean => status.accounts.some((a) => a.signedIn);

export const sessionStatus = async (raw: AuthStatus): Promise<AuthStatus> => {
  if (raw.accounts.length) removeJson(KEPT_KEY);
  const accounts = raw.accounts.map((a) => a.email);
  forgetOthers(accounts);
  forgetMovesOfOthers(accounts);
  forgetCalendarsOfOthers(accounts);
  const status = !raw.accounts.length && formKept() ? raw : demoStatus(raw);
  const changed = inDemo() !== isDemo(status) || (isDemo(status) && await demoMoved());
  if (current && changed && typeof window !== "undefined") {
    if (reloading) return current;
    if (inDemo()) await clearDemo();
    else if (current.accounts.length) broadcast("auth-changed");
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

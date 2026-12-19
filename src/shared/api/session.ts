import { current, inDemo, isDemo, setCurrent } from "./active-account";
import { broadcast } from "./bus";
import type { AuthStatus } from "./types";
import { clearDemo, enterDemo, demoStatus } from "./demo";

let expirySent = false;

export const sessionStatus = async (raw: AuthStatus): Promise<AuthStatus> => {
  const status = demoStatus(raw);
  if (current && inDemo() !== isDemo(status) && typeof window !== "undefined") {
    if (inDemo()) await clearDemo();
    else {
      // The window reporting expiry receives its own broadcast too.
      if (expirySent) return current;
      expirySent = true;
      broadcast("auth-changed", { expired: true });
    }
    window.location.reload();
    return current;
  }
  if (!current && isDemo(status)) await enterDemo();
  setCurrent(status);
  return status;
};

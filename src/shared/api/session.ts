import { broadcast } from "./bus";
import type { AuthStatus } from "./types";
import { clearDemo, enterDemo, demoStatus, isDemo } from "./demo";

let expirySent = false;
let previous: AuthStatus | null = null;
export const inDemo = () => isDemo(previous);

export const sessionStatus = async (raw: AuthStatus): Promise<AuthStatus> => {
  const status = demoStatus(raw);
  if (previous && inDemo() !== isDemo(status) && typeof window !== "undefined") {
    if (inDemo()) await clearDemo();
    else {
      // The window reporting expiry receives its own broadcast too.
      if (expirySent) return previous;
      expirySent = true;
      broadcast("auth-changed", { expired: true });
    }
    window.location.reload();
    return previous;
  }
  if (!previous && isDemo(status)) await enterDemo();
  previous = status;
  return status;
};

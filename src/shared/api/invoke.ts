import { invoke as tauriInvoke } from "@tauri-apps/api/core";

const CALL_SITE = Symbol("callSite");

const callerFrames = (stack: string | undefined): string | undefined => stack?.split("\n").slice(2).join("\n") || undefined;

export const invoke = async <T>(...call: Parameters<typeof tauriInvoke>): Promise<T> => {
  const site = callerFrames(new Error().stack);
  try {
    return await tauriInvoke<T>(...call);
  } catch (reason) {
    if (site && typeof reason === "object" && reason !== null) Reflect.defineProperty(reason, CALL_SITE, { value: site });
    throw reason;
  }
};

export const callSite = (reason: unknown): string | undefined => {
  if (typeof reason !== "object" || reason === null) return undefined;
  const site: unknown = Reflect.get(reason, CALL_SITE);
  return typeof site === "string" ? site : undefined;
};

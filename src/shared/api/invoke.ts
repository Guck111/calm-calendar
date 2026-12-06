import { invoke as tauriInvoke } from "@tauri-apps/api/core";

const callSites = new WeakMap<object, string | undefined>();

const callerFrames = (stack: string | undefined): string | undefined => stack?.split("\n").slice(2).join("\n") || undefined;

const mark = (reason: unknown, site: string | undefined): void => {
  if (typeof reason === "object" && reason !== null) callSites.set(reason, site);
};

/** The frames become text only when the call fails */
export const invoke = async <T>(...call: Parameters<typeof tauriInvoke>): Promise<T> => {
  const trace = new Error();
  try {
    return await tauriInvoke<T>(...call);
  } catch (reason) {
    mark(reason, callerFrames(trace.stack));
    throw reason;
  }
};

export const callSite = (reason: unknown): string | undefined => callSites.get(reason as object);

/** A copy of a failure, such as its text in the language of the interface, keeps the place of the call */
export const withCallSite = <T extends object>(copy: T, failure: unknown): T => {
  mark(copy, callSite(failure));
  return copy;
};

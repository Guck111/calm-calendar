// Window log: errors go to the shared log file via Rust (src-tauri/src/logging.rs).
// The log doesn't get event titles and descriptions, tokens or addresses: only what broke and where.
import { callSite, inTauri, invoke } from "../api/invoke";
import { reportCrash } from "../telemetry";
import { errorType } from "../telemetry/crash";
import { isExpected } from "../api/expected";

export type LogLevel = "error" | "warn" | "info";

const errorText = (e: unknown): string => {
  // a V8 stack starts with the error text
  if (e instanceof Error) return e.stack ?? e.message;
  if (typeof e === "object" && e !== null && "message" in e) {
    const { kind, message } = e as { kind?: unknown; message?: unknown };
    return kind ? `${String(kind)}: ${String(message)}` : String(message);
  }
  return String(e);
};

/** Error text with stack, nothing extra: Error, a { kind, message } object from Rust with the place that called
 *  the command, or anything. An Error has its own stack */
export const describeError = (e: unknown): string => {
  const site = e instanceof Error ? undefined : callSite(e);
  return site ? `${errorText(e)}\n${site}` : errorText(e);
};

// the same error in a loop mustn't flood the log: the same message is written at most once a minute
const recent = new Map<string, number>();
const REPEAT_MS = 60_000;

export const log = (level: LogLevel, message: string, error?: unknown): void => {
  const text = error === undefined ? message : `${message}: ${describeError(error)}`;
  const now = Date.now();
  const last = recent.get(text);
  if (last !== undefined && now - last < REPEAT_MS) return;
  recent.set(text, now);
  if (recent.size > 200) recent.clear();

  if (!inTauri) {
    // in the browser (npm run dev) — just the console
    console[level === "info" ? "log" : level](text);
    return;
  }
  // writing to the log must not crash the window itself
  const details = error === undefined ? {} : { errorType: errorType(error) };
  invoke("log_message", { level, message: text, ...details }).catch(() => {});
};

export const logError = (message: string, error?: unknown) => log("error", message, error);
export const logWarn = (message: string, error?: unknown) => log("warn", message, error);
export const logInfo = (message: string) => log("info", message);

/** A failure nothing in the window handles: logged and counted as a window crash, unless the interface expects it */
export const logUnhandled = (message: string, error: unknown): void => {
  logError(message, error);
  if (!isExpected(error)) reportCrash(error);
};

/** Unhandled errors and rejected promises of the window go to the log and count as window crashes. A command that
 *  failed in Rust counts there by its codes and here as a CommandError: where the window did not handle it. A failure
 *  the interface expects (an expired sign-in, a cancel) is not a crash */
export const catchUnhandled = (): void => {
  window.addEventListener("error", (e) => {
    logError("unhandled error", e.error ?? e.message);
    reportCrash(e.error);
  });
  window.addEventListener("unhandledrejection", (e) => logUnhandled("unhandled promise rejection", e.reason));
};

/** Log folder in Explorer */
export const openLogsFolder = (): Promise<void> => (inTauri ? invoke("open_logs") : Promise.resolve());

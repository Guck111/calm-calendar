// Window crashes for the anonymous statistics: only the error type and where it happened in the built script files,
// never the text of the error. Rust adds the window, checks both against its lists and patterns, and counts repeats
// (src-tauri/src/telemetry/). scripts/crash-source.mjs turns the frames into lines of src with the version's source maps
import { callSite, invoke } from "../api/invoke";
import { inTauri } from "../api/bus";

const TYPES = ["Error", "TypeError", "RangeError", "ReferenceError", "SyntaxError", "URIError", "EvalError", "AggregateError"];
const MAX_FRAMES = 3;
/** a stack line in one of the app's script files: "at f (http://tauri.localhost/assets/index-B1a2.js:1:2345)" */
const BUNDLE_FRAME = /^at (?:.*\()?[^\s()]*\/assets\/([\w-]+\.js):(\d+):(\d+)\)?$/;

/** what a command that failed in Rust rejects with: { kind, message } */
const isCommandFailure = (reason: unknown): boolean =>
  typeof reason === "object" && reason !== null && !(reason instanceof Error) && "kind" in reason;

export const errorType = (error: unknown): string => {
  if (error instanceof Error) return TYPES.includes(error.name) ? error.name : "other";
  return isCommandFailure(error) ? "CommandError" : "other";
};

/** the stack of a script error, or the place a failed command was called from */
const stackOf = (error: unknown): string => (error instanceof Error ? error.stack : callSite(error)) ?? "";

export const bundleFrames = (error: unknown): string => {
  const lines = stackOf(error).split("\n");
  const frames = lines.flatMap((line) => {
    const frame = BUNDLE_FRAME.exec(line.trim());
    return frame ? [`${frame[1]}:${frame[2]}:${frame[3]}`] : [];
  });
  return frames.slice(0, MAX_FRAMES).join(",") || "none";
};

export const reportCrash = (error: unknown): void => {
  // counting must never break the window further
  if (inTauri) invoke("window_failed", { kind: errorType(error), frames: bundleFrames(error) }).catch(() => {});
};

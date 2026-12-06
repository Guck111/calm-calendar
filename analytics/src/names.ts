import type { ErrorCount } from "./queries";
import type { Texts } from "./texts";

export type ErrorSignature = Pick<ErrorCount, "op" | "kind" | "status" | "reason" | "cause" | "place">;

export function errorName(e: ErrorSignature, t: Texts): string {
  const name = (code: string) => t.details.error?.[code] ?? code;
  const status = { none: "", other: t.errors.otherStatus }[e.status] ?? e.status;
  const reason = { none: "", other: t.errors.otherReason }[e.reason] ?? e.reason;
  const cause = e.cause === undefined ? t.errors.noCause : e.cause === "none" ? "" : e.cause;
  return `${name(e.op)}: ${[name(e.kind), status, reason, cause].filter(Boolean).join(", ")}`;
}

/** a crash in a message: where it happened, in the dashboard words, without the frames the dashboard decodes */
export function crashLine(name: string, props: Record<string, string>, t: Texts): string {
  const what = t.events[name] ?? name;
  if (name === "panic") return `${what} · ${placeName(props.place, t)}`;
  return `${what} · ${t.details.window_error?.[props.window] ?? props.window} · ${crashType(props.type, t)}`;
}

export const crashType = (code: string | undefined, t: Texts) => (code === "other" ? t.crashes.otherType : code);

/** what failed, and the place in our sources when there is one */
export const errorLine = (e: ErrorSignature, t: Texts) =>
  e.place === undefined || e.place === "none" ? errorName(e, t) : `${errorName(e, t)} · ${placeName(e.place, t)}`;

export function placeName(code: string | undefined, t: Texts): string {
  return code === undefined || code === "none" ? "—" : code === "other" ? t.crashes.otherPlace : code;
}

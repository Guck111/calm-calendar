import type { Texts } from "./texts";

export const EMPTY = "—";

export interface ErrorSignature {
  op: string;
  kind: string;
  status: string;
  reason: string;
  cause?: string;
  place?: string;
}

function failureParts(e: ErrorSignature, t: Texts): string[] {
  const status = { none: "", other: t.errors.otherStatus }[e.status] ?? e.status;
  const reason = { none: "", other: t.errors.otherReason }[e.reason] ?? e.reason;
  return [kindName(e.kind, t), status, reason];
}

export const kindName = (code: string, t: Texts) => t.details.error?.[code] ?? code;

export function errorName(e: ErrorSignature, t: Texts): string {
  const cause = e.cause === undefined ? t.errors.noCause : e.cause === "none" ? "" : e.cause;
  return `${kindName(e.op, t)}: ${[...failureParts(e, t), cause].filter(Boolean).join(", ")}`;
}

export function failureName(e: ErrorSignature, t: Texts): string {
  return `${kindName(e.op, t)}: ${failureParts(e, t).filter(Boolean).join(", ")}`;
}

export function causeName(cause: string | undefined, t: Texts): string {
  return cause === undefined ? t.errors.noCause : cause === "none" ? EMPTY : cause;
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
  return code === undefined || code === "none" ? EMPTY : code === "other" ? t.crashes.otherPlace : code;
}

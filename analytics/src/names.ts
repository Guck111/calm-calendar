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

export function placeName(code: string | undefined, t: Texts): string {
  return code === undefined || code === "none" ? "—" : code === "other" ? t.crashes.otherPlace : code;
}

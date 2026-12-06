import type { AppError } from "./types";

/** not failures: the UI offers to sign in again, to give the missing permission, or to pick a smaller file */
const EXPECTED = new Set<unknown>(["not_signed_in", "cancelled", "no_access", "file_too_large"] satisfies AppError["kind"][]);

export const isExpected = (e: unknown): boolean =>
  typeof e === "object" && e !== null && "kind" in e && EXPECTED.has(e.kind);

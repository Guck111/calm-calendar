/** "account": Google's protection of an account from abuse, for hours; another account can go on.
 *  "minute": too many requests a minute, over after a short wait.
 *  https://developers.google.com/workspace/calendar/api/guides/errors and .../guides/quota */
export type Limit = "account" | "minute";

const PER_MINUTE = new Set<unknown>(["rateLimitExceeded", "userRateLimitExceeded", "RATE_LIMIT_EXCEEDED"]);

export const limitOf = (error: unknown): Limit | undefined => {
  const { kind, message, reason, status } = (error ?? {}) as { kind?: string; message?: string; reason?: string; status?: number };
  if (kind === "paused") return "minute";
  if (kind !== "google") return undefined;
  if (reason === "quotaExceeded") return "account";
  return PER_MINUTE.has(reason) || status === 429 || message?.startsWith("429:") ? "minute" : undefined;
};

/** For a check that expects a refusal: with `rejects` a limit met instead would read as a wrong answer of the app */
export const failureUnlessLimited = async (asked: Promise<unknown>): Promise<unknown> => {
  const failure = await asked.then(
    () => new Error("nothing was refused"),
    (e: unknown) => (limitOf(e) ? Promise.reject(e) : { refused: e }),
  );
  if (failure instanceof Error) throw failure;
  return failure.refused;
};

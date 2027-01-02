import { sessionStatus } from "./session";
import { DEMO, demoRequest } from "./demo";
import { invoke, withCallSite } from "./invoke";
import { t } from "@/shared/i18n";
import type { AppError, AuthStatus, Feature } from "./types";
import { inTauri } from "./bus";
import { clearCache, keepOfflineOf } from "./cache";
import { logWarn } from "@/shared/lib/log";
import { isExpected } from "./expected";

export const isAppError = (e: unknown): e is AppError =>
  typeof e === "object" && e !== null && "kind" in e && "message" in e;

const RATE_LIMITS = new Set<string | undefined>(["rateLimitExceeded", "userRateLimitExceeded", "RATE_LIMIT_EXCEEDED"]);

/** Google refuses the account for too many requests, or the app holds its reads back after such a refusal */
export const overLimit = (e: AppError): boolean =>
  e.kind === "paused" || (e.kind === "google" && (e.status === 429 || (e.status === 403 && RATE_LIMITS.has(e.reason))));

/** a failure that passes by itself: offline, too many requests, Google overloaded or temporarily unavailable, the computer did not give out
 *  the saved sign-in or the list of accounts */
export const isTransient = (e: AppError): boolean =>
  e.kind === "network" || e.kind === "unavailable" || overLimit(e) || (e.kind === "google" && [500, 502, 503, 504].includes(e.status ?? 0));

/** When all that a load still waits for are accounts Google refused for too many requests: ms until the first is read again */
export const pauseOf = (errors: AppError[]): number | undefined => {
  const waits = errors.filter(isTransient).map((e) => e.retryIn);
  return waits.length && waits.every((ms) => ms !== undefined) ? Math.min(...waits) : undefined;
};

/** The error of a load where nothing answered: the first one, marked for a retry when another part failed only for a while */
export const firstFailure = (errors: AppError[]): AppError => {
  const marks = {
    ...(!isTransient(errors[0]) && errors.some(isTransient) ? { retry: true } : {}),
    ...(errors[0].retryIn === pauseOf(errors) ? {} : { retryIn: pauseOf(errors) }),
  };
  return Object.keys(marks).length ? { ...errors[0], ...marks } : errors[0];
};

/** a failed load that a retry soon may fix */
export const worthRetrying = (e: AppError): boolean => isTransient(e) || e.retry === true;

/** a failure worth trying again later: it passes by itself, or a new sign-in, the client settings or, for an error of the app
 *  itself, a new version fix it */
export const triedAgainLater = (e: AppError): boolean =>
  isTransient(e) || e.kind === "not_signed_in" || e.kind === "not_configured" || e.internal === true;

export const toAppError = (e: unknown): AppError =>
  isAppError(e) ? e : { kind: "other", internal: true, message: e instanceof Error ? e.message : String(e) };

/** a reason before another sentence: Google's own may end with a full stop */
export const reasonOf = ({ message }: AppError): string => message.replace(/\.$/, "");

/** Error text in the UI language. Rust sends the error kind and technical details in English */
const localize = (e: AppError): AppError => {
  const text: Partial<Record<AppError["kind"], string>> = {
    not_configured: t.errors.notConfigured,
    not_signed_in: t.errors.notSignedIn,
    denied: t.errors.denied,
    timeout: t.errors.timeout,
    missing_scope: t.errors.missingScope,
    no_access: t.errors.noAccess,
    file_too_large: t.editor.uploadTooLarge,
    network: t.errors.network,
    unavailable: t.errors.unavailable,
    not_saved: t.errors.notSaved,
  };
  // a Google error arrives as "403: Rate limit exceeded"
  const google = e.kind === "google" ? /^(\d{3}): (.*)$/s.exec(e.message) : null;
  // the response code is needed to tell a temporary Google failure (503) from a refusal (403)
  const known = google ? { ...e, status: Number(google[1]) } : e;
  return {
    ...known,
    message: overLimit(known) ? t.errors.paused : text[e.kind] ?? (google ? `${t.errors.google(Number(google[1]))}. ${google[2]}` : e.message),
  };
};


// Build for app autotests (VITE_CALM_MOCK=1, npm run build:e2e): sign-in and Google requests go
// to mock data, everything else (windows, tray, reminders) to the real Rust. Not included in the regular build
const MOCK_IN_APP = import.meta.env.VITE_CALM_MOCK === "1";
const MOCKED = new Set([
  "auth_status",
  "sign_in",
  "sign_in_reopen",
  "copy_sign_in_link",
  "sign_in_cancel",
  "sign_out",
  "save_client_config",
  "google_request",
  "upload_attachment",
  "fetch_feed",
]);

// in a browser without Tauri (npm run dev) we work on mock data
const run = async <T>(cmd: string, args?: Record<string, unknown>): Promise<T> => {
  if (MOCK_IN_APP ? !MOCKED.has(cmd) : inTauri || !import.meta.env.DEV) return invoke<T>(cmd, args);
  const { mockInvoke } = await import("./mock");
  return (await mockInvoke(cmd, args)) as T;
};

// invoke rejects with a { kind, message } object from Rust; convert everything to AppError
/** Rust logs Google requests and sign-in itself */
const LOGGED_IN_RUST = new Set(["google_request", "sign_in"]);

/** run, call and the bridge function the window called: the place of a failure starts at the window code */
const BRIDGE_FRAMES = 3;

const call = async <T>(cmd: string, args?: Record<string, unknown>): Promise<T> => {
  try {
    return await run<T>(cmd, args);
  } catch (e) {
    const error = toAppError(e);
    // an expired sign-in is not a failure: the UI will offer to sign in again
    if (!LOGGED_IN_RUST.has(cmd) && !isExpected(error)) logWarn(`command ${cmd} failed`, error);
    throw withCallSite(localize(error), e, BRIDGE_FRAMES);
  }
};

type RawAuthStatus = {
  client_source: AuthStatus["clientSource"];
  accounts: { email: string; signed_in: boolean; features?: Feature[] }[];
};

export const getAuthStatus = async (): Promise<AuthStatus> => {
  const raw = await call<RawAuthStatus>("auth_status");
  return sessionStatus({
    clientSource: raw.client_source,
    accounts: raw.accounts.map((a) => ({ email: a.email, signedIn: a.signed_in, features: a.features ?? [] })),
  });
};

/** Text of an .ics calendar from a subscription link; Rust replaces webcal:// with https:// itself */
export const fetchFeed = (url: string): Promise<string> => call<string>("fetch_feed", { url });

export const saveClientConfig = (clientId: string, clientSecret: string): Promise<void> =>
  call("save_client_config", { clientId, clientSecret });

/** Sign in to one more account: Google lets you choose which. Returns its email.
 *  hint — sign in to this account again, to give it one more permission */
export const signIn = (hint?: string): Promise<string> => call<string>("sign_in", hint && hint !== DEMO ? { hint } : {});
export const reopenSignIn = (): Promise<void> => call("sign_in_reopen");
export const copySignInLink = (): Promise<boolean | null> => call<boolean | null>("copy_sign_in_link");
export const cancelSignIn = (): Promise<void> => call("sign_in_cancel");

/** Sign out of one account, without account — of all. Their saved responses are erased too, unless the sign-out
 *  failed: then the account is still here */
export const signOut = async (account?: string): Promise<void> => {
  const signedOut = account?.toLowerCase();
  await call<void>("sign_out", account ? { account } : {});
  keepOfflineOf((other) => Boolean(signedOut) && other.toLowerCase() !== signedOut);
  clearCache(account);
};

/** what waits for Google, by id, in the order it was first written (src-tauri/src/mine.rs); used through mine.ts */
export type KeptText = [id: string, body: string];
export const mineRead = (): Promise<KeptText[]> => call<KeptText[]>("mine_read");
export const mineWrite = (put: KeptText[], remove: string[]): Promise<void> => call<void>("mine_write", { put, remove });

/** the file as Google Drive saved it */
export type UploadedFile = { id: string; name: string; mime_type: string; web_view_link: string };

/** Rust opens the system dialog and uploads the chosen file to the account's Google Drive.
 *  null — the dialog was closed without a file */
export const pickAndUpload = (account: string): Promise<UploadedFile | null> =>
  account === DEMO ? Promise.resolve(null) : call<UploadedFile | null>("upload_attachment", { account });

export type HttpMethod = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";

export const googleRequest = <T>(
  account: string,
  method: HttpMethod,
  path: string,
  query?: Record<string, string>,
  body?: unknown,
): Promise<T> =>
  account === DEMO ? demoRequest<T>(method, path, query, body) : call<T>("google_request", {
    account,
    method,
    path,
    query: query ? Object.entries(query) : undefined,
    body,
  });

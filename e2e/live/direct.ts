import type { GoogleCall } from "./fence";

export type Client = { clientId: string; clientSecret: string; refreshToken: string };

type Failure = { error?: { message?: string; errors?: { reason?: string }[]; details?: { reason?: string }[] } };

const API = "https://www.googleapis.com";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const CALENDAR = "/calendar/v3/";
const METHODS = new Set(["GET", "POST", "PATCH", "PUT", "DELETE"]);

const urlOf = (call: GoogleCall): URL => {
  const refused = () => new Error(`refused: ${call.path} is not a Calendar API path`);
  if (!call.path.startsWith(CALENDAR) || /[?#\\]|\.\.|%2e/i.test(call.path)) throw refused();
  const url = new URL(`${API}${call.path}`);
  if (!url.pathname.startsWith(CALENDAR)) throw refused();
  for (const [key, value] of call.query ?? []) url.searchParams.append(key, value);
  return url;
};

const lacksPermission = (status: number, body: Failure): boolean =>
  status === 403 &&
  Boolean(
    body.error?.errors?.some((e) => e.reason === "insufficientPermissions") ||
      body.error?.details?.some((e) => e.reason === "ACCESS_TOKEN_SCOPE_INSUFFICIENT"),
  );

const failureOf = async (resp: Response): Promise<{ kind: string; message: string; reason?: string }> => {
  const body = (await resp.json().catch(() => ({}))) as Failure;
  if (lacksPermission(resp.status, body)) return { kind: "no_access", message: "No access" };
  const reason = body.error?.errors?.[0]?.reason ?? body.error?.details?.[0]?.reason;
  return { kind: "google", message: `${resp.status}: ${body.error?.message ?? "unknown error"}`, ...(reason ? { reason } : {}) };
};

const reached = async (send: () => Promise<Response>): Promise<Response> => {
  try {
    return await send();
  } catch (e) {
    throw { kind: "network", message: `Network: ${e instanceof Error ? e.message : String(e)}` };
  }
};

export const directGoogle = (client: Client, fetch: typeof globalThis.fetch = globalThis.fetch) => {
  let access: Promise<string> | undefined;

  const newAccess = async (): Promise<string> => {
    const resp = await reached(() =>
      fetch(TOKEN_URL, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_id: client.clientId,
          client_secret: client.clientSecret,
          refresh_token: client.refreshToken.trim(),
          grant_type: "refresh_token",
        }).toString(),
      }),
    );
    const answer = (await resp.json().catch(() => ({}))) as { access_token?: string; error?: string; error_description?: string };
    if (!resp.ok || !answer.access_token) {
      throw new Error(
        `Google refused the test account's sign-in (${answer.error ?? resp.status}: ${answer.error_description ?? ""}): ` +
          `put a new token into the secret, see docs/regression.md`,
      );
    }
    return answer.access_token;
  };

  const send = async (url: URL, method: string, call: GoogleCall, token: string): Promise<Response> => {
    const body = call.body === undefined ? {} : { body: JSON.stringify(call.body), headers: { "content-type": "application/json" } };
    return reached(() =>
      fetch(url.toString(), {
        method,
        ...body,
        headers: { ...body.headers, authorization: `Bearer ${token}` },
      }),
    );
  };

  return async (call: GoogleCall): Promise<unknown> => {
    const method = call.method.toUpperCase();
    if (!METHODS.has(method)) throw { kind: "other", message: `Method ${method} is not supported` };
    const url = urlOf(call);
    access ??= newAccess();
    let resp = await send(url, method, call, await access);
    if (resp.status === 401) {
      access = newAccess();
      resp = await send(url, method, call, await access);
    }
    if (!resp.ok) throw await failureOf(resp);
    const text = resp.status === 204 ? "" : await resp.text();
    return text.trim() ? JSON.parse(text) : null;
  };
};

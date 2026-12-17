import { describe, expect, it, vi } from "vitest";
import { directGoogle } from "./direct";

const client = { clientId: "id", clientSecret: "secret", refreshToken: "r-0123" };
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const token = (value: string) => json(200, { access_token: value, expires_in: 3600 });
const call = { account: "a@test", method: "GET", path: "/calendar/v3/calendars/a%40test/events", query: [["maxResults", "5"]] as [string, string][] };

const through = (...answers: Response[]) => {
  const fetch = vi.fn<typeof globalThis.fetch>();
  for (const answer of answers) fetch.mockResolvedValueOnce(answer);
  return { fetch, google: directGoogle(client, fetch) };
};

describe("Google without the app, for live checks in CI", () => {
  it("asks for an access token with the refresh token, then calls the API with it", async () => {
    const { fetch, google } = through(token("t1"), json(200, { items: [] }));

    await expect(google(call)).resolves.toEqual({ items: [] });

    const [tokenUrl, tokenInit] = fetch.mock.calls[0];
    expect(tokenUrl).toBe("https://oauth2.googleapis.com/token");
    expect(Object.fromEntries(new URLSearchParams(String(tokenInit?.body)))).toEqual({
      client_id: "id",
      client_secret: "secret",
      refresh_token: "r-0123",
      grant_type: "refresh_token",
    });
    const [url, init] = fetch.mock.calls[1];
    expect(url).toBe("https://www.googleapis.com/calendar/v3/calendars/a%40test/events?maxResults=5");
    expect(init).toMatchObject({ method: "GET", headers: { authorization: "Bearer t1" } });
  });

  it("sends a method in any letter case as the app does", async () => {
    const { fetch, google } = through(token("t1"), json(200, {}));

    await google({ ...call, method: "patch", body: {} });

    expect(fetch.mock.calls[1][1]).toMatchObject({ method: "PATCH" });
  });

  it.each(["HEAD", "options", "TRACE"])("refuses the method %s as the app does, and sends nothing", async (method) => {
    const { fetch, google } = through(token("t1"), json(200, {}));

    await expect(google({ ...call, method })).rejects.toEqual({ kind: "other", message: `Method ${method.toUpperCase()} is not supported` });

    expect(fetch).not.toHaveBeenCalled();
  });

  it("sends a body as JSON", async () => {
    const { fetch, google } = through(token("t1"), json(200, { id: "e1" }));

    await google({ ...call, method: "POST", query: undefined, body: { summary: "x" } });

    expect(fetch.mock.calls[1][1]).toMatchObject({
      method: "POST",
      body: JSON.stringify({ summary: "x" }),
      headers: { "content-type": "application/json" },
    });
  });

  it("reuses the access token for the next call", async () => {
    const { fetch, google } = through(token("t1"), json(200, {}), json(200, {}));

    await google(call);
    await google(call);

    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it("takes a new access token once when Google says the old one is no longer valid", async () => {
    const { fetch, google } = through(token("t1"), json(401, {}), token("t2"), json(200, { ok: 1 }));

    await expect(google(call)).resolves.toEqual({ ok: 1 });

    expect(fetch.mock.calls[3][1]).toMatchObject({ headers: { authorization: "Bearer t2" } });
  });

  it("answers nothing for an empty answer, as a deletion gets", async () => {
    const { google } = through(token("t1"), new Response(null, { status: 204 }));

    await expect(google({ ...call, method: "DELETE" })).resolves.toBeNull();
  });

  it("fails as the app's own request does: the code, Google's text and its reason", async () => {
    const { google } = through(token("t1"), json(410, { error: { message: "Resource has been deleted", errors: [{ reason: "deleted" }] } }));

    await expect(google(call)).rejects.toEqual({ kind: "google", message: "410: Resource has been deleted", reason: "deleted" });
  });

  it.each([
    ["a newer API's detail", { message: "Quota", details: [{ reason: "RATE_LIMIT_EXCEEDED" }] }, { reason: "RATE_LIMIT_EXCEEDED" }],
    ["the older list when both have one", { message: "Quota", errors: [{ reason: "rateLimitExceeded" }], details: [{ reason: "RATE_LIMIT_EXCEEDED" }] }, { reason: "rateLimitExceeded" }],
    ["no reason", { message: "Busy" }, {}],
  ])("takes Google's reason from %s as the app does", async (_, error, reason) => {
    const { google } = through(token("t1"), json(429, { error }));

    await expect(google(call)).rejects.toEqual({ kind: "google", message: `429: ${error.message}`, ...reason });
  });

  it("fails as the app does when the account did not give the permission", async () => {
    const { google } = through(token("t1"), json(403, { error: { message: "no", errors: [{ reason: "insufficientPermissions" }] } }));

    await expect(google(call)).rejects.toMatchObject({ kind: "no_access" });
  });

  it("says the refresh token is refused without showing it", async () => {
    const { google } = through(json(400, { error: "invalid_grant", error_description: "Token has been expired or revoked." }));

    const failure = google(call);

    await expect(failure).rejects.toThrow(/invalid_grant: Token has been expired or revoked/);
    await expect(failure).rejects.not.toThrow(/r-0123/);
  });

  it("fails as the app does when the network is down", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockRejectedValue(new TypeError("fetch failed"));

    await expect(directGoogle(client, fetch)(call)).rejects.toEqual({ kind: "network", message: "Network: fetch failed" });
  });

  it.each([
    ["another host", "@evil.com/x"],
    ["a path without a leading slash", "calendar/v3/x"],
    ["another Google API", "/gmail/v1/users/me/messages"],
    ["a way out of the calendar API", "/calendar/v3/../../gmail/v1/users/me/messages"],
    ["an escaped way out", "/calendar/v3/%2e%2e/%2e%2e/gmail/v1/x"],
    ["a query in the path", "/calendar/v3/x?key=1"],
    ["a backslash", "/calendar/v3\\..\\x"],
    ["a way out hidden by a tab the parser drops", "/calendar/v3/.\t./.\t./drive/v3/files"],
  ])("never sends the token to %s, as the app does not", async (_, path) => {
    const { fetch, google } = through(token("t1"), json(200, {}));

    await expect(google({ ...call, path })).rejects.toThrow(/refused/);

    expect(fetch).not.toHaveBeenCalled();
  });
});

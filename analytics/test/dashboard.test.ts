import { env } from "cloudflare:workers";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { renderDashboard } from "../src/dashboard";
import worker from "../src/index";
import { loadStats, type Stats } from "../src/queries";
import { seedFiveInstalls, TODAY } from "./seed";

const TEAM_DOMAIN = "https://calm-test.cloudflareaccess.com";
const POLICY_AUD = "4714c1358e65fe4b408ad6d432a5f878f08194bdb4752441fd56faefa9b2b6f2";
const NOW = Date.parse(`${TODAY}T12:00:00Z`);

type Keys = Awaited<ReturnType<typeof generateKeyPair>>;

let access: Keys;
let stranger: Keys;

async function token(keys: Keys, claims: { aud?: string; iss?: string; exp?: number } = {}): Promise<string> {
  return new SignJWT({ email: "owner@example.com" })
    .setProtectedHeader({ alg: "RS256", kid: "key-1" })
    .setIssuer(claims.iss ?? TEAM_DOMAIN)
    .setAudience(claims.aud ?? POLICY_AUD)
    .setIssuedAt(NOW / 1000 - 60)
    .setExpirationTime(claims.exp ?? NOW / 1000 + 3600)
    .sign(keys.privateKey);
}

function open(init: { jwt?: string; method?: string; vars?: Partial<Env> } = {}): Promise<Response> {
  const headers = new Headers();
  if (init.jwt) headers.set("cf-access-jwt-assertion", init.jwt);
  const request = new Request<unknown, IncomingRequestCfProperties>("https://stats.calmcalendar.co.uk/dashboard", {
    method: init.method ?? "GET",
    headers,
  });
  return worker.fetch(request, { ...env, TEAM_DOMAIN, POLICY_AUD, ...init.vars });
}

beforeAll(async () => {
  access = await generateKeyPair("RS256");
  stranger = await generateKeyPair("RS256");
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});

afterAll(() => {
  vi.useRealTimers();
});

beforeEach(async () => {
  await env.DB.exec("DELETE FROM events");
  const jwk = { ...(await exportJWK(access.publicKey)), kid: "key-1", alg: "RS256", use: "sig" };
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = input instanceof Request ? input.url : String(input);
    return url === `${TEAM_DOMAIN}/cdn-cgi/access/certs` ? Response.json({ keys: [jwk] }) : new Response(null, { status: 404 });
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("GET /dashboard", () => {
  it("shows the page to a visitor that Cloudflare Access let in", async () => {
    await seedFiveInstalls();
    const response = await open({ jwt: await token(access) });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(response.headers.get("cache-control")).toBe("no-store");
    const html = await response.text();
    expect(html).toContain("<title>Calm Calendar statistics</title>");
    expect(html).toContain(TODAY);
  });

  it.each([
    ["without a token", async () => undefined],
    ["with text that is not a token", async () => "not.a.token"],
    ["with a token signed by another key", () => token(stranger)],
    ["with a token for another application", () => token(access, { aud: "another-app" })],
    ["with a token of another team", () => token(access, { iss: "https://other.cloudflareaccess.com" })],
    ["with an expired token", () => token(access, { exp: NOW / 1000 - 1 })],
  ])("answers 403 %s", async (_, jwt) => {
    const response = await open({ jwt: await jwt() });
    expect(response.status).toBe(403);
    expect(await response.text()).toBe("");
  });

  it.each([
    ["the team domain", { TEAM_DOMAIN: undefined }],
    ["the application audience", { POLICY_AUD: undefined }],
    ["an empty team domain", { TEAM_DOMAIN: "" }],
    ["an empty application audience", { POLICY_AUD: "" }],
  ])("stays closed while the Worker has no setting for %s", async (_, vars) => {
    const response = await open({ jwt: await token(access), vars });
    expect(response.status).toBe(403);
  });

  it("answers 405 to anything but GET, before looking at the token", async () => {
    const response = await open({ method: "POST" });
    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("GET");
  });
});

describe("dashboard page", () => {
  async function page(): Promise<string> {
    await seedFiveInstalls();
    return renderDashboard(await loadStats(env.DB, TODAY));
  }

  const cells = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

  it("shows active installs today, in 7 and in 30 days", async () => {
    const text = cells(await page());
    expect(text).toContain("Active today 2");
    expect(text).toContain("Active in 7 days 3");
    expect(text).toContain("Active in 30 days 4");
  });

  it("shows the funnel of the last 30 days with the share of first launches", async () => {
    const text = cells(await page());
    expect(text).toContain("First launch 3 100%");
    expect(text).toContain("Sign-in started 3 100%");
    expect(text).toContain("Signed in 2 67%");
    expect(text).toContain("Created an event 1 33%");
  });

  it("shows retention as a share of the installs that are old enough, and a dash when none are", async () => {
    const text = cells(await page());
    expect(text).toContain("2026-11-23 3 50% (1 of 2) — —");
    expect(text).toContain("2026-09-28 1 100% (1 of 1) 0% (0 of 1) 0% (0 of 1)");
  });

  it("does not promise that a reinstall is a new install", async () => {
    expect(cells(await page())).not.toMatch(/reinstall/i);
  });

  it("draws a column for each of the last 30 days with the day and the count in its hint", async () => {
    const html = await page();
    expect(html.match(/class="column"/g)).toHaveLength(30);
    expect(html).toContain('title="2026-11-23: 2"');
    expect(html).toContain('title="2026-11-01: 0"');
  });

  it("names the Windows release next to its build", async () => {
    const stats = await loadStats(env.DB, TODAY);
    stats.breakdowns.os = [
      { value: "10.0.26100", installs: 3 },
      { value: "10.0.19045", installs: 1 },
    ];
    const text = cells(renderDashboard(stats));
    expect(text).toContain("Windows 11 (26100) 3");
    expect(text).toContain("Windows 10 (19045) 1");
  });

  it("lists sign-in failures by reason", async () => {
    expect(cells(await page())).toContain("timeout 1 1");
  });

  it("writes unknown for a missing country", async () => {
    const stats = await loadStats(env.DB, TODAY);
    stats.breakdowns.country = [{ value: "", installs: 2 }];
    expect(cells(renderDashboard(stats))).toContain("unknown 2");
  });

  it("escapes values that come from the database", async () => {
    const stats: Stats = await loadStats(env.DB, TODAY);
    stats.breakdowns.version = [{ value: '<script>alert("x")</script>', installs: 1 }];
    const html = renderDashboard(stats);
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;");
  });

  it("says there is no data yet instead of empty tables", async () => {
    const html = renderDashboard(await loadStats(env.DB, TODAY));
    expect(cells(html)).toContain("No data yet");
    expect(html).not.toContain("NaN");
  });
});

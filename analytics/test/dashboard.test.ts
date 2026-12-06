import { env } from "cloudflare:workers";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { renderDashboard } from "../src/dashboard";
import { EVENTS } from "../src/events";
import { LIMITS } from "../src/limits";
import { TEXTS } from "../src/texts";
import worker from "../src/index";
import { loadStats, type Stats } from "../src/queries";
import { seed, seedFiveInstalls, TODAY } from "./seed";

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

function open(init: { jwt?: string; method?: string; vars?: Partial<Env>; query?: string } = {}): Promise<Response> {
  const headers = new Headers();
  if (init.jwt) headers.set("cf-access-jwt-assertion", init.jwt);
  const request = new Request<unknown, IncomingRequestCfProperties>(`https://stats.calmcalendar.co.uk/dashboard${init.query ?? ""}`, {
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
    expect(html).toContain("<title>Статистика Calm Calendar</title>");
    expect(html).toContain(TODAY);
  });

  it("is in Russian unless English is asked for", async () => {
    const title = async (query?: string) => /<title>(.*)<\/title>/.exec(await (await open({ jwt: await token(access), query })).text())?.[1];
    expect(await title()).toBe("Статистика Calm Calendar");
    expect(await title("?lang=ru")).toBe("Статистика Calm Calendar");
    expect(await title("?lang=en")).toBe("Calm Calendar statistics");
    expect(await title("?lang=de")).toBe("Статистика Calm Calendar");
    expect(await title("?lang=")).toBe("Статистика Calm Calendar");
  });

  it("asks for the token in either language", async () => {
    expect((await open({ query: "?lang=en" })).status).toBe(403);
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
    return renderDashboard(await loadStats(env.DB, TODAY), "en");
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
    const text = cells(renderDashboard(stats, "en"));
    expect(text).toContain("Windows 11 (26100) 3");
    expect(text).toContain("Windows 10 (19045) 1");
  });

  it("lists sign-in failures by reason in plain words", async () => {
    expect(cells(await page())).toContain("timed out 1 1");
  });

  it("shows the sign-in steps in the order they happen", async () => {
    const stats = await loadStats(env.DB, TODAY);
    stats.events = [
      { name: "sign_in_ok", detail: "", count: 2, installs: 2 },
      { name: "sign_in_step", detail: "code_received", count: 3, installs: 2 },
      { name: "sign_in_failed", detail: "timeout", count: 2, installs: 1 },
      { name: "sign_in_step", detail: "page_reopened", count: 1, installs: 1 },
      { name: "sign_in_step", detail: "browser_opened", count: 5, installs: 3 },
      { name: "sign_in_started", detail: "", count: 5, installs: 3 },
    ];
    const text = cells(renderDashboard(stats, "en"));
    expect(text).toContain(
      "Sign-in steps Last 30 days. Opening the page again counts every press, so compare installs. Asking a signed-in account for one more permission is not counted. Step Times Installs " +
        "Sign-in started 5 3 Sign-in step: browser opened 5 3 Sign-in step: Google page opened again 1 1 " +
        "Sign-in step: code received from Google 3 2 Signed in 2 2",
    );
  });

  it("lists errors by what failed, how, why and where in plain words, with the versions they came from", async () => {
    const stats = await loadStats(env.DB, TODAY);
    stats.errors = [
      {
        op: "events_list",
        kind: "network",
        status: "none",
        reason: "none",
        cause: "dns",
        place: "src/google.rs:12",
        count: 5,
        days: 3,
        installs: 2,
        versions: ["0.9.0", "0.17.0"],
      },
      { op: "file_share", kind: "google", status: "403", reason: "rateLimitExceeded", count: 1, days: 1, installs: 1, versions: ["0.17.0"] },
      { op: "event_create", kind: "google", status: "other", reason: "other", cause: "none", place: "none", count: 1, days: 1, installs: 1, versions: ["0.17.0"] },
      { op: "settings_save", kind: "other", status: "none", reason: "none", cause: "os_5", place: "other", count: 2, days: 1, installs: 1, versions: ["0.18.0"] },
    ];
    stats.events.push({ name: "error", detail: "events_list, network, none, none", count: 5, installs: 2 });
    const text = cells(renderDashboard(stats, "en"));
    expect(text).toContain(
      "Errors Last 30 days. Times adds up how often an error happened, Install-days count an install once a day. " +
        "Only codes come in: what failed, the kind of error, the status and reason codes from Google, the cause and the place in our sources, never the text of the error. " +
        "Error Times Install-days Installs Place Versions " +
        "Loading events: no connection, dns 5 3 2 src/google.rs:12 0.9.0, 0.17.0 " +
        "Sharing a file with guests: Google error, 403, rateLimitExceeded, no cause on record 1 1 1 — 0.17.0 " +
        "Creating an event: Google error, another status, another reason 1 1 1 — 0.17.0 " +
        "Saving the settings: a failure in the app or the system, os_5 2 1 1 place unknown 0.18.0",
    );
    expect(text.slice(text.indexOf("All events"))).not.toMatch(/events_list|no connection/);
  });

  it("lists crashes by where they happened, with the versions and the last day seen", async () => {
    const stats = await loadStats(env.DB, TODAY);
    stats.crashes = [
      { name: "panic", props: { place: "src/sync.rs:214" }, count: 6, installs: 2, versions: ["0.16.0", "0.17.0"], last: "2026-11-30" },
      { name: "panic", props: { place: "other" }, count: 1, installs: 1, versions: ["0.17.0"], last: "2026-11-29" },
      {
        name: "window_error",
        props: { type: "TypeError", window: "widget", frames: "index-B1a2.js:1:2345,index-B1a2.js:1:99" },
        count: 3,
        installs: 1,
        versions: ["0.17.0"],
        last: "2026-11-28",
      },
      { name: "window_error", props: { type: "other", window: "main", frames: "none" }, count: 1, installs: 1, versions: ["0.17.0"], last: "2026-11-27" },
    ];
    stats.events.push({ name: "panic", detail: "src/sync.rs:214, 6", count: 2, installs: 2 });
    const text = cells(renderDashboard(stats, "en"));
    expect(text).toContain(
      "Crashes Last 30 days. The same crash on one install in one UTC day comes as one event with a counter, and Times adds the counters up. " +
        "No error text comes in: a Rust panic has only the file and the line in our sources, a window error only its type and positions in the built file. " +
        "scripts/crash-source.mjs turns those positions into lines in src with the source maps of that version. " +
        "Where Times Installs Versions Last seen " +
        "Rust panic: src/sync.rs:214 6 2 0.16.0, 0.17.0 2026-11-30 " +
        "Rust panic: place unknown 1 1 0.17.0 2026-11-29 " +
        "Desktop widget: TypeError, node scripts/crash-source.mjs --version 0.17.0 &quot;index-B1a2.js:1:2345,index-B1a2.js:1:99&quot; 3 1 0.17.0 2026-11-28 " +
        "Main window: another type, no stack 1 1 0.17.0 2026-11-27",
    );
    expect(text.slice(text.indexOf("All events"))).not.toContain("src/sync.rs");
  });

  it("shows how stable each version is: active installs, shares without crashes, errors and crashes per 100 installs", async () => {
    const stats = await loadStats(env.DB, TODAY);
    stats.stability = [
      { version: "0.18.0", installs: 40, panicked: 2, windowFailed: 4, errors: 30, crashes: 7 },
      { version: "0.17.0", installs: 0, panicked: 0, windowFailed: 0, errors: 0, crashes: 0 },
    ];
    expect(cells(renderDashboard(stats, "en"))).toContain(
      "Stability of versions Last 30 days, by the version an install had when it sent the event. " +
        "An install that sent only that statistics were turned off is not counted: it can tell no crash. " +
        "Version Active installs Without a Rust panic Without a window error Errors per 100 installs Crashes per 100 installs " +
        "0.18.0 40 95% 90% 75 18 0.17.0 0 — — — —",
    );
  });

  it("shows how many installs updated to each version and how soon", async () => {
    const stats = await loadStats(env.DB, TODAY);
    stats.updates = [
      { version: "0.18.0", released: "2026-11-25", updated: 12, medianDays: 1.5 },
      { version: "0.17.0", released: "2026-11-10", updated: 0, medianDays: null },
    ];
    expect(cells(renderDashboard(stats, "en"))).toContain(
      "Updates Days count from the first day the version was seen on any install. " +
        "Version First seen Updated installs Median days to update 0.18.0 2026-11-25 12 1.5 0.17.0 2026-11-10 0 —",
    );
  });

  it("counts the active installs that updated from a version without statistics", async () => {
    expect(cells(await page())).toContain("Active without a first launch 1 updated from a version without statistics");
  });

  it("shows who turned statistics off, where and how far they had got", async () => {
    const stats = await loadStats(env.DB, TODAY);
    stats.statsOff = [
      { where: "settings", step: "signedIn", installs: 3 },
      { where: "notice", step: "none", installs: 2 },
      { where: "settings", step: "created", installs: 1 },
    ];
    stats.events.push({ name: "stats_off", detail: "settings", count: 4, installs: 4 });
    const text = cells(renderDashboard(stats, "en"));
    expect(text).toContain(
      "Statistics turned off Last 30 days. After turning it off an install sends this one event and nothing else. " +
        "Where Got as far as Installs in Settings Signed in 3 in the notice after an update nothing on record 2 in Settings Created an event 1",
    );
    expect(text).not.toContain("Statistics turned off: in Settings");
  });

  it("shows what the server left out, by reason", async () => {
    const stats = await loadStats(env.DB, TODAY);
    stats.losses = [
      { reason: "props", count: 7, days: 3 },
      { reason: "day_full", count: 1, days: 1 },
      { reason: "future_reason", count: 1, days: 1 },
    ];
    expect(cells(renderDashboard(stats, "en"))).toContain(
      "Left out by the server Last 30 days of signed batches. An event is counted by the first check it failed; " +
        "a batch refused whole is counted once a day. Reason Times Days " +
        "a value not on the list 7 3 the daily limit was reached 1 1 future_reason 1 1",
    );
  });

  it("names every event in plain words instead of its code", async () => {
    const text = cells(await page());
    for (const row of [
      "App was running (once a day) 4 3",
      "Event created: in the form 1 1",
      "First launch 3 3",
      "Sign-in failed: timed out 1 1",
      "Signed in 2 2",
      "Sign-in started 3 3",
    ]) {
      expect(text).toContain(row);
    }
    expect(text).not.toMatch(/app_started|sign_in|event_created|first_launch/);
  });

  it("names countries, languages and packages instead of their codes", async () => {
    const text = cells(await page());
    for (const row of ["United States 2", "Germany 1", "Poland 1", "English 2", "German 1", "Russian 1", "Microsoft Store 3", "Installer (.exe, .msi) 1"]) {
      expect(text).toContain(row);
    }
  });

  it("lists the most frequent events first", async () => {
    const whole = cells(await page());
    const text = whole.slice(whole.indexOf("All events"));
    const at = (row: string) => text.indexOf(row);
    expect(at("App was running (once a day) 4 3")).toBeGreaterThan(-1);
    expect(at("App was running (once a day) 4 3")).toBeLessThan(at("First launch 3 3"));
    expect(at("First launch 3 3")).toBeLessThan(at("Sign-in started 3 3"));
    expect(at("Sign-in started 3 3")).toBeLessThan(at("Signed in 2 2"));
    expect(at("Signed in 2 2")).toBeLessThan(at("Event created: in the form 1 1"));
  });

  it("names each value of an event with several props", async () => {
    await seed([{ install: "A", name: "app_started", day: TODAY, props: { autostart: "on", launch: "startup" } }]);
    const stats = await loadStats(env.DB, TODAY);
    expect(cells(renderDashboard(stats, "en"))).toContain("App was running (once a day): autostart on, started with Windows 1 1");
    expect(cells(renderDashboard(stats, "ru"))).toContain("Приложение работало (раз в день): автозапуск включён, запущено с Windows 1 1");
  });

  it("shows a code it does not know as it is", async () => {
    const stats = await loadStats(env.DB, TODAY);
    stats.events = [
      { name: "future_event", detail: "new_value", count: 2, installs: 1 },
      { name: "sign_in_failed", detail: "new_kind", count: 3, installs: 2 },
    ];
    stats.breakdowns.country = [{ value: "ZZ", installs: 1 }];
    stats.breakdowns.pkg = [{ value: "portable", installs: 1 }];
    const text = cells(renderDashboard(stats, "en"));
    expect(text).toContain("future_event: new_value 2 1");
    expect(text).toContain("Sign-in failed: new_kind 3 2");
    expect(text).toContain("portable 1");
  });

  it("shows how much of today's limits is used, and says so only when one is reached", async () => {
    const stats = await loadStats(env.DB, TODAY);
    stats.limits = { events: 12, installs: 3 };
    const calm = cells(renderDashboard(stats, "en"));
    expect(calm).toContain("Events received (including left out) 12 of 12,500");
    expect(calm).toContain("Installs seen 3 of 2,000");
    expect(calm).not.toContain("A limit is reached");
    stats.limits = { events: LIMITS.dayEvents, installs: 3 };
    expect(cells(renderDashboard(stats, "en"))).toContain("A limit is reached");
    stats.limits = { events: 12, installs: LIMITS.dayInstalls };
    expect(cells(renderDashboard(stats, "en"))).toContain("A limit is reached");
    stats.limits = { events: LIMITS.dayEvents - 1, installs: LIMITS.dayInstalls - 1 };
    expect(cells(renderDashboard(stats, "en"))).not.toContain("A limit is reached");
  });

  it("shows today's limits in Russian", async () => {
    const stats = await loadStats(env.DB, TODAY);
    stats.limits = { events: LIMITS.dayEvents, installs: 3 };
    const text = cells(renderDashboard(stats, "ru"));
    expect(text).toContain("Событий пришло (с отброшенными) 12 500 из 12 500");
    expect(text).toContain("Установок за день 3 из 2 000");
    expect(text).toContain("Потолок достигнут");
  });

  it("links to the other language", async () => {
    const stats = await loadStats(env.DB, TODAY);
    expect(renderDashboard(stats, "en")).toContain('<a href="?lang=ru" hreflang="ru" lang="ru">Русский</a>');
    expect(renderDashboard(stats, "ru")).toContain('<a href="?lang=en" hreflang="en" lang="en">English</a>');
    expect(renderDashboard(stats, "en")).toContain('<html lang="en">');
    expect(renderDashboard(stats, "ru")).toContain('<html lang="ru">');
  });

  it("writes unknown for a missing country", async () => {
    const stats = await loadStats(env.DB, TODAY);
    stats.breakdowns.country = [{ value: "", installs: 2 }];
    expect(cells(renderDashboard(stats, "en"))).toContain("unknown 2");
  });

  it("escapes values that come from the database", async () => {
    const stats: Stats = await loadStats(env.DB, TODAY);
    stats.breakdowns.version = [{ value: '<script>alert("x")</script>', installs: 1 }];
    const html = renderDashboard(stats, "en");
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;");
  });

  it("says there is no data yet instead of empty tables", async () => {
    const html = renderDashboard(await loadStats(env.DB, TODAY), "en");
    expect(cells(html)).toContain("No data yet");
    expect(html).not.toContain("NaN");
  });
});

describe("dashboard page in Russian", () => {
  const cells = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

  async function page(): Promise<string> {
    await seedFiveInstalls();
    return cells(renderDashboard(await loadStats(env.DB, TODAY), "ru"));
  }

  it("shows the numbers with Russian labels", async () => {
    const text = await page();
    for (const row of [
      "Активны сегодня 2",
      "Активны за 7 дней 3",
      "Активны за 30 дней 4",
      "Первый запуск 3 100%",
      "Начали вход 3 100%",
      "Вошли 2 67%",
      "Создали событие 1 33%",
      "2026-11-23 3 50% (1 из 2) — —",
    ]) {
      expect(text).toContain(row);
    }
  });

  it("names every event and failure reason in Russian", async () => {
    const text = await page();
    for (const row of [
      "Приложение работало (раз в день) 4 3",
      "Создано событие: в форме 1 1",
      "Первый запуск 3 3",
      "Вход не удался: истекло время ожидания 1 1",
      "Вход выполнен 2 2",
      "Вход начат 3 3",
      "истекло время ожидания 1 1",
    ]) {
      expect(text).toContain(row);
    }
    expect(text).not.toMatch(/app_started|sign_in|event_created|first_launch|timeout/);
  });

  it("names errors in Russian", async () => {
    const stats = await loadStats(env.DB, TODAY);
    stats.errors = [
      { op: "events_list", kind: "network", status: "none", reason: "none", cause: "dns", place: "src/google.rs:12", count: 5, days: 3, installs: 2, versions: ["0.17.0"] },
      { op: "drive_upload", kind: "google", status: "other", reason: "other", count: 1, days: 1, installs: 1, versions: ["0.17.0"] },
    ];
    const text = cells(renderDashboard(stats, "ru"));
    expect(text).toContain("Ошибки Последние 30 дней.");
    expect(text).toContain("Ошибка Раз Дней установок Установок Место Версии");
    expect(text).toContain("Загрузка событий: нет связи, dns 5 3 2 src/google.rs:12 0.17.0");
    expect(text).toContain("Загрузка файла в Drive: ошибка Google, другой код ответа, другая причина, причина не записана 1 1 1 — 0.17.0");
  });

  it("names the new sections in Russian", async () => {
    const stats = await loadStats(env.DB, TODAY);
    stats.stability = [{ version: "0.18.0", installs: 4, panicked: 1, windowFailed: 0, errors: 2, crashes: 1 }];
    stats.updates = [{ version: "0.18.0", released: "2026-11-25", updated: 3, medianDays: 2 }];
    stats.statsOff = [{ where: "notice", step: "none", installs: 2 }];
    stats.losses = [{ reason: "install_full", count: 1, days: 1 }];
    stats.legacy = 5;
    const text = cells(renderDashboard(stats, "ru"));
    expect(text).toContain("Активны без первого запуска 5 обновились с версии без статистики");
    expect(text).toContain("Стабильность версий");
    expect(text).toContain("Версия Активных установок Без падения Rust Без ошибки окна Ошибок на 100 установок Падений на 100 установок 0.18.0 4 75% 100% 50 25");
    expect(text).toContain("Обновления");
    expect(text).toContain("Версия Впервые замечена Обновились Медиана дней до обновления 0.18.0 2026-11-25 3 2");
    expect(text).toContain("Выключили статистику");
    expect(text).toContain("Где Дошли до Установок в карточке после обновления ничего не известно 2");
    expect(text).toContain("Отброшено сервером");
    expect(text).toContain("Причина Раз Дней установка превысила свою долю за сутки 1 1");
  });

  it("names crashes in Russian", async () => {
    const stats = await loadStats(env.DB, TODAY);
    stats.crashes = [
      { name: "panic", props: { place: "other" }, count: 1, installs: 1, versions: ["0.17.0"], last: "2026-11-29" },
      { name: "window_error", props: { type: "other", window: "quick", frames: "none" }, count: 2, installs: 1, versions: ["0.17.0"], last: "2026-11-28" },
    ];
    const text = cells(renderDashboard(stats, "ru"));
    expect(text).toContain("Падения Последние 30 дней.");
    expect(text).toContain("Где Раз Установок Версии Последний раз");
    expect(text).toContain("Падение Rust: место неизвестно 1 1 0.17.0 2026-11-29");
    expect(text).toContain("Быстрое создание: другой тип, без стека 2 1 0.17.0 2026-11-28");
  });

  it("names countries, languages, packages and Windows in Russian", async () => {
    const text = await page();
    for (const row of ["Соединенные Штаты 2", "Германия 1", "Польша 1", "английский 2", "немецкий 1", "русский 1", "Microsoft Store 3", "Установщик (.exe, .msi) 1", "Windows 11 (26100) 4"]) {
      expect(text).toContain(row);
    }
  });

  it("leaves no English label on the page", async () => {
    const text = await page();
    expect(text).not.toMatch(/Installs|Active |First launch|Sign-in|Signed in|Country|Version |Reason|Times|Last 30 days|unknown|No data yet/);
  });

  it("says in Russian that there is no data yet", async () => {
    const text = cells(renderDashboard(await loadStats(env.DB, TODAY), "ru"));
    expect(text).toContain("Пока нет данных");
    expect(text).not.toContain("NaN");
  });
});

describe("dashboard texts", () => {
  it.each(["ru", "en"] as const)("%s has a name for every event the server accepts and for every value of its prop", (lang) => {
    // Google's status and reason codes and the causes of a failure are shown as they are
    const codes = ["status", "reason", "type", "cause"];
    for (const [name, props] of Object.entries(EVENTS)) {
      expect(TEXTS[lang].events[name], name).toBeTruthy();
      for (const value of Object.entries(props).flatMap(([key, values]) => (codes.includes(key) || values instanceof RegExp ? [] : values))) {
        expect(TEXTS[lang].details[name]?.[value], `${name}: ${value}`).toBeTruthy();
      }
    }
  });

  it("has the same texts in both languages", () => {
    const keys = (o: object, prefix = ""): string[] =>
      Object.entries(o).flatMap(([k, v]) => (v && typeof v === "object" ? keys(v, `${prefix}${k}.`) : [`${prefix}${k}:${typeof v}`]));
    expect(keys(TEXTS.ru).sort()).toEqual(keys(TEXTS.en).sort());
  });
});

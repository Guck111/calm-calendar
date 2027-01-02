import { env } from "cloudflare:workers";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { EVENTS } from "../src/events";
import worker from "../src/index";
import { DAY_ROWS } from "../src/kept";
import { LIMITS } from "../src/limits";
import { renderErrors } from "../src/pages/errors";
import { countChange, type Place, shareChange } from "../src/pages/layout";
import { renderOverview } from "../src/pages/overview";
import { renderLook } from "../src/pages/look";
import { renderService } from "../src/pages/service";
import type { Period } from "../src/period";
import { loadErrors } from "../src/queries/errors";
import { loadOverview } from "../src/queries/overview";
import { loadLook } from "../src/queries/look";
import { loadService } from "../src/queries/service";
import type { Section } from "../src/sections";
import { type Lang, TEXTS } from "../src/texts";
import { COUNTRIES, seed, seedFiveInstalls, TODAY } from "./seed";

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

function open(init: { jwt?: string; method?: string; vars?: Partial<Env>; path?: string } = {}): Promise<Response> {
  const headers = new Headers();
  if (init.jwt) headers.set("cf-access-jwt-assertion", init.jwt);
  const request = new Request<unknown, IncomingRequestCfProperties>(`https://stats.calmcalendar.co.uk${init.path ?? "/dashboard"}`, {
    method: init.method ?? "GET",
    headers,
  });
  return worker.fetch(request, { ...env, TEAM_DOMAIN, POLICY_AUD, ...init.vars });
}

const at = (section: Section, lang: Lang = "en", period: Period = "30", version: string | null = null): Place => ({ section, lang, period, version, countedAt: NOW });
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const tips = (html: string) => Array.from(html.matchAll(/data-tip="([^"]*)"/g), (m) => m[1]);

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
  await env.DB.batch(["events", "install_days", "usage", "rejections", "pages"].map((table) => env.DB.prepare(`DELETE FROM ${table}`)));
  const jwk = { ...(await exportJWK(access.publicKey)), kid: "key-1", alg: "RS256", use: "sig" };
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = input instanceof Request ? input.url : String(input);
    return url === `${TEAM_DOMAIN}/cdn-cgi/access/certs` ? Response.json({ keys: [jwk] }) : new Response(null, { status: 404 });
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the dashboard pages", () => {
  it.each([
    ["/dashboard", "Обзор"],
    ["/dashboard/errors", "Ошибки"],
    ["/dashboard/service", "Служебное"],
    ["/dashboard/look", "Внешний вид"],
  ])("show %s to a visitor that Cloudflare Access let in", async (path, name) => {
    await seedFiveInstalls();
    const response = await open({ jwt: await token(access), path });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(response.headers.get("cache-control")).toBe("no-store");
    const html = await response.text();
    expect(html).toContain(`<title>${name} · Статистика Calm Calendar</title>`);
    expect(html).toContain(TODAY);
  });

  it.each(["/dashboard/errors", "/dashboard/service", "/dashboard/look"])("keep %s closed without a token", async (path) => {
    expect((await open({ path })).status).toBe(403);
    expect((await open({ path: `${path}?lang=en&period=all` })).status).toBe(403);
  });

  it("keep the numbers counted for a visitor closed without a token", async () => {
    expect((await open({ jwt: await token(access) })).status).toBe(200);
    const response = await open();
    expect(response.status).toBe(403);
    expect(await response.text()).toBe("");
  });

  it("say so when the rows of the day are spent and the page has no numbers kept", async () => {
    await env.DB.prepare("INSERT INTO pages (key, counted_at, rows_read, numbers) VALUES ('another', ?, ?, '{}')").bind(NOW, DAY_ROWS).run();
    const response = await open({ jwt: await token(access), path: "/dashboard?lang=en" });
    expect(response.status).toBe(503);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.text()).toBe(TEXTS.en.spent);
  });

  it.each(["/dashboard/", "/dashboard/other", "/dashboard/errors/more", "/dashboards"])("answer 404 at %s", async (path) => {
    expect((await open({ jwt: await token(access), path })).status).toBe(404);
  });

  it("are in Russian unless English is asked for", async () => {
    const title = async (query: string) => /<title>(.*)<\/title>/.exec(await (await open({ jwt: await token(access), path: `/dashboard/service${query}` })).text())?.[1];
    expect(await title("")).toBe("Служебное · Статистика Calm Calendar");
    expect(await title("?lang=en")).toBe("Service · Calm Calendar statistics");
    expect(await title("?lang=de")).toBe("Служебное · Статистика Calm Calendar");
  });

  it("follow the period asked for, and 30 days for one they do not know", async () => {
    const current = async (query: string) => {
      const html = await (await open({ jwt: await token(access), path: `/dashboard${query}` })).text();
      return /class="periods"[^]*?aria-current="page">([^<]*)</.exec(html)?.[1];
    };
    expect(await current("?period=7&lang=en")).toBe("7 days");
    expect(await current("?period=all&lang=en")).toBe("since 30.11.2026");
    expect(await current("?period=90&lang=en")).toBe("30 days");
    expect(await current("?lang=en")).toBe("30 days");
  });

  it("filter the errors by a version and ignore a value that is not one", async () => {
    await seed([
      { install: "a", name: "error", day: TODAY, props: { op: "events_list", kind: "network", status: "none", reason: "none" }, version: "0.18.0" },
      { install: "b", name: "error", day: TODAY, props: { op: "event_create", kind: "google", status: "403", reason: "forbidden" }, version: "0.19.0" },
    ]);
    const page = async (query: string) => text(await (await open({ jwt: await token(access), path: `/dashboard/errors?lang=en${query}` })).text());
    expect(await page("&version=0.19.0")).not.toContain("Loading events");
    expect(await page("&version=0.19.0")).toContain("Creating an event");
    expect(await page("&version=x")).toContain("Loading events");
    expect(await page("&version=")).toContain("Creating an event");
  });

  it("answer 405 to anything but GET, before looking at the token", async () => {
    const response = await open({ method: "POST", path: "/dashboard/errors" });
    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("GET");
  });

  it.each([
    ["without a token", async () => undefined],
    ["with text that is not a token", async () => "not.a.token"],
    ["with a token signed by another key", () => token(stranger)],
    ["with a token for another application", () => token(access, { aud: "another-app" })],
    ["with a token of another team", () => token(access, { iss: "https://other.cloudflareaccess.com" })],
    ["with an expired token", () => token(access, { exp: NOW / 1000 - 1 })],
  ])("answer 403 %s", async (_, jwt) => {
    const response = await open({ jwt: await jwt() });
    expect(response.status).toBe(403);
    expect(await response.text()).toBe("");
  });

  it.each([
    ["the team domain", { TEAM_DOMAIN: undefined }],
    ["the application audience", { POLICY_AUD: undefined }],
    ["an empty team domain", { TEAM_DOMAIN: "" }],
    ["an empty application audience", { POLICY_AUD: "" }],
  ])("stay closed while the Worker has no setting for %s", async (_, vars) => {
    expect((await open({ jwt: await token(access), vars })).status).toBe(403);
  });
});

describe("the frame of every page", () => {
  async function pages(lang: Lang, period: Period, version: string | null = null): Promise<Record<Section, string>> {
    await seedFiveInstalls();
    return {
      overview: renderOverview(await loadOverview(env.DB, TODAY, period), at("overview", lang, period)),
      errors: renderErrors(await loadErrors(env.DB, TODAY, period, version), at("errors", lang, period, version)),
      service: renderService(await loadService(env.DB, TODAY, period), at("service", lang, period)),
      look: renderLook(await loadLook(env.DB, TODAY, period), at("look", lang, period)),
    };
  }

  it("has a menu of the four pages that keeps the period and the language, and marks the page open", async () => {
    const all = await pages("en", "7");
    for (const [section, html] of Object.entries(all)) {
      expect(html).toContain('<a href="/dashboard?period=7&amp;lang=en"');
      expect(html).toContain('<a href="/dashboard/errors?period=7&amp;lang=en"');
      expect(html).toContain('<a href="/dashboard/service?period=7&amp;lang=en"');
      expect(html).toContain('<a href="/dashboard/look?period=7&amp;lang=en"');
      const name = { overview: "Overview", errors: "Errors", service: "Service", look: "Appearance" }[section];
      expect(html).toMatch(new RegExp(`aria-current="page">${name}</a>`));
    }
  });

  it("switches the period on the same page, and names all time by the first day kept", async () => {
    const { errors } = await pages("ru", "all", "0.16.0");
    expect(errors).toContain('<a href="/dashboard/errors?period=7&amp;lang=ru&amp;version=0.16.0">7 дней</a>');
    expect(errors).toContain('<a href="/dashboard/errors?period=30&amp;lang=ru&amp;version=0.16.0">30 дней</a>');
    expect(errors).toContain('<a href="/dashboard/errors?period=all&amp;lang=ru&amp;version=0.16.0" aria-current="page">с 01.10.2026</a>');
    expect(errors).toContain('<a href="/dashboard/service?period=all&amp;lang=ru">Служебное</a>');
    expect(text(errors)).not.toMatch(/всё время|all time/i);
  });

  it("links to the same page in the other language", async () => {
    const { service } = await pages("en", "30");
    expect(service).toContain('<a class="lang" href="/dashboard/service?period=30&amp;lang=ru" hreflang="ru" lang="ru">Русский</a>');
    expect(service).toContain('<html lang="en">');
  });

  it("says which days the notes count instead of the last 30 days", async () => {
    const all = await pages("ru", "7");
    for (const html of Object.values(all)) {
      expect(text(html)).toContain("С 24.11.2026 по 30.11.2026.");
      expect(text(html)).not.toContain("Последние 30 дней");
    }
  });

  it("shows the tooltips with a script of its own and no other", async () => {
    const { overview } = await pages("en", "30");
    expect(overview).toContain('<div id="tip" hidden></div>');
    expect(overview.match(/<script/g)).toHaveLength(1);
    expect(overview).not.toMatch(/<script [^>]*src=/);
  });
});

describe("a change against the period before", () => {
  it("shows the difference and the percent once the earlier value is 5 or more", () => {
    expect(countChange(60, 48)).toBe("+12 / +25%");
    expect(countChange(40, 50)).toBe("−10 / −20%");
    expect(countChange(5, 5)).toBe("0 / 0%");
  });

  it("shows only the difference while the earlier value is small", () => {
    expect(countChange(3, 0)).toBe("+3");
    expect(countChange(6, 4)).toBe("+2");
    expect(countChange(1, 4)).toBe("−3");
  });

  it("compares shares in points, and in units while either whole is small", () => {
    expect(shareChange({ part: 6, whole: 10 }, { part: 4, whole: 10 }, "pp")).toBe("+20 pp");
    expect(shareChange({ part: 2, whole: 3 }, { part: 4, whole: 10 }, "pp")).toBe("−2");
    expect(shareChange({ part: 2, whole: 30 }, { part: 0, whole: 0 }, "pp")).toBe("+2");
  });

  it("says under the tiles why there is none while the days before are not all kept, and only then", async () => {
    await seed([{ install: "a", name: "app_started", day: "2026-11-20" }]);
    const why = "No comparison with the 30 days before: data is kept since 20.11.2026.";
    const overview = (period: Period) => loadOverview(env.DB, TODAY, period).then((o) => text(renderOverview(o, at("overview", "en", period))));
    const errors = (period: Period) => loadErrors(env.DB, TODAY, period, null).then((e) => text(renderErrors(e, at("errors", "en", period))));
    expect(await overview("30")).toContain(why);
    expect(await errors("30")).toContain(why);
    expect(await overview("all")).not.toContain("No comparison");
    expect(await errors("all")).not.toContain("No comparison");
    expect(await errors("7")).toContain("No comparison with the 7 days before: data is kept since 20.11.2026.");
    await seed([{ install: "b", name: "app_started", day: "2026-10-01" }]);
    expect(await overview("30")).not.toContain("No comparison");
    expect(TEXTS.ru.periods.noComparison(30, "2026-11-20")).toBe("Сравнения с предыдущими 30 днями нет: данные хранятся с 20.11.2026.");
  });
});

describe("today", () => {
  const overview = async (lang: Lang = "en") => renderOverview(await loadOverview(env.DB, TODAY, "1"), at("overview", lang, "1"));
  const errors = async (lang: Lang = "en") => renderErrors(await loadErrors(env.DB, TODAY, "1", null), at("errors", lang, "1"));

  it.each([
    ["ru", ["Сегодня", "7 дней", "30 дней", "с 01.10.2026"]],
    ["en", ["Today", "7 days", "30 days", "since 01.10.2026"]],
  ] as const)("is offered first in the periods of every section, in %s", async (lang, names) => {
    await seedFiveInstalls();
    const pages = [
      await overview(lang),
      await errors(lang),
      renderService(await loadService(env.DB, TODAY, "1"), at("service", lang, "1")),
      renderLook(await loadLook(env.DB, TODAY, "1"), at("look", lang, "1")),
    ];
    for (const html of pages) {
      const menu = /class="periods"[^>]*>([^]*?)<\/nav>/.exec(html)?.[1] ?? "";
      expect(Array.from(menu.matchAll(/>([^<]+)<\/a>/g), (m) => m[1])).toEqual(names);
      expect(menu).toContain(`aria-current="page">${names[0]}</a>`);
    }
  });

  it.each([
    ["ru", "Только сегодня: сутки по UTC ещё не кончились.", "Сегодня неполный день, а вчера посчитано целиком."],
    ["en", "Today only: the UTC day is not over yet.", "Today is not over, while the day before counts in full."],
  ] as const)("says in %s that the day is still going on, and that the comparison is with a whole day", async (lang, going, compared) => {
    await seedFiveInstalls();
    for (const html of [await overview(lang), await errors(lang)]) {
      expect(text(html)).toContain(going);
      expect(text(html)).toContain(compared);
      expect(text(html)).not.toContain("30.11.2026 по 30.11.2026");
      expect(text(html)).not.toContain("30.11.2026 to 30.11.2026");
    }
    const month = text(renderOverview(await loadOverview(env.DB, TODAY, "30"), at("overview", lang, "30")));
    expect(month).not.toContain(going);
    expect(month).not.toContain(compared);
  });

  it("names the day before by its date alone in the tooltip of a change", async () => {
    await seedFiveInstalls();
    const html = await overview();
    expect(text(html)).toContain("Active installs 2 +1");
    expect(tips(html)).toContain("29.11.2026: 1");
    expect(tips(html).filter((tip) => tip.includes("29.11.2026 to"))).toEqual([]);
  });

  it.each([
    ["ru", "Сравнения со вчерашним днём нет: данные хранятся с 30.11.2026.", "Сегодня неполный день"],
    ["en", "No comparison with the day before: data is kept since 30.11.2026.", "Today is not over"],
  ] as const)("says in %s why there is no comparison on the first day kept, and nothing about the day before", async (lang, why, compared) => {
    await seed([{ install: "a", name: "app_started", day: TODAY }]);
    for (const html of [await overview(lang), await errors(lang)]) {
      expect(text(html)).toContain(why);
      expect(text(html)).not.toContain(compared);
    }
  });

  it("has no stickiness, which a single day cannot tell", async () => {
    await seedFiveInstalls();
    expect(text(await overview())).not.toContain("Stickiness");
    expect(text(renderOverview(await loadOverview(env.DB, TODAY, "7"), at("overview", "en", "7")))).toContain("Stickiness");
  });

  it("is among the periods the retention note gives 12 weeks", async () => {
    await seedFiveInstalls();
    expect(text(await overview("en"))).toContain("For today, 7 and 30 days the table shows the last 12 weeks.");
    expect(text(await overview("ru"))).toContain("За сегодня, 7 и 30 дней таблица показывает последние 12 недель.");
  });
});

describe("overview", () => {
  async function page(period: Period = "30", lang: Lang = "en"): Promise<string> {
    await seedFiveInstalls();
    return renderOverview(await loadOverview(env.DB, TODAY, period), at("overview", lang, period));
  }

  it("shows the tiles of the period with the change and the earlier value in the tooltip", async () => {
    const html = await page();
    expect(text(html)).toContain("Active installs 4 +2");
    expect(text(html)).toContain("New installs 3 +3");
    expect(text(html)).toContain("New installs that signed in 2 of 3 +2");
    expect(text(html)).toContain("New installs that created an event 1 of 3 +1");
    expect(text(html)).toContain("Stickiness 20% −2 pp");
    expect(tips(html)).toContain("02.10.2026 to 31.10.2026: 2");
    expect(tips(html)).toContain("02.10.2026 to 31.10.2026: 0 of 0");
  });

  it("shows a share in percent once its whole is 5 or more", async () => {
    await seedFiveInstalls();
    const overview = await loadOverview(env.DB, TODAY, "30");
    overview.summary = { ...overview.summary, launched: 20, signedIn: 15 };
    overview.previous = overview.previous && { ...overview.previous, launched: 10, signedIn: 5 };
    expect(text(renderOverview(overview, at("overview")))).toContain("New installs that signed in 75% +25 pp 15 of 20");
  });

  it("shows no change for all time", async () => {
    const html = await page("all");
    expect(text(html)).toContain("Active installs 5 New installs 4");
    expect(html).not.toContain('class="change"');
  });

  it("draws a column for each day of the period with the new and the returning installs in its tooltip", async () => {
    const html = await page("7");
    expect(html.match(/class="column"/g)).toHaveLength(7);
    expect(tips(html)).toContain("2026-11-30\nNew: 0\nReturning: 2");
    expect(tips(html)).toContain("2026-11-29\nNew: 1\nReturning: 0");
    expect(html).toContain('title="2026-11-24\nNew: 0\nReturning: 1"');
  });

  it("draws the funnel of the new installs with each step in its tooltip", async () => {
    const html = await page();
    expect(text(html)).toContain("First launch 3 100% Sign-in started 3 100% Signed in 2 67% Created an event 1 33%");
    expect(tips(html)).toContain("Signed in: 2 of 3");
  });

  it("lists the sign-in failures by reason and the sign-in steps in the order they happen", async () => {
    const html = text(await page());
    expect(html).toContain("Sign-in failures Reason Times Installs timed out 1 1");
    expect(html).toContain("Step Times Installs Sign-in card dismissed 0 0 Tried the examples 0 0 Sign-in started 3 3 Sign-in step: browser opened 0 0");
  });

  it("separates demo installs by whether they signed in later", async () => {
    const overview = await loadOverview(env.DB, TODAY, "30");
    overview.demo = { joined: 2, unsigned: 1 };
    const html = text(renderOverview(overview, at("overview")));
    expect(html).toContain("Dismissed the card and tried the examples before first sign-in Outcome Installs Signed in later 2 Still signed out at the end of the period 1");
  });

  it("shades the retention cells by their share", async () => {
    const html = await page();
    expect(text(html)).toContain("2026-11-23 3 50% (1 of 2) — —");
    expect(html).toContain('<td class="num" style="background:color-mix(in srgb, var(--c1) 25%, transparent)">50% (1 of 2)</td>');
  });

  it("says from which day the retention counts the new installs, whatever the period", async () => {
    expect(text(await page())).toContain("Installs first launched since 01.10.2026, by the week of their first launch.");
  });

  it("splits each country into new, earlier and updated installs, with all three in the tooltip", async () => {
    const html = await page();
    expect(tips(html)).toContain("United States\nNew in the period: 1\nInstalled earlier: 0\nUpdated from a version without statistics: 1");
    expect(text(html)).toContain("New in the period 3 Installed earlier 0 Updated from a version without statistics 1");
  });

  it("draws the 20 largest countries and counts all of them in the legend, so that it adds up to the active installs", async () => {
    await seed(COUNTRIES.map((country) => ({ install: country, name: "app_started", day: TODAY, country })));
    const html = renderOverview(await loadOverview(env.DB, TODAY, "30"), at("overview"));
    expect(text(html)).toContain(`Active installs ${COUNTRIES.length}`);
    expect(text(html)).toContain(`New in the period 0 Installed earlier 0 Updated from a version without statistics ${COUNTRIES.length}`);
    expect(tips(html).filter((tip) => tip.endsWith("Updated from a version without statistics: 1"))).toHaveLength(20);
  });

  it("says which installs the daily chart, the funnel and the countries count", async () => {
    const html = text(await page());
    expect(html).toContain("Installs that sent any event that day other than turning statistics off.");
    expect(html).toContain("for the comparison with the period before, only until its end.");
    expect(html).toContain("Active installs, each by the country of its last event. The bars show the 20 largest countries, the legend counts them all.");
  });

  it("names countries and packages instead of their codes", async () => {
    const html = text(await page());
    for (const row of ["United States 2", "Germany 1", "Poland 1", "Microsoft Store 3", "Installer (.exe, .msi) 1"]) expect(html).toContain(row);
  });

  it("writes unknown for a missing country and shows a package it does not know as it is", async () => {
    await seedFiveInstalls();
    const overview = await loadOverview(env.DB, TODAY, "30");
    overview.countries = [{ value: "", fresh: 1, earlier: 0, legacy: 0 }];
    overview.packages = [{ value: "portable", installs: 1 }];
    const html = text(renderOverview(overview, at("overview")));
    expect(html).toContain("unknown 1");
    expect(html).toContain("portable 1");
  });

  it("shows how many installs updated to each version and how soon", async () => {
    await seedFiveInstalls();
    const overview = await loadOverview(env.DB, TODAY, "30");
    overview.updates = [
      { version: "0.18.0", released: "2026-11-25", updated: 12, medianDays: 1.5 },
      { version: "0.17.0", released: "2026-11-10", updated: 0, medianDays: null },
    ];
    expect(text(renderOverview(overview, at("overview")))).toContain(
      "Updates Days count from the first day the version was seen on any install. " +
        "Version First seen Updated installs Median days to update 0.18.0 2026-11-25 12 1.5 0.17.0 2026-11-10 0 —",
    );
  });

  it("shows a dashed box with the number of installs on 0.19.1 instead of the blocks of its events while there is none", async () => {
    const html = await page();
    expect(html.match(/class="card placeholder"/g)).toHaveLength(5);
    expect(text(html).match(/Data since 0\.19\.1, installs on 0\.19\.1 or later: 0/g)).toHaveLength(4);
    expect(text(html)).toContain("New installs on 0.19.1 or later: 0");
    expect(text(html)).not.toContain("Opened the window");
  });

  it("shows a dashed box instead of the wait for the first load while no install was first launched on 0.19.1", async () => {
    const overview = await loadOverview(env.DB, TODAY, "30");
    overview.newEvents = { ...overview.newEvents, installs: 3, windowOpened: 1 };
    const html = renderOverview(overview, at("overview"));
    expect(html.match(/class="card placeholder"/g)).toHaveLength(1);
    expect(text(html)).toContain("From first launch to events loaded New installs on 0.19.1 or later: 0");
    expect(text(html)).not.toContain("Median");
  });

  it("shows the blocks of the 0.19.1 events among the installs on it", async () => {
    await seedFiveInstalls();
    const overview = await loadOverview(env.DB, TODAY, "30");
    overview.newEvents = {
      installs: 10,
      windowOpened: 7,
      autostartOn: 4,
      startupLaunches: 30,
      manualLaunches: 12,
      opened: 9,
      joined: 6,
      clickers: 5,
      changed: 14,
      changedInstalls: 3,
      deleted: 2,
      deletedInstalls: 1,
      launched: 4,
      loaded: 3,
      medianWaitMs: 95_000,
    };
    const html = text(renderOverview(overview, at("overview")));
    expect(html).not.toContain("installs on it: 0");
    expect(html.match(/Data since 0\.19\.1, installs on 0\.19\.1 or later: 10/g)).toHaveLength(4);
    expect(html).toContain("New installs on 0.19.1 or later: 4 Median 1 min 35 s Loaded the events 3 of 4");
    expect(html).toContain("Opened the window 70% Tray only 30%");
    expect(html).toContain("At most one start a UTC day per install: the first start of the day counts.");
    expect(html).toContain("Autostart on (at the last start) 40% Started with Windows 30 Started by hand 12");
    expect(html).toContain("Per active install 1.5 Event opened 9 Join button 6 Clicked 50%");
    expect(html).toContain("Median 1 min 35 s Loaded the events 3 of 4");
    expect(html).toContain("Events changed (installs) 14 (3) Events deleted (installs) 2 (1)");
  });

  it("writes a median wait under half a second as zero seconds", async () => {
    const overview = await loadOverview(env.DB, TODAY, "30");
    for (const medianWaitMs of [0, 400]) {
      overview.newEvents = { ...overview.newEvents, installs: 1, launched: 1, loaded: 1, medianWaitMs };
      expect(text(renderOverview(overview, at("overview")))).toContain("Median 0 s Loaded the events 1 of 1");
    }
  });

  describe("the use of Google Tasks", () => {
    const used = {
      since: "0.20.1",
      total: { active: 10, acted: 4, open: 3 },
      countries: [
        { value: "JP", active: 6, acted: 3, open: 3 },
        { value: "", active: 4, acted: 1, open: 0 },
      ],
    };
    const shown = async (lang: Lang) => {
      const overview = await loadOverview(env.DB, TODAY, "30");
      overview.tasks = used;
      return text(renderOverview(overview, at("overview", lang)));
    };

    it("shows how many active installs did something with tasks and have open tasks, in all and by country", async () => {
      const html = await shown("en");
      expect(html).toContain("Google Tasks Data since 0.20.1, installs on 0.20.1 or later: 10.");
      expect(html).toContain(
        "Country Active Did something with tasks Have open tasks All countries 10 4 (40%) 3 (30%) Japan 6 3 (50%) 3 (50%) unknown 4 1 (25%) 0 (0%)",
      );
    });

    it("shows it in Russian", async () => {
      const html = await shown("ru");
      expect(html).toContain("Google Задачи Данные с 0.20.1, установок на 0.20.1 и новее: 10.");
      expect(html).toContain("Все страны 10 4 (40%) 3 (30%) Япония 6 3 (50%) 3 (50%)");
    });

    it("lists every country, however many there are", async () => {
      const overview = await loadOverview(env.DB, TODAY, "30");
      const countries = COUNTRIES.map((value) => ({ value, active: 1, acted: 1, open: 0 }));
      overview.tasks = { since: "0.20.1", total: { active: countries.length, acted: countries.length, open: 0 }, countries };
      const html = text(renderOverview(overview, at("overview")));
      expect(html).toContain("United States 1 1 (100%) 0 (0%)");
    });

    it("says there is no data yet while no install is on 0.20.1", async () => {
      const html = text(renderOverview(await loadOverview(env.DB, TODAY, "30"), at("overview")));
      expect(html).toContain("Google Tasks Data since 0.20.1, installs on 0.20.1 or later: 0.");
      expect(html).not.toContain("All countries");
    });
  });

  it("shows the Russian labels and no English one", async () => {
    const html = text(await page("30", "ru"));
    for (const row of ["Активные установки 4 +2", "Новые установки 3 +3", "Первый запуск 3 100%", "Вошли 2 67%", "Соединенные Штаты 2", "Данные с 0.19.1, установок на 0.19.1 и новее: 0"]) {
      expect(html).toContain(row);
    }
    expect(html).not.toMatch(/Installs|Active |First launch|Sign-in|Signed in|Country|Version |Reason|Times|unknown|No data yet|New in/);
  });

  it("says there is no data yet instead of empty tables", async () => {
    const html = renderOverview(await loadOverview(env.DB, TODAY, "30"), at("overview"));
    expect(text(html)).toContain("No data yet");
    expect(html).not.toContain("NaN");
    expect(text(html)).toContain("Stickiness no data");
  });

  it("escapes values that come from the database", async () => {
    const overview = await loadOverview(env.DB, TODAY, "30");
    overview.versions = [{ value: '<script>alert("x")</script>', installs: 1 }];
    const html = renderOverview(overview, at("overview"));
    expect(html).not.toContain("<script>alert");
    expect(html).toContain("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;");
  });
});

describe("errors", () => {
  const offline = { op: "events_list", kind: "network", status: "none", reason: "none" };

  it("shows the share of active installs with an error and without a crash, and the new kinds of error", async () => {
    await seed([
      { install: "a", name: "app_started", day: TODAY },
      { install: "b", name: "error", day: "2026-11-29", props: offline },
      { install: "c", name: "error", day: "2026-11-20", props: { ...offline, op: "calendar_list" } },
      { install: "kept-since", name: "app_started", day: "2026-11-01" },
    ]);
    const html = renderErrors(await loadErrors(env.DB, TODAY, "7", null), at("errors", "en", "7"));
    expect(text(html)).toContain("Active installs with an error 1 of 2 0");
    expect(text(html)).toContain("Active installs without a crash 2 of 2 +1");
    expect(text(html)).toContain("New kinds of error yesterday 1 +1 29.11.2026, none alike in the 30 days before");
    expect(tips(html)).toContain("17.11.2026 to 23.11.2026: 1 of 1");
    expect(tips(html)).toContain("28.11.2026: 0");
  });

  it("draws the install-days with an error by day and kind, with each kind in the tooltip", async () => {
    await seed([
      { install: "a", name: "error", day: TODAY, props: offline },
      { install: "b", name: "error", day: TODAY, props: offline },
      { install: "b", name: "error", day: TODAY, props: { op: "event_create", kind: "google", status: "403", reason: "forbidden" } },
    ]);
    const html = renderErrors(await loadErrors(env.DB, TODAY, "7", null), at("errors", "en", "7"));
    expect(html.match(/class="column"/g)).toHaveLength(7);
    expect(tips(html)).toContain("2026-11-30\nno connection: 2\nGoogle error: 1");
    expect(text(html)).toContain("no connection Google error");
  });

  it("draws the rare kinds of error as one part in its own color, and still names each of them in the tooltip", async () => {
    const failed = (install: string, kind: string) => ({ install, name: "error", day: TODAY, props: { ...offline, kind } });
    await seed([failed("a", "network"), failed("b", "not_configured"), failed("c", "file_too_large"), failed("d", "unsupported_file")]);
    const html = renderErrors(await loadErrors(env.DB, TODAY, "7", null), at("errors", "en", "7"));
    expect(text(html)).toContain("no connection Rare kinds");
    expect(html).toContain('<i style="flex:3;background:var(--c8)"></i>');
    expect(tips(html)).toContain("2026-11-30\nno connection: 1\nfile too large: 1\nthe app is not set up for Google: 1\nnot a WAV or MP3 file: 1");
  });

  it("lists the errors with cause, place, installs, install-days, versions and last day, each opening to its places and days", async () => {
    await seed([{ install: "a", name: "app_started", day: TODAY }]);
    const errors = await loadErrors(env.DB, TODAY, "30", null);
    errors.errors = [
      {
        ...offline,
        cause: "dns",
        count: 5,
        days: 3,
        installs: 2,
        versions: ["0.9.0", "0.17.0"],
        last: "2026-11-30",
        places: [
          { place: "src/google.rs:12", days: 2, installs: 2 },
          { place: "src/sync.rs:4", days: 1, installs: 1 },
        ],
        byDay: [
          { day: "2026-11-30", installs: 2 },
          { day: "2026-11-29", installs: 1 },
        ],
      },
      { op: "file_share", kind: "google", status: "403", reason: "rateLimitExceeded", count: 1, days: 1, installs: 1, versions: ["0.17.0"], last: "2026-11-02", places: [{ days: 1, installs: 1 }], byDay: [{ day: "2026-11-02", installs: 1 }] },
      { op: "event_create", kind: "google", status: "other", reason: "other", cause: "none", count: 1, days: 1, installs: 1, versions: ["0.18.0"], last: "2026-11-03", places: [{ place: "other", days: 1, installs: 1 }], byDay: [] },
    ];
    const html = text(renderErrors(errors, at("errors")));
    expect(html).toContain("Error Cause Place Installs Install-days Times Versions Last day");
    expect(html).toContain(
      "Loading events: no connection Places in the code: install-days (installs) src/google.rs:12: 2 (2) src/sync.rs:4: 1 (1) " +
        "By day: installs 2026-11-30: 2 2026-11-29: 1 dns places: 2 2 3 5 0.9.0, 0.17.0 2026-11-30",
    );
    expect(html).toContain(
      "Sharing a file with guests: Google error, 403, rateLimitExceeded Places in the code: install-days (installs) —: 1 (1) " +
        "By day: installs 2026-11-02: 1 no cause on record — 1 1 1 0.17.0 2026-11-02",
    );
    expect(html).toContain(
      "Creating an event: Google error, another status, another reason Places in the code: install-days (installs) place unknown: 1 (1) — place unknown 1 1 1 0.18.0 2026-11-03",
    );
    expect(renderErrors(errors, at("errors")).match(/<details>/g)).toHaveLength(3);
  });

  it("lists crashes by where they happened, with the command that decodes a window error", async () => {
    const errors = await loadErrors(env.DB, TODAY, "30", null);
    errors.crashes = [
      { name: "panic", props: { place: "src/sync.rs:214" }, count: 6, installs: 2, versions: ["0.16.0", "0.17.0"], last: "2026-11-30" },
      { name: "panic", props: { place: "other" }, count: 1, installs: 1, versions: ["0.17.0"], last: "2026-11-29" },
      { name: "window_error", props: { type: "TypeError", window: "widget", frames: "index-B1a2.js:1:2345,index-B1a2.js:1:99" }, count: 3, installs: 1, versions: ["0.17.0"], last: "2026-11-28" },
      { name: "window_error", props: { type: "other", window: "main", frames: "none" }, count: 1, installs: 1, versions: ["0.17.0"], last: "2026-11-27" },
    ];
    expect(text(renderErrors(errors, at("errors")))).toContain(
      "Where Times Installs Versions Last seen " +
        "Rust panic: src/sync.rs:214 6 2 0.16.0, 0.17.0 2026-11-30 " +
        "Rust panic: place unknown 1 1 0.17.0 2026-11-29 " +
        "Desktop widget: TypeError, node scripts/crash-source.mjs --version 0.17.0 &quot;index-B1a2.js:1:2345,index-B1a2.js:1:99&quot; 3 1 0.17.0 2026-11-28 " +
        "Main window: another type, no stack 1 1 0.17.0 2026-11-27",
    );
  });

  it("shows how stable each version is", async () => {
    const errors = await loadErrors(env.DB, TODAY, "30", null);
    errors.stability = [
      { version: "0.18.0", installs: 40, panicked: 2, windowFailed: 4, errors: 30, crashes: 7 },
      { version: "0.17.0", installs: 0, panicked: 0, windowFailed: 0, errors: 0, crashes: 0 },
    ];
    expect(text(renderErrors(errors, at("errors")))).toContain(
      "Version Active installs Without a Rust panic Without a window error Errors per 100 installs Crashes per 100 installs " +
        "0.18.0 40 95% 90% 75 18 0.17.0 0 — — — —",
    );
  });

  it("offers the versions of the period to filter by, with the one chosen selected", async () => {
    await seed([
      { install: "a", name: "app_started", day: TODAY, version: "0.18.0" },
      { install: "b", name: "app_started", day: TODAY, version: "0.19.0" },
    ]);
    const html = renderErrors(await loadErrors(env.DB, TODAY, "7", "0.18.0"), at("errors", "en", "7", "0.18.0"));
    expect(html).toContain('<form class="filter" method="get" action="/dashboard/errors">');
    expect(html).toContain('<input type="hidden" name="period" value="7"><input type="hidden" name="lang" value="en">');
    expect(html).toContain('<option value="">all versions</option><option value="0.19.0">0.19.0</option><option value="0.18.0" selected>0.18.0</option>');
  });

  it("keeps the chosen version selected when the period has no events of it", async () => {
    await seed([
      { install: "a", name: "app_started", day: TODAY, version: "0.19.0" },
      { install: "b", name: "app_started", day: "2026-10-01", version: "0.15.0" },
    ]);
    const html = renderErrors(await loadErrors(env.DB, TODAY, "7", "0.15.0"), at("errors", "en", "7", "0.15.0"));
    expect(html).toContain('<option value="">all versions</option><option value="0.15.0" selected>0.15.0</option><option value="0.19.0">0.19.0</option>');
  });

  it("names errors and crashes in Russian", async () => {
    const errors = await loadErrors(env.DB, TODAY, "30", null);
    errors.errors = [{ op: "drive_upload", kind: "google", status: "other", reason: "other", count: 1, days: 1, installs: 1, versions: ["0.17.0"], last: TODAY, places: [], byDay: [] }];
    errors.crashes = [{ name: "window_error", props: { type: "other", window: "quick", frames: "none" }, count: 2, installs: 1, versions: ["0.17.0"], last: "2026-11-28" }];
    const html = text(renderErrors(errors, at("errors", "ru")));
    expect(html).toContain("Ошибка Причина Место Установок Дней установок Раз Версии Последний день");
    expect(html).toContain("Загрузка файла в Drive: ошибка Google, другой код ответа, другая причина причина не записана");
    expect(html).toContain("Быстрое создание: другой тип, без стека 2 1 0.17.0 2026-11-28");
    expect(html).not.toMatch(/Installs|Times|Error |No data yet/);
  });
});

describe("escaping", () => {
  const hostile = `<b>"x'&`;
  const escaped = "&lt;b&gt;&quot;x&#39;&amp;";

  it("escapes what comes from the database in the tooltips and the tables of the errors page", async () => {
    const errors = await loadErrors(env.DB, TODAY, "7", null);
    errors.daily = errors.daily.map((d) => ({ ...d, kinds: { [hostile]: 1 } }));
    errors.crashes = [{ name: "panic", props: { place: hostile }, count: 1, installs: 1, versions: [hostile], last: TODAY }];
    const html = renderErrors(errors, at("errors", "en", "7"));
    expect(html).not.toContain(hostile);
    expect(tips(html)).toContain(`${TODAY}\n${escaped}: 1`);
    expect(html).toContain(`title="${TODAY}\n${escaped}: 1"`);
    expect(text(html)).toContain(`${escaped} 1 1 ${escaped}`);
  });

  it("escapes what comes from the database in the tables of the service page", async () => {
    const service = await loadService(env.DB, TODAY, "30");
    service.statsOff = [{ where: hostile, step: hostile, installs: 1 }];
    service.losses = [{ reason: hostile, count: 1, days: 1 }];
    const html = renderService(service, at("service"));
    expect(html).not.toContain(hostile);
    expect(html.match(new RegExp(escaped, "g"))).toHaveLength(3);
  });
});

describe("service", () => {
  async function page(lang: Lang = "en"): Promise<string> {
    await seedFiveInstalls();
    return renderService(await loadService(env.DB, TODAY, "30"), at("service", lang));
  }

  it("names every event in plain words, the most frequent first, without the ones with a page of their own", async () => {
    const html = text(await page());
    const list = html.slice(html.indexOf("All events"));
    const rows = ["App was running (once a day) 4 3", "First launch 3 3", "Sign-in started 3 3", "Signed in 2 2", "Event created: in the form 1 1"];
    for (const [i, row] of rows.entries()) {
      expect(list.indexOf(row)).toBeGreaterThan(i === 0 ? -1 : list.indexOf(rows[i - 1]));
    }
    expect(html).not.toMatch(/app_started|sign_in|event_created|first_launch/);
  });

  it("leaves the look out of all events, as it has a page of its own, and names a style change and the card about Calm", async () => {
    await seed([
      { install: "A", name: "look", day: TODAY, props: { style: "calm", palette: "violet", theme: "dark", sounds: "on", widget: "full" } },
      { install: "A", name: "settings_changed", day: TODAY, props: { key: "style", from: "classic", to: "calm" } },
      { install: "A", name: "calm_hint", day: TODAY, props: { action: "open" } },
    ]);
    const html = text(await page());
    expect(html).not.toContain("Appearance (once a day)");
    expect(html).toContain("Setting changed: style, Classic, Calm 1 1");
    expect(html).toContain("Card about Calm: Settings opened 1 1");
  });

  it("names languages and Windows releases", async () => {
    const html = text(await page());
    for (const row of ["English 2", "German 1", "Russian 1", "Windows 11 (26100) 4"]) expect(html).toContain(row);
  });

  it("shows who turned statistics off, what the server left out and how much of today's limits is used", async () => {
    const service = await loadService(env.DB, TODAY, "30");
    service.statsOff = [{ where: "notice", step: "none", installs: 2 }];
    service.losses = [
      { reason: "props", count: 7, days: 3 },
      { reason: "future_reason", count: 1, days: 1 },
    ];
    service.limits = { events: LIMITS.dayEvents, installs: 3 };
    const html = text(renderService(service, at("service")));
    expect(html).toContain("Where Got as far as Installs in the notice after an update nothing on record 2");
    expect(html).toContain("Reason Times Days a value not on the list 7 3 future_reason 1 1");
    expect(html).toContain("Events received (including left out) 11,000 of 11,000");
    expect(html).toContain("A limit is reached");
    service.limits = { events: 12, installs: 3 };
    expect(text(renderService(service, at("service")))).not.toContain("A limit is reached");
  });

  it("shows the limits in Russian", async () => {
    const service = await loadService(env.DB, TODAY, "30");
    service.limits = { events: LIMITS.dayEvents, installs: 3 };
    const html = text(renderService(service, at("service", "ru")));
    expect(html).toContain("Событий пришло (с отброшенными) 11 000 из 11 000");
    expect(html).toContain("Потолок достигнут");
  });

  it("names each value of an event with several props", async () => {
    await seed([{ install: "A", name: "app_started", day: TODAY, props: { autostart: "on", launch: "startup" } }]);
    const service = await loadService(env.DB, TODAY, "30");
    expect(text(renderService(service, at("service")))).toContain("App was running (once a day): autostart on, started with Windows 1 1");
    expect(text(renderService(service, at("service", "ru")))).toContain("Приложение работало (раз в день): автозапуск включён, запущено с Windows 1 1");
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

  it.each(["ru", "en"] as const)("%s has no long dash in any text", (lang) => {
    const called = (f: (...args: unknown[]) => unknown) =>
      [["2026-11-30", "2026-12-01", "3"], [1, 2, 3]].flatMap((args) => {
        try {
          return [String(f(...args))];
        } catch {
          return [];
        }
      });
    const strings = (o: unknown): string[] =>
      typeof o === "string" ? [o] : typeof o === "function" ? called(o as (...args: unknown[]) => unknown) : o && typeof o === "object" ? Object.values(o).flatMap(strings) : [];
    expect(strings(TEXTS[lang]).filter((s) => s.includes("—"))).toEqual([]);
  });
});

import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderDashboard } from "../src/dashboard";
import worker from "../src/index";
import { DAY_ROWS, KEPT_MS, kept, type Reader } from "../src/kept";
import { loadOverview } from "../src/queries/overview";
import type { Section } from "../src/sections";
import { seed, TODAY } from "./seed";

const NOON = Date.parse(`${TODAY}T12:00:00Z`);
const HOUR = 60 * 60 * 1000;

beforeEach(async () => {
  await env.DB.batch(["events", "usage", "rejections", "pages"].map((table) => env.DB.prepare(`DELETE FROM ${table}`)));
});

const spend = (rows: number, at: number) =>
  env.DB.prepare("INSERT INTO pages (key, counted_at, rows_read, numbers) VALUES ('another', ?, ?, '{}')").bind(at, rows).run();
const active = (name: string) => seed([{ install: name, name: "app_started", day: TODAY }]);
const countEvents = async (db: Reader) => (await db.batch<{ n: number }>([db.prepare("SELECT COUNT(*) AS n FROM events")]))[0].results[0].n;

describe("the numbers of a page", () => {
  const read = (now: number, key = "overview") => kept(env.DB, key, now, countEvents);

  it("are kept for an hour with the time they were counted, then counted anew", async () => {
    await active("a");
    expect(await read(NOON)).toEqual({ numbers: 1, countedAt: NOON });
    await active("b");
    expect(await read(NOON + KEPT_MS - 1)).toEqual({ numbers: 1, countedAt: NOON });
    expect(await read(NOON + KEPT_MS)).toEqual({ numbers: 2, countedAt: NOON + KEPT_MS });
    expect(KEPT_MS).toBe(HOUR);
  });

  it("are kept apart for each key", async () => {
    await read(NOON);
    await active("a");
    expect(await read(NOON + 1, "errors")).toEqual({ numbers: 1, countedAt: NOON + 1 });
  });

  it("are not counted anew once the pages have read their rows of the UTC day, however old they are", async () => {
    await read(NOON);
    await active("a");
    await spend(DAY_ROWS, NOON);
    expect(await read(NOON + 5 * HOUR)).toEqual({ numbers: 0, countedAt: NOON });
    expect(await read(NOON + 12 * HOUR)).toEqual({ numbers: 1, countedAt: NOON + 12 * HOUR });
  });

  it("are counted while one row of the day is left, and there are none for a page never counted after that", async () => {
    await spend(DAY_ROWS - 1, NOON);
    expect(await read(NOON)).not.toBeNull();
    await spend(1, NOON);
    expect(await read(NOON, "errors")).toBeNull();
  });

  it("write down the rows that counting them read", async () => {
    await seed(Array.from({ length: 40 }, (_, i) => ({ install: `i${i}`, name: "app_started", day: TODAY })));
    await read(NOON);
    const row = await env.DB.prepare("SELECT rows_read FROM pages").first<{ rows_read: number }>();
    expect(row?.rows_read).toBeGreaterThanOrEqual(40);
  });

  it("are shown even when they could not be kept", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const db = { prepare: (sql: string) => env.DB.prepare(sql.replace("INSERT INTO pages", "INSERT INTO nowhere")), batch: env.DB.batch.bind(env.DB) };
    expect(await kept(db as unknown as D1Database, "overview", NOON, countEvents)).toEqual({ numbers: 0, countedAt: NOON });
    expect(error).toHaveBeenCalledOnce();
    error.mockRestore();
  });
});

describe("a dashboard page", () => {
  const page = (section: Section, query: string, now = NOON, vars: Partial<Env> = {}) =>
    renderDashboard({ ...env, ...vars }, new URL(`https://stats.calmcalendar.co.uk/dashboard?${query}`), section, now);
  const rows = async () => (await env.DB.prepare("SELECT COUNT(*) AS n FROM pages").first<{ n: number }>())?.n;

  it.each<Section>(["overview", "errors", "service", "look"])("is the same from the kept numbers: %s", async (section) => {
    await active("a");
    const counted = await page(section, "period=7");
    expect(counted).toContain(TODAY);
    await active("b");
    expect(await page(section, "period=7", NOON + 1)).toBe(counted);
    expect(await rows()).toBe(1);
  });

  it("says when its numbers were counted, in the language of the page", async () => {
    expect(await page("overview", "lang=en")).toContain("Counted on 30.11.2026 at 12:00 UTC");
    expect(await page("overview", "lang=ru", NOON + HOUR / 2)).toContain("Посчитано 30.11.2026 в 12:00 UTC");
    expect(await rows()).toBe(1);
  });

  it("has numbers of its own for each section, period and version", async () => {
    for (const query of ["period=7", "period=30", "period=30&version=0.19.0", "period=30&version=0.19.1"]) await page("errors", query);
    await page("overview", "period=30&version=0.19.1");
    await page("overview", "period=30");
    expect(await rows()).toBe(5);
  });

  it("does not read the numbers another build of the Worker kept", async () => {
    await page("overview", "", NOON, { BUILD: { id: "one", tag: "", timestamp: "" } });
    await page("overview", "", NOON, { BUILD: { id: "two", tag: "", timestamp: "" } });
    expect(await rows()).toBe(2);
  });

  it("is none when the rows of the day are spent and it was never counted", async () => {
    await spend(DAY_ROWS, NOON);
    expect(await page("overview", "")).toBeNull();
  });
});

describe("the daily clean-up of the kept pages", () => {
  it("keeps those of yesterday and today", async () => {
    const midnight = Date.parse(`${TODAY}T00:00:00Z`);
    for (const at of [midnight - 24 * HOUR - 1, midnight - 24 * HOUR, midnight]) await spend(1, at);
    const controller = { cron: "17 3 * * *", scheduledTime: midnight + 3 * HOUR, noRetry: () => {} };
    await worker.scheduled(controller, { ...env, EMAIL: undefined });
    const { results } = await env.DB.prepare("SELECT counted_at FROM pages ORDER BY counted_at").all<{ counted_at: number }>();
    expect(results.map((r) => r.counted_at)).toEqual([midnight - 24 * HOUR, midnight]);
  });
});

describe("the funnel of the overview", () => {
  it("reads rows in proportion to the new installs, not to their square", async () => {
    const installs = 300;
    await seed(
      Array.from({ length: installs }, (_, i) => ["first_launch", "sign_in_started", "sign_in_ok"].map((name) => ({ install: `i${i}`, name, day: TODAY }))).flat(),
    );
    let read: number[] = [];
    const db: Reader = {
      prepare: (sql) => env.DB.prepare(sql),
      batch: async <T>(statements: D1PreparedStatement[]) => {
        const results = await env.DB.batch<T>(statements);
        read = results.map((r) => r.meta.rows_read);
        return results;
      },
    };
    await loadOverview(db, TODAY, "7");
    expect(Math.max(...read)).toBeLessThan(20 * installs);
  });
});

import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderDashboard } from "../src/dashboard";
import worker from "../src/index";
import { DAY_ROWS, KEPT_MS, kept, type Reader, RESERVED_ROWS } from "../src/kept";
import { loadErrors } from "../src/queries/errors";
import { loadLook } from "../src/queries/look";
import { loadOverview } from "../src/queries/overview";
import { loadService } from "../src/queries/service";
import type { Section } from "../src/sections";
import { seed, seedFiveInstalls, TODAY } from "./seed";

const NOON = Date.parse(`${TODAY}T12:00:00Z`);
const HOUR = 60 * 60 * 1000;

beforeEach(async () => {
  await env.DB.batch(["events", "install_days", "usage", "rejections", "pages"].map((table) => env.DB.prepare(`DELETE FROM ${table}`)));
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

  const spent = async () => (await env.DB.prepare("SELECT SUM(rows_read) AS rows FROM pages").first<{ rows: number }>())?.rows;

  it("are shown even when they could not be kept, and the rows stay spent", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const db: Reader = { prepare: (sql) => env.DB.prepare(sql.replace("UPDATE pages", "UPDATE nowhere")), batch: env.DB.batch.bind(env.DB) };
    expect(await kept(db, "overview", NOON, countEvents)).toEqual({ numbers: 0, countedAt: NOON });
    expect(error).toHaveBeenCalledOnce();
    expect(await spent()).toBe(RESERVED_ROWS);
    error.mockRestore();
  });

  it("write down the rows read even when the numbers could not be kept", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await active("a");
    const db: Reader = { prepare: (sql) => env.DB.prepare(sql.replace("SET numbers", "SET nothing")), batch: env.DB.batch.bind(env.DB) };
    expect(await kept(db, "overview", NOON, countEvents)).toEqual({ numbers: 1, countedAt: NOON });
    expect(await spent()).toBeLessThan(10);
    error.mockRestore();
  });

  it("leave the rows spent when the count failed, and the numbers before it shown", async () => {
    await read(NOON);
    const failing = () => kept(env.DB, "overview", NOON + KEPT_MS, () => Promise.reject(new Error("D1 is away")));
    for (let spentOn = 0; spentOn < DAY_ROWS / RESERVED_ROWS; spentOn++) await expect(failing()).rejects.toThrow("D1 is away");
    expect(await failing()).toEqual({ numbers: 0, countedAt: NOON });
  });

  it("are counted once by visits at the same moment when the day has room for one", async () => {
    await spend(DAY_ROWS - 1, NOON);
    let counts = 0;
    const visits = await Promise.all(Array.from({ length: 8 }, () => kept(env.DB, "overview", NOON, async () => ++counts)));
    expect(counts).toBe(1);
    expect(visits.filter((visit) => visit !== null)).toHaveLength(1);
  });

  it("are not counted when the rows could not be reserved", async () => {
    const db: Reader = { prepare: (sql) => env.DB.prepare(sql.replace("INSERT INTO pages", "INSERT INTO nowhere")), batch: env.DB.batch.bind(env.DB) };
    const count = vi.fn(countEvents);
    await expect(kept(db, "overview", NOON, count)).rejects.toThrow();
    expect(count).not.toHaveBeenCalled();
  });

  it("come out of JSON as they went in, on every page", async () => {
    await seedFiveInstalls();
    const error = { op: "events_list", kind: "google", status: "500", reason: "backend" };
    await seed([
      { install: "A", name: "error", day: TODAY, props: { ...error, count: "3", cause: "timeout", place: "a.ts:1" }, version: "0.19.1" },
      { install: "B", name: "error", day: TODAY, props: error },
      { install: "C", name: "panic", day: TODAY, props: { place: "main.rs:1", count: "1" } },
      { install: "D", name: "stats_off", day: TODAY, props: { where: "settings" } },
      { install: "E", name: "look", day: TODAY, props: { style: "calm", palette: "sage", theme: "dark", sounds: "on", widget: "full" } },
    ]);
    for (const period of ["7", "30", "all"] as const) {
      const pages = [loadOverview(env.DB, TODAY, period), loadErrors(env.DB, TODAY, period, null), loadService(env.DB, TODAY, period), loadLook(env.DB, TODAY, period)];
      for (const numbers of await Promise.all<unknown>(pages)) expect(JSON.parse(JSON.stringify(numbers))).toStrictEqual(numbers);
    }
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

  it("never shows the numbers of another UTC day as today's", async () => {
    const lateEvening = NOON + 11.8 * HOUR;
    await page("service", "", lateEvening);
    expect(await page("service", "", lateEvening + HOUR / 2)).toContain("01.12.2026");
    await spend(DAY_ROWS, NOON + 24 * HOUR);
    await page("overview", "", NOON);
    expect(await page("overview", "", NOON + 24 * HOUR)).toBeNull();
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
  it("counts the same as a plain pass over random events", async () => {
    let state = 11;
    const random = (below: number) => (state = (state * 48_271) % 2_147_483_647) % below;
    const names = ["first_launch", "sign_in_started", "sign_in_ok", "event_created", "app_started", "stats_off"];
    const days = Array.from({ length: 16 }, (_, i) => `2026-11-${15 + i}`);
    const events = Array.from({ length: 250 }, () => ({ install: `i${random(60)}`, name: names[random(names.length)], day: days[random(days.length)] }));
    await seed(events);
    const having = (name: string, from: string, to: string) => new Set(events.filter((e) => e.name === name && e.day >= from && e.day <= to).map((e) => e.install));
    const funnel = (from: string, to: string) => {
      const launched = having("first_launch", from, to);
      const reached = (name: string) => [...having(name, "", to)].filter((install) => launched.has(install)).length;
      const active = new Set(events.filter((e) => e.name !== "stats_off" && e.day >= from && e.day <= to).map((e) => e.install)).size;
      return { active, launched: launched.size, started: reached("sign_in_started"), signedIn: reached("sign_in_ok"), created: reached("event_created") };
    };
    const { summary, previous } = await loadOverview(env.DB, TODAY, "7");
    expect(summary).toMatchObject(funnel("2026-11-24", "2026-11-30"));
    expect(previous).toMatchObject(funnel("2026-11-17", "2026-11-23"));
  });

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

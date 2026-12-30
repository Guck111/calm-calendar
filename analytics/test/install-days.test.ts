import { env } from "cloudflare:workers";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import { loadOverview } from "../src/queries/overview";
import { INSTALL, NOW } from "./batch";
import { countInstallDays, seed, TODAY } from "./seed";
import { sign, TEST_KEY } from "./sign";

const DAY_MS = 24 * 60 * 60 * 1000;
const OTHER = "7a1d2c3b-4e5f-4a6b-9c8d-0e1f2a3b4c5d";

interface Sent {
  name?: string;
  at: number;
  version?: string;
  pkg?: string;
}

async function send(events: Sent[], country = "PL", install = INSTALL, db: D1Database = env.DB): Promise<Response> {
  const body = JSON.stringify({ installId: install, events: events.map((e) => ({ name: "app_started", version: "0.21.0", lang: "en", os: "10.0.26100", pkg: "store", ...(e.name === "stats_off" ? { props: { where: "settings" } } : {}), ...e })) });
  const request = new Request<unknown, IncomingRequestCfProperties>("https://stats.calmcalendar.co.uk/v1/events", {
    method: "POST",
    headers: { "x-calm-signature": await sign(TEST_KEY, body) },
    body,
    cf: { country } as unknown as IncomingRequestCfProperties,
  });
  return worker.fetch(request, { ...env, DB: db });
}

const rows = async () => (await env.DB.prepare("SELECT * FROM install_days ORDER BY day, install_id, version, pkg").all()).results;

beforeAll(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});

afterAll(() => {
  vi.useRealTimers();
});

beforeEach(async () => {
  await env.DB.batch(["events", "install_days", "usage", "rejections"].map((table) => env.DB.prepare(`DELETE FROM ${table}`)));
});

describe("the days of an install", () => {
  it("are one row a day, version and package, with the first event and the last country", async () => {
    await send([{ at: NOW - 3000 }, { at: NOW - 5000 }, { at: NOW - 1000, version: "0.21.1" }], "PL");
    await send([{ at: NOW - 2000 }], "DE");
    await send([{ at: NOW - 4000 }], "FR");
    expect(await rows()).toEqual([
      { day: TODAY, install_id: INSTALL, version: "0.21.0", pkg: "store", first_at: NOW - 5000, active_at: NOW - 2000, country: "DE" },
      { day: TODAY, install_id: INSTALL, version: "0.21.1", pkg: "store", first_at: NOW - 1000, active_at: NOW - 1000, country: "PL" },
    ]);
  });

  it("do not take an install that only turned statistics off for active", async () => {
    await send([{ name: "stats_off", at: NOW - 1000 }]);
    expect(await rows()).toMatchObject([{ first_at: NOW - 1000, active_at: null, country: null }]);
    await send([{ at: NOW - 2000 }], "DE");
    expect(await rows()).toMatchObject([{ first_at: NOW - 2000, active_at: NOW - 2000, country: "DE" }]);
  });

  it("are the same as counted from the events, whatever came, twice or late", async () => {
    let state = 5;
    const random = (below: number) => (state = (state * 48_271) % 2_147_483_647) % below;
    const pick = <T>(values: T[]) => values[random(values.length)];
    for (let i = 0; i < 120; i++) {
      const events = Array.from({ length: 1 + random(6) }, () => ({ name: pick(["app_started", "sign_in_ok", "stats_off"]), at: random(2) ? NOW - random(4 * DAY_MS) : NOW - random(8) * (DAY_MS / 2), version: pick(["0.20.0", "0.21.0"]), pkg: pick(["store", "store", "installer"]) }));
      const country = pick(["PL", "DE", "unknown"]);
      const install = pick([INSTALL, OTHER]);
      expect((await send(events, country, install)).status).toBe(200);
      if (random(3) === 0) await send(events, country, install);
    }
    const written = await rows();
    await countInstallDays();
    expect(await rows()).toEqual(written);
    expect(written.length).toBeGreaterThan(10);
  });

  it("keep the version of an event that came first, as the events do", async () => {
    await send([{ at: NOW - 1000, version: "0.20.0" }]);
    await send([{ at: NOW - 1000, version: "0.21.0" }]);
    expect((await rows()).map((r) => r.version)).toEqual(["0.20.0"]);
  });

  it("are written with the events or not at all", async () => {
    const db = { prepare: (sql: string) => env.DB.prepare(sql.replace("INTO install_days", "INTO nowhere")), batch: env.DB.batch.bind(env.DB) } as unknown as D1Database;
    await expect(send([{ at: NOW - 1000 }], "PL", INSTALL, db)).rejects.toThrow();
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM events").first<{ n: number }>())?.n).toBe(0);
  });

  it("are deleted with the events after 13 months", async () => {
    await seed([{ install: "a", name: "app_started", day: "2025-10-29" }, { install: "a", name: "app_started", day: "2025-10-30" }]);
    await worker.scheduled({ cron: "17 3 * * *", scheduledTime: NOW, noRetry: () => {} }, { ...env, EMAIL: undefined });
    expect((await rows()).map((r) => r.day)).toEqual(["2025-10-30"]);
  });
});

describe("the overview", () => {
  async function mostRead(): Promise<number> {
    const read: number[] = [];
    const batch = async <T>(statements: D1PreparedStatement[]) => {
      const results = await env.DB.batch<T>(statements);
      read.push(...results.map((r) => r.meta.rows_read));
      return results;
    };
    await loadOverview({ prepare: (sql) => env.DB.prepare(sql), batch }, TODAY, "30");
    return Math.max(...read);
  }

  it("does not read every event of the active installs", async () => {
    const events = 3000;
    await seed(Array.from({ length: events }, (_, i) => ({ install: `i${i % 100}`, name: "alert_shown", day: TODAY, version: "0.21.0" })));
    expect(await mostRead()).toBeLessThan(events / 2);
  });

  it("reads rows in proportion to the installs that use tasks, not to their square", async () => {
    const installs = 300;
    const names = ["tasks_state", "task_created"];
    await seed(Array.from({ length: installs }, (_, i) => names.map((name) => ({ install: `i${i}`, name, day: TODAY, version: "0.21.0", props: { open: "few" } }))).flat());
    expect(await mostRead()).toBeLessThan(20 * installs);
  });
});

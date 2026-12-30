import { createScheduledController } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import { LIMITS } from "../src/limits";
import { INSTALL, NOW } from "./batch";
import { sign, TEST_KEY } from "./sign";

const TODAY = "2026-11-30";
const OTHER = "7a1d2c3b-4e5f-4a6b-9c8d-0e1f2a3b4c5d";

const events = (count: number, from = 1) =>
  Array.from({ length: count }, (_, i) => ({ name: "app_started", at: NOW - from - i, version: "0.16.0", lang: "en", os: "10.0.26100", pkg: "store" }));

async function send(installId: string, batch: unknown[]): Promise<Response> {
  const body = JSON.stringify({ installId, events: batch });
  const request = new Request<unknown, IncomingRequestCfProperties>("https://stats.calmcalendar.co.uk/v1/events", {
    method: "POST",
    headers: { "content-type": "application/json", "x-calm-signature": await sign(TEST_KEY, body) },
    body,
  });
  return worker.fetch(request, env);
}

async function used(day = TODAY): Promise<Record<string, number>> {
  const { results } = await env.DB.prepare("SELECT install_id, events FROM usage WHERE day = ? ORDER BY install_id").bind(day).all<{ install_id: string; events: number }>();
  return Object.fromEntries(results.map((r) => [r.install_id, r.events]));
}

async function already(counts: Record<string, number>, day = TODAY): Promise<void> {
  const insert = env.DB.prepare("INSERT INTO usage (day, install_id, events) VALUES (?, ?, ?)");
  await env.DB.batch(Object.entries(counts).map(([key, n]) => insert.bind(day, key, n)));
}

const stored = async () => (await env.DB.prepare("SELECT COUNT(*) AS n FROM events").first<{ n: number }>())?.n;

beforeAll(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});

afterAll(() => {
  vi.useRealTimers();
});

beforeEach(async () => {
  await env.DB.batch([env.DB.prepare("DELETE FROM events"), env.DB.prepare("DELETE FROM install_days"), env.DB.prepare("DELETE FROM usage")]);
});

const INDEXES_ON_EVENTS = /CREATE (UNIQUE )?INDEX (IF NOT EXISTS )?\w+ ON events\b|UNIQUE \(install_id, name, at\)/g;
const INDEXES_ON_INSTALL_DAYS = /CREATE (UNIQUE )?INDEX (IF NOT EXISTS )?\w+ ON install_days\b/g;

describe("daily limits", () => {
  it("find every form of an index on events in the migrations", () => {
    const forms = ["CREATE INDEX a ON events (day)", "CREATE UNIQUE INDEX b ON events (at)", "CREATE INDEX IF NOT EXISTS c ON events (name)", "CREATE UNIQUE INDEX IF NOT EXISTS d ON events (os)", "UNIQUE (install_id, name, at)"];
    expect(forms.join("\n").match(INDEXES_ON_EVENTS)).toHaveLength(forms.length);
    expect("CREATE INDEX e ON events_old (day)".match(INDEXES_ON_EVENTS)).toBeNull();
  });

  it("fit the free plan of the database even when every batch carries one event", () => {
    // an event is a written row of the table and one of each of its indexes, a batch up to three counter rows.
    // An event may also be the first of its install that day: a row of install_days and its indexes
    const migrations = Object.values(import.meta.glob<string>("../migrations/*.sql", { query: "?raw", import: "default", eager: true }));
    const indexes = migrations.join("\n").match(INDEXES_ON_EVENTS) ?? [];
    const installDays = 1 + (migrations.join("\n").match(INDEXES_ON_INSTALL_DAYS) ?? []).length;
    expect(indexes.length).toBeGreaterThanOrEqual(2);
    expect(LIMITS.dayEvents * (1 + indexes.length + 3 + installDays)).toBeLessThanOrEqual(90_000);
  });

  it("count every accepted batch against the install and the day", async () => {
    await send(INSTALL, events(2));
    await send(INSTALL, events(3, 100));
    await send(OTHER, events(1));
    expect(await used()).toEqual({ "*": 6, "+": 2, [INSTALL]: 5, [OTHER]: 1 });
    expect(await stored()).toBe(6);
  });

  it("count a batch once when storing it failed and the app sent it again", async () => {
    await env.DB.exec("ALTER TABLE events RENAME TO events_away");
    try {
      await expect(send(INSTALL, events(2))).rejects.toThrow();
    } finally {
      await env.DB.exec("ALTER TABLE events_away RENAME TO events");
    }
    await send(INSTALL, events(2));
    expect(await used()).toEqual({ "*": 2, "+": 1, [INSTALL]: 2 });
    expect(await stored()).toBe(2);
  });

  it("drop what an install sends above its share of the day, and leave the others alone", async () => {
    await already({ [INSTALL]: LIMITS.installEvents - 2, "*": LIMITS.installEvents - 2, "+": 1 });
    const fits = await send(INSTALL, events(2));
    expect(await fits.json()).toEqual({ accepted: 2 });
    const over = await send(INSTALL, events(1, 50));
    expect(over.status).toBe(200);
    expect(await over.json()).toEqual({ accepted: 0 });
    expect(await stored()).toBe(2);
    expect((await used())[INSTALL]).toBe(LIMITS.installEvents);
    expect(await (await send(OTHER, events(1))).json()).toEqual({ accepted: 1 });
  });

  it("refuse a batch that does not fit into what is left for the install, whole", async () => {
    await already({ [INSTALL]: LIMITS.installEvents - 1, "*": LIMITS.installEvents - 1, "+": 1 });
    expect(await (await send(INSTALL, events(2))).json()).toEqual({ accepted: 0 });
    expect(await stored()).toBe(0);
    expect((await used())[INSTALL]).toBe(LIMITS.installEvents - 1);
  });

  it("answer 429 and write nothing once the day is full, so the apps keep their events for tomorrow", async () => {
    await already({ "*": LIMITS.dayEvents - 1, "+": 10 });
    const response = await send(INSTALL, events(2));
    expect(response.status).toBe(429);
    expect(await response.json()).toEqual({ error: "daily_limit" });
    expect(await stored()).toBe(0);
    expect(await used()).toEqual({ "*": LIMITS.dayEvents - 1, "+": 10 });
    // the last event that still fits is taken
    expect((await send(INSTALL, events(1))).status).toBe(200);
    expect((await used())["*"]).toBe(LIMITS.dayEvents);
  });

  it("answer 429 to installs not seen today once enough installs were, and still take those already seen", async () => {
    await already({ "*": 500, "+": LIMITS.dayInstalls, [INSTALL]: 1 });
    expect((await send(OTHER, events(1))).status).toBe(429);
    expect(await stored()).toBe(0);
    expect((await send(INSTALL, events(1))).status).toBe(200);
    expect(await used()).toEqual({ "*": 501, "+": LIMITS.dayInstalls, [INSTALL]: 2 });
  });

  it("take the last install that fits into the day", async () => {
    await already({ "*": 500, "+": LIMITS.dayInstalls - 1 });
    expect((await send(OTHER, events(1))).status).toBe(200);
    expect((await used())["+"]).toBe(LIMITS.dayInstalls);
  });

  it("start every UTC day from zero", async () => {
    await already({ "*": LIMITS.dayEvents, "+": LIMITS.dayInstalls, [INSTALL]: LIMITS.installEvents }, "2026-11-29");
    expect(await (await send(INSTALL, events(1))).json()).toEqual({ accepted: 1 });
    expect(await used()).toEqual({ "*": 1, "+": 1, [INSTALL]: 1 });
  });

  it("count a batch with nothing valid in it like any other, so its counted losses stay within the limits", async () => {
    const response = await send(INSTALL, [{ name: "not_on_the_list" }]);
    expect(await response.json()).toEqual({ accepted: 0 });
    expect(await used()).toEqual({ "*": 1, "+": 1, [INSTALL]: 1 });
    expect(await stored()).toBe(0);
  });

  it("the daily clean-up keeps the counters of today and yesterday only", async () => {
    await already({ "*": 5 }, "2026-11-28");
    await already({ "*": 6 }, "2026-11-29");
    await already({ "*": 7 });
    await worker.scheduled(createScheduledController({ scheduledTime: NOW }), env);
    const { results } = await env.DB.prepare("SELECT day FROM usage ORDER BY day").all<{ day: string }>();
    expect(results.map((r) => r.day)).toEqual(["2026-11-29", "2026-11-30"]);
  });
});

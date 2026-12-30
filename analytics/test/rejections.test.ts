import { createScheduledController } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import { LIMITS } from "../src/limits";
import { markRefusal } from "../src/rejections";
import { sign, TEST_KEY } from "./sign";

const NOW = Date.UTC(2026, 10, 30, 12, 0, 0);
const TODAY = "2026-11-30";
const INSTALL = "3f2b8c1e-9a4d-4e6f-8b2a-1c5d7e9f0a3b";

const event = (over: Record<string, unknown> = {}) => ({
  name: "app_started",
  at: NOW - 1000,
  version: "0.16.0",
  lang: "en",
  os: "10.0.26100",
  pkg: "store",
  ...over,
});

async function send(body: unknown, signed = true): Promise<Response> {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  const signature: Record<string, string> = signed ? { "x-calm-signature": await sign(TEST_KEY, text) } : {};
  const request = new Request<unknown, IncomingRequestCfProperties>("https://stats.calmcalendar.co.uk/v1/events", {
    method: "POST",
    headers: { "content-type": "application/json", ...signature },
    body: text,
  });
  return worker.fetch(request, env);
}

async function rejections(): Promise<Record<string, number>> {
  const { results } = await env.DB.prepare("SELECT day, reason, count FROM rejections ORDER BY day, reason").all<{
    day: string;
    reason: string;
    count: number;
  }>();
  return Object.fromEntries(results.map((r) => [`${r.day} ${r.reason}`, r.count]));
}

const used = async (key: string) =>
  (await env.DB.prepare("SELECT events FROM usage WHERE day = ? AND install_id = ?").bind(TODAY, key).first<{ events: number }>())?.events;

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

describe("events the server leaves out", () => {
  it("are counted by their reason, day by day", async () => {
    const batch = { installId: INSTALL, events: [event(), event({ name: "calendar_opened" }), event({ lang: "russian" })] };
    expect(await (await send(batch)).json()).toEqual({ accepted: 1 });
    expect(await (await send(batch)).json()).toEqual({ accepted: 1 });
    expect(await rejections()).toEqual({ [`${TODAY} name`]: 2, [`${TODAY} lang`]: 2 });
  });

  it("count against the install's share of the day like the events it keeps", async () => {
    await send({ installId: INSTALL, events: [event(), event({ name: "calendar_opened" }), event({ name: "x" })] });
    expect(await used(INSTALL)).toBe(3);
    expect(await used("*")).toBe(3);
  });

  it("are not counted when the request is unsigned or too large", async () => {
    await send({ installId: INSTALL, events: [event({ name: "calendar_opened" })] }, false);
    await send("x".repeat(17 * 1024));
    expect(await rejections()).toEqual({});
  });
});

describe("a batch the server refuses whole", () => {
  it("leaves a mark for the day when it is malformed", async () => {
    expect((await send({ installId: "me@example.com", events: [event()] })).status).toBe(400);
    expect((await send("{not json")).status).toBe(400);
    expect(await rejections()).toEqual({ [`${TODAY} bad_request`]: 1 });
  });

  it("leaves a mark for the day when the install is over its share", async () => {
    await env.DB.prepare("INSERT INTO usage (day, install_id, events) VALUES (?, ?, ?), (?, '*', ?), (?, '+', 1)")
      .bind(TODAY, INSTALL, LIMITS.installEvents, TODAY, LIMITS.installEvents, TODAY)
      .run();
    expect(await (await send({ installId: INSTALL, events: [event(), event({ name: "x" })] })).json()).toEqual({ accepted: 0 });
    expect(await (await send({ installId: INSTALL, events: [event()] })).json()).toEqual({ accepted: 0 });
    expect(await rejections()).toEqual({ [`${TODAY} install_full`]: 1 });
  });

  it("leaves a mark for the day when the day is full", async () => {
    await env.DB.prepare("INSERT INTO usage (day, install_id, events) VALUES (?, '*', ?)").bind(TODAY, LIMITS.dayEvents).run();
    expect((await send({ installId: INSTALL, events: [event(), event({ name: "x" })] })).status).toBe(429);
    expect((await send({ installId: INSTALL, events: [event()] })).status).toBe(429);
    expect(await rejections()).toEqual({ [`${TODAY} day_full`]: 1 });
  });

  it("gets the same answer when the mark cannot be written", async () => {
    const broken = { ...env, DB: { prepare: () => { throw new Error("no such table: rejections"); } } as unknown as D1Database };
    const request = new Request<unknown, IncomingRequestCfProperties>("https://stats.calmcalendar.co.uk/v1/events", {
      method: "POST",
      headers: { "content-type": "application/json", "x-calm-signature": await sign(TEST_KEY, "{not json") },
      body: "{not json",
    });
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await worker.fetch(request, broken)).status).toBe(400);
    expect(quiet).toHaveBeenCalledOnce();
    quiet.mockRestore();
  });

  it("writes nothing to the database once the day has its mark", async () => {
    expect((await markRefusal(env.DB, TODAY, "day_full")).meta.rows_written).toBeGreaterThan(0);
    expect((await markRefusal(env.DB, TODAY, "day_full")).meta.rows_written).toBe(0);
  });
});

describe("daily clean-up of the counts", () => {
  it("keeps 13 months like the events", async () => {
    const insert = env.DB.prepare("INSERT INTO rejections (day, reason, count) VALUES (?, 'name', 1)");
    await env.DB.batch(["2025-10-29", "2025-10-30", TODAY].map((day) => insert.bind(day)));
    await worker.scheduled(createScheduledController({ scheduledTime: NOW }), env);
    expect(Object.keys(await rejections())).toEqual(["2025-10-30 name", `${TODAY} name`]);
  });
});

import { waitUntil } from "cloudflare:workers";
import { hasAccess } from "./access";
import { ALERTS_CRON, checkAlerts, forgetOldAlerts } from "./alerts";
import { renderDashboard, sectionOf } from "./dashboard";
import type { Section } from "./sections";
import { sendDigest } from "./digest";
import { type Batch, parseBatch, retentionCutoff } from "./events";
import { writeInstallDays } from "./install-days";
import { forgetOldPages } from "./kept";
import { reserve } from "./limits";
import { countRejected, markRefusal, type Refusal } from "./rejections";
import { verifySignature } from "./signature";
import { parseLang, TEXTS } from "./texts";

const MAX_BODY_BYTES = 16 * 1024;
const COUNTRY = /^[A-Z]{2}$/;
const DAY_MS = 24 * 60 * 60 * 1000;

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status });
}

function utcDay(time: number): string {
  return new Date(time).toISOString().slice(0, 10);
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** Only the country code is taken from the request: the IP address and the headers are never read */
function countryOf(request: Request): string | null {
  const country = request.cf?.country;
  return typeof country === "string" && COUNTRY.test(country) ? country : null;
}

/** The events go in one batch with their counts against the limits: a batch that fails is not counted */
async function store(db: D1Database, batch: Batch, counts: D1PreparedStatement[], country: string | null, today: string): Promise<void> {
  // an error or a crash is sent again with the time of its first occurrence that day and a higher count: only the
  // count changes. The look and the tasks of the day are sent again with their first time when they changed while
  // on their way. Any other event that arrives twice is stored once
  const insert = db.prepare(
    `INSERT INTO events (install_id, name, day, at, version, lang, os, pkg, country, props_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (install_id, name, at) DO UPDATE SET props_json = excluded.props_json
     WHERE events.name IN ('look', 'tasks_state')
       OR (json_remove(excluded.props_json, '$.count') = json_remove(events.props_json, '$.count')
         AND CAST(json_extract(excluded.props_json, '$.count') AS INTEGER) > CAST(json_extract(events.props_json, '$.count') AS INTEGER))`,
  );
  const writes = batch.events.map((e) => insert.bind(batch.installId, e.name, e.day, e.at, e.version, e.lang, e.os, e.pkg, country, e.propsJson));
  await db.batch([...counts, ...writes, ...writeInstallDays(db, batch, country)]);
  await noteRejected(db, today, batch.rejected);
}

/** The events left out are only a statistic: failing to count them does not lose the events kept */
async function noteRejected(db: D1Database, day: string, rejected: Batch["rejected"]): Promise<void> {
  const counts = countRejected(db, day, rejected);
  if (!counts.length) return;
  try {
    await db.batch(counts);
  } catch (error) {
    console.error("statistics: the events left out were not counted", error);
  }
}

/** A refusal is only a statistic: failing to note it does not change the answer */
async function noteRefusal(db: D1Database, day: string, refusal: Refusal): Promise<void> {
  try {
    await markRefusal(db, day, refusal);
  } catch (error) {
    console.error("statistics: a refused batch was not noted", error);
  }
}

/** The bytes of the body, or null when it is over the limit. A body that declares its size is refused without being
 *  read; one that does not is read only up to the limit, and the rest is not taken */
async function readBody(request: Request): Promise<Uint8Array | null> {
  if (Number(request.headers.get("content-length")) > MAX_BODY_BYTES) return null;
  const body = new Uint8Array(MAX_BODY_BYTES);
  if (!request.body) return body.subarray(0, 0);
  const reader = request.body.getReader();
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return body.subarray(0, size);
    if (size + value.byteLength > MAX_BODY_BYTES) {
      await reader.cancel();
      return null;
    }
    body.set(value, size);
    size += value.byteLength;
  }
}

async function ingest(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST") {
    return new Response(null, { status: 405, headers: { allow: "POST" } });
  }
  const body = await readBody(request);
  if (body === null) return json({ error: "too_large" }, 413);
  // before anything is parsed or the database is touched: an unsigned request costs nothing
  if (!(await verifySignature(env.STATS_KEY, body, request.headers.get("x-calm-signature")))) return json({ error: "unsigned" }, 401);
  const today = utcDay(Date.now());
  const batch = parseBatch(parseJson(new TextDecoder().decode(body)), Date.now());
  if (!batch) {
    await noteRefusal(env.DB, today, "bad_request");
    return json({ error: "bad_request" }, 400);
  }
  // the events left out count too: otherwise a batch of them would make the server write without a limit
  const sent = batch.events.length + Object.values(batch.rejected).reduce((sum, count) => sum + count, 0);
  const { verdict, counts } = await reserve(env.DB, batch.installId, sent, today);
  // the app keeps the batch and tries again later: tomorrow there is room
  if (verdict === "day_full") {
    await noteRefusal(env.DB, today, "day_full");
    return json({ error: "daily_limit" }, 429);
  }
  // more than an app ever sends in a day: the batch is not wanted back
  if (verdict === "install_full") {
    await noteRefusal(env.DB, today, "install_full");
    return json({ accepted: 0 });
  }
  await store(env.DB, batch, counts, countryOf(request), today);
  return json({ accepted: batch.events.length });
}

async function dashboard(request: Request, env: Env, section: Section): Promise<Response> {
  if (request.method !== "GET") {
    return new Response(null, { status: 405, headers: { allow: "GET" } });
  }
  if (!(await hasAccess(request, env))) return new Response(null, { status: 403 });
  const url = new URL(request.url);
  const rendering = renderDashboard(env, url, section, Date.now());
  // a visitor who leaves or reloads does not cut the count short: its rows would be spent for nothing
  waitUntil(rendering);
  const html = await rendering;
  if (html === null) {
    const { spent } = TEXTS[parseLang(url.searchParams.get("lang"))];
    return new Response(spent, { status: 503, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
  }
  return new Response(html, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
}

export default {
  async fetch(request, env): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname === "/v1/events") return ingest(request, env);
    const section = sectionOf(pathname);
    if (section) return dashboard(request, env, section);
    return new Response(null, { status: 404 });
  },

  async scheduled(controller, env): Promise<void> {
    if (controller.cron === ALERTS_CRON) return checkAlerts(env, controller.scheduledTime);
    const yesterday = utcDay(controller.scheduledTime - DAY_MS);
    try {
      await env.DB.batch([
        env.DB.prepare("DELETE FROM events WHERE day < ?").bind(retentionCutoff(controller.scheduledTime)),
        env.DB.prepare("DELETE FROM install_days WHERE day < ?").bind(retentionCutoff(controller.scheduledTime)),
        env.DB.prepare("DELETE FROM rejections WHERE day < ?").bind(retentionCutoff(controller.scheduledTime)),
        // the counters of the daily limits are of no use after their day
        env.DB.prepare("DELETE FROM usage WHERE day < ?").bind(yesterday),
        forgetOldPages(env.DB, controller.scheduledTime),
        ...forgetOldAlerts(env.DB, controller.scheduledTime),
      ]);
    } catch (error) {
      console.error("statistics: the daily clean-up failed", error);
    }
    try {
      await sendDigest(env, yesterday);
    } catch (error) {
      console.error("statistics: the daily digest was not sent", error);
    }
  },
} satisfies ExportedHandler<Env>;

import { hasAccess } from "./access";
import { renderDashboard } from "./dashboard";
import { type Batch, parseBatch, retentionCutoff } from "./events";
import { loadStats } from "./queries";
import { parseLang } from "./texts";

const MAX_BODY_BYTES = 16 * 1024;
const COUNTRY = /^[A-Z]{2}$/;

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status });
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

async function store(db: D1Database, batch: Batch, country: string | null): Promise<void> {
  if (batch.events.length === 0) return;
  const insert = db.prepare(
    "INSERT OR IGNORE INTO events (install_id, name, day, at, version, lang, os, pkg, country, props_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  );
  await db.batch(
    batch.events.map((e) => insert.bind(batch.installId, e.name, e.day, e.at, e.version, e.lang, e.os, e.pkg, country, e.propsJson)),
  );
}

/** The body as text, or null when it is over the limit. A body that declares its size is refused without being
 *  read; one that does not is read only up to the limit, and the rest is not taken */
async function readBody(request: Request): Promise<string | null> {
  if (Number(request.headers.get("content-length")) > MAX_BODY_BYTES) return null;
  if (!request.body) return "";
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel();
      return null;
    }
    text += decoder.decode(value, { stream: true });
  }
}

async function ingest(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST") {
    return new Response(null, { status: 405, headers: { allow: "POST" } });
  }
  const text = await readBody(request);
  if (text === null) return json({ error: "too_large" }, 413);
  const batch = parseBatch(parseJson(text), Date.now());
  if (!batch) return json({ error: "bad_request" }, 400);
  await store(env.DB, batch, countryOf(request));
  return json({ accepted: batch.events.length });
}

async function dashboard(request: Request, env: Env): Promise<Response> {
  if (request.method !== "GET") {
    return new Response(null, { status: 405, headers: { allow: "GET" } });
  }
  if (!(await hasAccess(request, env))) return new Response(null, { status: 403 });
  const today = new Date().toISOString().slice(0, 10);
  const lang = parseLang(new URL(request.url).searchParams.get("lang"));
  return new Response(renderDashboard(await loadStats(env.DB, today), lang), {
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
  });
}

export default {
  async fetch(request, env): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname === "/v1/events") return ingest(request, env);
    if (pathname === "/dashboard") return dashboard(request, env);
    return new Response(null, { status: 404 });
  },

  async scheduled(controller, env): Promise<void> {
    await env.DB.prepare("DELETE FROM events WHERE day < ?").bind(retentionCutoff(controller.scheduledTime)).run();
  },
} satisfies ExportedHandler<Env>;

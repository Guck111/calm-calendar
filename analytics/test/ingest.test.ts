import { createScheduledController } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { EVENTS, OPTIONAL, retentionCutoff } from "../src/events";
import worker from "../src/index";
import { verifySignature } from "../src/signature";
import { DAY_MS, event, INSTALL, NOW, type Row } from "./batch";
import crashValues from "./crash-values.json";
import { sign, TEST_KEY } from "./sign";

type Init = {
  method?: string;
  path?: string;
  country?: string;
  headers?: Record<string, string>;
  /** the key the body is signed with; null: no signature at all */
  key?: string | null;
  vars?: Partial<Env>;
};

/** Sends a batch the way the app does: the body signed with the key of the build */
async function send(body: unknown, init: Init = {}) {
  const method = init.method ?? "POST";
  const text = typeof body === "string" ? body : JSON.stringify(body);
  const key = init.key === undefined ? TEST_KEY : init.key;
  const signature: Record<string, string> = method === "POST" && key !== null ? { "x-calm-signature": await sign(key, text) } : {};
  const request = new Request<unknown, IncomingRequestCfProperties>(`https://stats.calmcalendar.co.uk${init.path ?? "/v1/events"}`, {
    method,
    headers: { "content-type": "application/json", ...signature, ...init.headers },
    body: method === "POST" ? text : undefined,
    cf: { country: init.country ?? "PL" } as IncomingRequestCfProperties,
  });
  return worker.fetch(request, { ...env, ...init.vars });
}

async function rows(): Promise<Row[]> {
  return (await env.DB.prepare("SELECT * FROM events ORDER BY at, name").all<Row>()).results;
}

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

describe("POST /v1/events", () => {
  it("stores every event of a valid batch with the day and the country code", async () => {
    const response = await send({
      installId: INSTALL,
      events: [event({ name: "first_launch", at: NOW - 2000 }), event({ name: "event_created", props: { via: "quick_add" } })],
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ accepted: 2 });
    expect(await rows()).toEqual([
      {
        install_id: INSTALL,
        name: "first_launch",
        day: "2026-11-30",
        at: NOW - 2000,
        version: "0.16.0",
        lang: "ru",
        os: "10.0.26100",
        pkg: "store",
        country: "PL",
        props_json: "{}",
      },
      {
        install_id: INSTALL,
        name: "event_created",
        day: "2026-11-30",
        at: NOW - 1000,
        version: "0.16.0",
        lang: "ru",
        os: "10.0.26100",
        pkg: "store",
        country: "PL",
        props_json: '{"via":"quick_add"}',
      },
    ]);
  });

  it("never stores the IP address or other request headers", async () => {
    await send({ installId: INSTALL, events: [event()] }, { headers: { "cf-connecting-ip": "203.0.113.7", "user-agent": "secret-agent" } });
    const stored = JSON.stringify(await rows());
    expect(stored).not.toContain("203.0.113.7");
    expect(stored).not.toContain("secret-agent");
  });

  it("keeps the country empty when Cloudflare gives no two-letter code", async () => {
    await send({ installId: INSTALL, events: [event()] }, { country: "T1" });
    expect((await rows())[0].country).toBeNull();
  });

  it("stores the events even when the events left out cannot be counted", async () => {
    await env.DB.exec("ALTER TABLE rejections RENAME TO rejections_away");
    try {
      const response = await send({ installId: INSTALL, events: [event({ name: "calendar_opened" }), event({ name: "widget_on" })] });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ accepted: 1 });
      expect((await rows()).map((r) => r.name)).toEqual(["widget_on"]);
    } finally {
      await env.DB.exec("ALTER TABLE rejections_away RENAME TO rejections");
    }
  });

  it("drops events with a name that is not on the list", async () => {
    const response = await send({ installId: INSTALL, events: [event({ name: "calendar_opened" }), event({ name: "widget_on" })] });
    expect(await response.json()).toEqual({ accepted: 1 });
    expect((await rows()).map((r) => r.name)).toEqual(["widget_on"]);
  });

  it("drops props and fields that are not on the list", async () => {
    await send({
      installId: INSTALL,
      email: "me@example.com",
      events: [event({ name: "settings_changed", title: "Dentist", props: { key: "style", value: "paper", email: "me@example.com" } })],
    });
    const [row] = await rows();
    expect(row.props_json).toBe('{"key":"style"}');
    expect(JSON.stringify(row)).not.toContain("example.com");
    expect(JSON.stringify(row)).not.toContain("Dentist");
  });

  it("takes an error only with all four codes from their lists", async () => {
    const codes = { op: "events_list", kind: "google", status: "403", reason: "rateLimitExceeded" };
    const response = await send({
      installId: INSTALL,
      events: [
        event({ name: "error", at: NOW - 3000, props: codes }),
        event({ name: "error", at: NOW - 2000, props: { ...codes, reason: "Rate Limit Exceeded for me@example.com" } }),
        event({ name: "error", at: NOW - 1000, props: { op: "events_list", kind: "network", status: "none" } }),
      ],
    });
    expect(await response.json()).toEqual({ accepted: 1 });
    expect((await rows()).map((r) => r.props_json)).toEqual([JSON.stringify(codes)]);
  });

  it("takes an error with or without its count, cause and place, each checked when it is there", async () => {
    const codes = { op: "settings_save", kind: "other", status: "none", reason: "none" };
    const counted = { ...codes, count: "12", cause: "os_5", place: "src/config.rs:88" };
    const response = await send({
      installId: INSTALL,
      events: [
        event({ name: "error", at: NOW - 5000, props: codes }),
        event({ name: "error", at: NOW - 4000, props: counted }),
        event({ name: "error", at: NOW - 3500, props: { ...codes, cause: "os_17" } }),
        event({ name: "error", at: NOW - 3000, props: { ...codes, cause: "none", place: "none" } }),
        event({ name: "error", at: NOW - 2000, props: { ...counted, cause: "Access is denied. (os error 5)" } }),
        event({ name: "error", at: NOW - 1000, props: { ...counted, place: "C:/Users/me/src/config.rs:88" } }),
        event({ name: "error", at: NOW - 500, props: { ...counted, count: "0" } }),
      ],
    });
    expect(await response.json()).toEqual({ accepted: 4 });
    expect((await rows()).map((r) => r.props_json)).toEqual([
      JSON.stringify(codes),
      JSON.stringify(counted),
      JSON.stringify({ ...codes, cause: "os_17" }),
      JSON.stringify({ ...codes, cause: "none", place: "none" }),
    ]);
  });

  it("lists optional props only among the props of their event", () => {
    for (const [name, keys] of Object.entries(OPTIONAL)) {
      for (const key of keys) expect(Object.keys(EVENTS[name]), `${name}.${key}`).toContain(key);
    }
  });

  it("takes a crash only with all its props: going without some is for an error alone", async () => {
    const response = await send({
      installId: INSTALL,
      events: [
        event({ name: "panic", at: NOW - 3000, props: { place: "src/sync.rs:214" } }),
        event({ name: "panic", at: NOW - 2000, props: { count: "1" } }),
        event({ name: "window_error", at: NOW - 1000, props: { type: "Error", window: "main", frames: "none" } }),
      ],
    });
    expect(await response.json()).toEqual({ accepted: 0 });
    expect(await rows()).toEqual([]);
  });

  describe("free-form place of an error", () => {
    const codes = { op: "settings_save", kind: "other", status: "none", reason: "none" };

    it.each([...crashValues.place.valid, "none"])("takes %j", async (place) => {
      const response = await send({ installId: INSTALL, events: [event({ name: "error", props: { ...codes, place } })] });
      expect(await response.json()).toEqual({ accepted: 1 });
    });

    it.each(crashValues.place.invalid)("drops %j", async (place) => {
      const response = await send({ installId: INSTALL, events: [event({ name: "error", props: { ...codes, place } })] });
      expect(await response.json()).toEqual({ accepted: 0 });
    });
  });

  it("takes stats_off only with where it was turned off", async () => {
    const response = await send({
      installId: INSTALL,
      events: [
        event({ name: "stats_off", at: NOW - 3000, props: { where: "settings" } }),
        event({ name: "stats_off", at: NOW - 2000, props: { where: "notice" } }),
        event({ name: "stats_off", at: NOW - 1500, props: { where: "sign_in" } }),
        event({ name: "stats_off", at: NOW - 1000, props: { where: "tray" } }),
        event({ name: "stats_off", at: NOW - 500 }),
      ],
    });
    expect(await response.json()).toEqual({ accepted: 3 });
  });

  it("takes the events of 0.19.1 that carry no props", async () => {
    const names = ["window_opened", "calendar_loaded", "event_changed", "event_deleted"];
    const response = await send({ installId: INSTALL, events: names.map((name, i) => event({ name, at: NOW - 1000 * (names.length - i) })) });
    expect(await response.json()).toEqual({ accepted: 4 });
    expect((await rows()).map((r) => [r.name, r.props_json])).toEqual(names.map((name) => [name, "{}"]));
  });

  it("takes a click on a notification only with the action from its list", async () => {
    const response = await send({
      installId: INSTALL,
      events: [
        event({ name: "notification_clicked", at: NOW - 4000, props: { action: "open" } }),
        event({ name: "notification_clicked", at: NOW - 3000, props: { action: "join" } }),
        event({ name: "notification_clicked", at: NOW - 2000, props: { action: "snooze" } }),
        event({ name: "notification_clicked", at: NOW - 1000 }),
      ],
    });
    expect(await response.json()).toEqual({ accepted: 2 });
    expect((await rows()).map((r) => r.props_json)).toEqual(['{"action":"open"}', '{"action":"join"}']);
  });

  it("takes app_started with or without autostart and launch, each checked when it is there", async () => {
    const full = { autostart: "on", launch: "startup" };
    const response = await send({
      installId: INSTALL,
      events: [
        event({ at: NOW - 6000 }),
        event({ at: NOW - 5000, props: full }),
        event({ at: NOW - 4000, props: { autostart: "off" } }),
        event({ at: NOW - 3000, props: { launch: "manual" } }),
        event({ at: NOW - 2000, props: { ...full, autostart: "yes" } }),
        event({ at: NOW - 1000, props: { ...full, launch: "tray" } }),
      ],
    });
    expect(await response.json()).toEqual({ accepted: 4 });
    expect((await rows()).map((r) => r.props_json)).toEqual(["{}", JSON.stringify(full), '{"autostart":"off"}', '{"launch":"manual"}']);
  });

  it("takes an unhandled command failure of a window as a window error", async () => {
    const props = { type: "CommandError", window: "main", frames: "index-B1a2.js:1:2345", count: "1" };
    const response = await send({ installId: INSTALL, events: [event({ name: "window_error", props })] });
    expect(await response.json()).toEqual({ accepted: 1 });
  });

  it("takes a panic with the place in our sources and a count", async () => {
    const props = { place: "src/sync.rs:214", count: "3" };
    const response = await send({ installId: INSTALL, events: [event({ name: "panic", props })] });
    expect(await response.json()).toEqual({ accepted: 1 });
    expect((await rows()).map((r) => r.props_json)).toEqual([JSON.stringify(props)]);
  });

  it("takes a window error with its type, window, bundle frames and a count", async () => {
    const props = { type: "TypeError", window: "main", frames: "index-B1a2_c3D.js:1:2345,index-B1a2_c3D.js:1:99", count: "1" };
    const response = await send({ installId: INSTALL, events: [event({ name: "window_error", props })] });
    expect(await response.json()).toEqual({ accepted: 1 });
    expect((await rows()).map((r) => r.props_json)).toEqual([JSON.stringify(props)]);
  });

  const crashProps = (prop: string, value: string): Row =>
    prop === "place"
      ? { name: "panic", props: { place: value, count: "1" } }
      : { name: "window_error", props: { type: "Error", window: "main", frames: "none", count: "1", [prop]: value } };

  describe.each(Object.entries(crashValues))("free-form %s", (prop, { valid, invalid }) => {
    it.each(valid)("takes %j", async (value) => {
      const response = await send({ installId: INSTALL, events: [event(crashProps(prop, value))] });
      expect(await response.json()).toEqual({ accepted: 1 });
    });

    it.each(invalid)("drops %j", async (value) => {
      const response = await send({ installId: INSTALL, events: [event(crashProps(prop, value))] });
      expect(await response.json()).toEqual({ accepted: 0 });
      expect(await rows()).toEqual([]);
    });
  });

  it("takes a window error only from a known window and of a known type", async () => {
    const props = { type: "TypeError", window: "main", frames: "none", count: "1" };
    const response = await send({
      installId: INSTALL,
      events: [
        event({ name: "window_error", at: NOW - 3000, props: { ...props, window: "me@example.com" } }),
        event({ name: "window_error", at: NOW - 2000, props: { ...props, type: "Cannot read properties of undefined" } }),
        event({ name: "window_error", at: NOW - 1000, props }),
      ],
    });
    expect(await response.json()).toEqual({ accepted: 1 });
  });

  it("raises the count of a crash sent again with the same time, and never lowers it", async () => {
    const crash = (count: string) => event({ name: "panic", props: { place: "src/sync.rs:214", count } });
    await send({ installId: INSTALL, events: [crash("1")] });
    await send({ installId: INSTALL, events: [crash("4")] });
    await send({ installId: INSTALL, events: [crash("2")] });
    expect((await rows()).map((r) => r.props_json)).toEqual(['{"place":"src/sync.rs:214","count":"4"}']);
  });

  it("raises the count of an error sent again with the same time", async () => {
    const failure = (count: string) =>
      event({ name: "error", props: { op: "drive_upload", kind: "network", status: "none", reason: "none", count } });
    await send({ installId: INSTALL, events: [failure("1")] });
    await send({ installId: INSTALL, events: [failure("3")] });
    expect((await rows()).map((r) => JSON.parse(String(r.props_json)).count)).toEqual(["3"]);
  });

  it("does not let another crash at the same time take the place of the stored one", async () => {
    await send({ installId: INSTALL, events: [event({ name: "panic", props: { place: "src/sync.rs:214", count: "1" } })] });
    await send({ installId: INSTALL, events: [event({ name: "panic", props: { place: "src/tray.rs:5", count: "2" } })] });
    expect((await rows()).map((r) => r.props_json)).toEqual(['{"place":"src/sync.rs:214","count":"1"}']);
  });

  it("drops an event whose required prop is missing or has an unknown value", async () => {
    const response = await send({
      installId: INSTALL,
      events: [
        event({ name: "sign_in_failed", at: NOW - 3000 }),
        event({ name: "sign_in_failed", at: NOW - 2000, props: { kind: "me@example.com" } }),
        event({ name: "sign_in_failed", at: NOW - 1000, props: { kind: "missing_scope" } }),
      ],
    });
    expect(await response.json()).toEqual({ accepted: 1 });
    expect((await rows()).map((r) => r.props_json)).toEqual(['{"kind":"missing_scope"}']);
  });

  it.each([
    ["version", "0.16.0-beta<script>"],
    ["version", 16],
    ["lang", "russian"],
    ["os", "Windows 11 Pro"],
    ["pkg", "portable"],
    ["at", "yesterday"],
    ["at", NOW - 1000.5],
  ])("drops an event with a wrong %s", async (field, value) => {
    const response = await send({ installId: INSTALL, events: [event({ [field]: value })] });
    expect(await response.json()).toEqual({ accepted: 0 });
    expect(await rows()).toEqual([]);
  });

  it("drops events older than 30 days or more than a day ahead of the server clock", async () => {
    const response = await send({
      installId: INSTALL,
      events: [
        event({ at: NOW - 30 * DAY_MS - 1 }),
        event({ at: NOW - 30 * DAY_MS }),
        event({ at: NOW + DAY_MS }),
        event({ at: NOW + DAY_MS + 1 }),
      ],
    });
    expect(await response.json()).toEqual({ accepted: 2 });
    expect((await rows()).map((r) => r.at)).toEqual([NOW - 30 * DAY_MS, NOW + DAY_MS]);
  });

  it("stores an event once when the same batch arrives twice", async () => {
    const batch = { installId: INSTALL, events: [event()] };
    await send(batch);
    const again = await send(batch);
    expect(again.status).toBe(200);
    expect(await rows()).toHaveLength(1);
  });

  it("takes the look sent again with the same time and other parts, and keeps any other event as it came first", async () => {
    const look = { style: "calm", palette: "violet", theme: "dark", sounds: "on", widget: "full" };
    await send({ installId: INSTALL, events: [event({ name: "look", props: look }), event({ name: "settings_changed", props: { key: "language" } })] });
    await send({
      installId: INSTALL,
      events: [event({ name: "look", props: { ...look, style: "paper" } }), event({ name: "settings_changed", props: { key: "widget" } })],
    });
    expect((await rows()).map((r) => [r.name, JSON.parse(String(r.props_json))])).toEqual([
      ["look", { ...look, style: "paper" }],
      ["settings_changed", { key: "language" }],
    ]);
  });

  it("takes the tasks of the day sent again with the same time and another state", async () => {
    await send({ installId: INSTALL, events: [event({ name: "tasks_state", props: { open: "none", panel: "calendars" } })] });
    await send({ installId: INSTALL, events: [event({ name: "tasks_state", props: { open: "1-9", panel: "tasks" } })] });
    expect((await rows()).map((r) => [r.name, JSON.parse(String(r.props_json))])).toEqual([["tasks_state", { open: "1-9", panel: "tasks" }]]);
  });

  it("accepts a batch of 50 events and refuses 51", async () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => event({ at: NOW - i - 1 }));
    expect((await send({ installId: INSTALL, events: many(50) })).status).toBe(200);
    expect(await rows()).toHaveLength(50);
    expect((await send({ installId: INSTALL, events: many(51) })).status).toBe(400);
    expect(await rows()).toHaveLength(50);
  });

  it.each([
    ["text that is not JSON", "{not json"],
    ["a JSON value that is not an object", "[]"],
    ["null", "null"],
    ["no install id", { events: [event()] }],
    ["an install id that is not a UUID", { installId: "me@example.com", events: [event()] }],
    ["events that are not a list", { installId: INSTALL, events: "app_started" }],
    ["an empty list of events", { installId: INSTALL, events: [] }],
  ])("answers 400 to %s", async (_, body) => {
    const response = await send(body);
    expect(response.status).toBe(400);
    expect(await rows()).toEqual([]);
  });

  it("skips list items that are not objects", async () => {
    const response = await send({ installId: INSTALL, events: [null, "app_started", 5, event()] });
    expect(await response.json()).toEqual({ accepted: 1 });
  });

  it("answers 413 by the declared length alone", async () => {
    const response = await send({ installId: INSTALL, events: [event()] }, { headers: { "content-length": String(16 * 1024 + 1) } });
    expect(response.status).toBe(413);
    expect(await rows()).toEqual([]);
  });

  it("stops reading a body of unknown length once it is over 16 KB", async () => {
    let sent = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += 1;
        if (sent > 1000) controller.close();
        else controller.enqueue(new Uint8Array(1024).fill(120));
      },
    });
    const request = new Request<unknown, IncomingRequestCfProperties>("https://stats.calmcalendar.co.uk/v1/events", {
      method: "POST",
      body: endless,
      headers: { "x-calm-signature": "0".repeat(64) },
    });
    const response = await worker.fetch(request, env);
    expect(response.status).toBe(413);
    // 16 KB and a little more were taken, not the megabyte that was on offer
    expect(sent).toBeLessThan(40);
    expect(await rows()).toEqual([]);
  });

  it("takes a body of exactly 16 KB", async () => {
    const batch = JSON.stringify({ installId: INSTALL, events: [event()] });
    const response = await send(batch + " ".repeat(16 * 1024 - batch.length));
    expect(response.status).toBe(200);
    expect(await rows()).toHaveLength(1);
  });

  it("answers 400 to a signed request with an empty body", async () => {
    expect((await send("")).status).toBe(400);
  });

  it("answers 413 to a body over 16 KB", async () => {
    const response = await send({ installId: INSTALL, events: [event({ props: { via: "x".repeat(16 * 1024) } })] });
    expect(response.status).toBe(413);
    expect(await rows()).toEqual([]);
  });
});

describe("signature of the build", () => {
  const batch = () => ({ installId: INSTALL, events: [event()] });

  it("takes a batch signed with the key of the official build", async () => {
    expect((await send(batch())).status).toBe(200);
    expect(await rows()).toHaveLength(1);
  });

  it.each([
    ["without a signature", { key: null }],
    ["signed with another key", { key: "somebody-else" }],
    ["with a signature that is not hex", { headers: { "x-calm-signature": "z".repeat(64) } }],
    ["with a signature cut short", { headers: { "x-calm-signature": "ab12" } }],
    ["with an empty signature", { headers: { "x-calm-signature": "" } }],
  ] as [string, Init][])("answers 401 to a batch %s and stores nothing", async (_, init) => {
    const response = await send(batch(), init);
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "unsigned" });
    expect(await rows()).toEqual([]);
  });

  it("answers 401 when the body was changed after it was signed", async () => {
    const signed = JSON.stringify(batch());
    const response = await send(signed.replace("app_started", "first_launch"), { headers: { "x-calm-signature": await sign(TEST_KEY, signed) } });
    expect(response.status).toBe(401);
    expect(await rows()).toEqual([]);
  });

  it.each([
    ["no key", { STATS_KEY: undefined }],
    ["an empty key", { STATS_KEY: "" }],
  ])("takes nothing while the server has %s, signed or not", async (_, vars) => {
    expect((await send(batch(), { vars })).status).toBe(401);
    expect((await send(batch(), { vars, key: "undefined" })).status).toBe(401);
    expect((await send(batch(), { vars, key: null })).status).toBe(401);
    expect(await rows()).toEqual([]);
  });

  it("checks the size before the signature and the signature before the content", async () => {
    expect((await send("x".repeat(17 * 1024), { key: null })).status).toBe(413);
    expect((await send("{not json", { key: null })).status).toBe(401);
    expect((await send("{not json")).status).toBe(400);
  });

  it("agrees with the app on the algorithm: HMAC-SHA256 of the body in hex", async () => {
    // the well-known test vector; the app checks the same one (src-tauri/src/telemetry/sender.rs)
    const body = new TextEncoder().encode("The quick brown fox jumps over the lazy dog");
    const mac = "f7bc83f430538424b13298e6aa6fb143ef4d59a14946175997479dbc2d1a3cd8";
    expect(await verifySignature("key", body, mac)).toBe(true);
    expect(await verifySignature("key", body, mac.toUpperCase())).toBe(true);
    expect(await verifySignature("key", body, mac.replace("f7", "f8"))).toBe(false);
    expect(await verifySignature("kez", body, mac)).toBe(false);
    expect(await verifySignature("key", body, null)).toBe(false);
    expect(await verifySignature(undefined, body, mac)).toBe(false);
    expect(await verifySignature(" \n", body, mac)).toBe(false);
    // a secret pasted together with its line break is the same key
    expect(await verifySignature("key\r\n", body, mac)).toBe(true);
  });
});

describe("the Worker", () => {
  it("exports its handlers alone: Cloudflare does not start a Worker whose main module exports anything else", async () => {
    expect(Object.keys(await import("../src/index"))).toEqual(["default"]);
  });
});

describe("other requests", () => {
  it("answers 405 to a GET of the events address", async () => {
    const response = await send(null, { method: "GET" });
    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("POST");
  });

  it("answers 404 to an unknown address", async () => {
    expect((await send({ installId: INSTALL, events: [event()] }, { path: "/v2/events" })).status).toBe(404);
    expect((await send(null, { method: "GET", path: "/" })).status).toBe(404);
    expect(await rows()).toEqual([]);
  });
});

describe("daily clean-up", () => {
  async function seed(day: string, at: number) {
    await env.DB.prepare(
      "INSERT INTO events (install_id, name, day, at, version, lang, os, pkg) VALUES (?, 'app_started', ?, ?, '0.16.0', 'en', '10.0.26100', 'store')",
    )
      .bind(INSTALL, day, at)
      .run();
  }

  it.each([
    ["2026-11-30", "2025-10-30"],
    ["2027-01-15", "2025-12-15"],
    // the day does not exist 13 months earlier: the last day of that month, never a day of the next one
    ["2027-03-31", "2026-02-28"],
    ["2027-03-29", "2026-02-28"],
    ["2029-03-30", "2028-02-29"],
    ["2026-12-31", "2025-11-30"],
  ])("on %s the first day that is kept is %s", (today, kept) => {
    expect(retentionCutoff(Date.parse(`${today}T03:17:00Z`))).toBe(kept);
  });

  it("deletes events older than 13 months and keeps the rest", async () => {
    await seed("2025-10-29", 1);
    await seed("2025-10-30", 2);
    await seed("2026-11-30", 3);
    await worker.scheduled(createScheduledController({ scheduledTime: NOW }), env);
    expect((await rows()).map((r) => r.day)).toEqual(["2025-10-30", "2026-11-30"]);
  });
});

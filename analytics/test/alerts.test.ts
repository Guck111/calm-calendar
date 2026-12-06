import { createScheduledController, env } from "cloudflare:test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import { seed, TODAY } from "./seed";

const YESTERDAY = "2026-11-29";
const NOW = Date.parse(`${TODAY}T14:00:00Z`);
const HOUR = 60 * 60 * 1000;
const EVERY_TEN_MINUTES = "*/10 * * * *";
const DAILY = "17 3 * * *";

const panic = (place: string, count = "1") => ({ place, count });
const failure = (cause: string) => ({ op: "events_list", kind: "network", status: "none", reason: "none", cause, place: "src/google.rs:138" });

const send = vi.fn(async (_message: EmailMessageBuilder) => ({ messageId: "1" }));
const withMail = (extra: Partial<Env> = {}) => ({ ...env, EMAIL: { send } as unknown as SendEmail, DIGEST_TO: "owner@example.com", ...extra });
const check = (at = NOW, extra: Partial<Env> = {}) =>
  worker.scheduled(createScheduledController({ scheduledTime: at, cron: EVERY_TEN_MINUTES }), withMail(extra));
const subjects = () => send.mock.calls.map(([message]) => message.subject);
const texts = () => send.mock.calls.map(([message]) => message.text).join("\n");

const known = async (name: string, signature: Record<string, string>, lastDay: string) => {
  await env.DB.prepare("INSERT INTO signatures (name, signature, last_day) VALUES (?, ?, ?)").bind(name, JSON.stringify(signature), lastDay).run();
};

beforeEach(async () => {
  send.mockReset();
  send.mockImplementation(async () => ({ messageId: "1" }));
  await env.DB.batch(["events", "usage", "rejections", "alerts", "signatures"].map((table) => env.DB.prepare(`DELETE FROM ${table}`)));
});

describe("urgent alerts", () => {
  it("tell at once about a crash not seen in the 30 days before, once", async () => {
    await seed([
      { install: "install-a", name: "panic", day: TODAY, props: panic("src/sync.rs:214", "3") },
      { install: "install-b", name: "panic", day: TODAY, props: panic("src/sync.rs:214", "2") },
    ]);
    await check();
    expect(subjects()).toEqual(["Calm Calendar: новое падение"]);
    expect(texts()).toContain("Падение Rust · src/sync.rs:214: случаев: 5, установок: 2");
    expect(texts()).toContain("https://stats.calmcalendar.co.uk/dashboard");
    expect(texts()).not.toContain("install-");
    await check(NOW + 10 * 60 * 1000);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("tell about a crash that reached the server days after it happened", async () => {
    await seed([{ install: "A", name: "window_error", day: "2026-11-25", props: { type: "TypeError", window: "main", frames: "none", count: "1" } }]);
    await check();
    expect(subjects()).toEqual(["Calm Calendar: новое падение"]);
  });

  it("keep quiet about a crash seen in the 30 days before, and tell again about one seen only earlier", async () => {
    await known("panic", { place: "src/auth.rs:9" }, "2026-10-31");
    await known("panic", { place: "src/old.rs:1" }, "2026-10-30");
    await seed([
      { install: "A", name: "panic", day: TODAY, props: panic("src/auth.rs:9") },
      { install: "A", name: "panic", day: TODAY, props: panic("src/old.rs:1") },
    ]);
    await check();
    expect(send).toHaveBeenCalledTimes(1);
    expect(texts()).toContain("src/old.rs:1");
  });

  it("tell about an error once it reaches a second install, unless it had reached two installs in the 30 days before", async () => {
    await known("error", failure("dns"), "2026-11-20");
    await seed([
      { install: "A", name: "error", day: YESTERDAY, props: failure("reset") },
      { install: "A", name: "error", day: TODAY, props: failure("dns") },
      { install: "B", name: "error", day: TODAY, props: failure("dns") },
    ]);
    await check();
    expect(send).not.toHaveBeenCalled();
    await seed([{ install: "B", name: "error", day: TODAY, props: { ...failure("reset"), count: "4" } }]);
    await check();
    expect(subjects()).toEqual(["Calm Calendar: новая ошибка у нескольких установок"]);
    expect(texts()).toContain("Загрузка событий: нет связи, reset · src/google.rs:138: установок: 2");
    await check(NOW + 10 * 60 * 1000);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("tell once a day about a known error on three times its daily installs of the week before", async () => {
    await known("error", failure("dns"), YESTERDAY);
    await known("error", failure("tls"), YESTERDAY);
    const week = ["2026-11-23", "2026-11-24", "2026-11-25", "2026-11-26", "2026-11-27", "2026-11-28", YESTERDAY];
    await seed([
      ...week.map((day) => ({ install: "W", name: "error", day, props: failure("dns") })),
      ...week.flatMap((day) => ["W", "V"].map((install) => ({ install, name: "error", day, props: failure("tls") }))),
      ...["A", "B", "C"].map((install) => ({ install, name: "error", day: TODAY, props: failure("dns") })),
      ...["A", "B", "C", "D", "E"].map((install) => ({ install, name: "error", day: TODAY, props: failure("tls") })),
    ]);
    await check();
    expect(subjects()).toEqual(["Calm Calendar: ошибка резко участилась"]);
    expect(texts()).toContain("Загрузка событий: нет связи, dns · src/google.rs:138: установок сегодня: 3, обычно в день: 1,0");
    await check(NOW + HOUR);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("leave an error on fewer than three installs today to the daily digest", async () => {
    await known("error", failure("dns"), YESTERDAY);
    await seed(["A", "B"].map((install) => ({ install, name: "error", day: TODAY, props: failure("dns") })));
    await check();
    expect(send).not.toHaveBeenCalled();
  });

  it("tell once a day that signing in is broken: three installs failed in six hours and none signed in", async () => {
    const at = NOW - 2 * HOUR;
    const failed = (install: string, kind: string, when = at) => ({ install, name: "sign_in_failed", day: TODAY, at: when, props: { kind } });
    await seed([failed("A", "network"), failed("B", "network"), failed("C", "denied"), failed("C", "denied", at + 1)]);
    await check();
    expect(subjects()).toEqual(["Calm Calendar: вход не работает"]);
    expect(texts()).toContain("За 6 часов не смогли войти установок: 3, не вошла ни одна");
    expect(texts()).toContain("нет связи: 2");
    await check(NOW + HOUR);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("keep quiet about failed sign-ins while someone signs in, or when they are older than six hours", async () => {
    const old = NOW - 7 * HOUR;
    await seed([
      ...["A", "B", "C"].map((install) => ({ install, name: "sign_in_failed", day: TODAY, at: old, props: { kind: "network" } })),
      { install: "D", name: "sign_in_failed", day: TODAY, at: NOW - HOUR, props: { kind: "network" } },
    ]);
    await check();
    await seed([
      ...["E", "F"].map((install) => ({ install, name: "sign_in_failed", day: TODAY, at: NOW - HOUR, props: { kind: "network" } })),
      { install: "G", name: "sign_in_ok", day: TODAY, at: NOW - HOUR },
    ]);
    await check();
    expect(send).not.toHaveBeenCalled();
  });

  it("try again on the next check when the message was not sent", async () => {
    await seed([{ install: "A", name: "panic", day: TODAY, props: panic("src/sync.rs:214") }]);
    send.mockRejectedValueOnce(new Error("refused"));
    await check();
    await check(NOW + 10 * 60 * 1000);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("send nothing without the mail binding and the address", async () => {
    await seed([{ install: "A", name: "panic", day: TODAY, props: panic("src/sync.rs:214") }]);
    await check(NOW, { DIGEST_TO: undefined });
    await check(NOW, { EMAIL: undefined });
    expect(send).not.toHaveBeenCalled();
    await check();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("are left to the frequent check: the daily run sends only the digest", async () => {
    await seed([{ install: "A", name: "panic", day: TODAY, props: panic("src/sync.rs:214") }]);
    await worker.scheduled(createScheduledController({ scheduledTime: NOW, cron: DAILY }), withMail());
    expect(subjects()).not.toContain("Calm Calendar: новое падение");
  });

  it("forget sent alerts after two days and signatures not seen for 30 days, on the daily run", async () => {
    await env.DB.batch([
      env.DB.prepare("INSERT INTO alerts (key, day) VALUES ('gone', '2026-11-27'), ('kept', '2026-11-28')"),
      env.DB.prepare("INSERT INTO signatures (name, signature, last_day) VALUES ('panic', 'gone', '2026-10-30'), ('panic', 'kept', '2026-10-31')"),
    ]);
    await worker.scheduled(createScheduledController({ scheduledTime: NOW, cron: DAILY }), withMail());
    const alerts = await env.DB.prepare("SELECT key FROM alerts").all();
    const signatures = await env.DB.prepare("SELECT signature FROM signatures").all();
    expect(alerts.results).toEqual([{ key: "kept" }]);
    expect(signatures.results).toEqual([{ signature: "kept" }]);
  });
});

describe("the migration of the alerts", () => {
  it("fills the signatures from the last 30 days: every crash, and an error only from a day it reached two installs", async () => {
    const { default: migration } = await import("../migrations/0004_alerts.sql?raw");
    const day = (daysAgo: number) => new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    await seed([
      { install: "A", name: "panic", day: day(3), props: panic("src/sync.rs:214", "2") },
      { install: "A", name: "panic", day: day(40), props: panic("src/old.rs:1") },
      ...["A", "B"].map((install) => ({ install, name: "error", day: day(5), props: failure("dns") })),
      { install: "A", name: "error", day: day(2), props: failure("dns") },
      { install: "A", name: "error", day: day(4), props: failure("tls") },
      { install: "B", name: "error", day: day(3), props: failure("tls") },
    ]);
    const inserts = migration.split(";").map((statement) => statement.trim()).filter((statement) => statement.startsWith("INSERT"));
    await env.DB.batch(inserts.map((statement) => env.DB.prepare(statement)));
    const filled = await env.DB.prepare("SELECT name, signature, last_day FROM signatures ORDER BY name").all();
    expect(filled.results).toEqual([
      { name: "error", signature: JSON.stringify(failure("dns")), last_day: day(5) },
      { name: "panic", signature: JSON.stringify({ place: "src/sync.rs:214" }), last_day: day(3) },
    ]);
  });
});

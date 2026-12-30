import { createScheduledController, env } from "cloudflare:test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ALERTS_CRON, findProblems, looksForErrors } from "../src/alerts";
import { loadDigest } from "../src/digest";
import worker from "../src/index";
import wrangler from "../wrangler.jsonc?raw";
import { seed, TODAY } from "./seed";

const YESTERDAY = "2026-11-29";
const NOW = Date.parse(`${TODAY}T14:50:00Z`);
const HOUR = 60 * 60 * 1000;
const MINUTE = 60 * 1000;
const DAILY = "17 3 * * *";

const panic = (place: string, count = "1") => ({ place, count });
const windowError = (frames: string) => ({ type: "TypeError", window: "main", frames, count: "1" });
const failure = (cause: string, place = "src/google.rs:138") => ({ op: "events_list", kind: "other", status: "none", reason: "none", cause, place });
const sameFailure = { op: "events_list", kind: "other", status: "none", reason: "none" };
const googleFailure = { op: "events_list", kind: "google_error", status: "503", reason: "backendError", cause: "none", place: "none" };

const send = vi.fn(async (_message: EmailMessageBuilder) => ({ messageId: "1" }));
const withMail = (extra: Partial<Env> = {}) => ({ ...env, EMAIL: { send } as unknown as SendEmail, DIGEST_TO: "owner@example.com", ...extra });
const check = (at = NOW, extra: Partial<Env> = {}) =>
  worker.scheduled(createScheduledController({ scheduledTime: at, cron: ALERTS_CRON }), withMail(extra));
const subjects = () => send.mock.calls.map(([message]) => message.subject);
const texts = () => send.mock.calls.map(([message]) => message.text).join("\n");

const known = async (name: string, signature: Record<string, string>, lastDay: string, firstDay = lastDay) => {
  await env.DB.prepare("INSERT INTO signatures (name, signature, first_day, last_day) VALUES (?, ?, ?, ?)")
    .bind(name, JSON.stringify(signature), firstDay, lastDay)
    .run();
};
const lastDay = async (name: string, signature: Record<string, string>) =>
  env.DB.prepare("SELECT last_day FROM signatures WHERE name = ? AND signature = ?").bind(name, JSON.stringify(signature)).first("last_day");

beforeEach(async () => {
  send.mockReset();
  send.mockImplementation(async () => ({ messageId: "1" }));
  await env.DB.batch(["events", "install_days", "usage", "rejections", "alerts", "signatures"].map((table) => env.DB.prepare(`DELETE FROM ${table}`)));
});

describe("urgent alerts", () => {
  it("run on the trigger wrangler.jsonc sets for them, beside the daily run", () => {
    const crons: string[] = JSON.parse(/"crons":\s*(\[[^\]]*\])/.exec(wrangler)?.[1] ?? "[]");
    expect([...crons].sort()).toEqual([ALERTS_CRON, DAILY].sort());
  });

  it("tell at once about a crash not seen in the 30 days before, once", async () => {
    await seed([
      { install: "install-a", name: "panic", day: TODAY, props: panic("src/sync.rs:214", "3") },
      { install: "install-b", name: "panic", day: TODAY, props: panic("src/sync.rs:214", "2") },
    ]);
    await check();
    expect(subjects()).toEqual(["Calm Calendar: новое падение"]);
    expect(texts()).toContain("Падение Rust · src/sync.rs:214: случаев: 5, установок: 2");
    expect(texts()).toContain("https://stats.calmcalendar.co.uk/dashboard/errors");
    expect(texts()).toContain("Падение того же типа в том же окне");
    expect(texts()).not.toContain("install-");
    await check(NOW + 10 * 60 * 1000);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("tell about a crash again when its mark could not be written after the message went", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const unwritable = { bind: () => ({ run: () => Promise.reject(new Error("D1 is busy")) }) };
    const DB = new Proxy(env.DB, {
      get: (db, key) => (key === "prepare" ? (sql: string) => (sql.startsWith("INSERT INTO signatures") ? unwritable : db.prepare(sql)) : Reflect.get(db, key).bind(db)),
    });
    await seed([{ install: "A", name: "panic", day: TODAY, props: panic("src/sync.rs:214") }]);
    await check(NOW, { DB });
    await check(NOW + HOUR);
    expect(subjects()).toEqual(["Calm Calendar: новое падение", "Calm Calendar: новое падение"]);
  });

  it("tell about two new crashes in one check apart, each with its own place and counts", async () => {
    await seed([
      { install: "A", name: "panic", day: TODAY, props: panic("src/sync.rs:214", "3") },
      { install: "B", name: "panic", day: TODAY, props: panic("src/auth.rs:40", "2") },
    ]);
    await check();
    expect(subjects()).toEqual(["Calm Calendar: новое падение", "Calm Calendar: новое падение"]);
    expect(texts()).toContain("Падение Rust · src/sync.rs:214: случаев: 3, установок: 1");
    expect(texts()).toContain("Падение Rust · src/auth.rs:40: случаев: 2, установок: 1");
    await check(NOW + 10 * 60 * 1000);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("tell about a crash that reached the server days after it happened", async () => {
    await seed([{ install: "A", name: "window_error", day: "2026-11-25", props: windowError("none") }]);
    await check();
    expect(subjects()).toEqual(["Calm Calendar: новое падение"]);
    expect(texts()).toContain("Ошибка окна · Главное окно · TypeError: случаев: 1, установок: 1");
  });

  it("keep quiet about a crash seen in the 30 days before, and tell again about one seen only earlier", async () => {
    await known("panic", { place: "src/auth.rs" }, "2026-10-31");
    await known("panic", { place: "src/old.rs" }, "2026-10-30");
    await seed([
      { install: "A", name: "panic", day: TODAY, props: panic("src/auth.rs:9") },
      { install: "A", name: "panic", day: TODAY, props: panic("src/old.rs:1") },
    ]);
    await check();
    expect(send).toHaveBeenCalledTimes(1);
    expect(texts()).toContain("src/old.rs:1");
  });

  it("take a crash of a new release, with its lines moved and a new bundle, for the one seen before", async () => {
    await known("panic", { place: "src/sync.rs" }, YESTERDAY);
    await known("window_error", { type: "TypeError", window: "main" }, YESTERDAY);
    await seed([
      { install: "A", name: "panic", day: TODAY, props: panic("src/sync.rs:300") },
      { install: "A", name: "window_error", day: TODAY, props: windowError("index-Zz99.js:1:777") },
    ]);
    await check();
    expect(send).not.toHaveBeenCalled();
  });

  it("keep a crash known while it keeps coming", async () => {
    await known("panic", { place: "src/sync.rs" }, "2026-11-01");
    await seed([{ install: "A", name: "panic", day: TODAY, props: panic("src/sync.rs:214") }]);
    await check();
    expect(await lastDay("panic", { place: "src/sync.rs" })).toBe(TODAY);
  });

  it("tell about an error once it reaches a second install, unless it had reached two installs in the 30 days before", async () => {
    await known("error", { op: "events_list", kind: "google_error", status: "503", reason: "backendError" }, "2026-11-20");
    await seed([
      { install: "A", name: "error", day: YESTERDAY, props: failure("reset") },
      { install: "A", name: "error", day: TODAY, props: googleFailure },
      { install: "B", name: "error", day: TODAY, props: googleFailure },
    ]);
    await check();
    expect(send).not.toHaveBeenCalled();
    await seed([{ install: "B", name: "error", day: TODAY, props: { ...failure("reset"), count: "4" } }]);
    await check();
    expect(subjects()).toEqual(["Calm Calendar: новая ошибка у нескольких установок"]);
    expect(texts()).toContain("Загрузка событий: сбой в приложении или системе, reset · src/google.rs:138: установок: 2");
    await check(NOW + HOUR);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("name an error by the cause and place of a release that tells them, not by the same error of a release that did not", async () => {
    await seed([
      { install: "A", name: "error", day: TODAY, props: sameFailure },
      { install: "B", name: "error", day: TODAY, props: failure("dns") },
    ]);
    await check();
    expect(texts()).toContain("Загрузка событий: сбой в приложении или системе, dns · src/google.rs:138: установок: 2");
  });

  it("keep quiet about two new errors on one install each and keep neither as known", async () => {
    await seed([
      { install: "A", name: "error", day: TODAY, props: failure("reset") },
      { install: "B", name: "error", day: TODAY, props: googleFailure },
    ]);
    await check();
    expect(send).not.toHaveBeenCalled();
    expect(await lastDay("error", sameFailure)).toBeNull();
    expect(await lastDay("error", { op: "events_list", kind: "google_error", status: "503", reason: "backendError" })).toBeNull();
  });

  it("take an error with another place or cause in a new release for the one seen before", async () => {
    await known("error", sameFailure, YESTERDAY);
    await seed(["A", "B"].map((install) => ({ install, name: "error", day: TODAY, props: failure("dns", "src/google.rs:150") })));
    await check();
    expect(send).not.toHaveBeenCalled();
  });

  it("tell about a new error on many installs as new, not as rising", async () => {
    await seed(["A", "B", "C"].map((install) => ({ install, name: "error", day: TODAY, props: failure("dns") })));
    await check();
    await check(NOW + HOUR);
    expect(subjects()).toEqual(["Calm Calendar: новая ошибка у нескольких установок"]);
  });

  it("tell about an error of the evening before that arrived after midnight as new, not as rising later that day", async () => {
    await seed(["A", "B"].map((install) => ({ install, name: "error", day: YESTERDAY, props: failure("dns") })));
    await check(Date.parse(`${TODAY}T00:50:00Z`));
    await seed(["C", "D", "E"].map((install) => ({ install, name: "error", day: TODAY, props: failure("dns") })));
    await check();
    expect(subjects()).toEqual(["Calm Calendar: новая ошибка у нескольких установок"]);
  });

  it("tell about an error told as new late in the evening as new only, not as rising after midnight", async () => {
    await seed(["A", "B"].map((install) => ({ install, name: "error", day: YESTERDAY, props: failure("dns") })));
    await check(Date.parse(`${YESTERDAY}T23:50:00Z`));
    await seed(["C", "D", "E"].map((install) => ({ install, name: "error", day: TODAY, props: failure("dns") })));
    await check(Date.parse(`${TODAY}T00:50:00Z`));
    await check();
    expect(subjects()).toEqual(["Calm Calendar: новая ошибка у нескольких установок"]);
  });

  it("tell about an error told as new as rising once a day has gone since that mail", async () => {
    await seed(["A", "B"].map((install) => ({ install, name: "error", day: YESTERDAY, props: failure("dns") })));
    await check(Date.parse(`${YESTERDAY}T01:50:00Z`));
    await seed(["C", "D", "E"].map((install) => ({ install, name: "error", day: TODAY, props: failure("dns") })));
    await check(Date.parse(`${TODAY}T00:50:00Z`));
    expect(subjects()).toEqual(["Calm Calendar: новая ошибка у нескольких установок"]);
    await check(Date.parse(`${TODAY}T01:50:00Z`));
    expect(subjects()).toEqual(["Calm Calendar: новая ошибка у нескольких установок", "Calm Calendar: ошибка резко участилась"]);
  });

  it("tell about an error the migration took from the day before as rising on the day of the deploy", async () => {
    await known("error", sameFailure, YESTERDAY);
    await seed([
      ...["A", "B"].map((install) => ({ install, name: "error", day: YESTERDAY, props: failure("dns") })),
      ...["A", "B", "C", "D", "E"].map((install) => ({ install, name: "error", day: TODAY, props: failure("dns") })),
    ]);
    await check();
    expect(subjects()).toEqual(["Calm Calendar: ошибка резко участилась"]);
  });

  it("tell once a day about a known error on three times its daily installs of the week before", async () => {
    const tls = { ...sameFailure, kind: "tls" };
    await known("error", sameFailure, YESTERDAY, "2026-11-01");
    await known("error", tls, YESTERDAY, "2026-11-01");
    const week = ["2026-11-23", "2026-11-24", "2026-11-25", "2026-11-26", "2026-11-27", "2026-11-28", YESTERDAY];
    await seed([
      ...week.map((day) => ({ install: "W", name: "error", day, props: failure("dns") })),
      ...week.flatMap((day) => ["W", "V"].map((install) => ({ install, name: "error", day, props: { ...failure("dns"), kind: "tls" } }))),
      ...["A", "B", "C"].map((install) => ({ install, name: "error", day: TODAY, props: failure("dns") })),
      ...["A", "B", "C", "D", "E"].map((install) => ({ install, name: "error", day: TODAY, props: { ...failure("dns"), kind: "tls" } })),
    ]);
    await check();
    expect(subjects()).toEqual(["Calm Calendar: ошибка резко участилась"]);
    expect(texts()).toContain("Загрузка событий: сбой в приложении или системе, dns · src/google.rs:138: установок сегодня: 3, обычно в день: 1,0");
    await check(NOW + HOUR);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("tell about a known error that was quiet all week and is on three installs today", async () => {
    await known("error", sameFailure, "2026-11-15", "2026-11-10");
    await seed(["A", "B", "C"].map((install) => ({ install, name: "error", day: TODAY, props: failure("dns") })));
    await check();
    expect(subjects()).toEqual(["Calm Calendar: ошибка резко участилась"]);
    expect(texts()).toContain("установок сегодня: 3, обычно в день: 0,0");
  });

  it("tell about an error last seen before the 30 days as new, not as rising, before the clean-up forgets it", async () => {
    await known("error", sameFailure, "2026-10-20", "2026-10-01");
    await seed(["A", "B", "C"].map((install) => ({ install, name: "error", day: TODAY, props: failure("dns") })));
    await check(Date.parse(`${TODAY}T01:50:00Z`));
    await check(Date.parse(`${TODAY}T02:50:00Z`));
    expect(subjects()).toEqual(["Calm Calendar: новая ошибка у нескольких установок"]);
  });

  it("leave an error on fewer than three installs today to the daily digest", async () => {
    await known("error", sameFailure, YESTERDAY, "2026-11-01");
    await seed(["A", "B"].map((install) => ({ install, name: "error", day: TODAY, props: failure("dns") })));
    await check();
    expect(send).not.toHaveBeenCalled();
  });

  it("tell once a day that signing in is broken: three installs failed in six hours and none signed in", async () => {
    const at = NOW - 2 * HOUR;
    const failed = (install: string, kind: string, when = at) => ({ install, name: "sign_in_failed", day: TODAY, at: when, props: { kind } });
    await seed([failed("A", "network"), failed("B", "network"), failed("C", "timeout"), failed("C", "timeout", at + 1), failed("D", "cancelled")]);
    await check();
    expect(subjects()).toEqual(["Calm Calendar: вход не работает"]);
    expect(texts()).toContain("За 6 часов не смогли войти установок: 3, не вошла ни одна");
    expect(texts()).toContain("нет связи: 2");
    expect(texts()).not.toContain("отменён");
    expect(texts()).toMatch(/https:\/\/stats\.calmcalendar\.co\.uk\/dashboard$/);
    await check(NOW + HOUR);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("take a sign-in cancelled, declined or without calendar access for the person's choice, not a fault", async () => {
    const at = NOW - HOUR;
    await seed(
      [["A", "cancelled"], ["B", "denied"], ["C", "missing_scope"], ["D", "network"], ["E", "network"]].map(([install, kind]) => ({
        install,
        name: "sign_in_failed",
        day: TODAY,
        at,
        props: { kind },
      })),
    );
    await check();
    expect(send).not.toHaveBeenCalled();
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

  it("read nothing and send nothing without the mail binding and the address", async () => {
    await seed([{ install: "A", name: "panic", day: TODAY, props: panic("src/sync.rs:214") }]);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      await check(NOW, { DIGEST_TO: undefined });
      await check(NOW, { EMAIL: undefined });
      expect(log).not.toHaveBeenCalledWith(expect.stringContaining("the alert check read"));
    } finally {
      log.mockRestore();
    }
    expect(send).not.toHaveBeenCalled();
    await check();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("look for errors every half hour, and for crashes and sign-ins on every check", async () => {
    await seed([
      ...["A", "B"].map((install) => ({ install, name: "error", day: TODAY, props: failure("dns") })),
      { install: "A", name: "panic", day: TODAY, props: panic("src/sync.rs:214") },
      ...["A", "B", "C"].map((install) => ({ install, name: "sign_in_failed", day: TODAY, at: NOW - HOUR, props: { kind: "network" } })),
    ]);
    const hour = NOW - 50 * MINUTE;
    await check(hour);
    expect(subjects()).toEqual(["Calm Calendar: новое падение", "Calm Calendar: вход не работает"]);
    await check(hour + 10 * MINUTE);
    expect(send).toHaveBeenCalledTimes(2);
    await check(hour + 20 * MINUTE);
    expect(subjects().slice(2)).toEqual(["Calm Calendar: новая ошибка у нескольких установок"]);
  });

  it("have two checks an hour that look for errors, the last one among them", () => {
    const step = Number(/^\*\/(\d+) \* \* \* \*$/.exec(ALERTS_CRON)?.[1]);
    const minutes = Array.from({ length: Math.ceil(60 / step) }, (_, i) => i * step);
    expect(minutes.filter((minute) => looksForErrors(NOW - 50 * MINUTE + minute * MINUTE))).toEqual([20, minutes.at(-1)]);
  });

  it("leave a rising error of the connection to the daily digest, and tell about a new one", async () => {
    const offline = { ...failure("dns"), kind: "network" };
    await known("error", { ...sameFailure, kind: "network" }, YESTERDAY, "2026-11-01");
    await seed(["A", "B", "C", "D", "E"].map((install) => ({ install, name: "error", day: TODAY, props: offline })));
    await check();
    expect(send).not.toHaveBeenCalled();
    expect((await loadDigest(env.DB, TODAY)).errors).toMatchObject([{ props: offline, installs: 5 }]);
    await seed(["A", "B"].map((install) => ({ install, name: "error", day: TODAY, props: { ...offline, op: "free_busy" } })));
    await check(NOW + HOUR);
    expect(subjects()).toEqual(["Calm Calendar: новая ошибка у нескольких установок"]);
  });

  it("read no errors on the checks that do not look for them", async () => {
    await seed(Array.from({ length: 200 }, (_, i) => ({ install: `i${i}`, name: "error", day: TODAY, props: failure("dns") })));
    expect((await findProblems(env.DB, NOW - 10 * MINUTE)).rowsRead).toBeLessThan(20);
    expect((await findProblems(env.DB, NOW)).rowsRead).toBeGreaterThan(200);
  });

  it("read no more rows of D1 when other events pile up", async () => {
    const problems = [
      { install: "A", name: "panic", day: TODAY, props: panic("src/sync.rs:214") },
      ...["A", "B", "C"].map((install) => ({ install, name: "error", day: TODAY, props: failure("dns") })),
      { install: "A", name: "sign_in_failed", day: TODAY, at: NOW - HOUR, props: { kind: "network" } },
    ];
    await seed(problems);
    const before = (await findProblems(env.DB, NOW)).rowsRead;
    const week = ["2026-11-24", "2026-11-25", "2026-11-26", "2026-11-27", "2026-11-28", YESTERDAY, TODAY];
    await seed(week.flatMap((day) => Array.from({ length: 150 }, (_, i) => ({ install: `other-${i}`, name: "app_started", day }))));
    expect((await findProblems(env.DB, NOW)).rowsRead).toBe(before);
  });

  it("write in the log how many rows of D1 a check read", async () => {
    await seed([{ install: "A", name: "panic", day: TODAY, props: panic("src/sync.rs:214") }]);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      await check();
      expect(log).toHaveBeenCalledWith(expect.stringMatching(/^statistics: the alert check read [1-9]\d* rows$/));
    } finally {
      log.mockRestore();
    }
  });

  it("are left to the frequent check: the daily run sends only the digest", async () => {
    await seed([{ install: "A", name: "panic", day: TODAY, props: panic("src/sync.rs:214") }]);
    await worker.scheduled(createScheduledController({ scheduledTime: NOW, cron: DAILY }), withMail());
    expect(subjects()).not.toContain("Calm Calendar: новое падение");
  });

  it("forget sent alerts after two days and signatures not seen for 30 days, on the daily run", async () => {
    await env.DB.batch([
      env.DB.prepare("INSERT INTO alerts (key, day) VALUES ('gone', '2026-11-27'), ('kept', '2026-11-28')"),
      env.DB.prepare(
        "INSERT INTO signatures (name, signature, first_day, last_day) VALUES ('panic', 'gone', '2026-10-01', '2026-10-30'), ('panic', 'kept', '2026-10-01', '2026-10-31')",
      ),
    ]);
    await worker.scheduled(createScheduledController({ scheduledTime: NOW, cron: DAILY }), withMail());
    const alerts = await env.DB.prepare("SELECT key FROM alerts").all();
    const signatures = await env.DB.prepare("SELECT signature FROM signatures").all();
    expect(alerts.results).toEqual([{ key: "kept" }]);
    expect(signatures.results).toEqual([{ signature: "kept" }]);
  });
});

describe("the migration of the alerts", () => {
  it("fills the signatures from the last 30 days, so the first check tells nothing seen then", async () => {
    const { default: migration } = await import("../migrations/0004_alerts.sql?raw");
    const now = Date.now();
    const day = (daysAgo: number) => new Date(now - daysAgo * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    await seed([
      { install: "A", name: "panic", day: day(3), props: panic("src/sync.rs:214", "2") },
      { install: "A", name: "window_error", day: day(4), props: windowError("index-Aa11.js:1:2") },
      { install: "A", name: "error", day: day(5), props: failure("dns") },
      { install: "B", name: "error", day: day(9), props: failure("reset") },
      { install: "A", name: "error", day: day(6), props: { ...failure("none"), kind: "tls" } },
      { install: "A", name: "panic", day: day(40), props: panic("src/old.rs:1") },
    ]);
    const inserts = migration
      .split(";")
      .map((statement) => statement.trim())
      .filter((statement) => statement.startsWith("INSERT"));
    await env.DB.batch(inserts.map((statement) => env.DB.prepare(statement)));
    await seed([
      { install: "C", name: "panic", day: day(0), props: panic("src/sync.rs:220") },
      { install: "C", name: "window_error", day: day(0), props: windowError("index-Bb22.js:1:9") },
      ...["C", "D"].map((install) => ({ install, name: "error", day: day(0), props: failure("dns", "src/google.rs:150") })),
      { install: "C", name: "panic", day: day(0), props: panic("src/old.rs:5") },
      ...["C", "D"].map((install) => ({ install, name: "error", day: day(0), props: { ...failure("none"), kind: "tls" } })),
    ]);
    await check(new Date(now).setUTCMinutes(50));
    expect(subjects()).toEqual(["Calm Calendar: новое падение", "Calm Calendar: новая ошибка у нескольких установок"]);
    expect(texts()).toContain("src/old.rs:5");
    expect(texts()).toContain("tls");
  });
});

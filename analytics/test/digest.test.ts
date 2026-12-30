import { createScheduledController, env } from "cloudflare:test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { type Digest, isQuiet, loadDigest, renderDigest } from "../src/digest";
import worker from "../src/index";
import { LIMITS } from "../src/limits";
import { TEXTS } from "../src/texts";
import { seed, TODAY } from "./seed";

const YESTERDAY = "2026-11-29";
const NOW = Date.parse(`${TODAY}T03:17:00Z`);

const panic = (place: string, count = "1") => ({ place, count });
const failure = (cause: string) => ({ op: "events_list", kind: "network", status: "none", reason: "none", cause, place: "src/google.rs:138" });

const days = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => new Date(Date.UTC(2026, 10, from + i)).toISOString().slice(0, 10));

const QUIET: Digest = {
  day: YESTERDAY,
  crashes: [],
  errors: [],
  losses: [],
  limits: { dayEvents: null, dayInstalls: null, installsNearShare: 0 },
  statsOff: [],
};

beforeEach(async () => {
  await env.DB.batch(["events", "install_days", "usage", "rejections"].map((table) => env.DB.prepare(`DELETE FROM ${table}`)));
});

describe("the daily digest", () => {
  it("names a crash first seen that day or the day before, and leaves out one seen in the 30 days before those", async () => {
    await seed([
      { install: "A", name: "panic", day: YESTERDAY, props: panic("src/sync.rs:214", "3") },
      { install: "B", name: "panic", day: YESTERDAY, props: panic("src/sync.rs:214", "2") },
      { install: "B", name: "panic", day: "2026-11-28", props: panic("src/late.rs:1") },
      { install: "A", name: "panic", day: YESTERDAY, props: panic("src/auth.rs:9") },
      { install: "C", name: "panic", day: "2026-11-05", props: panic("src/auth.rs:9") },
      { install: "A", name: "panic", day: YESTERDAY, props: panic("src/edge.rs:1") },
      { install: "C", name: "panic", day: "2026-10-29", props: panic("src/edge.rs:1") },
      { install: "A", name: "panic", day: YESTERDAY, props: panic("src/old.rs:1") },
      { install: "C", name: "panic", day: "2026-10-28", props: panic("src/old.rs:1") },
      { install: "C", name: "window_error", day: YESTERDAY, props: { type: "TypeError", window: "main", frames: "none", count: "1" } },
      { install: "C", name: "panic", day: TODAY, props: panic("src/today.rs:1") },
    ]);
    const { crashes } = await loadDigest(env.DB, YESTERDAY);
    expect(crashes).toEqual([
      { name: "panic", props: { place: "src/sync.rs:214" }, count: 5, installs: 2 },
      { name: "panic", props: { place: "src/late.rs:1" }, count: 1, installs: 1 },
      { name: "panic", props: { place: "src/old.rs:1" }, count: 1, installs: 1 },
      { name: "window_error", props: { type: "TypeError", window: "main", frames: "none" }, count: 1, installs: 1 },
    ]);
  });

  it("names an error on two installs or more that reached twice the installs of its daily average over the week before", async () => {
    const steady = days(22, 28).flatMap((day) => [
      { install: "A", name: "error", day, props: failure("dns") },
      { install: "B", name: "error", day, props: failure("dns") },
    ]);
    const once = days(22, 28).map((day) => ({ install: "A", name: "error", day, props: failure("timeout") }));
    const onceAndFirstDay = [
      ...days(22, 28).map((day) => ({ install: "A", name: "error", day, props: failure("connect_refused") })),
      { install: "B", name: "error", day: "2026-11-22", props: failure("connect_refused") },
    ];
    const onTwo = (cause: string) => ["A", "B"].map((install) => ({ install, name: "error", day: YESTERDAY, props: failure(cause) }));
    await seed([
      ...steady,
      ...once,
      ...onceAndFirstDay,
      { install: "A", name: "error", day: "2026-11-25", props: failure("reset") },
      ...["A", "B", "C"].map((install) => ({ install, name: "error", day: YESTERDAY, props: failure("dns") })),
      ...["A", "B"].map((install) => ({ install, name: "error", day: YESTERDAY, props: { ...failure("reset"), count: "4" } })),
      ...onTwo("timeout"),
      ...onTwo("connect_refused"),
      { install: "A", name: "error", day: YESTERDAY, props: failure("tls") },
    ]);
    const { errors } = await loadDigest(env.DB, YESTERDAY);
    expect(errors).toEqual([
      { props: failure("reset"), installs: 2, average: 1 / 7 },
      { props: failure("timeout"), installs: 2, average: 1 },
    ]);
  });

  it("knows a crash of a new release by its file and by the type and window, not by the line or the bundle", async () => {
    const windowError = (frames: string) => ({ type: "TypeError", window: "main", frames, count: "1" });
    await seed([
      { install: "C", name: "panic", day: "2026-11-10", props: panic("src/sync.rs:214") },
      { install: "A", name: "panic", day: YESTERDAY, props: panic("src/sync.rs:220") },
      { install: "C", name: "window_error", day: "2026-11-10", props: windowError("index-AAA.js:1:10") },
      { install: "A", name: "window_error", day: YESTERDAY, props: windowError("index-BBB.js:1:12") },
    ]);
    expect((await loadDigest(env.DB, YESTERDAY)).crashes).toEqual([]);
  });

  it("knows an error by what failed and why, not by the place in the code that moved with a release", async () => {
    const at = (place: string) => ({ ...failure("dns"), place });
    await seed([
      ...days(22, 28).flatMap((day) => ["A", "B"].map((install) => ({ install, name: "error", day, props: at("src/google.rs:138") }))),
      ...["A", "B", "C"].map((install) => ({ install, name: "error", day: YESTERDAY, props: at("src/google.rs:141") })),
    ]);
    expect((await loadDigest(env.DB, YESTERDAY)).errors).toEqual([]);
  });

  it("takes an error of a release that tells its cause for the same error of the week before, which told none", async () => {
    const before = { op: "events_list", kind: "network", status: "none", reason: "none" };
    await seed([
      ...days(22, 28).flatMap((day) => ["A", "B"].map((install) => ({ install, name: "error", day, props: before }))),
      ...["A", "B"].map((install) => ({ install, name: "error", day: YESTERDAY, props: failure("none") })),
    ]);
    expect((await loadDigest(env.DB, YESTERDAY)).errors).toEqual([]);
  });

  it("adds up what the server left out that day and the installs that turned statistics off, by where", async () => {
    const insert = env.DB.prepare("INSERT INTO rejections (day, reason, count) VALUES (?, ?, ?)");
    await env.DB.batch([insert.bind(YESTERDAY, "props", 4), insert.bind(YESTERDAY, "day_full", 1), insert.bind(TODAY, "name", 9)]);
    await seed([
      { install: "A", name: "stats_off", day: YESTERDAY, props: { where: "settings" } },
      // turned off, on and off again: one install, as the dashboard counts it
      { install: "A", name: "stats_off", day: YESTERDAY, props: { where: "settings" } },
      { install: "B", name: "stats_off", day: YESTERDAY, props: { where: "settings" } },
      { install: "C", name: "stats_off", day: YESTERDAY, props: { where: "notice" } },
      { install: "D", name: "stats_off", day: TODAY, props: { where: "notice" } },
    ]);
    const { losses, statsOff } = await loadDigest(env.DB, YESTERDAY);
    expect(losses).toEqual([
      { reason: "props", count: 4 },
      { reason: "day_full", count: 1 },
    ]);
    expect(statsOff).toEqual([
      { where: "settings", count: 2 },
      { where: "notice", count: 1 },
    ]);
  });

  it("names the daily limits used above 80% and the installs near their own share", async () => {
    const insert = env.DB.prepare("INSERT INTO usage (day, install_id, events) VALUES (?, ?, ?)");
    await env.DB.batch([
      insert.bind(YESTERDAY, "*", LIMITS.dayEvents * 0.8),
      insert.bind(YESTERDAY, "+", LIMITS.dayInstalls * 0.8 - 1),
      insert.bind(YESTERDAY, "A", LIMITS.installEvents * 0.8),
      insert.bind(YESTERDAY, "B", LIMITS.installEvents * 0.8 - 1),
      insert.bind(TODAY, "*", LIMITS.dayEvents),
    ]);
    const { limits } = await loadDigest(env.DB, YESTERDAY);
    expect(limits).toEqual({ dayEvents: LIMITS.dayEvents * 0.8, dayInstalls: null, installsNearShare: 1 });
  });

  it("is quiet on a day with nothing to tell", async () => {
    await seed([{ install: "A", name: "app_started", day: YESTERDAY }]);
    expect(isQuiet(await loadDigest(env.DB, YESTERDAY))).toBe(true);
  });

  it.each<[string, Partial<Digest>]>([
    ["crash", { crashes: [{ name: "panic", props: {}, count: 1, installs: 1 }] }],
    ["error", { errors: [{ props: failure("reset"), installs: 2, average: 0 }] }],
    ["loss", { losses: [{ reason: "props", count: 1 }] }],
    ["day's events", { limits: { ...QUIET.limits, dayEvents: 1 } }],
    ["day's installs", { limits: { ...QUIET.limits, dayInstalls: 1 } }],
    ["install near its share", { limits: { ...QUIET.limits, installsNearShare: 1 } }],
    ["statistics turned off", { statsOff: [{ where: "settings", count: 1 }] }],
  ])("is not quiet with a %s alone", (_, part) => {
    expect(isQuiet({ ...QUIET, ...part })).toBe(false);
  });

  it("writes the digest as plain text in the reader's words, without any install id", () => {
    const { subject, text } = renderDigest(
      {
        day: YESTERDAY,
        crashes: [
          { name: "panic", props: { place: "src/sync.rs:214" }, count: 5, installs: 2 },
          { name: "panic", props: { place: "other" }, count: 1, installs: 1 },
          { name: "window_error", props: { type: "other", window: "quick", frames: "index-AAA.js:1:10" }, count: 1, installs: 1 },
        ],
        errors: [{ props: failure("reset"), installs: 2, average: 1 / 7 }],
        losses: [{ reason: "props", count: 4 }],
        limits: { dayEvents: 12_000, dayInstalls: 900, installsNearShare: 1 },
        statsOff: [{ where: "settings", count: 2 }],
      },
      TEXTS.ru,
    );
    expect(subject).toBe("Calm Calendar: статистика за 2026-11-29");
    expect(text).toContain("Новые падения за 2026-11-28 и 2026-11-29");
    expect(text).toContain("Падение Rust · src/sync.rs:214: случаев: 5, установок: 2");
    expect(text).toContain("Падение Rust · место неизвестно: случаев: 1, установок: 1");
    expect(text).toContain("Ошибка окна · Быстрое создание · другой тип: случаев: 1, установок: 1");
    expect(text).toContain("Загрузка событий: нет связи, reset · src/google.rs:138: установок: 2, в среднем в день за неделю до того: 0,1");
    expect(text).toContain("значение не из списка: 4");
    expect(text).toContain(`Событий пришло (с отброшенными): 12000 из ${LIMITS.dayEvents}`);
    expect(text).toContain(`Установок за день: 900 из ${LIMITS.dayInstalls}`);
    expect(text).toContain("Установок, занявших 80% своей суточной доли: 1");
    expect(text).toContain("в настройках: 2");
    expect(text).toContain("https://stats.calmcalendar.co.uk/dashboard/errors\nhttps://stats.calmcalendar.co.uk/dashboard/service");
  });

  it("links the pages its sections come from", () => {
    const losses = renderDigest({ ...QUIET, losses: [{ reason: "props", count: 4 }] }, TEXTS.ru).text;
    expect(losses).toContain("https://stats.calmcalendar.co.uk/dashboard/service");
    expect(losses).not.toContain("/dashboard/errors");
    const crashes = renderDigest({ ...QUIET, crashes: [{ name: "panic", props: { place: "src/sync.rs:1" }, count: 1, installs: 1 }] }, TEXTS.ru).text;
    expect(crashes).toContain("https://stats.calmcalendar.co.uk/dashboard/errors");
    expect(crashes).not.toContain("/dashboard/service");
  });

  it.each<[string, Partial<Digest>, string, string]>([
    ["errors", { errors: [{ props: failure("dns"), installs: 2, average: 0 }] }, "errors", "service"],
    ["limits", { limits: { ...QUIET.limits, dayInstalls: 1 } }, "service", "errors"],
    ["statistics turned off", { statsOff: [{ where: "settings", count: 1 }] }, "service", "errors"],
  ])("links only the page of %s when the day had nothing else", (_, part, linked, other) => {
    const { text } = renderDigest({ ...QUIET, ...part }, TEXTS.ru);
    expect(text).toContain(`https://stats.calmcalendar.co.uk/dashboard/${linked}`);
    expect(text).not.toContain(`/dashboard/${other}`);
  });

  it("says under the losses that a batch refused whole is counted once a day, and only when one was", () => {
    const refused = [{ reason: "props", count: 4 }, { reason: "day_full", count: 1 }];
    expect(renderDigest({ ...QUIET, losses: refused }, TEXTS.ru).text).toContain(TEXTS.ru.digest.refusedOnce);
    expect(renderDigest({ ...QUIET, losses: refused }, TEXTS.en).text).toContain(TEXTS.en.digest.refusedOnce);
    expect(renderDigest({ ...QUIET, losses: [{ reason: "props", count: 4 }] }, TEXTS.ru).text).not.toContain(TEXTS.ru.digest.refusedOnce);
  });

  it("says under new crashes that one alike within 30 days counts as known, and only when there are new crashes", () => {
    const crashes = [{ name: "panic", props: { place: "src/sync.rs" }, count: 1, installs: 1 }];
    expect(renderDigest({ ...QUIET, crashes }, TEXTS.ru).text).toContain(TEXTS.ru.alerts.crashKnown);
    expect(renderDigest({ ...QUIET, crashes }, TEXTS.en).text).toContain(TEXTS.en.alerts.crashKnown);
    expect(renderDigest({ ...QUIET, statsOff: [{ where: "settings", count: 1 }] }, TEXTS.ru).text).not.toContain(TEXTS.ru.alerts.crashKnown);
  });

  it("names an error without a place by what failed alone", () => {
    const { place: _, ...noPlace } = failure("dns");
    const errors = [
      { props: { ...failure("dns"), place: "none" }, installs: 2, average: 0 },
      { props: noPlace, installs: 2, average: 0 },
    ];
    const { text } = renderDigest({ ...QUIET, errors }, TEXTS.ru);
    expect(text).toContain("- Загрузка событий: нет связи, dns: установок: 2");
    expect(text).not.toContain("—");
  });

  it("writes the average of an error in English with a decimal point", () => {
    const { text } = renderDigest({ ...QUIET, errors: [{ props: failure("reset"), installs: 2, average: 1 / 7 }] }, TEXTS.en);
    expect(text).toContain("2 installs, 0.1 a day over the week before");
  });
});

describe("the daily run", () => {
  const send = vi.fn(async (_message: EmailMessageBuilder) => ({ messageId: "1" }));
  const withMail = (extra: Partial<Env> = {}) => ({ ...env, EMAIL: { send } as unknown as SendEmail, DIGEST_TO: "owner@example.com", ...extra });

  beforeEach(() => {
    send.mockClear();
  });

  it("mails the digest of the day before to the owner", async () => {
    await seed([{ install: "A", name: "panic", day: YESTERDAY, props: panic("src/sync.rs:214") }]);
    await worker.scheduled(createScheduledController({ scheduledTime: NOW }), withMail());
    expect(send).toHaveBeenCalledTimes(1);
    const [message] = send.mock.calls[0];
    expect(message.to).toBe("owner@example.com");
    expect(message.from).toEqual({ email: "stats@calmcalendar.co.uk", name: "Calm Calendar" });
    expect(message.subject).toBe("Calm Calendar: статистика за 2026-11-29");
    expect(message.text).toContain("src/sync.rs:214");
  });

  it("sends nothing on a quiet day or without the mail binding and the address", async () => {
    await worker.scheduled(createScheduledController({ scheduledTime: NOW }), withMail());
    await seed([{ install: "A", name: "panic", day: YESTERDAY, props: panic("src/sync.rs:214") }]);
    await worker.scheduled(createScheduledController({ scheduledTime: NOW }), withMail({ DIGEST_TO: undefined }));
    await worker.scheduled(createScheduledController({ scheduledTime: NOW }), withMail({ EMAIL: undefined }));
    expect(send).not.toHaveBeenCalled();
  });

  it("still mails the digest when the clean-up fails", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await seed([{ install: "A", name: "panic", day: YESTERDAY, props: panic("src/sync.rs:214") }]);
    await env.DB.exec("ALTER TABLE alerts RENAME TO alerts_away");
    try {
      await worker.scheduled(createScheduledController({ scheduledTime: NOW }), withMail());
    } finally {
      await env.DB.exec("ALTER TABLE alerts_away RENAME TO alerts");
    }
    expect(send).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });

  it("still cleans up when the mail is refused", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    send.mockRejectedValueOnce(new Error("E_RECIPIENT_NOT_ALLOWED"));
    await seed([
      { install: "A", name: "panic", day: YESTERDAY, props: panic("src/sync.rs:214") },
      { install: "A", name: "app_started", day: "2025-10-01" },
    ]);
    await worker.scheduled(createScheduledController({ scheduledTime: NOW }), withMail());
    const { results } = await env.DB.prepare("SELECT day FROM events ORDER BY day").all<{ day: string }>();
    expect(results.map((r) => r.day)).toEqual([YESTERDAY]);
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });
});

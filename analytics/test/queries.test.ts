import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { loadStats } from "../src/queries";
import { seed, seedFiveInstalls, TODAY } from "./seed";

beforeEach(async () => {
  await env.DB.batch(["events", "usage", "rejections"].map((table) => env.DB.prepare(`DELETE FROM ${table}`)));
});

describe("statistics for the dashboard", () => {
  beforeEach(seedFiveInstalls);

  it("counts installs active today, in the last 7 and the last 30 days", async () => {
    const { active } = await loadStats(env.DB, TODAY);
    expect(active).toEqual({ today: 2, week: 3, month: 4 });
  });

  it("follows each day's first launches through sign-in to the first event", async () => {
    const { funnel } = await loadStats(env.DB, TODAY);
    expect(funnel).toEqual([
      { day: "2026-11-29", launched: 1, started: 1, signedIn: 1, created: 0 },
      { day: "2026-11-23", launched: 2, started: 2, signedIn: 1, created: 1 },
    ]);
  });

  it("lists active installs for each of the last 30 days, empty days included", async () => {
    const { daily } = await loadStats(env.DB, TODAY);
    expect(daily).toHaveLength(30);
    expect(daily[0]).toEqual({ day: "2026-11-01", installs: 0 });
    expect(daily[29]).toEqual({ day: "2026-11-30", installs: 2 });
    expect(daily.filter((d) => d.installs > 0)).toEqual([
      { day: "2026-11-23", installs: 2 },
      { day: "2026-11-24", installs: 1 },
      { day: "2026-11-25", installs: 1 },
      { day: "2026-11-29", installs: 1 },
      { day: "2026-11-30", installs: 2 },
    ]);
  });

  it("counts active installs by week, Monday first, newest on top", async () => {
    const { weekly } = await loadStats(env.DB, TODAY);
    expect(weekly).toEqual([
      { week: "2026-11-30", installs: 2 },
      { week: "2026-11-23", installs: 4 },
      { week: "2026-10-19", installs: 1 },
      { week: "2026-09-28", installs: 1 },
    ]);
  });

  it("measures which new installs are still active 1, 7 and 30 days after the first launch, by its week", async () => {
    const { cohorts } = await loadStats(env.DB, TODAY);
    // D has no first launch on record (it updated from a version without statistics): it is in no cohort
    expect(cohorts).toEqual([
      { week: "2026-11-23", installs: 3, day1: { retained: 1, eligible: 2 }, day7: { retained: 0, eligible: 0 }, day30: { retained: 0, eligible: 0 } },
      { week: "2026-09-28", installs: 1, day1: { retained: 1, eligible: 1 }, day7: { retained: 0, eligible: 1 }, day30: { retained: 0, eligible: 1 } },
    ]);
  });

  it("splits the installs of the last 30 days by version, language, country, package and Windows", async () => {
    const { breakdowns } = await loadStats(env.DB, TODAY);
    expect(breakdowns).toEqual({
      version: [
        { value: "0.16.0", installs: 3 },
        { value: "0.15.0", installs: 1 },
      ],
      lang: [
        { value: "en", installs: 2 },
        { value: "de", installs: 1 },
        { value: "ru", installs: 1 },
      ],
      country: [
        { value: "US", installs: 2 },
        { value: "DE", installs: 1 },
        { value: "PL", installs: 1 },
      ],
      pkg: [
        { value: "store", installs: 3 },
        { value: "installer", installs: 1 },
      ],
      os: [{ value: "10.0.26100", installs: 4 }],
    });
  });

  it("counts the events of the last 30 days by name and detail", async () => {
    const { events } = await loadStats(env.DB, TODAY);
    expect(events).toEqual([
      { name: "app_started", detail: "", count: 4, installs: 3 },
      { name: "event_created", detail: "form", count: 1, installs: 1 },
      { name: "first_launch", detail: "", count: 3, installs: 3 },
      { name: "sign_in_failed", detail: "timeout", count: 1, installs: 1 },
      { name: "sign_in_ok", detail: "", count: 2, installs: 2 },
      { name: "sign_in_started", detail: "", count: 3, installs: 3 },
    ]);
  });

  it("counts the installs active in the last 30 days that have no first launch on record", async () => {
    // D updated from a version without statistics; E has a first launch but was last seen in October
    expect((await loadStats(env.DB, TODAY)).legacy).toBe(1);
  });
});

describe("versions", () => {
  it("measure how stable each version was in the last 30 days, the newest first", async () => {
    await seed([
      { install: "a", name: "app_started", day: "2026-11-30", version: "0.17.0" },
      { install: "a", name: "panic", day: "2026-11-29", props: { place: "src/sync.rs:1", count: "2" }, version: "0.17.0" },
      { install: "a", name: "error", day: "2026-11-29", props: { op: "events_list", kind: "network", status: "none", reason: "none", count: "3" }, version: "0.17.0" },
      { install: "a", name: "error", day: "2026-11-28", props: { op: "events_list", kind: "network", status: "none", reason: "none" }, version: "0.17.0" },
      { install: "b", name: "window_error", day: "2026-11-29", props: { type: "Error", window: "main", frames: "none", count: "1" }, version: "0.17.0" },
      { install: "c", name: "app_started", day: "2026-11-29", version: "0.17.0" },
      { install: "d", name: "app_started", day: "2026-11-29", version: "0.18.0" },
      { install: "e", name: "panic", day: "2026-10-01", props: { place: "src/sync.rs:1", count: "1" }, version: "0.18.0" },
    ]);
    expect((await loadStats(env.DB, TODAY)).stability).toEqual([
      { version: "0.18.0", installs: 1, panicked: 0, windowFailed: 0, errors: 0, crashes: 0 },
      { version: "0.17.0", installs: 3, panicked: 1, windowFailed: 1, errors: 4, crashes: 3 },
    ]);
  });

  it("leave out of the stability an install that told only that statistics were turned off: it can tell no crash", async () => {
    await seed([
      { install: "a", name: "app_started", day: "2026-11-30", version: "0.18.0" },
      { install: "b", name: "stats_off", day: "2026-11-30", props: { where: "notice" }, version: "0.18.0" },
      { install: "c", name: "stats_off", day: "2026-11-30", props: { where: "notice" }, version: "0.17.0" },
    ]);
    const stats = await loadStats(env.DB, TODAY);
    expect(stats.stability).toEqual([{ version: "0.18.0", installs: 1, panicked: 0, windowFailed: 0, errors: 0, crashes: 0 }]);
    expect(stats.active.today).toBe(3);
  });

  it("count the installs that updated to each version and the median days from its first install", async () => {
    await seed([
      { install: "a", name: "app_started", day: "2026-11-01", version: "0.16.0" },
      { install: "a", name: "app_started", day: "2026-11-20", version: "0.17.0" },
      { install: "b", name: "app_started", day: "2026-11-02", version: "0.16.0" },
      { install: "b", name: "app_started", day: "2026-11-24", version: "0.17.0" },
      { install: "b", name: "app_started", day: "2026-11-25", version: "0.17.0" },
      { install: "c", name: "first_launch", day: "2026-11-18", version: "0.17.0" },
    ]);
    expect((await loadStats(env.DB, TODAY)).updates).toEqual([
      { version: "0.17.0", released: "2026-11-18", updated: 2, medianDays: 4 },
      { version: "0.16.0", released: "2026-11-01", updated: 0, medianDays: null },
    ]);
  });

  it("order the versions of an install by when it was first seen on each, not by their text", async () => {
    await seed([
      { install: "a", name: "app_started", day: "2026-11-20", version: "0.18.9" },
      { install: "a", name: "app_started", day: "2026-11-20", version: "0.18.10" },
    ]);
    expect((await loadStats(env.DB, TODAY)).updates).toEqual([
      { version: "0.18.10", released: "2026-11-20", updated: 1, medianDays: 0 },
      { version: "0.18.9", released: "2026-11-20", updated: 0, medianDays: null },
    ]);
  });

  it("put the newer of two versions released on the same day first, by number", async () => {
    await seed([
      { install: "a", name: "app_started", day: "2026-11-20", version: "0.18.8" },
      { install: "a", name: "app_started", day: "2026-11-20", version: "0.18.9" },
    ]);
    expect((await loadStats(env.DB, TODAY)).updates.map((update) => update.version)).toEqual(["0.18.9", "0.18.8"]);
  });

  it("keep the newer of two versions released on the oldest listed day, by number", async () => {
    await seed([
      ...Array.from({ length: 11 }, (_, i) => ({ install: "a", name: "app_started", day: `2026-11-${10 + i}`, version: `0.17.${i}` })),
      { install: "b", name: "app_started", day: "2026-11-01", version: "0.16.9" },
      { install: "b", name: "app_started", day: "2026-11-01", version: "0.16.10" },
    ]);
    const versions = (await loadStats(env.DB, TODAY)).updates.map((update) => update.version);
    expect(versions).toHaveLength(12);
    expect(versions.at(-1)).toBe("0.16.10");
  });

  it("take the middle lag when an odd number of installs updated", async () => {
    await seed([
      { install: "r", name: "first_launch", day: "2026-11-10", version: "0.17.0" },
      ...["a", "b", "c"].flatMap((install, i) => [
        { install, name: "app_started", day: "2026-11-01", version: "0.16.0" },
        { install, name: "app_started", day: `2026-11-1${[1, 3, 9][i]}`, version: "0.17.0" },
      ]),
    ]);
    expect((await loadStats(env.DB, TODAY)).updates[0]).toEqual({ version: "0.17.0", released: "2026-11-10", updated: 3, medianDays: 3 });
  });
});

describe("statistics turned off", () => {
  it("counts the installs of the last 30 days by where it was turned off and how far each got", async () => {
    await seed([
      { install: "x", name: "first_launch", day: "2026-11-20" },
      { install: "x", name: "stats_off", day: "2026-11-20", props: { where: "settings" } },
      { install: "y", name: "first_launch", day: "2026-11-21" },
      { install: "y", name: "sign_in_started", day: "2026-11-21" },
      { install: "y", name: "sign_in_ok", day: "2026-11-21" },
      { install: "y", name: "stats_off", day: "2026-11-22", props: { where: "settings" } },
      { install: "z", name: "stats_off", day: "2026-11-23", props: { where: "notice" } },
      { install: "s", name: "first_launch", day: "2026-11-24" },
      { install: "s", name: "sign_in_started", day: "2026-11-24" },
      { install: "s", name: "stats_off", day: "2026-11-24", props: { where: "sign_in" } },
      { install: "v", name: "sign_in_ok", day: "2026-11-25" },
      { install: "v", name: "event_created", day: "2026-11-25" },
      { install: "v", name: "stats_off", day: "2026-11-26", props: { where: "settings" } },
      { install: "w", name: "first_launch", day: "2026-10-01" },
      { install: "w", name: "stats_off", day: "2026-10-01", props: { where: "settings" } },
    ]);
    expect((await loadStats(env.DB, TODAY)).statsOff).toEqual([
      { where: "notice", step: "none", installs: 1 },
      { where: "settings", step: "created", installs: 1 },
      { where: "settings", step: "launched", installs: 1 },
      { where: "settings", step: "signedIn", installs: 1 },
      { where: "sign_in", step: "started", installs: 1 },
    ]);
  });
});

describe("statistics turned off twice", () => {
  it("count an install by where it was turned off last", async () => {
    await seed([
      { install: "x", name: "stats_off", day: "2026-11-20", props: { where: "settings" } },
      { install: "x", name: "stats_off", day: "2026-11-22", props: { where: "notice" } },
    ]);
    expect((await loadStats(env.DB, TODAY)).statsOff).toEqual([{ where: "notice", step: "none", installs: 1 }]);
  });
});

describe("server losses", () => {
  it("add up what the server left out in the last 30 days by reason, with the days it happened", async () => {
    const insert = env.DB.prepare("INSERT INTO rejections (day, reason, count) VALUES (?, ?, ?)");
    await env.DB.batch([
      insert.bind(TODAY, "name", 3),
      insert.bind("2026-11-29", "name", 2),
      insert.bind("2026-11-29", "day_full", 1),
      insert.bind("2026-10-01", "lang", 5),
    ]);
    expect((await loadStats(env.DB, TODAY)).losses).toEqual([
      { reason: "name", count: 5, days: 2 },
      { reason: "day_full", count: 1, days: 1 },
    ]);
  });
});

describe("errors", () => {
  const rateLimit = { op: "events_list", kind: "google", status: "403", reason: "rateLimitExceeded" };
  const offline = { op: "events_list", kind: "network", status: "none", reason: "none" };
  const error = (install: string, day: string, props: Record<string, string>, version: string) => ({ install, name: "error", day, props, version });

  it("groups the errors of the last 30 days by what failed and how, the most widespread first", async () => {
    await seed([
      error("c", "2026-11-30", rateLimit, "0.17.0"),
      error("c", "2026-11-29", rateLimit, "0.17.0"),
      error("c", "2026-11-28", rateLimit, "0.17.0"),
      error("a", "2026-11-30", offline, "0.17.0"),
      error("a", "2026-11-29", offline, "0.17.0"),
      error("b", "2026-11-01", offline, "0.9.0"),
      error("d", "2026-10-31", rateLimit, "0.10.0"),
      { install: "a", name: "app_started", day: "2026-11-30" },
    ]);
    expect((await loadStats(env.DB, TODAY)).errors).toEqual([
      { ...offline, count: 3, days: 3, installs: 2, versions: ["0.9.0", "0.17.0"] },
      { ...rateLimit, count: 3, days: 3, installs: 1, versions: ["0.17.0"] },
    ]);
  });

  it("adds up the counts of an error that came with one, and tells errors apart by cause and place", async () => {
    const denied = { op: "settings_save", kind: "other", status: "none", reason: "none", cause: "os_5", place: "src/config.rs:88" };
    await seed([
      error("a", "2026-11-30", { ...denied, count: "4" }, "0.18.0"),
      error("a", "2026-11-29", { ...denied, count: "2" }, "0.18.0"),
      error("b", "2026-11-29", { ...denied, place: "src/config.rs:90", count: "1" }, "0.18.0"),
    ]);
    expect((await loadStats(env.DB, TODAY)).errors).toEqual([
      { ...denied, count: 6, days: 2, installs: 1, versions: ["0.18.0"] },
      { ...denied, place: "src/config.rs:90", count: 1, days: 1, installs: 1, versions: ["0.18.0"] },
    ]);
  });
});

describe("errors on the day of an update", () => {
  it("count an install once a day even when it sent the error from two versions that day", async () => {
    const props = { op: "events_list", kind: "network", status: "none", reason: "none" };
    await seed([
      { install: "a", name: "error", day: "2026-11-30", props: { ...props, count: "2" }, version: "0.18.0" },
      { install: "a", name: "error", day: "2026-11-30", props: { ...props, count: "1" }, version: "0.19.0" },
    ]);
    const [error] = (await loadStats(env.DB, TODAY)).errors;
    expect([error?.count, error?.days, error?.installs]).toEqual([3, 1, 1]);
  });
});

describe("crashes", () => {
  const panic = (install: string, day: string, place: string, count: string, version = "0.17.0") =>
    ({ install, name: "panic", day, props: { place, count }, version });
  const typeError = { type: "TypeError", window: "main", frames: "index-B1a2.js:1:2345" };

  it("adds up the counts of the same crash in the last 30 days, the most widespread first, with the last day seen", async () => {
    await seed([
      panic("a", "2026-11-30", "src/sync.rs:214", "3"),
      panic("a", "2026-11-29", "src/sync.rs:214", "1", "0.16.0"),
      panic("b", "2026-11-02", "src/sync.rs:214", "2", "0.16.0"),
      panic("c", "2026-10-31", "src/sync.rs:214", "9"),
      panic("c", "2026-11-30", "src/tray.rs:5", "7"),
      { install: "c", name: "window_error", day: "2026-11-28", props: { ...typeError, count: "1" }, version: "0.17.0" },
      { install: "a", name: "error", day: "2026-11-30", props: { op: "events_list", kind: "network", status: "none", reason: "none" } },
    ]);
    expect((await loadStats(env.DB, TODAY)).crashes).toEqual([
      { name: "panic", props: { place: "src/sync.rs:214" }, count: 6, installs: 2, versions: ["0.16.0", "0.17.0"], last: "2026-11-30" },
      { name: "panic", props: { place: "src/tray.rs:5" }, count: 7, installs: 1, versions: ["0.17.0"], last: "2026-11-30" },
      { name: "window_error", props: typeError, count: 1, installs: 1, versions: ["0.17.0"], last: "2026-11-28" },
    ]);
  });
});

describe("today's limits", () => {
  const count = (day: string, key: string, events: number) =>
    env.DB.prepare("INSERT INTO usage (day, install_id, events) VALUES (?, ?, ?)").bind(day, key, events).run();

  it("reports how many events and installs were counted today", async () => {
    await count(TODAY, "*", 12);
    await count(TODAY, "+", 3);
    await count(TODAY, "3f2b8c1e-9a4d-4e6f-8b2a-1c5d7e9f0a3b", 9);
    await count("2026-11-29", "*", 700);
    await count("2026-11-29", "+", 40);
    expect((await loadStats(env.DB, TODAY)).limits).toEqual({ events: 12, installs: 3 });
  });

  it("reports zeros before the first event of the day", async () => {
    expect((await loadStats(env.DB, TODAY)).limits).toEqual({ events: 0, installs: 0 });
  });
});

describe("edge cases", () => {
  it("returns zeros and empty lists for an empty database", async () => {
    const stats = await loadStats(env.DB, TODAY);
    expect(stats.active).toEqual({ today: 0, week: 0, month: 0 });
    expect(stats.funnel).toEqual([]);
    expect(stats.daily).toHaveLength(30);
    expect(stats.daily.every((d) => d.installs === 0)).toBe(true);
    expect(stats.weekly).toEqual([]);
    expect(stats.cohorts).toEqual([]);
    expect(stats.breakdowns.country).toEqual([]);
    expect(stats.events).toEqual([]);
    expect(stats.errors).toEqual([]);
    expect(stats.legacy).toBe(0);
    expect(stats.stability).toEqual([]);
    expect(stats.updates).toEqual([]);
    expect(stats.statsOff).toEqual([]);
    expect(stats.losses).toEqual([]);
  });

  it("puts the first and the last day of the 7 and 30 day windows on the right side", async () => {
    await seed([
      { install: "in-30", name: "app_started", day: "2026-11-01" },
      { install: "out-30", name: "app_started", day: "2026-10-31" },
      { install: "in-7", name: "app_started", day: "2026-11-24" },
      { install: "out-7", name: "app_started", day: "2026-11-23" },
    ]);
    const { active } = await loadStats(env.DB, TODAY);
    expect(active).toEqual({ today: 0, week: 1, month: 3 });
  });

  it("counts an install without a country as unknown", async () => {
    await seed([{ install: "A", name: "app_started", day: TODAY, country: null }]);
    const { breakdowns } = await loadStats(env.DB, TODAY);
    expect(breakdowns.country).toEqual([{ value: "", installs: 1 }]);
  });

  it("counts a sign-in that succeeded later for the day of the first launch", async () => {
    await seed([
      { install: "A", name: "first_launch", day: "2026-11-20" },
      { install: "A", name: "sign_in_started", day: "2026-11-27" },
      { install: "A", name: "sign_in_ok", day: "2026-11-27" },
    ]);
    const { funnel } = await loadStats(env.DB, TODAY);
    expect(funnel).toEqual([{ day: "2026-11-20", launched: 1, started: 1, signedIn: 1, created: 0 }]);
  });

  it("keeps a cohort week on Monday when the first day is a Sunday or a Monday", async () => {
    await seed([
      { install: "sunday", name: "first_launch", day: "2026-11-22" },
      { install: "monday", name: "first_launch", day: "2026-11-23" },
    ]);
    const { cohorts } = await loadStats(env.DB, TODAY);
    expect(cohorts.map((c) => [c.week, c.installs])).toEqual([
      ["2026-11-23", 1],
      ["2026-11-16", 1],
    ]);
  });

  it("counts an install for day N only when that day is over", async () => {
    await seed([
      { install: "yesterday", name: "first_launch", day: "2026-11-29" },
      { install: "yesterday", name: "app_started", day: "2026-11-30" },
      { install: "two-days", name: "first_launch", day: "2026-11-28" },
      { install: "two-days", name: "app_started", day: "2026-11-29" },
      { install: "eight-days", name: "first_launch", day: "2026-11-22" },
      { install: "eight-days", name: "app_started", day: "2026-11-29" },
      { install: "seven-days", name: "first_launch", day: "2026-11-23" },
    ]);
    const { cohorts } = await loadStats(env.DB, TODAY);
    expect(cohorts).toEqual([
      // today is day 1 of "yesterday" and day 7 of "seven-days": neither is over yet
      { week: "2026-11-23", installs: 3, day1: { retained: 1, eligible: 2 }, day7: { retained: 0, eligible: 0 }, day30: { retained: 0, eligible: 0 } },
      { week: "2026-11-16", installs: 1, day1: { retained: 1, eligible: 1 }, day7: { retained: 1, eligible: 1 }, day30: { retained: 0, eligible: 0 } },
    ]);
  });

  it("starts a cohort at the first launch, not at an event that arrived with an earlier date", async () => {
    await seed([
      { install: "A", name: "app_started", day: "2026-11-10" },
      { install: "A", name: "first_launch", day: "2026-11-17" },
      { install: "A", name: "app_started", day: "2026-11-18" },
    ]);
    const { cohorts } = await loadStats(env.DB, TODAY);
    expect(cohorts).toEqual([
      { week: "2026-11-16", installs: 1, day1: { retained: 1, eligible: 1 }, day7: { retained: 0, eligible: 1 }, day30: { retained: 0, eligible: 0 } },
    ]);
  });

  it("does not count the steps of installs that were not first launched in the funnel's 30 days", async () => {
    await seed([
      { install: "old", name: "first_launch", day: "2026-10-01" },
      { install: "old", name: "sign_in_ok", day: "2026-11-29" },
      { install: "updated", name: "sign_in_started", day: "2026-11-29" },
      { install: "updated", name: "event_created", day: "2026-11-29", props: { via: "form" } },
      { install: "new", name: "first_launch", day: "2026-11-29" },
    ]);
    const { funnel } = await loadStats(env.DB, TODAY);
    expect(funnel).toEqual([{ day: "2026-11-29", launched: 1, started: 0, signedIn: 0, created: 0 }]);
  });

  it("shows only the last 12 weeks", async () => {
    await seed([
      { install: "old", name: "first_launch", day: "2026-09-13" },
      { install: "edge", name: "first_launch", day: "2026-09-14" },
    ]);
    const { weekly, cohorts } = await loadStats(env.DB, TODAY);
    expect(weekly).toEqual([{ week: "2026-09-14", installs: 1 }]);
    expect(cohorts.map((c) => c.week)).toEqual(["2026-09-14"]);
  });
});

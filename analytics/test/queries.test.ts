import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { parsePeriod, spanOf } from "../src/period";
import { loadErrors } from "../src/queries/errors";
import { loadOverview } from "../src/queries/overview";
import { loadService } from "../src/queries/service";
import { COUNTRIES, seed, seedFiveInstalls, TODAY } from "./seed";

beforeEach(async () => {
  await env.DB.batch(["events", "install_days", "usage", "rejections"].map((table) => env.DB.prepare(`DELETE FROM ${table}`)));
});

describe("periods", () => {
  it("are today, 7 days, 30 days or all time, and 30 days for anything else", () => {
    expect(["1", "7", "30", "all", null, "", "90", "ALL"].map(parsePeriod)).toEqual(["1", "7", "30", "all", "30", "30", "30", "30"]);
  });

  it("end today and are compared with the window of the same length just before", () => {
    expect(spanOf("7", TODAY, "2026-01-01")).toEqual({
      period: "7",
      firstDay: "2026-01-01",
      current: { from: "2026-11-24", to: TODAY },
      previous: { from: "2026-11-17", to: "2026-11-23" },
    });
    expect(spanOf("30", TODAY, "2026-01-01")).toMatchObject({
      current: { from: "2026-11-01", to: TODAY },
      previous: { from: "2026-10-02", to: "2026-10-31" },
    });
  });

  it("take today alone for one day and compare it with the whole day before", () => {
    expect(spanOf("1", TODAY, "2026-01-01")).toEqual({
      period: "1",
      firstDay: "2026-01-01",
      current: { from: TODAY, to: TODAY },
      previous: { from: "2026-11-29", to: "2026-11-29" },
    });
    expect(spanOf("1", TODAY, TODAY).previous).toBeNull();
  });

  it("compare with the window before only when it is all kept", () => {
    expect(spanOf("30", TODAY, "2026-10-02").previous).toEqual({ from: "2026-10-02", to: "2026-10-31" });
    expect(spanOf("30", TODAY, "2026-10-03").previous).toBeNull();
    expect(spanOf("7", TODAY, "2026-11-20").previous).toBeNull();
    expect(spanOf("7", TODAY, TODAY).previous).toBeNull();
  });

  it("start all time at the first day kept, with nothing to compare it with", () => {
    expect(spanOf("all", TODAY, "2026-10-01")).toEqual({
      period: "all",
      firstDay: "2026-10-01",
      current: { from: "2026-10-01", to: TODAY },
      previous: null,
    });
  });
});

describe("overview", () => {
  beforeEach(seedFiveInstalls);

  it("counts the active and the new installs and how far the new ones got, now and in the window before", async () => {
    const { summary, previous } = await loadOverview(env.DB, TODAY, "30");
    expect(summary).toMatchObject({ active: 4, launched: 3, started: 3, signedIn: 2, created: 1 });
    // D on 10-20 and E on 10-02 were active; E was first launched on 10-01, a day before that window
    expect(previous).toMatchObject({ active: 2, launched: 0, started: 0, signedIn: 0, created: 0 });
  });

  it("follows the chosen period", async () => {
    expect((await loadOverview(env.DB, TODAY, "7")).summary).toMatchObject({ active: 3, launched: 1, signedIn: 1 });
    const all = await loadOverview(env.DB, TODAY, "all");
    expect(all.summary).toMatchObject({ active: 5, launched: 4, created: 1 });
    expect(all.previous).toBeNull();
    expect(all.span.current.from).toBe("2026-10-01");
  });

  it("splits the active installs of each day into new that day and returning, empty days included", async () => {
    const { daily } = await loadOverview(env.DB, TODAY, "30");
    expect(daily).toHaveLength(30);
    expect(daily[0]).toEqual({ day: "2026-11-01", fresh: 0, returning: 0 });
    expect(daily.filter((d) => d.fresh + d.returning > 0)).toEqual([
      { day: "2026-11-23", fresh: 2, returning: 0 },
      { day: "2026-11-24", fresh: 0, returning: 1 },
      { day: "2026-11-25", fresh: 0, returning: 1 },
      { day: "2026-11-29", fresh: 1, returning: 0 },
      { day: "2026-11-30", fresh: 0, returning: 2 },
    ]);
  });

  it("measures stickiness as the active installs of a day over those of their 7 days", async () => {
    // the 7 days to 11-30: A, C and D, on 5 install-days; the 7 days before: A and B, one day each
    expect((await loadOverview(env.DB, TODAY, "7")).summary.stickiness).toEqual({ daily: 5, weekly: 21 });
    expect((await loadOverview(env.DB, TODAY, "30")).summary.stickiness).toEqual({ daily: 7, weekly: 35 });
  });

  it("measures which new installs are still active 1, 7 and 30 days after the first launch, by its week", async () => {
    // D has no first launch on record (it updated from a version without statistics): it is in no cohort
    expect((await loadOverview(env.DB, TODAY, "30")).cohorts).toEqual([
      { week: "2026-11-23", installs: 3, day1: { retained: 1, eligible: 2 }, day7: { retained: 0, eligible: 0 }, day30: { retained: 0, eligible: 0 } },
      { week: "2026-09-28", installs: 1, day1: { retained: 1, eligible: 1 }, day7: { retained: 0, eligible: 1 }, day30: { retained: 0, eligible: 1 } },
    ]);
    expect((await loadOverview(env.DB, TODAY, "all")).cohorts.map((c) => c.week)).toEqual(["2026-11-23", "2026-09-28"]);
  });

  it("splits the countries into installs new in the period, installed earlier and updated from a version without statistics", async () => {
    await seed([
      { install: "F", name: "first_launch", day: "2026-10-05", country: "DE" },
      { install: "F", name: "app_started", day: "2026-11-28", country: "DE" },
    ]);
    expect((await loadOverview(env.DB, TODAY, "30")).countries).toEqual([
      { value: "DE", fresh: 1, earlier: 1, legacy: 0 },
      { value: "US", fresh: 1, earlier: 0, legacy: 1 },
      { value: "PL", fresh: 1, earlier: 0, legacy: 0 },
    ]);
  });

  it("splits the installs of the period by version and package", async () => {
    const overview = await loadOverview(env.DB, TODAY, "30");
    expect(overview.versions).toEqual([
      { value: "0.16.0", installs: 3 },
      { value: "0.15.0", installs: 1 },
    ]);
    expect(overview.packages).toEqual([
      { value: "store", installs: 3 },
      { value: "installer", installs: 1 },
    ]);
  });

  it("splits installs that tried the demo after dismissing the card by their first subsequent sign-in", async () => {
    await seed([
      ...["trial", "joined", "old"].flatMap((install) => ["demo_closed", "demo_used", "demo_used"].map((name, i) => ({ install, name, day: TODAY, at: 100 + i }))),
      { install: "never", name: "demo_used", day: TODAY, at: 100 },
      { install: "early", name: "demo_used", day: TODAY, at: 99 },
      { install: "early", name: "demo_closed", day: TODAY, at: 100 },
      { install: "early", name: "sign_in_ok", day: TODAY, at: 101 },
      { install: "old", name: "sign_in_ok", day: "2026-09-10", at: 1 },
      { install: "joined", name: "sign_in_ok", day: TODAY, at: 103 },
      { install: "other", name: "sign_in_ok", day: TODAY, at: 104 },
      { install: "trial", name: "sign_in_ok", day: "2026-12-01", at: 105 },
    ]);
    expect((await loadOverview(env.DB, TODAY, "30")).demo).toEqual({ joined: 1, unsigned: 1 });
  });

  it("counts the demo tried in the chosen period only, from its first day to today", async () => {
    const tried = (install: string, day: string) => ["demo_closed", "demo_used"].map((name, i) => ({ install, name, day, at: 100 + i }));
    await seed([
      ...tried("before", "2026-10-31"),
      ...tried("first", "2026-11-01"),
      ...tried("week", "2026-11-24"),
      ...tried("today", TODAY),
      ...tried("tomorrow", "2026-12-01"),
      { install: "first", name: "sign_in_ok", day: "2026-11-20", at: 200 },
      { install: "week", name: "demo_closed", day: "2026-10-01", at: 1 },
    ]);
    const demo = async (period: "7" | "30" | "all") => (await loadOverview(env.DB, TODAY, period)).demo;
    expect(await demo("7")).toEqual({ joined: 0, unsigned: 2 });
    expect(await demo("30")).toEqual({ joined: 1, unsigned: 2 });
    expect(await demo("all")).toEqual({ joined: 1, unsigned: 3 });
  });

  it("counts the demo used in the same moment the card was dismissed, and not in the moment of the sign-in", async () => {
    await seed([
      { install: "quick", name: "demo_closed", day: TODAY, at: 100 },
      { install: "quick", name: "demo_used", day: TODAY, at: 100 },
      { install: "signed", name: "demo_closed", day: TODAY, at: 100 },
      { install: "signed", name: "demo_used", day: TODAY, at: 101 },
      { install: "signed", name: "sign_in_ok", day: TODAY, at: 101 },
    ]);
    expect((await loadOverview(env.DB, TODAY, "30")).demo).toEqual({ joined: 0, unsigned: 1 });
  });

  it("counts preview actions by install separately from Google sign-ins", async () => {
    await seed(["demo_closed", "demo_used", "demo_used"].map((name, i) => ({ install: "trial", name, day: TODAY, at: 100 + i })));
    expect((await loadOverview(env.DB, TODAY, "30")).signIn).toEqual(expect.arrayContaining([
      { name: "demo_closed", detail: "", count: 1, installs: 1 },
      { name: "demo_used", detail: "", count: 2, installs: 1 },
    ]));
  });

  it("counts the sign-in events of the period by name and detail", async () => {
    expect((await loadOverview(env.DB, TODAY, "30")).signIn).toEqual([
      { name: "sign_in_failed", detail: "timeout", count: 1, installs: 1 },
      { name: "sign_in_ok", detail: "", count: 2, installs: 2 },
      { name: "sign_in_started", detail: "", count: 3, installs: 3 },
    ]);
  });

  it("counts an install without a country as unknown", async () => {
    await seed([{ install: "G", name: "app_started", day: TODAY, country: null }]);
    expect((await loadOverview(env.DB, TODAY, "7")).countries).toContainEqual({ value: "", fresh: 0, earlier: 0, legacy: 1 });
  });
});

describe("overview edge cases", () => {
  it("returns zeros and empty lists for an empty database, and starts all time today", async () => {
    const overview = await loadOverview(env.DB, TODAY, "all");
    expect(overview.span.current).toEqual({ from: TODAY, to: TODAY });
    expect(overview.summary).toEqual({ active: 0, launched: 0, started: 0, signedIn: 0, created: 0, stickiness: { daily: 0, weekly: 0 } });
    expect(overview.daily).toEqual([{ day: TODAY, fresh: 0, returning: 0 }]);
    expect(overview.cohorts).toEqual([]);
    expect(overview.countries).toEqual([]);
    expect(overview.updates).toEqual([]);
    expect(overview.demo).toEqual({ joined: 0, unsigned: 0 });
    expect(overview.newEvents.installs).toBe(0);
  });

  it("puts the first and the last day of the windows on the right side", async () => {
    await seed([
      { install: "in-30", name: "app_started", day: "2026-11-01" },
      { install: "before-30", name: "app_started", day: "2026-10-31" },
      { install: "first-of-before-30", name: "app_started", day: "2026-10-02" },
      { install: "out", name: "app_started", day: "2026-10-01" },
      { install: "in-7", name: "app_started", day: "2026-11-24" },
      { install: "before-7", name: "app_started", day: "2026-11-23" },
    ]);
    const month = await loadOverview(env.DB, TODAY, "30");
    expect([month.summary.active, month.previous?.active]).toEqual([3, 2]);
    const week = await loadOverview(env.DB, TODAY, "7");
    expect([week.summary.active, week.previous?.active]).toEqual([1, 1]);
  });

  it("counts a sign-in that succeeded days after the first launch", async () => {
    await seed([
      { install: "A", name: "first_launch", day: "2026-11-20" },
      { install: "A", name: "sign_in_ok", day: "2026-11-27" },
    ]);
    expect((await loadOverview(env.DB, "2026-11-30", "30")).summary).toMatchObject({ launched: 1, signedIn: 1 });
  });

  it("does not count in the window before a step taken after it", async () => {
    await seed([
      { install: "A", name: "first_launch", day: "2026-11-20" },
      { install: "A", name: "sign_in_started", day: "2026-11-23" },
      { install: "A", name: "sign_in_ok", day: "2026-11-24" },
      { install: "A", name: "event_created", day: "2026-11-28", props: { via: "form" } },
      { install: "kept-since", name: "app_started", day: "2026-11-10" },
    ]);
    expect((await loadOverview(env.DB, TODAY, "7")).previous).toMatchObject({ launched: 1, started: 1, signedIn: 0, created: 0 });
  });

  it("counts an install that was seen from two countries once, by the country it was seen from last", async () => {
    await seed([
      { install: "A", name: "first_launch", day: "2026-11-20", country: "DE" },
      { install: "A", name: "app_started", day: "2026-11-28", country: "PL" },
      { install: "A", name: "app_started", day: "2026-11-27", country: "DE" },
    ]);
    expect((await loadOverview(env.DB, TODAY, "30")).countries).toEqual([{ value: "PL", fresh: 1, earlier: 0, legacy: 0 }]);
  });

  it("lists every country, however many there are", async () => {
    await seed(COUNTRIES.map((country) => ({ install: country, name: "app_started", day: TODAY, country })));
    expect((await loadOverview(env.DB, TODAY, "30")).countries).toHaveLength(COUNTRIES.length);
  });

  it("does not count as active an install that only said statistics were turned off", async () => {
    await seed([
      { install: "a", name: "app_started", day: TODAY },
      { install: "off", name: "stats_off", day: TODAY, props: { where: "notice" }, country: "DE" },
    ]);
    const overview = await loadOverview(env.DB, TODAY, "7");
    expect(overview.summary.active).toBe(1);
    expect(overview.summary.stickiness).toEqual({ daily: 1, weekly: 7 });
    expect(overview.daily.at(-1)).toEqual({ day: TODAY, fresh: 0, returning: 1 });
    expect(overview.countries).toEqual([{ value: "US", fresh: 0, earlier: 0, legacy: 1 }]);
    expect(overview.versions).toEqual([{ value: "0.16.0", installs: 1 }]);
    expect(overview.packages).toEqual([{ value: "store", installs: 1 }]);
  });

  it("does not count the steps of installs that were not first launched in the period", async () => {
    await seed([
      { install: "old", name: "first_launch", day: "2026-10-01" },
      { install: "old", name: "sign_in_ok", day: "2026-11-29" },
      { install: "updated", name: "sign_in_started", day: "2026-11-29" },
      { install: "updated", name: "event_created", day: "2026-11-29", props: { via: "form" } },
      { install: "new", name: "first_launch", day: "2026-11-29" },
    ]);
    expect((await loadOverview(env.DB, TODAY, "30")).summary).toMatchObject({ launched: 1, started: 0, signedIn: 0, created: 0 });
  });

  it("measures the retention over the last 12 weeks whatever the period, so that day 30 is seen in 7 and 30 days", async () => {
    await seed([
      { install: "old", name: "first_launch", day: "2026-09-13" },
      { install: "kept", name: "first_launch", day: "2026-10-21" },
      { install: "kept", name: "app_started", day: "2026-11-21" },
    ]);
    for (const period of ["7", "30"] as const) {
      const { cohorts, cohortsFrom } = await loadOverview(env.DB, TODAY, period);
      expect(cohortsFrom).toBe("2026-09-14");
      expect(cohorts).toContainEqual({
        week: "2026-10-19",
        installs: 1,
        day1: { retained: 1, eligible: 1 },
        day7: { retained: 1, eligible: 1 },
        day30: { retained: 1, eligible: 1 },
      });
      expect(cohorts.map((c) => c.week)).not.toContain("2026-09-07");
    }
    const all = await loadOverview(env.DB, TODAY, "all");
    expect(all.cohortsFrom).toBe("2026-09-13");
    expect(all.cohorts.map((c) => c.week)).toContain("2026-09-07");
  });

  it("starts the retention at the first day kept when that is later than 12 weeks ago", async () => {
    await seed([{ install: "a", name: "first_launch", day: "2026-10-01" }]);
    expect((await loadOverview(env.DB, TODAY, "30")).cohortsFrom).toBe("2026-10-01");
  });

  it("keeps a cohort week on Monday when the first day is a Sunday or a Monday", async () => {
    await seed([
      { install: "sunday", name: "first_launch", day: "2026-11-22" },
      { install: "monday", name: "first_launch", day: "2026-11-23" },
    ]);
    expect((await loadOverview(env.DB, TODAY, "30")).cohorts.map((c) => [c.week, c.installs])).toEqual([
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
    expect((await loadOverview(env.DB, TODAY, "30")).cohorts).toEqual([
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
    expect((await loadOverview(env.DB, TODAY, "30")).cohorts).toEqual([
      { week: "2026-11-16", installs: 1, day1: { retained: 1, eligible: 1 }, day7: { retained: 0, eligible: 1 }, day30: { retained: 0, eligible: 0 } },
    ]);
  });
});

describe("the events of 0.19.1", () => {
  const on = (install: string, version: string, name: string, props?: Record<string, string>, day = TODAY) => ({ install, name, day, version, props });

  it("are counted among the installs on 0.19.1 or later only, by number and not by text", async () => {
    await seed([
      on("a", "0.19.1", "window_opened"),
      on("a", "0.19.1", "app_started", { autostart: "on", launch: "startup" }, "2026-11-29"),
      on("a", "0.19.1", "app_started", { autostart: "on", launch: "manual" }),
      on("a", "0.19.1", "notification_clicked", { action: "open" }),
      on("a", "0.19.1", "notification_clicked", { action: "join" }),
      on("a", "0.19.1", "event_changed"),
      on("a", "0.19.1", "event_changed"),
      on("b", "0.20.0", "app_started", { autostart: "on", launch: "startup" }, "2026-11-28"),
      on("b", "0.20.0", "app_started", { autostart: "off", launch: "manual" }),
      on("b", "0.20.0", "notification_clicked", { action: "open" }),
      on("b", "0.20.0", "event_deleted"),
      on("c", "1.0.0", "app_started", { autostart: "off", launch: "manual" }),
      // "0.9.0" is after "0.19.1" as text and before it as a version
      on("old", "0.9.0", "window_opened"),
      on("old", "0.19.0", "app_started"),
    ]);
    expect((await loadOverview(env.DB, TODAY, "30")).newEvents).toEqual({
      installs: 3,
      windowOpened: 1,
      autostartOn: 1,
      startupLaunches: 2,
      manualLaunches: 3,
      opened: 2,
      joined: 1,
      clickers: 2,
      changed: 2,
      changedInstalls: 1,
      deleted: 1,
      deletedInstalls: 1,
      launched: 0,
      loaded: 0,
      medianWaitMs: null,
    });
  });

  it("are all zero while no install is on 0.19.1", async () => {
    await seed([on("old", "0.19.0", "app_started")]);
    expect((await loadOverview(env.DB, TODAY, "30")).newEvents).toMatchObject({ installs: 0, windowOpened: 0, opened: 0, medianWaitMs: null });
  });

  it("measure the median time from the first launch to the first calendar loaded, by the time on the computer", async () => {
    const start = Date.parse(`${TODAY}T08:00:00Z`);
    const launch = (install: string, waitMs: number | null) => [
      { install, name: "first_launch", day: TODAY, at: start, version: "0.19.1" },
      ...(waitMs === null ? [] : [{ install, name: "calendar_loaded", day: TODAY, at: start + waitMs, version: "0.19.1" }]),
    ];
    await seed([
      ...launch("a", 30_000),
      ...launch("b", 90_000),
      ...launch("c", 600_000),
      ...launch("never", null),
      { install: "a", name: "calendar_loaded", day: TODAY, at: start + 900_000, version: "0.19.1" },
    ]);
    expect((await loadOverview(env.DB, TODAY, "30")).newEvents).toMatchObject({ launched: 4, loaded: 3, medianWaitMs: 90_000 });
  });

  it("are counted within the period only", async () => {
    await seed([on("a", "0.19.1", "window_opened", undefined, "2026-11-20")]);
    expect((await loadOverview(env.DB, TODAY, "7")).newEvents).toMatchObject({ installs: 0, windowOpened: 0 });
  });

  it("measure the wait only for installs first launched on 0.19.1 or later", async () => {
    await seed([on("a", "0.19.0", "first_launch", undefined, "2026-11-20"), on("a", "0.19.1", "calendar_loaded")]);
    expect((await loadOverview(env.DB, TODAY, "30")).newEvents).toMatchObject({ launched: 0, loaded: 0, medianWaitMs: null });
  });

  it("leave out an install that only said statistics were turned off: it can tell nothing else", async () => {
    await seed([on("a", "0.19.1", "app_started", { autostart: "on", launch: "manual" }), on("b", "0.19.1", "stats_off", { where: "notice" })]);
    expect((await loadOverview(env.DB, TODAY, "30")).newEvents).toMatchObject({ installs: 1, autostartOn: 1 });
  });
});

describe("the use of Google Tasks", () => {
  const on = (install: string, name: string, extra: { props?: Record<string, string>; day?: string; at?: number; country?: string | null; version?: string } = {}) => ({
    install,
    name,
    day: extra.day ?? TODAY,
    version: extra.version ?? "0.20.1",
    country: extra.country === undefined ? "JP" : extra.country,
    ...(extra.at === undefined ? {} : { at: extra.at }),
    ...(extra.props ? { props: extra.props } : {}),
  });
  const state = (open: string, panel = "tasks") => ({ props: { open, panel } });
  const tasksOf = async (period: "7" | "30" = "30") => (await loadOverview(env.DB, TODAY, period)).tasks;

  it("counts among the active installs on 0.20.1 or later those that did something with tasks and those with open tasks, by country", async () => {
    await seed([
      on("created", "task_created", { props: { kind: "subtask" } }),
      on("ticked", "task_completed"),
      on("changed", "task_changed", { country: "US" }),
      on("panel", "tasks_panel_opened", { country: "US" }),
      on("open", "tasks_state", state("10+", "calendars")),
      on("both", "tasks_state", state("1-9")),
      on("both", "task_completed"),
      on("empty", "tasks_state", state("none")),
      on("idle", "app_started", { country: null }),
      on("old", "task_created", { props: { kind: "task" }, version: "0.20.0" }),
      // "0.9.0" is after "0.20.1" as text and before it as a version
      on("older", "app_started", { version: "0.9.0" }),
    ]);
    expect(await tasksOf()).toEqual({
      since: "0.20.1",
      total: { active: 8, acted: 5, open: 2 },
      countries: [
        { value: "JP", active: 5, acted: 3, open: 2 },
        { value: "US", active: 2, acted: 2, open: 0 },
        { value: "", active: 1, acted: 0, open: 0 },
      ],
    });
  });

  it("takes the open tasks from the latest state of an install in the period", async () => {
    const noon = Date.parse(`${TODAY}T12:00:00Z`);
    await seed([
      on("emptied", "tasks_state", { ...state("1-9"), day: "2026-11-29", at: noon - 86_400_000 }),
      on("emptied", "tasks_state", { ...state("none"), at: noon }),
      on("filled", "tasks_state", { ...state("none"), day: "2026-11-29", at: noon - 86_400_000 }),
      on("filled", "tasks_state", { ...state("10+"), at: noon }),
    ]);
    expect((await tasksOf()).total).toEqual({ active: 2, acted: 0, open: 1 });
  });

  it("counts an install by the country it was seen from last, within the period only", async () => {
    await seed([
      on("moved", "task_changed", { country: "DE", day: "2026-11-29" }),
      on("moved", "app_started", { country: "JP" }),
      on("earlier", "task_changed", { day: "2026-11-10" }),
    ]);
    expect(await tasksOf("7")).toMatchObject({ total: { active: 1, acted: 1, open: 0 }, countries: [{ value: "JP", active: 1, acted: 1, open: 0 }] });
  });

  it("leaves out an install that only said statistics were turned off, and is all zero with no install on 0.20.1", async () => {
    await seed([on("off", "stats_off", { props: { where: "settings" } }), on("old", "task_changed", { version: "0.20.0" })]);
    expect(await tasksOf()).toEqual({ since: "0.20.1", total: { active: 0, acted: 0, open: 0 }, countries: [] });
  });
});

describe("versions", () => {
  it("measure how stable each version was in the period, the newest first", async () => {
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
    expect((await loadErrors(env.DB, TODAY, "30", null)).stability).toEqual([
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
    const errors = await loadErrors(env.DB, TODAY, "30", null);
    expect(errors.stability).toEqual([{ version: "0.18.0", installs: 1, panicked: 0, windowFailed: 0, errors: 0, crashes: 0 }]);
    expect(errors.summary.active).toBe(1);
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
    expect((await loadOverview(env.DB, TODAY, "30")).updates).toEqual([
      { version: "0.17.0", released: "2026-11-18", updated: 2, medianDays: 4 },
      { version: "0.16.0", released: "2026-11-01", updated: 0, medianDays: null },
    ]);
  });

  it("order the versions of an install by when it was first seen on each, not by their text", async () => {
    await seed([
      { install: "a", name: "app_started", day: "2026-11-20", version: "0.18.9" },
      { install: "a", name: "app_started", day: "2026-11-20", version: "0.18.10" },
    ]);
    expect((await loadOverview(env.DB, TODAY, "30")).updates).toEqual([
      { version: "0.18.10", released: "2026-11-20", updated: 1, medianDays: 0 },
      { version: "0.18.9", released: "2026-11-20", updated: 0, medianDays: null },
    ]);
  });

  it("keep the newer of two versions released on the oldest listed day, by number", async () => {
    await seed([
      ...Array.from({ length: 11 }, (_, i) => ({ install: "a", name: "app_started", day: `2026-11-${10 + i}`, version: `0.17.${i}` })),
      { install: "b", name: "app_started", day: "2026-11-01", version: "0.16.9" },
      { install: "b", name: "app_started", day: "2026-11-01", version: "0.16.10" },
    ]);
    const versions = (await loadOverview(env.DB, TODAY, "30")).updates.map((update) => update.version);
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
    expect((await loadOverview(env.DB, TODAY, "30")).updates[0]).toEqual({ version: "0.17.0", released: "2026-11-10", updated: 3, medianDays: 3 });
  });
});

describe("errors page", () => {
  const rateLimit = { op: "events_list", kind: "google", status: "403", reason: "rateLimitExceeded" };
  const offline = { op: "events_list", kind: "network", status: "none", reason: "none" };
  const error = (install: string, day: string, props: Record<string, string>, version = "0.17.0") => ({ install, name: "error", day, props, version });

  it("groups the errors of the period by what failed and how, the most widespread first, with the last day", async () => {
    await seed([
      error("c", "2026-11-30", rateLimit),
      error("c", "2026-11-29", rateLimit),
      error("c", "2026-11-28", rateLimit),
      error("a", "2026-11-29", offline),
      error("a", "2026-11-28", offline),
      error("b", "2026-11-01", offline, "0.9.0"),
      error("d", "2026-10-31", rateLimit, "0.10.0"),
      { install: "a", name: "app_started", day: "2026-11-30" },
    ]);
    const { errors } = await loadErrors(env.DB, TODAY, "30", null);
    expect(errors.map(({ places, byDay, ...e }) => e)).toEqual([
      { ...offline, count: 3, days: 3, installs: 2, versions: ["0.9.0", "0.17.0"], last: "2026-11-29" },
      { ...rateLimit, count: 3, days: 3, installs: 1, versions: ["0.17.0"], last: "2026-11-30" },
    ]);
    expect(errors[0].byDay).toEqual([
      { day: "2026-11-29", installs: 1 },
      { day: "2026-11-28", installs: 1 },
      { day: "2026-11-01", installs: 1 },
    ]);
  });

  it("adds up the counts of an error, tells errors apart by cause and lists the places in the code of each", async () => {
    const denied = { op: "settings_save", kind: "other", status: "none", reason: "none", cause: "os_5" };
    await seed([
      error("a", "2026-11-30", { ...denied, place: "src/config.rs:88", count: "4" }),
      error("a", "2026-11-29", { ...denied, place: "src/config.rs:88", count: "2" }),
      error("b", "2026-11-29", { ...denied, place: "src/config.rs:90", count: "1" }),
      error("b", "2026-11-29", { ...denied, cause: "os_32", place: "src/config.rs:90", count: "1" }),
    ]);
    const { errors } = await loadErrors(env.DB, TODAY, "30", null);
    expect(errors.map(({ byDay, ...e }) => e)).toEqual([
      {
        ...denied,
        count: 7,
        days: 3,
        installs: 2,
        versions: ["0.17.0"],
        last: "2026-11-30",
        places: [
          { place: "src/config.rs:88", days: 2, installs: 1 },
          { place: "src/config.rs:90", days: 1, installs: 1 },
        ],
      },
      { ...denied, cause: "os_32", count: 1, days: 1, installs: 1, versions: ["0.17.0"], last: "2026-11-29", places: [{ place: "src/config.rs:90", days: 1, installs: 1 }] },
    ]);
  });

  it("counts an install once a day even when it sent the error from two versions that day", async () => {
    await seed([error("a", TODAY, { ...offline, count: "2" }, "0.18.0"), error("a", TODAY, { ...offline, count: "1" }, "0.19.0")]);
    const [first] = (await loadErrors(env.DB, TODAY, "30", null)).errors;
    expect([first?.count, first?.days, first?.installs]).toEqual([3, 1, 1]);
  });

  it("counts the install-days with an error by day and kind, empty days included", async () => {
    await seed([
      error("a", TODAY, offline),
      error("a", TODAY, { ...offline, op: "calendar_list" }),
      error("b", TODAY, offline),
      error("b", TODAY, rateLimit),
      error("c", "2026-11-25", rateLimit),
    ]);
    const { daily } = await loadErrors(env.DB, TODAY, "7", null);
    expect(daily).toHaveLength(7);
    expect(daily[0]).toEqual({ day: "2026-11-24", kinds: {} });
    expect(daily[1]).toEqual({ day: "2026-11-25", kinds: { google: 1 } });
    expect(daily[6]).toEqual({ day: TODAY, kinds: { google: 1, network: 2 } });
  });

  it("measures the share of active installs with an error and without a crash, now and in the window before", async () => {
    await seed([
      { install: "a", name: "app_started", day: TODAY },
      { install: "b", name: "app_started", day: TODAY },
      error("b", TODAY, offline),
      { install: "c", name: "panic", day: "2026-11-29", props: { place: "src/sync.rs:1", count: "1" } },
      { install: "c", name: "window_error", day: "2026-11-29", props: { type: "Error", window: "main", frames: "none", count: "1" } },
      { install: "d", name: "stats_off", day: TODAY, props: { where: "settings" } },
      error("e", "2026-11-20", offline),
      { install: "kept-since", name: "app_started", day: "2026-11-01" },
    ]);
    const { summary, previous } = await loadErrors(env.DB, TODAY, "7", null);
    expect(summary).toMatchObject({ active: 3, withError: 1, crashed: 1 });
    expect(previous).toMatchObject({ active: 1, withError: 1, crashed: 0 });
  });

  it("counts the kinds of error first seen yesterday, the last whole day, and the day before: none alike in the 30 days before", async () => {
    await seed([
      error("a", "2026-11-29", offline),
      error("a", "2026-11-29", { ...offline, cause: "dns", place: "src/google.rs:1" }),
      error("b", "2026-11-29", rateLimit),
      error("c", "2026-11-01", rateLimit),
      error("d", "2026-11-29", { ...rateLimit, op: "task_create" }),
      error("e", "2026-10-29", { ...rateLimit, op: "task_create" }),
      error("f", TODAY, { ...offline, op: "calendar_list" }),
      error("g", "2026-11-28", { ...offline, op: "event_delete" }),
    ]);
    for (const period of ["7", "all"] as const) {
      expect((await loadErrors(env.DB, TODAY, period, null)).newKinds).toEqual({ day: "2026-11-29", count: 2, before: 1 });
    }
  });

  it("has no day before to compare the new kinds of error with when it was not kept", async () => {
    await seed([error("a", "2026-11-29", offline)]);
    expect((await loadErrors(env.DB, TODAY, "7", null)).newKinds).toEqual({ day: "2026-11-29", count: 1, before: null });
  });

  it("shows only the errors and crashes of the chosen version, and lists the versions to choose from", async () => {
    await seed([
      error("a", TODAY, offline, "0.18.0"),
      error("b", TODAY, rateLimit, "0.19.0"),
      { install: "b", name: "panic", day: TODAY, props: { place: "src/sync.rs:1", count: "1" }, version: "0.19.0" },
      { install: "a", name: "panic", day: TODAY, props: { place: "src/tray.rs:1", count: "1" }, version: "0.18.0" },
      { install: "c", name: "app_started", day: TODAY, version: "0.9.0" },
    ]);
    const filtered = await loadErrors(env.DB, TODAY, "30", "0.19.0");
    expect(filtered.version).toBe("0.19.0");
    expect(filtered.errors.map((e) => e.kind)).toEqual(["google"]);
    expect(filtered.crashes.map((c) => c.props.place)).toEqual(["src/sync.rs:1"]);
    expect(filtered.summary).toMatchObject({ active: 1, withError: 1, crashed: 1 });
    expect(filtered.versions).toEqual(["0.19.0", "0.18.0", "0.9.0"]);
  });

  it("follows the chosen version in the chart by day, the new kinds, the places, the days and the window before", async () => {
    await seed([
      error("a", "2026-11-29", { ...offline, place: "src/google.rs:1" }, "0.19.0"),
      error("b", "2026-11-27", { ...offline, place: "src/google.rs:2" }, "0.18.0"),
      error("b", "2026-11-29", { ...rateLimit, op: "task_create" }, "0.18.0"),
      error("c", "2026-11-20", rateLimit, "0.18.0"),
      { install: "d", name: "app_started", day: "2026-11-10", version: "0.19.0" },
    ]);
    const filtered = await loadErrors(env.DB, TODAY, "7", "0.19.0");
    expect(filtered.daily.filter((d) => Object.keys(d.kinds).length > 0)).toEqual([{ day: "2026-11-29", kinds: { network: 1 } }]);
    expect(filtered.newKinds.count).toBe(0);
    expect(filtered.errors.map(({ kind, places, byDay }) => ({ kind, places, byDay }))).toEqual([
      { kind: "network", places: [{ place: "src/google.rs:1", days: 1, installs: 1 }], byDay: [{ day: "2026-11-29", installs: 1 }] },
    ]);
    expect(filtered.previous).toEqual({ active: 0, withError: 0, crashed: 0 });
  });

  it("does not count as a new kind an error the chosen version had not had but another version had", async () => {
    await seed([error("a", "2026-11-27", offline, "0.18.0"), error("b", "2026-11-29", offline, "0.19.0")]);
    expect((await loadErrors(env.DB, TODAY, "30", "0.19.0")).newKinds.count).toBe(0);
  });

  it("lists the places and the days of an error within the period only", async () => {
    await seed([error("a", "2026-11-29", { ...offline, place: "src/google.rs:1" }), error("a", "2026-10-20", { ...offline, place: "src/google.rs:2" })]);
    const [first] = (await loadErrors(env.DB, TODAY, "30", null)).errors;
    expect(first?.places).toEqual([{ place: "src/google.rs:1", days: 1, installs: 1 }]);
    expect(first?.byDay).toEqual([{ day: "2026-11-29", installs: 1 }]);
  });

  it("adds up the counts of the same crash in the period, the most widespread first, with the last day seen", async () => {
    const panic = (install: string, day: string, place: string, count: string, version = "0.17.0") => ({ install, name: "panic", day, props: { place, count }, version });
    const typeError = { type: "TypeError", window: "main", frames: "index-B1a2.js:1:2345" };
    await seed([
      panic("a", "2026-11-30", "src/sync.rs:214", "3"),
      panic("a", "2026-11-29", "src/sync.rs:214", "1", "0.16.0"),
      panic("b", "2026-11-02", "src/sync.rs:214", "2", "0.16.0"),
      panic("c", "2026-10-31", "src/sync.rs:214", "9"),
      panic("c", "2026-11-30", "src/tray.rs:5", "7"),
      { install: "c", name: "window_error", day: "2026-11-28", props: { ...typeError, count: "1" }, version: "0.17.0" },
      error("a", "2026-11-30", offline),
    ]);
    expect((await loadErrors(env.DB, TODAY, "30", null)).crashes).toEqual([
      { name: "panic", props: { place: "src/sync.rs:214" }, count: 6, installs: 2, versions: ["0.16.0", "0.17.0"], last: "2026-11-30" },
      { name: "panic", props: { place: "src/tray.rs:5" }, count: 7, installs: 1, versions: ["0.17.0"], last: "2026-11-30" },
      { name: "window_error", props: typeError, count: 1, installs: 1, versions: ["0.17.0"], last: "2026-11-28" },
    ]);
  });

  it("returns zeros and empty lists for an empty database", async () => {
    const errors = await loadErrors(env.DB, TODAY, "30", null);
    expect(errors.summary).toEqual({ active: 0, withError: 0, crashed: 0 });
    expect(errors.newKinds).toEqual({ day: "2026-11-29", count: 0, before: null });
    expect(errors.errors).toEqual([]);
    expect(errors.crashes).toEqual([]);
    expect(errors.stability).toEqual([]);
    expect(errors.versions).toEqual([]);
  });
});

describe("service page", () => {
  it("counts the events of the period by name and detail", async () => {
    await seedFiveInstalls();
    expect((await loadService(env.DB, TODAY, "30")).events).toEqual([
      { name: "app_started", detail: "", count: 4, installs: 3 },
      { name: "event_created", detail: "form", count: 1, installs: 1 },
      { name: "first_launch", detail: "", count: 3, installs: 3 },
      { name: "sign_in_failed", detail: "timeout", count: 1, installs: 1 },
      { name: "sign_in_ok", detail: "", count: 2, installs: 2 },
      { name: "sign_in_started", detail: "", count: 3, installs: 3 },
    ]);
  });

  it("splits the installs of the period by language and Windows release", async () => {
    await seedFiveInstalls();
    const service = await loadService(env.DB, TODAY, "7");
    expect(service.languages).toEqual([
      { value: "de", installs: 1 },
      { value: "en", installs: 1 },
      { value: "ru", installs: 1 },
    ]);
    expect(service.windows).toEqual([{ value: "10.0.26100", installs: 3 }]);
  });

  it("counts the installs of the period by where statistics were turned off and how far each got", async () => {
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
    expect((await loadService(env.DB, TODAY, "30")).statsOff).toEqual([
      { where: "notice", step: "none", installs: 1 },
      { where: "settings", step: "created", installs: 1 },
      { where: "settings", step: "launched", installs: 1 },
      { where: "settings", step: "signedIn", installs: 1 },
      { where: "sign_in", step: "started", installs: 1 },
    ]);
    expect((await loadService(env.DB, TODAY, "7")).statsOff).toEqual([
      { where: "settings", step: "created", installs: 1 },
      { where: "sign_in", step: "started", installs: 1 },
    ]);
  });

  it("counts an install by where statistics were turned off last", async () => {
    await seed([
      { install: "x", name: "stats_off", day: "2026-11-20", props: { where: "settings" } },
      { install: "x", name: "stats_off", day: "2026-11-22", props: { where: "notice" } },
    ]);
    expect((await loadService(env.DB, TODAY, "30")).statsOff).toEqual([{ where: "notice", step: "none", installs: 1 }]);
  });

  it("adds up what the server left out in the period by reason, with the days it happened", async () => {
    const insert = env.DB.prepare("INSERT INTO rejections (day, reason, count) VALUES (?, ?, ?)");
    await env.DB.batch([
      insert.bind(TODAY, "name", 3),
      insert.bind("2026-11-29", "name", 2),
      insert.bind("2026-11-29", "day_full", 1),
      insert.bind("2026-10-01", "lang", 5),
    ]);
    expect((await loadService(env.DB, TODAY, "30")).losses).toEqual([
      { reason: "name", count: 5, days: 2 },
      { reason: "day_full", count: 1, days: 1 },
    ]);
  });

  it("reports how many events and installs were counted today, and zeros before the first event of the day", async () => {
    const count = (day: string, key: string, events: number) => env.DB.prepare("INSERT INTO usage (day, install_id, events) VALUES (?, ?, ?)").bind(day, key, events).run();
    expect((await loadService(env.DB, TODAY, "30")).limits).toEqual({ events: 0, installs: 0 });
    await count(TODAY, "*", 12);
    await count(TODAY, "+", 3);
    await count(TODAY, "3f2b8c1e-9a4d-4e6f-8b2a-1c5d7e9f0a3b", 9);
    await count("2026-11-29", "*", 700);
    expect((await loadService(env.DB, TODAY, "7")).limits).toEqual({ events: 12, installs: 3 });
  });
});

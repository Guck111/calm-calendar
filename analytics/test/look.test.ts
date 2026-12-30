import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import type { Place } from "../src/pages/layout";
import { renderLook } from "../src/pages/look";
import { loadLook, UPDATED } from "../src/queries/look";
import type { Lang } from "../src/texts";
import { seed, TODAY } from "./seed";

const look = (install: string, day: string, style: string, palette: string, theme: string, sounds: string, widget = "full") => ({
  install,
  name: "look",
  day,
  version: "0.20.0",
  props: { style, palette, theme, sounds, widget },
});
const styleChange = (install: string, from: string, to: string, at: number) => ({
  install,
  name: "settings_changed",
  day: TODAY,
  at,
  version: "0.20.0",
  props: { key: "style", from, to },
});
const firstLaunch = (install: string, version: string, day = TODAY) => ({ install, name: "first_launch", day, version });
const hint = (install: string, action: string, at: number, day = TODAY) => ({ install, name: "calm_hint", day, at, version: "0.20.0", props: { action } });
const NOON = Date.parse(`${TODAY}T12:00:00Z`);
const place = (lang: Lang): Place => ({ section: "look", lang, period: "30", version: null, countedAt: 0 });
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

beforeEach(async () => {
  await env.DB.batch(["events", "install_days", "usage", "rejections"].map((table) => env.DB.prepare(`DELETE FROM ${table}`)));
});

describe("the look of the installs", () => {
  beforeEach(() =>
    seed([
      look("a", "2026-11-28", "calm", "violet", "dark", "on"),
      look("a", TODAY, "calm", "scarlet", "dark", "on"),
      look("b", TODAY, "classic", "yellow", "light", "off"),
      look("c", "2026-11-02", "calm", "yellow", "system", "off", "compact"),
      look("d", "2026-10-31", "paper", "violet", "dark", "on"),
      { install: "e", name: "app_started", day: TODAY },
      { install: "a", name: "widget_on", day: TODAY },
      { install: "c", name: "widget_on", day: "2026-11-20" },
      { install: "b", name: "widget_on", day: "2026-10-20" },
    ]),
  );

  it("counts each install of the period once, by the look it told last, with every value of the lists in their order, the widget view only where the widget was shown", async () => {
    const { installs, styles, themes, soundsOn, widgets } = await loadLook(env.DB, TODAY, "30");
    expect(installs).toBe(3);
    expect(soundsOn).toBe(1);
    expect(widgets).toEqual([
      { value: "full", installs: 1 },
      { value: "compact", installs: 1 },
    ]);
    expect(styles).toEqual([
      { value: "calm", installs: 2 },
      { value: "classic", installs: 1 },
      { value: "paper", installs: 0 },
      { value: "obsidian", installs: 0 },
      { value: "showcase", installs: 0 },
      { value: "mono", installs: 0 },
    ]);
    expect(themes).toEqual([
      { value: "system", installs: 1 },
      { value: "light", installs: 1 },
      { value: "dark", installs: 1 },
    ]);
  });

  it("counts the palettes of the installs on Calm only", async () => {
    expect((await loadLook(env.DB, TODAY, "30")).palettes).toEqual([
      { value: "yellow", installs: 1 },
      { value: "scarlet", installs: 1 },
      { value: "violet", installs: 0 },
    ]);
  });

  it("follows the chosen period", async () => {
    const week = await loadLook(env.DB, TODAY, "7");
    expect(week.installs).toBe(2);
    expect((await loadLook(env.DB, TODAY, "all")).styles.find((s) => s.value === "paper")?.installs).toBe(1);
  });

  it("names the styles, palettes, themes and sounds on its page in both languages", async () => {
    const data = await loadLook(env.DB, TODAY, "30");
    const en = text(renderLook(data, place("en")));
    for (const row of ["Calm 2", "Classic 1", "Monochrome 0", "Scarlet 1", "Violet 0", "Dark theme 1", "Compact widget 1", "Only the installs that showed the desktop widget in the period.", "Quiet sounds on 1 of 3"]) {
      expect(en).toContain(row);
    }
    const ru = text(renderLook(data, place("ru")));
    for (const row of ["Классика 1", "Алая 1", "Тёмная тема 1", "Компактный виджет 1", "Тихие звуки включены 1 из 3"]) expect(ru).toContain(row);
    expect(ru.slice(ru.indexOf("Установки, сообщившие вид"))).not.toMatch(/scarlet|dark|classic|compact/);
  });
});

it("shows the share of installs with the quiet sounds on once there are enough of them", async () => {
  const data = await loadLook(env.DB, TODAY, "30");
  expect(text(renderLook({ ...data, installs: 8, soundsOn: 2 }, place("en")))).toContain("Quiet sounds on 25% 2 of 8");
});

describe("switches of style", () => {
  it("count the new installs on 0.20.0 or later and those of them that left Calm, whenever they did", async () => {
    await seed([
      firstLaunch("left", "0.20.0"),
      styleChange("left", "calm", "classic", NOON + 1000),
      styleChange("left", "classic", "calm", NOON + 2000),
      firstLaunch("stayed", "0.21.3"),
      firstLaunch("older-by-version-not-by-text", "0.9.0"),
      styleChange("older-by-version-not-by-text", "calm", "paper", NOON + 1000),
      firstLaunch("before", "0.20.0", "2026-10-15"),
      styleChange("before", "calm", "mono", NOON + 1000),
    ]);
    expect((await loadLook(env.DB, TODAY, "30")).fresh).toEqual({ installs: 2, leftCalm: 1 });
  });

  it("count the installs that were shown the card about Calm, those of them that moved to Calm and those that did after opening Settings from it", async () => {
    await seed([
      hint("via-card", "shown", NOON - 2000),
      hint("via-card", "open", NOON),
      styleChange("via-card", "classic", "calm", NOON + 1000),
      hint("before-open", "shown", NOON - 2000),
      styleChange("before-open", "paper", "calm", NOON - 1000),
      hint("before-open", "open", NOON),
      hint("closed", "shown", NOON - 2000),
      hint("closed", "close", NOON),
      styleChange("closed", "classic", "calm", NOON + 1000),
      hint("stayed", "shown", NOON - 2000),
      hint("stayed", "shown", NOON + 5000),
      styleChange("stayed", "classic", "mono", NOON + 1000),
      styleChange("no-card", "classic", "calm", NOON),
      hint("earlier", "shown", Date.parse("2026-10-15T12:00:00Z"), "2026-10-15"),
      styleChange("earlier", "classic", "calm", NOON),
    ]);
    expect((await loadLook(env.DB, TODAY, "30")).updated).toEqual({ shown: 4, toCalm: 3, viaCard: 1 });
  });

  it("read the style changes of the installs shown the card only, not those of every install", async () => {
    const { results } = await env.DB.prepare(`EXPLAIN QUERY PLAN ${UPDATED}`).bind(TODAY, "2026-11-01").all<{ detail: string }>();
    const plan = results.map((row) => row.detail).join("\n");
    expect(plan).not.toMatch(/events_name_day \(name=\?\)$/m);
    expect(plan).toMatch(/SEARCH e USING INDEX sqlite_autoindex_events_1 \(install_id=\? AND name=\?\)/);
  });

  it("are zero on an empty database, and the page says there is no look yet", async () => {
    const data = await loadLook(env.DB, TODAY, "30");
    expect(data).toMatchObject({ installs: 0, fresh: { installs: 0, leftCalm: 0 }, updated: { shown: 0, toCalm: 0, viaCard: 0 } });
    expect(text(renderLook(data, place("en")))).toContain("No data yet");
  });

  it("are shown on the page as parts of their groups", async () => {
    await seed([firstLaunch("left", "0.20.0"), styleChange("left", "calm", "classic", NOON + 1000), firstLaunch("stayed", "0.20.0")]);
    const en = text(renderLook(await loadLook(env.DB, TODAY, "30"), place("en")));
    expect(en).toContain("New installs on 0.20.0 or later 2");
    expect(en).toContain("of them left Calm 1");
  });
});

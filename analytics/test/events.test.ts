import { describe, expect, it } from "vitest";
import { EVENTS, parseBatch } from "../src/events";
import { DAY_MS, event, INSTALL, NOW } from "./batch";

const SOURCES = import.meta.glob<string>("../src/**/*.ts", { query: "?raw", import: "default", eager: true });

const matches = (text: string, pattern: RegExp) => Array.from(text.matchAll(pattern), (m) => m[1]);

function namesUsed(source: string): string[] {
  const compared = matches(source, /\bname\s*(?:=|<>)\s*'([^']*)'/g);
  const listed = matches(source, /\bname\s+(?:NOT\s+)?IN\s*\(([^)]*)\)/g).flatMap((list) => matches(list, /'([^']*)'/g));
  const cases = matches(source, /\bCASE\s+[\w.]*name\b([\s\S]*?)\bEND\b/g).flatMap((body) => matches(body, /\bWHEN\s+'([^']*)'/g));
  const inCode = matches(source, /\.name\s*===\s*"([^"]*)"/g);
  return [...compared, ...listed, ...cases, ...inCode];
}

describe("the code", () => {
  it("names only events the server takes", () => {
    const named = Object.entries(SOURCES).flatMap(([file, source]) => namesUsed(source).map((name) => `${file}: ${name}`));
    expect(named.length).toBeGreaterThan(30);
    expect(named.filter((entry) => !(entry.split(": ")[1] in EVENTS))).toEqual([]);
  });
});

describe("parseBatch", () => {
  it("counts every event it leaves out by the first check it failed", () => {
    const batch = parseBatch(
      {
        installId: INSTALL,
        events: [
          event(),
          "app_started",
          event({ name: "calendar_opened" }),
          event({ at: "yesterday" }),
          event({ at: NOW - 31 * DAY_MS }),
          event({ at: NOW - 40 * DAY_MS }),
          event({ at: NOW + 2 * DAY_MS }),
          event({ version: "1.0" }),
          event({ lang: "russian" }),
          event({ os: "Windows 11" }),
          event({ pkg: "zip" }),
          event({ name: "event_created", props: { via: "Dentist at 5" } }),
          event({ name: "calendar_opened", version: "1.0" }),
        ],
      },
      NOW,
    );
    expect(batch?.events.map((e) => e.name)).toEqual(["app_started"]);
    expect(batch?.rejected).toEqual({ name: 3, at: 1, at_old: 2, at_ahead: 1, version: 1, lang: 1, os: 1, pkg: 1, props: 1 });
  });

  it("counts an event that fails several checks by the earliest of them", () => {
    const broken = Object.entries({ at: "yesterday", version: "1.0", lang: "russian", os: "Windows 11", pkg: "zip", props: { via: "x" } });
    const events = broken.map((_, i) => event({ name: "event_created", ...Object.fromEntries(broken.slice(i)) }));
    expect(parseBatch({ installId: INSTALL, events }, NOW)?.rejected).toEqual({ at: 1, version: 1, lang: 1, os: 1, pkg: 1, props: 1 });
  });

  it("counts a value off the list of a 0.19.1 event as props", () => {
    const batch = parseBatch(
      {
        installId: INSTALL,
        events: [
          event({ name: "notification_clicked", props: { action: "dismiss" } }),
          event({ name: "app_started", props: { autostart: "maybe" } }),
          event({ name: "app_started", props: { launch: "tray" } }),
        ],
      },
      NOW,
    );
    expect(batch?.rejected).toEqual({ props: 3 });
  });

  it("takes the look of an install, every part of it from its list", () => {
    const look = { style: "calm", palette: "violet", theme: "dark", sounds: "on", widget: "compact" };
    const batch = parseBatch(
      {
        installId: INSTALL,
        events: [
          event({ name: "look", props: look }),
          event({ name: "look", props: { ...look, style: "neon" } }),
          event({ name: "look", props: { ...look, palette: "green" } }),
          event({ name: "look", props: { ...look, theme: "auto" } }),
          event({ name: "look", props: { ...look, sounds: "loud" } }),
          event({ name: "look", props: { ...look, widget: "tiny" } }),
          event({ name: "look", props: { style: "calm", palette: "violet", theme: "dark", sounds: "on" } }),
        ],
      },
      NOW,
    );
    expect(batch?.events.map((e) => JSON.parse(e.propsJson))).toEqual([look]);
    expect(batch?.rejected).toEqual({ props: 6 });
  });

  it("takes a style change with where it went from and to, and without them from older versions", () => {
    const batch = parseBatch(
      {
        installId: INSTALL,
        events: [
          event({ name: "settings_changed", props: { key: "style", from: "classic", to: "calm" } }),
          event({ name: "settings_changed", props: { key: "style" } }),
          event({ name: "settings_changed", props: { key: "style", from: "neon", to: "calm" } }),
          event({ name: "settings_changed", props: { key: "style", from: "calm", to: "neon" } }),
        ],
      },
      NOW,
    );
    expect(batch?.events.map((e) => JSON.parse(e.propsJson))).toEqual([{ key: "style", from: "classic", to: "calm" }, { key: "style" }]);
    expect(batch?.rejected).toEqual({ props: 2 });
  });

  it("takes that the card about Calm was shown and how it was answered", () => {
    const answers = ["shown", "open", "close", "later"].map((action) => event({ name: "calm_hint", props: { action } }));
    const batch = parseBatch({ installId: INSTALL, events: answers }, NOW);
    expect(batch?.events.map((e) => e.propsJson)).toEqual(['{"action":"shown"}', '{"action":"open"}', '{"action":"close"}']);
    expect(batch?.rejected).toEqual({ props: 1 });
  });

  it("takes the task actions with nothing from the task but whether a new one is a subtask", () => {
    const sent = [
      event({ name: "task_created", props: { kind: "task" } }),
      event({ name: "task_created", props: { kind: "subtask" } }),
      event({ name: "task_created", props: { kind: "Buy milk" } }),
      event({ name: "task_completed", props: { title: "Buy milk" } }),
      event({ name: "task_changed" }),
      event({ name: "tasks_panel_opened" }),
    ];
    const batch = parseBatch({ installId: INSTALL, events: sent }, NOW);
    expect(batch?.events.map((e) => [e.name, e.propsJson])).toEqual([
      ["task_created", '{"kind":"task"}'],
      ["task_created", '{"kind":"subtask"}'],
      ["task_completed", "{}"],
      ["task_changed", "{}"],
      ["tasks_panel_opened", "{}"],
    ]);
    expect(batch?.rejected).toEqual({ props: 1 });
  });

  it("takes the tasks of the day only as a rough number of open ones and the mode of the panel", () => {
    const states = [
      { open: "none", panel: "calendars" },
      { open: "1-9", panel: "tasks" },
      { open: "10+", panel: "tasks" },
      { open: "3", panel: "tasks" },
      { open: "1-9", panel: "hidden" },
      { open: "1-9" },
    ];
    const batch = parseBatch({ installId: INSTALL, events: states.map((props) => event({ name: "tasks_state", props })) }, NOW);
    expect(batch?.events.map((e) => JSON.parse(e.propsJson))).toEqual(states.slice(0, 3));
    expect(batch?.rejected).toEqual({ props: 3 });
  });

  it("takes a pending deletion only with how a changed series met it", () => {
    const outcomes = ["dropped_after_split", "dropped_series_cut", "sent_to_changed_series", "Yoga"];
    const batch = parseBatch({ installId: INSTALL, events: outcomes.map((outcome) => event({ name: "pending_delete", props: { outcome, title: "Yoga" } })) }, NOW);
    expect(batch?.events.map((e) => JSON.parse(e.propsJson))).toEqual(outcomes.slice(0, 3).map((outcome) => ({ outcome })));
    expect(batch?.rejected).toEqual({ props: 1 });
  });

  it("has nothing to count when every event passes", () => {
    expect(parseBatch({ installId: INSTALL, events: [event()] }, NOW)?.rejected).toEqual({});
  });
});

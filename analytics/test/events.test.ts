import { describe, expect, it } from "vitest";
import { EVENTS, parseBatch } from "../src/events";
import { DAY_MS, event, INSTALL, NOW } from "./batch";

const SOURCES = import.meta.glob<string>("../src/**/*.ts", { query: "?raw", import: "default", eager: true });

function namesInSql(source: string): string[] {
  const compared = Array.from(source.matchAll(/\bname\s*(?:=|<>)\s*'([^']*)'/g), (m) => m[1]);
  const listed = Array.from(source.matchAll(/\bname\s+(?:NOT\s+)?IN\s*\(([^)]*)\)/g), (m) => Array.from(m[1].matchAll(/'([^']*)'/g), (n) => n[1])).flat();
  return [...compared, ...listed];
}

describe("the queries", () => {
  it("name only events the server takes", () => {
    const named = Object.entries(SOURCES).flatMap(([file, source]) => namesInSql(source).map((name) => `${file}: ${name}`));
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

  it("has nothing to count when every event passes", () => {
    expect(parseBatch({ installId: INSTALL, events: [event()] }, NOW)?.rejected).toEqual({});
  });
});

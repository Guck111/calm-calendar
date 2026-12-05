import { describe, expect, it } from "vitest";
import { parseBatch } from "../src/events";

const INSTALL = "3f2b8c1e-9a4d-4e6f-8b2a-1c5d7e9f0a3b";
const NOW = Date.UTC(2026, 10, 30, 12, 0, 0);
const DAY_MS = 24 * 60 * 60 * 1000;

const event = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  name: "app_started",
  at: NOW - 1000,
  version: "0.16.0",
  lang: "ru",
  os: "10.0.26100",
  pkg: "store",
  ...over,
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

  it("has nothing to count when every event passes", () => {
    expect(parseBatch({ installId: INSTALL, events: [event()] }, NOW)?.rejected).toEqual({});
  });
});

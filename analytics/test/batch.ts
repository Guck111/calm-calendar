/** What the tests send: one install, a fixed now and an event that passes every check */
export const INSTALL = "3f2b8c1e-9a4d-4e6f-8b2a-1c5d7e9f0a3b";
export const NOW = Date.UTC(2026, 10, 30, 12, 0, 0);
export const DAY_MS = 24 * 60 * 60 * 1000;

export type Row = Record<string, unknown>;

export function event(over: Row = {}): Row {
  return { name: "app_started", at: NOW - 1000, version: "0.16.0", lang: "ru", os: "10.0.26100", pkg: "store", ...over };
}

import type { Reader } from "../kept";
import { type Period, type Span, spanOf, type Window } from "../period";

export type Row = Record<string, string | number | null>;

export interface Count {
  value: string;
  installs: number;
}

export interface EventCount {
  name: string;
  detail: string;
  count: number;
  installs: number;
}

export const IN_WINDOW = "day BETWEEN ?2 AND ?1";

export const NOT_STATS_OFF = "name <> 'stats_off'";

export const COUNTED = "COALESCE(CAST(json_extract(props_json, '$.count') AS INTEGER), 1)";

/** in install_days: what NOT_STATS_OFF is in the events */
export const ACTIVE = "active_at IS NOT NULL";

export const breakdown = (column: string, from = "events", where = "1") => `
  SELECT COALESCE(${column}, '') AS value, COUNT(DISTINCT install_id) AS installs
  FROM ${from} WHERE ${IN_WINDOW} AND ${where} GROUP BY value ORDER BY installs DESC, value LIMIT 20`;

export const eventCounts = (where = "1") => `
  SELECT name, props_json AS props, COUNT(*) AS count, COUNT(DISTINCT install_id) AS installs
  FROM events WHERE ${IN_WINDOW} AND ${where} GROUP BY name, props_json ORDER BY name, props_json`;

export function eventCount(row: Row): EventCount {
  const detail = Object.values(JSON.parse(String(row.props)) as Record<string, string>).join(", ");
  return { name: String(row.name), detail, count: Number(row.count), installs: Number(row.installs) };
}

export function count(row: Row): Count {
  return { value: String(row.value), installs: Number(row.installs) };
}

export function byVersion(a: string, b: string): number {
  const [x, y] = [a, b].map((version) => version.split(".").map(Number));
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
}

export function versionsOf(row: Row): string[] {
  return String(row.versions).split(",").sort(byVersion);
}

export function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

export function numbers(list: string | number | null): number[] {
  return list === null ? [] : String(list).split(",").map(Number);
}

export async function loadSpan(db: Reader, today: string, period: Period): Promise<Span> {
  const first = await db.prepare("SELECT MIN(day) AS day FROM events").first<{ day: string | null }>();
  const firstDay = first?.day && first.day < today ? first.day : today;
  return spanOf(period, today, firstDay);
}

/** D1 refuses a statement that is given more values than its highest ?N */
export function bound(db: Reader, sql: string, window: Window, ...extra: (string | number)[]): D1PreparedStatement {
  const values = [window.to, window.from, ...extra];
  const highest = Math.max(0, ...Array.from(sql.matchAll(/\?(\d)/g), (m) => Number(m[1])));
  return db.prepare(sql).bind(...values.slice(0, highest));
}

export async function results(db: Reader, statements: D1PreparedStatement[]): Promise<Row[][]> {
  return (await db.batch<Row>(statements)).map((r) => r.results);
}

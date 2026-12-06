import { SIGNATURE } from "../alerts";
import { addDays, everyDay, type Period, type Span } from "../period";
import { bound, byVersion, COUNTED, IN_WINDOW, loadSpan, results, type Row, versionsOf } from "./common";

export interface ErrorPlace {
  place?: string;
  days: number;
  installs: number;
}

export interface ErrorCount {
  op: string;
  kind: string;
  status: string;
  reason: string;
  /** absent in the errors of versions that did not send it */
  cause?: string;
  /** the counters added up; an error of a version without a counter counts once */
  count: number;
  /** days an install had the error, one per install and day */
  days: number;
  installs: number;
  /** oldest first */
  versions: string[];
  last: string;
  places: ErrorPlace[];
  byDay: { day: string; installs: number }[];
}

export interface CrashCount {
  name: string;
  /** what tells one crash from another: the props without the count */
  props: Record<string, string>;
  count: number;
  installs: number;
  versions: string[];
  last: string;
}

export interface Stability {
  version: string;
  installs: number;
  panicked: number;
  windowFailed: number;
  errors: number;
  crashes: number;
}

export interface ErrorSummary {
  active: number;
  withError: number;
  crashed: number;
}

export interface NewKinds {
  day: string;
  count: number;
  before: number | null;
}

export interface Errors {
  span: Span;
  version: string | null;
  versions: string[];
  summary: ErrorSummary;
  previous: ErrorSummary | null;
  newKinds: NewKinds;
  daily: { day: string; kinds: Record<string, number> }[];
  errors: ErrorCount[];
  crashes: CrashCount[];
  stability: Stability[];
}

const OF_VERSION = "(?3 = '' OR version = ?3)";
const NEW_FOR_DAYS = 30;
const ERROR = "json_remove(props_json, '$.count', '$.place')";

const SUMMARY = `
  SELECT COUNT(DISTINCT CASE WHEN name <> 'stats_off' THEN install_id END) AS active,
    COUNT(DISTINCT CASE WHEN name = 'error' THEN install_id END) AS withError,
    COUNT(DISTINCT CASE WHEN name IN ('panic', 'window_error') THEN install_id END) AS crashed
  FROM events WHERE ${IN_WINDOW} AND ${OF_VERSION}`;

const NEW_KINDS = `
  SELECT COUNT(DISTINCT ${SIGNATURE}) AS newKinds FROM events AS e
  WHERE e.name = 'error' AND e.day = ?1 AND (?3 = '' OR e.version = ?3) AND ${SIGNATURE} NOT IN (
    SELECT ${SIGNATURE} FROM events AS e
    WHERE e.name = 'error' AND e.day BETWEEN date(?1, '-${NEW_FOR_DAYS} days') AND date(?1, '-1 day') AND (?3 = '' OR e.version = ?3))`;

const DAILY = `
  SELECT day, json_extract(props_json, '$.kind') AS kind, COUNT(DISTINCT install_id) AS installs
  FROM events WHERE name = 'error' AND ${IN_WINDOW} AND ${OF_VERSION} GROUP BY day, kind`;

const TOP = `
  WITH top AS (
    SELECT ${ERROR} AS props, SUM(${COUNTED}) AS count, COUNT(DISTINCT install_id || ' ' || day) AS days,
      COUNT(DISTINCT install_id) AS installs, GROUP_CONCAT(DISTINCT version) AS versions, MAX(day) AS last
    FROM events WHERE name = 'error' AND ${IN_WINDOW} AND ${OF_VERSION}
    GROUP BY props ORDER BY installs DESC, count DESC, props LIMIT 50
  )`;

const ERRORS = `${TOP} SELECT * FROM top ORDER BY installs DESC, count DESC, props`;

const PLACES = `${TOP}
  SELECT ${ERROR} AS props, json_extract(props_json, '$.place') AS place, COUNT(DISTINCT install_id || ' ' || day) AS days,
    COUNT(DISTINCT install_id) AS installs
  FROM events WHERE name = 'error' AND ${IN_WINDOW} AND ${OF_VERSION} AND ${ERROR} IN (SELECT props FROM top)
  GROUP BY props, place ORDER BY installs DESC, days DESC, place`;

const DAYS = `${TOP}
  SELECT ${ERROR} AS props, day, COUNT(DISTINCT install_id) AS installs
  FROM events WHERE name = 'error' AND ${IN_WINDOW} AND ${OF_VERSION} AND ${ERROR} IN (SELECT props FROM top)
  GROUP BY props, day ORDER BY day DESC`;

const CRASHES = `
  SELECT name, json_remove(props_json, '$.count') AS props, SUM(CAST(json_extract(props_json, '$.count') AS INTEGER)) AS count,
    COUNT(DISTINCT install_id) AS installs, GROUP_CONCAT(DISTINCT version) AS versions, MAX(day) AS last
  FROM events WHERE name IN ('panic', 'window_error') AND ${IN_WINDOW} AND ${OF_VERSION}
  GROUP BY name, props ORDER BY installs DESC, count DESC, name, props LIMIT 50`;

const CAN_TELL_CRASHES = "name <> 'stats_off'";

const STABILITY = `
  SELECT version, COUNT(DISTINCT CASE WHEN ${CAN_TELL_CRASHES} THEN install_id END) AS installs,
    COUNT(DISTINCT CASE WHEN name = 'panic' THEN install_id END) AS panicked,
    COUNT(DISTINCT CASE WHEN name = 'window_error' THEN install_id END) AS windowFailed,
    COALESCE(SUM(CASE WHEN name = 'error' THEN ${COUNTED} END), 0) AS errors,
    COALESCE(SUM(CASE WHEN name IN ('panic', 'window_error') THEN ${COUNTED} END), 0) AS crashes
  FROM events WHERE ${IN_WINDOW} GROUP BY version HAVING installs > 0`;

const VERSIONS = `SELECT DISTINCT version FROM events WHERE ${IN_WINDOW}`;

function grouped<T>(rows: Row[], pick: (row: Row) => T): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const row of rows) groups.set(String(row.props), [...(groups.get(String(row.props)) ?? []), pick(row)]);
  return groups;
}

function errorCounts(rows: Row[], placeRows: Row[], dayRows: Row[]): ErrorCount[] {
  const places = grouped(placeRows, (r): ErrorPlace => ({ ...(r.place === null ? {} : { place: String(r.place) }), days: Number(r.days), installs: Number(r.installs) }));
  const days = grouped(dayRows, (r) => ({ day: String(r.day), installs: Number(r.installs) }));
  return rows.map((row) => {
    const { op, kind, status, reason, cause } = JSON.parse(String(row.props)) as Record<string, string | undefined>;
    return {
      op: String(op),
      kind: String(kind),
      status: String(status),
      reason: String(reason),
      ...(cause === undefined ? {} : { cause }),
      count: Number(row.count),
      days: Number(row.days),
      installs: Number(row.installs),
      versions: versionsOf(row),
      last: String(row.last),
      places: places.get(String(row.props)) ?? [],
      byDay: days.get(String(row.props)) ?? [],
    };
  });
}

function crashCount(row: Row): CrashCount {
  const props = JSON.parse(String(row.props)) as Record<string, string>;
  return { name: String(row.name), props, count: Number(row.count), installs: Number(row.installs), versions: versionsOf(row), last: String(row.last) };
}

function stability(row: Row): Stability {
  return {
    version: String(row.version),
    installs: Number(row.installs),
    panicked: Number(row.panicked),
    windowFailed: Number(row.windowFailed),
    errors: Number(row.errors),
    crashes: Number(row.crashes),
  };
}

function errorSummary(totals: Row): ErrorSummary {
  return { active: Number(totals.active), withError: Number(totals.withError), crashed: Number(totals.crashed) };
}

function byDay(rows: Row[], days: string[]): Errors["daily"] {
  const kinds = new Map(days.map((day): [string, Record<string, number>] => [day, {}]));
  for (const row of rows) {
    const day = kinds.get(String(row.day));
    if (day) day[String(row.kind)] = Number(row.installs);
  }
  return days.map((day) => ({ day, kinds: kinds.get(day) ?? {} }));
}

export async function loadErrors(db: D1Database, today: string, period: Period, version: string | null): Promise<Errors> {
  const span = await loadSpan(db, today, period);
  const { current, previous } = span;
  const chosen = version ?? "";
  const day = addDays(today, -1);
  const dayBefore = addDays(today, -2);
  const kept = dayBefore >= span.firstDay;
  const newKindsOn = (on: string) => bound(db, NEW_KINDS, { from: on, to: on }, chosen);
  const now = [SUMMARY, DAILY, ERRORS, PLACES, DAYS, CRASHES, STABILITY, VERSIONS].map((sql) => bound(db, sql, current, chosen));
  const before = previous ? [bound(db, SUMMARY, previous, chosen)] : [];
  const [kinds, kindsBefore, totals, daily, errors, places, days, crashes, stable, versions, ...earlier] = await results(db, [
    newKindsOn(day),
    newKindsOn(dayBefore),
    ...now,
    ...before,
  ]);
  return {
    span,
    version,
    versions: versions.map((r) => String(r.version)).sort((a, b) => byVersion(b, a)),
    summary: errorSummary(totals[0]),
    previous: previous ? errorSummary(earlier[0][0]) : null,
    newKinds: { day, count: Number(kinds[0].newKinds), before: kept ? Number(kindsBefore[0].newKinds) : null },
    daily: byDay(daily, everyDay(current)),
    errors: errorCounts(errors, places, days),
    crashes: crashes.map(crashCount),
    stability: stable.map(stability).sort((a, b) => byVersion(b.version, a.version)),
  };
}

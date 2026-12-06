import { ALL_EVENTS, INSTALLS } from "./limits";

const DAYS = 30;
const WEEKS = 12;
const VERSIONS_SHOWN = 12;
const BREAKDOWNS = ["version", "lang", "country", "pkg", "os"] as const;

export type Breakdown = (typeof BREAKDOWNS)[number];

export interface FunnelDay {
  day: string;
  launched: number;
  started: number;
  signedIn: number;
  created: number;
}

export interface Share {
  retained: number;
  eligible: number;
}

export interface Cohort {
  week: string;
  installs: number;
  day1: Share;
  day7: Share;
  day30: Share;
}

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

export interface ErrorCount {
  op: string;
  kind: string;
  status: string;
  reason: string;
  /** absent in the errors of versions that did not send it */
  cause?: string;
  place?: string;
  /** the counters added up; an error of a version without a counter counts once */
  count: number;
  /** days an install had the error, one per install and day */
  days: number;
  installs: number;
  /** oldest first */
  versions: string[];
}

export interface CrashCount {
  name: string;
  /** what tells one crash from another: the props without the count */
  props: Record<string, string>;
  /** the counters of the day added up */
  count: number;
  installs: number;
  /** oldest first */
  versions: string[];
  last: string;
}

export interface Stability {
  version: string;
  /** active in the last 30 days on this version */
  installs: number;
  /** of them, those with a Rust panic */
  panicked: number;
  /** of them, those with a window error */
  windowFailed: number;
  /** errors and crashes, their counters added up */
  errors: number;
  crashes: number;
}

export interface Update {
  version: string;
  /** the day the version was first seen */
  released: string;
  /** installs that came to it from an older version */
  updated: number;
  /** from the day it was first seen to the day each of them was first seen on it; null without updates */
  medianDays: number | null;
}

export interface StatsOff {
  where: string;
  /** how far the install got before: none, launched, started, signedIn, created */
  step: string;
  installs: number;
}

export interface Loss {
  reason: string;
  count: number;
  days: number;
}

export interface Stats {
  today: string;
  active: { today: number; week: number; month: number };
  /** by the day of the first launch, newest first; the later steps count whenever they happened */
  funnel: FunnelDay[];
  /** every one of the last 30 days, oldest first */
  daily: { day: string; installs: number }[];
  /** weeks start on Monday, newest first */
  weekly: { week: string; installs: number }[];
  /** new installs by the week of their first launch, newest first; an install without one on record is in none */
  cohorts: Cohort[];
  breakdowns: Record<Breakdown, Count[]>;
  events: EventCount[];
  /** the most widespread first */
  errors: ErrorCount[];
  /** the most widespread first */
  crashes: CrashCount[];
  /** how much of today's limits (limits.ts) is used */
  limits: { events: number; installs: number };
  /** active in the last 30 days without a first launch on record: updated from a version without statistics */
  legacy: number;
  /** the newest version first */
  stability: Stability[];
  /** the version first seen last on top */
  updates: Update[];
  statsOff: StatsOff[];
  /** what the server left out in the last 30 days, the most first */
  losses: Loss[];
}

// ?1 is today, ?2 the first of the last 30 days, ?3 the Monday 11 weeks before this week's Monday
const MONDAY = (day: string) => `date(${day}, 'weekday 0', '-6 days')`;

const ACTIVE = `
  SELECT
    COUNT(DISTINCT CASE WHEN day = ?1 THEN install_id END) AS today,
    COUNT(DISTINCT CASE WHEN day >= date(?1, '-6 days') THEN install_id END) AS week,
    COUNT(DISTINCT install_id) AS month
  FROM events WHERE day BETWEEN ?2 AND ?1`;

const FUNNEL = `
  WITH launches AS (
    SELECT install_id, MIN(day) AS day FROM events WHERE name = 'first_launch' AND day BETWEEN ?2 AND ?1 GROUP BY install_id
  ), reached AS (
    SELECT install_id,
      MAX(name = 'sign_in_started') AS started,
      MAX(name = 'sign_in_ok') AS signed_in,
      MAX(name = 'event_created') AS created
    FROM events
    WHERE install_id IN (SELECT install_id FROM launches) AND name IN ('sign_in_started', 'sign_in_ok', 'event_created')
    GROUP BY install_id
  )
  SELECT l.day AS day, COUNT(*) AS launched,
    COALESCE(SUM(r.started), 0) AS started,
    COALESCE(SUM(r.signed_in), 0) AS signedIn,
    COALESCE(SUM(r.created), 0) AS created
  FROM launches l LEFT JOIN reached r ON r.install_id = l.install_id
  GROUP BY l.day ORDER BY l.day DESC`;

const DAILY = `
  SELECT day, COUNT(DISTINCT install_id) AS installs FROM events WHERE day BETWEEN ?2 AND ?1 GROUP BY day`;

const WEEKLY = `
  SELECT ${MONDAY("day")} AS week, COUNT(DISTINCT install_id) AS installs
  FROM events WHERE day BETWEEN ?3 AND ?1 GROUP BY week ORDER BY week DESC`;

// an install counts for day N once that day is over: today's part of the day would drag the share down
const still = (days: number) => `
    SUM(first_day < date(?1, '-${days} days')) AS eligible${days},
    SUM(first_day < date(?1, '-${days} days') AND last_day >= date(first_day, '+${days} days')) AS retained${days}`;

// installs that updated from a version without statistics have no first launch: their first_day is NULL
// and the comparison below leaves them out
const COHORTS = `
  WITH seen AS (
    SELECT install_id, MIN(CASE WHEN name = 'first_launch' THEN day END) AS first_day, MAX(day) AS last_day
    FROM events WHERE day <= ?1 GROUP BY install_id
  )
  SELECT ${MONDAY("first_day")} AS week, COUNT(*) AS installs, ${still(1)}, ${still(7)}, ${still(30)}
  FROM seen WHERE first_day >= ?3 GROUP BY week ORDER BY week DESC`;

const breakdown = (column: Breakdown) => `
  SELECT COALESCE(${column}, '') AS value, COUNT(DISTINCT install_id) AS installs
  FROM events WHERE day BETWEEN ?2 AND ?1 GROUP BY value ORDER BY installs DESC, value LIMIT 20`;

const EVENTS = `
  SELECT name, props_json AS props, COUNT(*) AS count, COUNT(DISTINCT install_id) AS installs
  FROM events WHERE day BETWEEN ?2 AND ?1 GROUP BY name, props_json ORDER BY name, props_json`;

const COUNTED = "COALESCE(CAST(json_extract(props_json, '$.count') AS INTEGER), 1)";

const ERRORS = `
  SELECT json_remove(props_json, '$.count') AS props, SUM(${COUNTED}) AS count, COUNT(DISTINCT install_id || ' ' || day) AS days,
    COUNT(DISTINCT install_id) AS installs, GROUP_CONCAT(DISTINCT version) AS versions
  FROM events WHERE name = 'error' AND day BETWEEN ?2 AND ?1
  GROUP BY props ORDER BY installs DESC, count DESC, props LIMIT 50`;

const CRASHES = `
  SELECT name, json_remove(props_json, '$.count') AS props, SUM(CAST(json_extract(props_json, '$.count') AS INTEGER)) AS count,
    COUNT(DISTINCT install_id) AS installs, GROUP_CONCAT(DISTINCT version) AS versions, MAX(day) AS last
  FROM events WHERE name IN ('panic', 'window_error') AND day BETWEEN ?2 AND ?1
  GROUP BY name, props ORDER BY installs DESC, count DESC, name, props LIMIT 50`;

const CAN_TELL_CRASHES = "name <> 'stats_off'";

const STABILITY = `
  SELECT version, COUNT(DISTINCT CASE WHEN ${CAN_TELL_CRASHES} THEN install_id END) AS installs,
    COUNT(DISTINCT CASE WHEN name = 'panic' THEN install_id END) AS panicked,
    COUNT(DISTINCT CASE WHEN name = 'window_error' THEN install_id END) AS windowFailed,
    COALESCE(SUM(CASE WHEN name = 'error' THEN ${COUNTED} END), 0) AS errors,
    COALESCE(SUM(CASE WHEN name IN ('panic', 'window_error') THEN ${COUNTED} END), 0) AS crashes
  FROM events WHERE day BETWEEN ?2 AND ?1 GROUP BY version HAVING installs > 0`;

// an install is updated on a version that is not the first it was seen on. Reads the whole history, like COHORTS
const UPDATES = `
  WITH seen AS (
    SELECT install_id, version, MIN(at) AS first_at, MIN(day) AS first_day FROM events WHERE day <= ?1 GROUP BY install_id, version
  ), ordered AS (
    SELECT install_id, version, first_day, ROW_NUMBER() OVER (PARTITION BY install_id ORDER BY first_at) AS step FROM seen
  ), released AS (
    SELECT version, MIN(first_day) AS day FROM seen GROUP BY version
  )
  SELECT r.version AS version, r.day AS released, COUNT(o.install_id) AS updated,
    GROUP_CONCAT(CAST(julianday(o.first_day) - julianday(r.day) AS INTEGER)) AS lags
  FROM released r LEFT JOIN ordered o ON o.version = r.version AND o.step > 1
  GROUP BY r.version, r.day`;

const LEGACY = `
  SELECT COUNT(DISTINCT install_id) AS installs FROM events
  WHERE day BETWEEN ?2 AND ?1
    AND NOT EXISTS (SELECT 1 FROM events f WHERE f.install_id = events.install_id AND f.name = 'first_launch')`;

const STATS_OFF = `
  WITH off AS (
    -- next to MAX(at), SQLite takes the place from the row of the last time
    SELECT install_id, json_extract(props_json, '$.where') AS place, MAX(at) AS last_at FROM events
    WHERE name = 'stats_off' AND day BETWEEN ?2 AND ?1 GROUP BY install_id
  ), reached AS (
    SELECT install_id,
      MAX(name = 'first_launch') AS launched,
      MAX(name = 'sign_in_started') AS started,
      MAX(name = 'sign_in_ok') AS signed_in,
      MAX(name = 'event_created') AS created
    FROM events WHERE install_id IN (SELECT install_id FROM off) GROUP BY install_id
  )
  SELECT o.place AS place,
    CASE WHEN r.created THEN 'created' WHEN r.signed_in THEN 'signedIn' WHEN r.started THEN 'started'
      WHEN r.launched THEN 'launched' ELSE 'none' END AS step,
    COUNT(*) AS installs
  FROM off o LEFT JOIN reached r ON r.install_id = o.install_id
  GROUP BY place, step ORDER BY installs DESC, place, step`;

const LOSSES = `
  SELECT reason, SUM(count) AS count, COUNT(*) AS days FROM rejections WHERE day BETWEEN ?2 AND ?1
  GROUP BY reason ORDER BY count DESC, reason`;

const USED = `
  SELECT install_id AS key, events FROM usage WHERE day = ?1 AND install_id IN ('${ALL_EVENTS}', '${INSTALLS}')`;

type Row = Record<string, string | number>;

function addDays(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function monday(day: string): string {
  const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
  return addDays(day, -((weekday + 6) % 7));
}

function everyDay(since: string, counted: Row[]): Stats["daily"] {
  const installs = new Map(counted.map((r) => [r.day, Number(r.installs)]));
  return Array.from({ length: DAYS }, (_, i) => addDays(since, i)).map((day) => ({ day, installs: installs.get(day) ?? 0 }));
}

function cohort(row: Row): Cohort {
  const share = (days: number): Share => ({ retained: Number(row[`retained${days}`]), eligible: Number(row[`eligible${days}`]) });
  return { week: String(row.week), installs: Number(row.installs), day1: share(1), day7: share(7), day30: share(30) };
}

function eventCount(row: Row): EventCount {
  const detail = Object.values(JSON.parse(String(row.props)) as Record<string, string>).join(", ");
  return { name: String(row.name), detail, count: Number(row.count), installs: Number(row.installs) };
}

function byVersion(a: string, b: string): number {
  const [x, y] = [a, b].map((version) => version.split(".").map(Number));
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
}

function errorCount(row: Row): ErrorCount {
  const { op, kind, status, reason, cause, place } = JSON.parse(String(row.props)) as Record<string, string | undefined>;
  return {
    op: String(op),
    kind: String(kind),
    status: String(status),
    reason: String(reason),
    ...(cause === undefined ? {} : { cause }),
    ...(place === undefined ? {} : { place }),
    count: Number(row.count),
    days: Number(row.days),
    installs: Number(row.installs),
    versions: versionsOf(row),
  };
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

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function update(row: Row): Update {
  const lags = row.lags === null ? [] : String(row.lags).split(",").map(Number);
  return { version: String(row.version), released: String(row.released), updated: Number(row.updated), medianDays: median(lags) };
}

function versionsOf(row: Row): string[] {
  return String(row.versions).split(",").sort(byVersion);
}

function crashCount(row: Row): CrashCount {
  const props = JSON.parse(String(row.props)) as Record<string, string>;
  return { name: String(row.name), props, count: Number(row.count), installs: Number(row.installs), versions: versionsOf(row), last: String(row.last) };
}

/** D1 refuses a statement that is given more values than its highest ?N */
function bound(db: D1Database, sql: string, values: string[]): D1PreparedStatement {
  const highest = Math.max(...Array.from(sql.matchAll(/\?(\d)/g), (m) => Number(m[1])));
  return db.prepare(sql).bind(...values.slice(0, highest));
}

export async function loadStats(db: D1Database, today: string): Promise<Stats> {
  const since = addDays(today, 1 - DAYS);
  const firstWeek = addDays(monday(today), -7 * (WEEKS - 1));
  const queries = [ACTIVE, FUNNEL, DAILY, WEEKLY, COHORTS, EVENTS, ERRORS, CRASHES, USED, LEGACY, STABILITY, UPDATES, STATS_OFF, LOSSES, ...BREAKDOWNS.map(breakdown)];
  const results = await db.batch<Row>(queries.map((sql) => bound(db, sql, [today, since, firstWeek])));
  const [active, funnel, daily, weekly, cohorts, events, errors, crashes, used, legacy, stable, updates, statsOff, losses, ...breakdowns] =
    results.map((r) => r.results);
  const usedBy = (key: string) => Number(used.find((row) => row.key === key)?.events ?? 0);
  return {
    today,
    active: active[0] as Stats["active"],
    funnel: funnel as unknown as FunnelDay[],
    daily: everyDay(since, daily),
    weekly: weekly as Stats["weekly"],
    cohorts: cohorts.map(cohort),
    breakdowns: Object.fromEntries(BREAKDOWNS.map((column, i) => [column, breakdowns[i]])) as unknown as Record<Breakdown, Count[]>,
    events: events.map(eventCount),
    errors: errors.map(errorCount),
    crashes: crashes.map(crashCount),
    limits: { events: usedBy(ALL_EVENTS), installs: usedBy(INSTALLS) },
    legacy: Number(legacy[0]?.installs ?? 0),
    stability: stable.map(stability).sort((a, b) => byVersion(b.version, a.version)),
    // SQL compares versions as text, so they are put in order and cut here
    updates: updates
      .map(update)
      .sort((a, b) => b.released.localeCompare(a.released) || byVersion(b.version, a.version))
      .slice(0, VERSIONS_SHOWN),
    statsOff: statsOff.map((r) => ({ where: String(r.place), step: String(r.step), installs: Number(r.installs) })),
    losses: losses.map((r) => ({ reason: String(r.reason), count: Number(r.count), days: Number(r.days) })),
  };
}

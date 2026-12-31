import type { Reader } from "../kept";
import { addDays, daysIn, everyDay, mondayOf, type Period, type Span, type Window } from "../period";
import {
  ACTIVE,
  bound,
  breakdown,
  byVersion,
  type Count,
  count,
  type EventCount,
  eventCount,
  eventCounts,
  IN_WINDOW,
  loadSpan,
  median,
  numbers,
  results,
  type Row,
} from "./common";
import { TASK_USE, TASKS_SINCE, type TaskUse, taskUse } from "./tasks";

const VERSIONS_SHOWN = 12;
const COHORT_WEEKS = 12;
const NEW_EVENTS_SINCE = "0.19.1";

export interface Share {
  retained: number;
  eligible: number;
}

interface Cohort {
  week: string;
  installs: number;
  day1: Share;
  day7: Share;
  day30: Share;
}

export interface Summary {
  active: number;
  launched: number;
  started: number;
  signedIn: number;
  created: number;
  stickiness: { daily: number; weekly: number };
}

interface Country {
  value: string;
  fresh: number;
  earlier: number;
  legacy: number;
}

interface Update {
  version: string;
  released: string;
  updated: number;
  medianDays: number | null;
}

export interface NewEvents {
  installs: number;
  windowOpened: number;
  autostartOn: number;
  startupLaunches: number;
  manualLaunches: number;
  opened: number;
  joined: number;
  clickers: number;
  changed: number;
  changedInstalls: number;
  deleted: number;
  deletedInstalls: number;
  launched: number;
  loaded: number;
  medianWaitMs: number | null;
}

export interface Overview {
  span: Span;
  summary: Summary;
  previous: Summary | null;
  daily: { day: string; fresh: number; returning: number }[];
  cohorts: Cohort[];
  cohortsFrom: string;
  countries: Country[];
  versions: Count[];
  packages: Count[];
  signIn: EventCount[];
  demo: { joined: number; unsigned: number };
  updates: Update[];
  newEvents: NewEvents;
  tasks: TaskUse;
}

const MONDAY = (day: string) => `date(${day}, 'weekday 0', '-6 days')`;

const afterMajor = "substr(version, instr(version, '.') + 1)";
export const VERSION_NUMBER = `(CAST(version AS INTEGER) * 1000000 + CAST(${afterMajor} AS INTEGER) * 1000 + CAST(substr(${afterMajor}, instr(${afterMajor}, '.') + 1) AS INTEGER))`;

export function versionNumber(version: string): number {
  const [major, minor, patch] = version.split(".").map(Number);
  return major * 1_000_000 + minor * 1000 + patch;
}

// reached holds only installs of launches; a join of the two makes SQLite read every pair of their rows
const SUMMARY = `
  WITH launches AS (
    SELECT DISTINCT install_id FROM events WHERE name = 'first_launch' AND ${IN_WINDOW}
  ), reached AS (
    SELECT install_id,
      MAX(name = 'sign_in_started') AS started,
      MAX(name = 'sign_in_ok') AS signed_in,
      MAX(name = 'event_created') AS created
    FROM events
    WHERE install_id IN (SELECT install_id FROM launches) AND name IN ('sign_in_started', 'sign_in_ok', 'event_created') AND day <= ?1
    GROUP BY install_id
  )
  SELECT (SELECT COUNT(DISTINCT install_id) FROM install_days WHERE ${IN_WINDOW} AND ${ACTIVE}) AS active,
    (SELECT COUNT(*) FROM launches) AS launched,
    COALESCE(SUM(started), 0) AS started,
    COALESCE(SUM(signed_in), 0) AS signedIn,
    COALESCE(SUM(created), 0) AS created
  FROM reached`;

const WEEKS = `
  SELECT CAST((julianday(?1) - julianday(day)) / 7 AS INTEGER) AS block, COUNT(DISTINCT install_id) AS weekly,
    COUNT(DISTINCT install_id || ' ' || day) AS daily
  FROM install_days WHERE ${IN_WINDOW} AND ${ACTIVE} GROUP BY block`;

const DAILY = `
  WITH fresh AS (
    SELECT install_id, MIN(day) AS day FROM events WHERE name = 'first_launch' AND ${IN_WINDOW} GROUP BY install_id
  )
  SELECT e.day AS day, COUNT(DISTINCT e.install_id) AS installs, COUNT(DISTINCT f.install_id) AS fresh
  FROM install_days e LEFT JOIN fresh f ON f.install_id = e.install_id AND f.day = e.day
  WHERE e.day BETWEEN ?2 AND ?1 AND ${ACTIVE} GROUP BY e.day`;

// an install counts for day N once that day is over: today's part of the day would drag the share down
const still = (days: number) => `
    SUM(first_day < date(?1, '-${days} days')) AS eligible${days},
    SUM(first_day < date(?1, '-${days} days') AND last_day >= date(first_day, '+${days} days')) AS retained${days}`;

// installs that updated from a version without statistics have no first launch: their first_day is NULL
// and the comparison below leaves them out
const COHORTS = `
  WITH seen AS (
    SELECT install_id, MIN(first_day) AS first_day, MAX(last_day) AS last_day FROM (
      SELECT install_id, day AS first_day, day AS last_day FROM events WHERE name = 'first_launch' AND day <= ?1
      UNION ALL SELECT install_id, NULL, day FROM install_days WHERE day <= ?1
    ) GROUP BY install_id
  )
  SELECT ${MONDAY("first_day")} AS week, COUNT(*) AS installs, ${still(1)}, ${still(7)}, ${still(30)}
  FROM seen WHERE first_day BETWEEN ?2 AND ?1 GROUP BY week ORDER BY week DESC`;

const COUNTRIES = `
  WITH active AS (
    -- next to MAX(active_at), SQLite takes the country from the row of the last time
    SELECT install_id, COALESCE(country, '') AS value, MAX(active_at) FROM install_days WHERE ${IN_WINDOW} AND ${ACTIVE} GROUP BY install_id
  ), launched AS (
    SELECT install_id, MIN(day) AS day FROM events
    WHERE name = 'first_launch' AND install_id IN (SELECT install_id FROM active) GROUP BY install_id
  )
  SELECT a.value AS value,
    COUNT(CASE WHEN l.day >= ?2 THEN 1 END) AS fresh,
    COUNT(CASE WHEN l.day < ?2 THEN 1 END) AS earlier,
    COUNT(CASE WHEN l.day IS NULL THEN 1 END) AS legacy
  FROM active a LEFT JOIN launched l ON l.install_id = a.install_id
  GROUP BY a.value ORDER BY COUNT(*) DESC, a.value`;

const PREVIEW = `
  WITH history AS (
    SELECT install_id,
      MIN(CASE WHEN name = 'demo_closed' THEN at END) AS closed,
      MIN(CASE WHEN name = 'sign_in_ok' THEN at END) AS joined
    FROM events WHERE day <= ?1 AND name IN ('demo_closed', 'sign_in_ok') GROUP BY install_id
  ), tried AS (
    SELECT DISTINCT e.install_id, h.joined
    FROM events e JOIN history h ON h.install_id = e.install_id
    WHERE e.name = 'demo_used' AND e.day BETWEEN ?2 AND ?1
      AND e.at >= h.closed AND (h.joined IS NULL OR e.at < h.joined)
  )
  SELECT COUNT(joined) AS joined, COUNT(*) - COUNT(joined) AS unsigned FROM tried`;

const SIGN_IN = eventCounts("name IN ('demo_closed', 'demo_used', 'sign_in_started', 'sign_in_step', 'sign_in_ok', 'sign_in_failed')");

// an install is updated on a version that is not the first it was seen on. Reads the whole history, like COHORTS
const UPDATES = `
  WITH seen AS (
    SELECT install_id, version, MIN(first_at) AS first_at, MIN(day) AS first_day FROM install_days WHERE day <= ?1 GROUP BY install_id, version
  ), ordered AS (
    SELECT install_id, version, first_day, ROW_NUMBER() OVER (PARTITION BY install_id ORDER BY first_at) AS step FROM seen
  ), released AS (
    SELECT version, MIN(first_day) AS day FROM seen GROUP BY version
  )
  SELECT r.version AS version, r.day AS released, COUNT(o.install_id) AS updated,
    GROUP_CONCAT(CAST(julianday(o.first_day) - julianday(r.day) AS INTEGER)) AS lags
  FROM released r LEFT JOIN ordered o ON o.version = r.version AND o.step > 1
  GROUP BY r.version, r.day`;

const prop = (key: string) => `json_extract(props_json, '$.${key}')`;
const times = (condition: string) => `COALESCE(SUM(${condition}), 0)`;
const installsWhere = (condition: string) => `COUNT(DISTINCT CASE WHEN ${condition} THEN install_id END)`;

const NEW_EVENTS = `
  WITH recent AS (
    SELECT * FROM events WHERE name IN ('window_opened', 'app_started', 'notification_clicked', 'event_changed', 'event_deleted')
      AND ${IN_WINDOW} AND ${VERSION_NUMBER} >= ?3
  ), autostart AS (
    SELECT install_id, ${prop("autostart")} AS autostart, MAX(at) FROM recent
    WHERE name = 'app_started' AND ${prop("autostart")} IS NOT NULL GROUP BY install_id
  )
  SELECT (SELECT COUNT(DISTINCT install_id) FROM install_days WHERE ${IN_WINDOW} AND ${ACTIVE} AND ${VERSION_NUMBER} >= ?3) AS installs,
    ${installsWhere("name = 'window_opened'")} AS windowOpened,
    (SELECT COUNT(*) FROM autostart WHERE autostart = 'on') AS autostartOn,
    ${times(`name = 'app_started' AND ${prop("launch")} = 'startup'`)} AS startupLaunches,
    ${times(`name = 'app_started' AND ${prop("launch")} = 'manual'`)} AS manualLaunches,
    ${times(`name = 'notification_clicked' AND ${prop("action")} = 'open'`)} AS opened,
    ${times(`name = 'notification_clicked' AND ${prop("action")} = 'join'`)} AS joined,
    ${installsWhere("name = 'notification_clicked'")} AS clickers,
    ${times("name = 'event_changed'")} AS changed,
    ${installsWhere("name = 'event_changed'")} AS changedInstalls,
    ${times("name = 'event_deleted'")} AS deleted,
    ${installsWhere("name = 'event_deleted'")} AS deletedInstalls
  FROM recent`;

const TIME_TO_VALUE = `
  WITH launched AS (
    SELECT install_id, MIN(at) AS at FROM events
    WHERE name = 'first_launch' AND ${IN_WINDOW} AND ${VERSION_NUMBER} >= ?3 GROUP BY install_id
  ), loaded AS (
    SELECT install_id, MIN(at) AS at FROM events
    WHERE name = 'calendar_loaded' AND install_id IN (SELECT install_id FROM launched) GROUP BY install_id
  )
  SELECT COUNT(*) AS launched, COUNT(d.at) AS loaded, GROUP_CONCAT(MAX(d.at - l.at, 0)) AS waits
  FROM launched l LEFT JOIN loaded d ON d.install_id = l.install_id`;

function summary(totals: Row, weeks: Row[], window: Window): Summary {
  const days = daysIn(window);
  const weekly = weeks.reduce((sum, w) => sum + Number(w.weekly) * Math.min(7, days - 7 * Number(w.block)), 0);
  const daily = weeks.reduce((sum, w) => sum + Number(w.daily), 0);
  return {
    active: Number(totals.active),
    launched: Number(totals.launched),
    started: Number(totals.started),
    signedIn: Number(totals.signedIn),
    created: Number(totals.created),
    stickiness: { daily, weekly },
  };
}

function cohortStart({ period, firstDay, current }: Span): string {
  if (period === "all") return firstDay;
  const weeksAgo = addDays(mondayOf(current.to), -7 * (COHORT_WEEKS - 1));
  return weeksAgo < firstDay ? firstDay : weeksAgo;
}

function cohort(row: Row): Cohort {
  const share = (days: number): Share => ({ retained: Number(row[`retained${days}`]), eligible: Number(row[`eligible${days}`]) });
  return { week: String(row.week), installs: Number(row.installs), day1: share(1), day7: share(7), day30: share(30) };
}

function update(row: Row): Update {
  return { version: String(row.version), released: String(row.released), updated: Number(row.updated), medianDays: median(numbers(row.lags)) };
}

function newEvents(counted: Row, waits: Row): NewEvents {
  const n = (key: string) => Number(counted[key]);
  return {
    installs: n("installs"),
    windowOpened: n("windowOpened"),
    autostartOn: n("autostartOn"),
    startupLaunches: n("startupLaunches"),
    manualLaunches: n("manualLaunches"),
    opened: n("opened"),
    joined: n("joined"),
    clickers: n("clickers"),
    changed: n("changed"),
    changedInstalls: n("changedInstalls"),
    deleted: n("deleted"),
    deletedInstalls: n("deletedInstalls"),
    launched: Number(waits.launched),
    loaded: Number(waits.loaded),
    medianWaitMs: median(numbers(waits.waits)),
  };
}

export async function loadOverview(db: Reader, today: string, period: Period): Promise<Overview> {
  const span = await loadSpan(db, today, period);
  const { current, previous } = span;
  const cohortsFrom = cohortStart(span);
  const now = [SUMMARY, WEEKS, DAILY, COUNTRIES, breakdown("version", "install_days", ACTIVE), breakdown("pkg", "install_days", ACTIVE), SIGN_IN, PREVIEW, UPDATES, NEW_EVENTS, TIME_TO_VALUE];
  const before = previous ? [SUMMARY, WEEKS].map((sql) => bound(db, sql, previous)) : [];
  const [cohorts, tasks, totals, weeks, daily, countries, versions, packages, signIn, demo, updates, counted, waits, ...earlier] = await results(db, [
    bound(db, COHORTS, { from: cohortsFrom, to: current.to }),
    bound(db, TASK_USE(VERSION_NUMBER), current, versionNumber(TASKS_SINCE)),
    ...now.map((sql) => bound(db, sql, current, versionNumber(NEW_EVENTS_SINCE))),
    ...before,
  ]);
  const active = new Map(daily.map((r) => [r.day, r]));
  return {
    span,
    summary: summary(totals[0], weeks, current),
    previous: previous ? summary(earlier[0][0], earlier[1], previous) : null,
    daily: everyDay(current).map((day) => {
      const row = active.get(day);
      const fresh = Number(row?.fresh ?? 0);
      return { day, fresh, returning: Number(row?.installs ?? 0) - fresh };
    }),
    cohorts: cohorts.map(cohort),
    cohortsFrom,
    countries: countries.map((r) => ({ value: String(r.value), fresh: Number(r.fresh), earlier: Number(r.earlier), legacy: Number(r.legacy) })),
    versions: versions.map(count),
    packages: packages.map(count),
    signIn: signIn.map(eventCount),
    demo: { joined: Number(demo[0].joined), unsigned: Number(demo[0].unsigned) },
    // SQL compares versions as text, so they are put in order and cut here
    updates: updates
      .map(update)
      .sort((a, b) => b.released.localeCompare(a.released) || byVersion(b.version, a.version))
      .slice(0, VERSIONS_SHOWN),
    newEvents: newEvents(counted[0], waits[0]),
    tasks: taskUse(tasks),
  };
}

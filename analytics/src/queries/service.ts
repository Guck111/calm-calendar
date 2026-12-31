import type { Reader } from "../kept";
import { ALL_EVENTS, INSTALLS } from "../limits";
import type { Period, Span } from "../period";
import { bound, breakdown, type Count, count, type EventCount, eventCount, eventCounts, IN_WINDOW, loadSpan, results } from "./common";

interface StatsOff {
  where: string;
  /** how far the install got before: none, launched, started, signedIn, created */
  step: string;
  installs: number;
}

interface Loss {
  reason: string;
  count: number;
  days: number;
}

export interface Service {
  span: Span;
  /** how much of today's limits (limits.ts) is used */
  limits: { events: number; installs: number };
  losses: Loss[];
  statsOff: StatsOff[];
  events: EventCount[];
  languages: Count[];
  windows: Count[];
}

const STATS_OFF = `
  WITH off AS (
    -- next to MAX(at), SQLite takes the place from the row of the last time
    SELECT install_id, json_extract(props_json, '$.where') AS place, MAX(at) AS last_at FROM events
    WHERE name = 'stats_off' AND ${IN_WINDOW} GROUP BY install_id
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
  SELECT reason, SUM(count) AS count, COUNT(*) AS days FROM rejections WHERE ${IN_WINDOW}
  GROUP BY reason ORDER BY count DESC, reason`;

const USED = `
  SELECT install_id AS key, events FROM usage WHERE day = ?1 AND install_id IN ('${ALL_EVENTS}', '${INSTALLS}')`;

export async function loadService(db: Reader, today: string, period: Period): Promise<Service> {
  const span = await loadSpan(db, today, period);
  const [used, losses, statsOff, events, languages, windows] = await results(
    db,
    [USED, LOSSES, STATS_OFF, eventCounts(), breakdown("lang"), breakdown("os")].map((sql) => bound(db, sql, span.current)),
  );
  const usedBy = (key: string) => Number(used.find((row) => row.key === key)?.events ?? 0);
  return {
    span,
    limits: { events: usedBy(ALL_EVENTS), installs: usedBy(INSTALLS) },
    losses: losses.map((r) => ({ reason: String(r.reason), count: Number(r.count), days: Number(r.days) })),
    statsOff: statsOff.map((r) => ({ where: String(r.place), step: String(r.step), installs: Number(r.installs) })),
    events: events.map(eventCount),
    languages: languages.map(count),
    windows: windows.map(count),
  };
}

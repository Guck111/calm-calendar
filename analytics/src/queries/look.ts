import { EVENTS } from "../events";
import type { Period, Span } from "../period";
import { bound, type Count, IN_WINDOW, loadSpan, results, type Row } from "./common";
import { VERSION_NUMBER, versionNumber } from "./overview";

/** The version that brought Calm: its new installs start on it and its updates see the card about it */
const CALM_SINCE = "0.20.0";

export interface Look {
  span: Span;
  installs: number;
  styles: Count[];
  /** of the installs on Calm */
  palettes: Count[];
  themes: Count[];
  sounds: Count[];
  fresh: { installs: number; leftCalm: number };
  updated: { answered: number; toCalm: number; afterHint: number };
}

const LATEST = `
  WITH latest AS (
    -- next to MAX(at), SQLite takes the props from the row of the last time
    SELECT props_json, MAX(at) FROM events WHERE name = 'look' AND ${IN_WINDOW} GROUP BY install_id
  )
  SELECT json_extract(props_json, '$.style') AS style, json_extract(props_json, '$.palette') AS palette,
    json_extract(props_json, '$.theme') AS theme, json_extract(props_json, '$.sounds') AS sounds, COUNT(*) AS installs
  FROM latest GROUP BY style, palette, theme, sounds`;

const FRESH = `
  WITH fresh AS (
    SELECT DISTINCT install_id FROM events WHERE name = 'first_launch' AND ${IN_WINDOW} AND ${VERSION_NUMBER} >= ?3
  )
  SELECT COUNT(*) AS installs,
    COALESCE(SUM(EXISTS (
      SELECT 1 FROM events e WHERE e.install_id = f.install_id AND e.name = 'settings_changed'
        AND json_extract(e.props_json, '$.from') = 'calm'
    )), 0) AS left_calm
  FROM fresh f`;

const UPDATED = `
  WITH hinted AS (
    SELECT install_id, MIN(at) AS hinted_at FROM events WHERE name = 'calm_hint' AND ${IN_WINDOW} GROUP BY install_id
  ), moved AS (
    SELECT e.install_id, MAX(e.at >= h.hinted_at) AS after_hint FROM events e JOIN hinted h ON h.install_id = e.install_id
    WHERE e.name = 'settings_changed' AND json_extract(e.props_json, '$.to') = 'calm' GROUP BY e.install_id
  )
  SELECT (SELECT COUNT(*) FROM hinted) AS answered, COUNT(*) AS to_calm, COALESCE(SUM(after_hint), 0) AS after_hint FROM moved`;

function tally(rows: Row[], prop: string, values: readonly string[], counted = (_: Row) => true): Count[] {
  return values.map((value) => ({
    value,
    installs: rows.filter((row) => row[prop] === value && counted(row)).reduce((total, row) => total + Number(row.installs), 0),
  }));
}

export async function loadLook(db: D1Database, today: string, period: Period): Promise<Look> {
  const span = await loadSpan(db, today, period);
  const [latest, [fresh], [updated]] = await results(
    db,
    [LATEST, FRESH, UPDATED].map((sql) => bound(db, sql, span.current, versionNumber(CALM_SINCE))),
  );
  const lists = EVENTS.look as Record<string, readonly string[]>;
  return {
    span,
    installs: latest.reduce((total, row) => total + Number(row.installs), 0),
    styles: tally(latest, "style", lists.style),
    palettes: tally(latest, "palette", lists.palette, (row) => row.style === "calm"),
    themes: tally(latest, "theme", lists.theme),
    sounds: tally(latest, "sounds", lists.sounds),
    fresh: { installs: Number(fresh.installs), leftCalm: Number(fresh.left_calm) },
    updated: { answered: Number(updated.answered), toCalm: Number(updated.to_calm), afterHint: Number(updated.after_hint) },
  };
}

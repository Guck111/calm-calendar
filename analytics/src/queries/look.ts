import { EVENTS } from "../events";
import type { Reader } from "../kept";
import type { Period, Span } from "../period";
import { bound, type Count, IN_WINDOW, loadSpan, results, type Row } from "./common";
import { VERSION_NUMBER, versionNumber } from "./overview";

const CALM_SINCE = "0.20.0";

export interface Look {
  span: Span;
  installs: number;
  styles: Count[];
  palettes: Count[];
  themes: Count[];
  widgets: Count[];
  soundsOn: number;
  fresh: { installs: number; leftCalm: number };
  updated: { shown: number; toCalm: number; viaCard: number };
}

const LATEST = `
  WITH latest AS (
    SELECT install_id, props_json, MAX(at) FROM events WHERE name = 'look' AND ${IN_WINDOW} GROUP BY install_id
  ), shown AS (
    SELECT DISTINCT install_id FROM events WHERE name = 'widget_on' AND ${IN_WINDOW}
  )
  SELECT json_extract(props_json, '$.style') AS style, json_extract(props_json, '$.palette') AS palette,
    json_extract(props_json, '$.theme') AS theme, json_extract(props_json, '$.sounds') AS sounds,
    json_extract(props_json, '$.widget') AS widget, install_id IN (SELECT install_id FROM shown) AS widget_shown, COUNT(*) AS installs
  FROM latest GROUP BY style, palette, theme, sounds, widget, widget_shown`;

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

export const UPDATED = `
  WITH hinted AS (
    SELECT install_id, MIN(CASE WHEN json_extract(props_json, '$.action') = 'open' THEN at END) AS opened_at
    FROM events WHERE name = 'calm_hint' AND ${IN_WINDOW} GROUP BY install_id
  ), moved AS (
    SELECT e.install_id, MAX(e.at >= h.opened_at) AS via_card FROM hinted h CROSS JOIN events e ON e.install_id = h.install_id
    WHERE e.name = 'settings_changed' AND json_extract(e.props_json, '$.to') = 'calm' GROUP BY e.install_id
  )
  SELECT (SELECT COUNT(*) FROM hinted) AS shown, COUNT(*) AS to_calm, COALESCE(SUM(via_card), 0) AS via_card FROM moved`;

const installsOf = (rows: Row[]) => rows.reduce((total, row) => total + Number(row.installs), 0);

function tally(rows: Row[], prop: string, values: readonly string[], counted = (_: Row) => true): Count[] {
  return values.map((value) => ({ value, installs: installsOf(rows.filter((row) => row[prop] === value && counted(row))) }));
}

export async function loadLook(db: Reader, today: string, period: Period): Promise<Look> {
  const span = await loadSpan(db, today, period);
  const [latest, [fresh], [updated]] = await results(
    db,
    [LATEST, FRESH, UPDATED].map((sql) => bound(db, sql, span.current, versionNumber(CALM_SINCE))),
  );
  const lists = EVENTS.look as Record<string, readonly string[]>;
  return {
    span,
    installs: installsOf(latest),
    styles: tally(latest, "style", lists.style),
    palettes: tally(latest, "palette", lists.palette, (row) => row.style === "calm"),
    themes: tally(latest, "theme", lists.theme),
    widgets: tally(latest, "widget", lists.widget, (row) => Number(row.widget_shown) === 1),
    soundsOn: installsOf(latest.filter((row) => row.sounds === "on")),
    fresh: { installs: Number(fresh.installs), leftCalm: Number(fresh.left_calm) },
    updated: { shown: Number(updated.shown), toCalm: Number(updated.to_calm), viaCard: Number(updated.via_card) },
  };
}

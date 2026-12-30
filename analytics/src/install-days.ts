// The overview counts installs, not events, so it reads a short table: one row for an install, a UTC day, a version and
// a package. The rule: a batch updates the rows of its events as they are stored, in one write with them, so the table
// is what counting all events would give (migrations/0007_install_days.sql fills it with the same expressions).
import type { Batch } from "./events";

/** Goes after the inserts of the batch. The events are read back, because one that came before with another version keeps
 *  the first one. A batch that arrives twice changes nothing the second time */
export function writeInstallDays(db: D1Database, { installId, events }: Batch): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO install_days AS old (day, install_id, version, pkg, first_at, active_at, country)
       SELECT e.day, e.install_id, e.version, e.pkg, MIN(e.at),
         MAX(CASE WHEN e.name <> 'stats_off' THEN e.at END),
         NULLIF(substr(MAX(CASE WHEN e.name <> 'stats_off' THEN printf('%015d', e.at) || COALESCE(e.country, '') END), 16), '')
       FROM json_each(?2) AS sent
       CROSS JOIN events AS e ON e.install_id = ?1 AND e.name = json_extract(sent.value, '$[0]') AND e.at = json_extract(sent.value, '$[1]')
       WHERE true GROUP BY e.day, e.install_id, e.version, e.pkg
       ON CONFLICT (day, install_id, version, pkg) DO UPDATE SET
         first_at = MIN(old.first_at, excluded.first_at),
         active_at = COALESCE(MAX(old.active_at, excluded.active_at), old.active_at, excluded.active_at),
         country = CASE
           WHEN excluded.active_at IS NULL OR excluded.active_at < old.active_at THEN old.country
           WHEN excluded.active_at = old.active_at THEN COALESCE(MAX(old.country, excluded.country), old.country, excluded.country)
           ELSE excluded.country END
       WHERE excluded.first_at < old.first_at OR excluded.active_at > COALESCE(old.active_at, 0)
         OR (excluded.active_at = old.active_at AND COALESCE(excluded.country, '') > COALESCE(old.country, ''))`,
    )
    .bind(installId, JSON.stringify(events.map(({ name, at }) => [name, at])));
}

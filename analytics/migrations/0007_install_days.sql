-- One row for an install, a UTC day, a version and a package: what the overview counts installs by, about nine times
-- shorter than the events (src/install-days.ts). Written with the events; nothing in it is not in them already.
CREATE TABLE IF NOT EXISTS install_days (
  day TEXT NOT NULL,
  install_id TEXT NOT NULL,
  version TEXT NOT NULL,
  pkg TEXT NOT NULL,
  -- time of the first event
  first_at INTEGER NOT NULL,
  -- time of the last event other than stats_off and its country; empty when there was no other
  active_at INTEGER,
  country TEXT,
  PRIMARY KEY (day, install_id, version, pkg)
) WITHOUT ROWID;

-- Filled from the events kept. Safe to run again: it writes the same rows, and catches up with the events that came
-- between this migration and the deploy of the Worker that writes the table.
INSERT OR REPLACE INTO install_days (day, install_id, version, pkg, first_at, active_at, country)
SELECT e.day, e.install_id, e.version, e.pkg, MIN(e.at),
  MAX(CASE WHEN e.name <> 'stats_off' THEN e.at END),
  -- the country of the last event: the time, with a fixed number of digits, goes before it to be compared
  NULLIF(substr(MAX(CASE WHEN e.name <> 'stats_off' THEN printf('%015d', e.at) || COALESCE(e.country, '') END), 16), '')
FROM events AS e
GROUP BY e.day, e.install_id, e.version, e.pkg;

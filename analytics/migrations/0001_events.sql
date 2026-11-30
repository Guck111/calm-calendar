-- One row per event of one install. No IP address, no account, no event content:
-- only the random install id, the event name and what the app reports about itself.
CREATE TABLE events (
  install_id TEXT NOT NULL,
  name TEXT NOT NULL,
  -- UTC day of the event, YYYY-MM-DD
  day TEXT NOT NULL,
  -- time of the event on the device, milliseconds since 1970
  at INTEGER NOT NULL,
  version TEXT NOT NULL,
  lang TEXT NOT NULL,
  os TEXT NOT NULL,
  -- store or installer
  pkg TEXT NOT NULL,
  -- two-letter country code from Cloudflare, nothing more precise
  country TEXT,
  props_json TEXT NOT NULL DEFAULT '{}',
  -- a batch sent twice (the answer was lost on the way) is stored once
  UNIQUE (install_id, name, at)
);

CREATE INDEX events_day_name ON events (day, name);

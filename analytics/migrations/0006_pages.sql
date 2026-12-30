-- The numbers of the dashboard pages, each time they were counted (src/kept.ts): what a page shows within the next
-- hour, and how many rows the pages read on a UTC day. Totals only, no install id. Kept until the end of the next day.
CREATE TABLE pages (
  -- the build of the Worker, the section, the period and the version
  key TEXT NOT NULL,
  -- milliseconds since 1970
  counted_at INTEGER NOT NULL,
  rows_read INTEGER NOT NULL,
  -- JSON
  numbers TEXT NOT NULL
);

CREATE INDEX pages_key_counted_at ON pages (key, counted_at);

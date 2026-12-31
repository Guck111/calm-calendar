-- The counts of the dashboard pages (src/kept.ts): the numbers a page shows within the next hour, and how many rows of
-- D1 the pages read on a UTC day. Totals only, no install id. The daily run deletes the counts before yesterday.
CREATE TABLE pages (
  -- the build of the Worker, the UTC day, the section, the period and the version
  key TEXT NOT NULL,
  -- milliseconds since 1970
  counted_at INTEGER NOT NULL,
  -- a guess until the count is done
  rows_read INTEGER NOT NULL,
  -- JSON; empty until the count is done, and for good when it failed
  numbers TEXT
);

CREATE INDEX pages_key_counted_at ON pages (key, counted_at);
CREATE INDEX pages_counted_at ON pages (counted_at, rows_read);

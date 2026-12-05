-- Counters behind the daily limits (src/limits.ts): how many events came in on a UTC day, the left out ones included.
-- Only today's rows matter; the daily clean-up removes the older ones.
CREATE TABLE usage (
  day TEXT NOT NULL,
  -- an install id, or '*' for all events of the day, or '+' for the number of installs seen that day
  install_id TEXT NOT NULL,
  events INTEGER NOT NULL,
  PRIMARY KEY (day, install_id)
) WITHOUT ROWID;

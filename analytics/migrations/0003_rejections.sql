-- What the server left out of signed requests, by UTC day (src/rejections.ts): events by the check they failed,
-- and a mark for a day that had a whole batch refused (bad_request, install_full, day_full).
-- Kept 13 months, like the events.
CREATE TABLE rejections (
  day TEXT NOT NULL,
  reason TEXT NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (day, reason)
) WITHOUT ROWID;

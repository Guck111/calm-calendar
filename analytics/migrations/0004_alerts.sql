-- Urgent alerts (src/alerts.ts). alerts: what was told, one row per problem and its key; kept two days.
-- signatures: the crashes and the errors on two installs or more already seen, with the last UTC day they came;
-- one not seen for 30 days is news again. Filled here from the last 30 days, so the first check tells nothing old.
CREATE TABLE alerts (
  key TEXT PRIMARY KEY,
  day TEXT NOT NULL
) WITHOUT ROWID;

CREATE TABLE signatures (
  name TEXT NOT NULL,
  -- the props without the count, as JSON
  signature TEXT NOT NULL,
  last_day TEXT NOT NULL,
  PRIMARY KEY (name, signature)
) WITHOUT ROWID;

INSERT INTO signatures (name, signature, last_day)
SELECT name, json_remove(props_json, '$.count'), MAX(day)
FROM events
WHERE name IN ('panic', 'window_error') AND day >= date('now', '-30 days')
GROUP BY 1, 2;

INSERT INTO signatures (name, signature, last_day)
SELECT 'error', signature, MAX(day)
FROM (
  SELECT json_remove(props_json, '$.count') AS signature, day
  FROM events
  WHERE name = 'error' AND day >= date('now', '-30 days')
  GROUP BY signature, day
  HAVING COUNT(DISTINCT install_id) >= 2
)
GROUP BY signature;

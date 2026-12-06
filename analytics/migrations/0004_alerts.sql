-- Urgent alerts (src/alerts.ts). alerts: what was told, one row per problem and its key, kept two days.
-- signatures: the crashes and the errors on two installs or more already seen, with the first and the last UTC day
-- they came; one not seen for 30 days is news again. A signature leaves out what changes with every release (the line
-- of a place, the frames of a bundle, the cause and place of an error): the expression is SIGNATURE in src/alerts.ts.
-- Filled here from the last 30 days, so the first check tells nothing old.
CREATE TABLE alerts (
  key TEXT PRIMARY KEY,
  day TEXT NOT NULL
) WITHOUT ROWID;

CREATE TABLE signatures (
  name TEXT NOT NULL,
  signature TEXT NOT NULL,
  first_day TEXT NOT NULL,
  last_day TEXT NOT NULL,
  PRIMARY KEY (name, signature)
) WITHOUT ROWID;

-- the checks look for a few names over a few days: by (day, name) they would read every event of those days
CREATE INDEX events_name_day ON events (name, day);

INSERT INTO signatures (name, signature, first_day, last_day)
SELECT name,
       CASE name
         WHEN 'panic' THEN json_object('place', CASE WHEN instr(json_extract(props_json, '$.place'), ':') > 0
           THEN substr(json_extract(props_json, '$.place'), 1, instr(json_extract(props_json, '$.place'), ':') - 1)
           ELSE json_extract(props_json, '$.place') END)
         ELSE json_object('type', json_extract(props_json, '$.type'), 'window', json_extract(props_json, '$.window'))
       END AS signature,
       MIN(day), MAX(day)
FROM events
WHERE name IN ('panic', 'window_error') AND day >= date('now', '-30 days')
GROUP BY 1, 2;

INSERT INTO signatures (name, signature, first_day, last_day)
SELECT 'error',
       json_object('op', json_extract(props_json, '$.op'), 'kind', json_extract(props_json, '$.kind'),
                   'status', json_extract(props_json, '$.status'), 'reason', json_extract(props_json, '$.reason')) AS signature,
       MIN(day), MAX(day)
FROM events
WHERE name = 'error' AND day >= date('now', '-30 days')
GROUP BY signature
HAVING COUNT(DISTINCT install_id) >= 2;

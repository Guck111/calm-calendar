import { IN_WINDOW, NOT_STATS_OFF, type Row } from "./common";

export const TASKS_SINCE = "0.20.1";

export interface TaskCounts {
  active: number;
  /** created, completed, changed a task or opened the tasks panel */
  acted: number;
  /** the latest state of the period had open tasks */
  open: number;
}

export interface TaskUse {
  since: string;
  total: TaskCounts;
  countries: (TaskCounts & { value: string })[];
}

/** ?3 is the number of TASKS_SINCE: older versions send none of these events */
export const TASK_USE = (versionNumber: string) => `
  WITH recent AS (
    SELECT install_id, name, at, country, props_json FROM events WHERE ${IN_WINDOW} AND ${NOT_STATS_OFF} AND ${versionNumber} >= ?3
  ), active AS (
    -- next to MAX(at), SQLite takes the country from the row of the last time
    SELECT install_id, COALESCE(country, '') AS value, MAX(at) FROM recent GROUP BY install_id
  ), acted AS (
    SELECT DISTINCT install_id FROM recent WHERE name IN ('task_created', 'task_completed', 'task_changed', 'tasks_panel_opened')
  ), latest AS (
    SELECT install_id, json_extract(props_json, '$.open') AS open, MAX(at) FROM recent WHERE name = 'tasks_state' GROUP BY install_id
  )
  SELECT a.value AS value, COUNT(*) AS active, COUNT(c.install_id) AS acted, COUNT(CASE WHEN l.open <> 'none' THEN 1 END) AS open
  FROM active a LEFT JOIN acted c ON c.install_id = a.install_id LEFT JOIN latest l ON l.install_id = a.install_id
  GROUP BY a.value ORDER BY active DESC, a.value`;

export function taskUse(rows: Row[]): TaskUse {
  const countries = rows.map((r) => ({ value: String(r.value), active: Number(r.active), acted: Number(r.acted), open: Number(r.open) }));
  const total = (key: keyof TaskCounts) => countries.reduce((sum, c) => sum + c[key], 0);
  return { since: TASKS_SINCE, total: { active: total("active"), acted: total("acted"), open: total("open") }, countries };
}

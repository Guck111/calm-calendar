import { ACTIVE, IN_WINDOW, type Row } from "./common";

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

/** ?3 is the number of TASKS_SINCE: older versions send none of these events. IN and not a join: SQLite reads every pair
 *  of rows of two WITH tables it joins */
export const TASK_USE = (versionNumber: string) => `
  WITH recent AS (
    SELECT install_id, name, at, props_json FROM events
    WHERE name IN ('tasks_state', 'task_created', 'task_completed', 'task_changed', 'tasks_panel_opened') AND ${IN_WINDOW} AND ${versionNumber} >= ?3
  ), active AS (
    -- next to MAX(active_at), SQLite takes the country from the row of the last time
    SELECT install_id, COALESCE(country, '') AS value, MAX(active_at) FROM install_days
    WHERE ${IN_WINDOW} AND ${ACTIVE} AND ${versionNumber} >= ?3 GROUP BY install_id
  ), acted AS (
    SELECT DISTINCT install_id FROM recent WHERE name IN ('task_created', 'task_completed', 'task_changed', 'tasks_panel_opened')
  ), latest AS (
    SELECT install_id, json_extract(props_json, '$.open') AS open, MAX(at) FROM recent WHERE name = 'tasks_state' GROUP BY install_id
  )
  SELECT value, COUNT(*) AS active, SUM(install_id IN (SELECT install_id FROM acted)) AS acted,
    SUM(install_id IN (SELECT install_id FROM latest WHERE open <> 'none')) AS open
  FROM active GROUP BY value ORDER BY active DESC, value`;

export function taskUse(rows: Row[]): TaskUse {
  const countries = rows.map((r) => ({ value: String(r.value), active: Number(r.active), acted: Number(r.acted), open: Number(r.open) }));
  const total = (key: keyof TaskCounts) => countries.reduce((sum, c) => sum + c[key], 0);
  return { since: TASKS_SINCE, total: { active: total("active"), acted: total("acted"), open: total("open") }, countries };
}

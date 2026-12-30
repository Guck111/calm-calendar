// The overview counts installs, not events, so it reads a short table: one row for an install, a UTC day, a version and
// a package. The rule: a batch updates the rows of its own days in one write with its events, so the table always is
// what counting the events would give (migrations/0007_install_days.sql fills it that way).
import type { Batch } from "./events";

interface InstallDay {
  day: string;
  version: string;
  pkg: string;
  firstAt: number;
  /** the last event other than stats_off: an install that only turned statistics off is not active */
  activeAt: number | null;
}

function installDays(events: Batch["events"]): InstallDay[] {
  const days = new Map<string, InstallDay>();
  for (const { name, day, version, pkg, at } of events) {
    const key = `${day} ${version} ${pkg}`;
    const seen = days.get(key) ?? { day, version, pkg, firstAt: at, activeAt: null };
    seen.firstAt = Math.min(seen.firstAt, at);
    if (name !== "stats_off") seen.activeAt = Math.max(seen.activeAt ?? at, at);
    days.set(key, seen);
  }
  return [...days.values()];
}

/** The writes for a batch. A batch that arrives twice changes nothing the second time */
export function writeInstallDays(db: D1Database, { installId, events }: Batch, country: string | null): D1PreparedStatement[] {
  const upsert = db.prepare(
    `INSERT INTO install_days AS old (day, install_id, version, pkg, first_at, active_at, country) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
     ON CONFLICT (day, install_id, version, pkg) DO UPDATE SET
       first_at = MIN(old.first_at, excluded.first_at),
       country = CASE WHEN excluded.active_at > COALESCE(old.active_at, 0) THEN excluded.country ELSE old.country END,
       active_at = NULLIF(MAX(COALESCE(old.active_at, 0), COALESCE(excluded.active_at, 0)), 0)
     WHERE excluded.first_at < old.first_at OR excluded.active_at > COALESCE(old.active_at, 0)`,
  );
  return installDays(events).map((d) => upsert.bind(d.day, installId, d.version, d.pkg, d.firstAt, d.activeAt, d.activeAt === null ? null : country));
}

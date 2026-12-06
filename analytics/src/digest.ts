// The daily digest by email: what needs a look from the day before, in totals only, never an install id.
// A quiet day sends nothing.
import { ALL_EVENTS, INSTALLS, LIMITS } from "./limits";
import { type Texts, TEXTS } from "./texts";

const DAY_MS = 24 * 60 * 60 * 1000;
/** a crash is new when nothing alike came in these days before */
const NEW_FOR_DAYS = 30;
const AVERAGE_OF_DAYS = 7;
const NEAR_LIMIT = 0.8;
const FROM = { email: "stats@calmcalendar.co.uk", name: "Calm Calendar" };
const DASHBOARD = "https://stats.calmcalendar.co.uk/dashboard";

export interface NewCrash {
  name: string;
  /** what tells one crash from another: the props without the count */
  props: Record<string, string>;
  count: number;
  installs: number;
}

export interface RisingError {
  props: Record<string, string>;
  installs: number;
  /** installs a day over the week before */
  average: number;
}

export interface Digest {
  day: string;
  crashes: NewCrash[];
  errors: RisingError[];
  losses: { reason: string; count: number }[];
  /** what was used of a daily limit, when it was at least 80% */
  limits: { dayEvents: number | null; dayInstalls: number | null; installsNearShare: number };
  statsOff: { where: string; count: number }[];
}

const daysBefore = (day: string, days: number) => new Date(Date.parse(day) - days * DAY_MS).toISOString().slice(0, 10);

export async function loadDigest(db: D1Database, day: string): Promise<Digest> {
  const [crashes, errors, losses, usage, statsOff] = await db.batch([
    db
      .prepare(
        `SELECT name, json_remove(props_json, '$.count') AS props,
                SUM(COALESCE(CAST(json_extract(props_json, '$.count') AS INTEGER), 1)) AS count,
                COUNT(DISTINCT install_id) AS installs
         FROM events AS e
         WHERE day = ?1 AND name IN ('panic', 'window_error')
           AND NOT EXISTS (
             SELECT 1 FROM events AS o
             WHERE o.day >= ?2 AND o.day < ?1 AND o.name = e.name
               AND json_remove(o.props_json, '$.count') = json_remove(e.props_json, '$.count'))
         GROUP BY name, props
         ORDER BY installs DESC, count DESC, name, props`,
      )
      .bind(day, daysBefore(day, NEW_FOR_DAYS)),
    db
      .prepare(
        `WITH that_day AS (
           SELECT json_remove(props_json, '$.count') AS props, COUNT(DISTINCT install_id) AS installs
           FROM events WHERE day = ?1 AND name = 'error' GROUP BY props),
         week AS (
           SELECT json_remove(props_json, '$.count') AS props, COUNT(DISTINCT install_id || ' ' || day) AS install_days
           FROM events WHERE day >= ?2 AND day < ?1 AND name = 'error' GROUP BY props)
         SELECT that_day.props, installs, COALESCE(install_days, 0) AS install_days
         FROM that_day LEFT JOIN week USING (props)
         WHERE installs * ?3 >= 2 * COALESCE(install_days, 0)
         ORDER BY installs DESC, props`,
      )
      .bind(day, daysBefore(day, AVERAGE_OF_DAYS), AVERAGE_OF_DAYS),
    db.prepare("SELECT reason, count FROM rejections WHERE day = ?1 ORDER BY count DESC, reason").bind(day),
    db
      .prepare("SELECT install_id AS key, events FROM usage WHERE day = ?1 AND (install_id IN (?2, ?3) OR events >= ?4)")
      .bind(day, ALL_EVENTS, INSTALLS, LIMITS.installEvents * NEAR_LIMIT),
    db
      .prepare(
        `SELECT json_extract(props_json, '$.where') AS "where", COUNT(*) AS count
         FROM events WHERE day = ?1 AND name = 'stats_off' GROUP BY "where" ORDER BY count DESC, "where"`,
      )
      .bind(day),
  ]);
  const rows = <T>(result: D1Result) => result.results as T[];
  const used = rows<{ key: string; events: number }>(usage);
  const near = (key: string, limit: number) => {
    const events = used.find((row) => row.key === key)?.events ?? 0;
    return events >= limit * NEAR_LIMIT ? events : null;
  };
  return {
    day,
    crashes: rows<{ name: string; props: string; count: number; installs: number }>(crashes).map((c) => ({ ...c, props: JSON.parse(c.props) })),
    errors: rows<{ props: string; installs: number; install_days: number }>(errors).map((e) => ({
      props: JSON.parse(e.props),
      installs: e.installs,
      average: e.install_days / AVERAGE_OF_DAYS,
    })),
    losses: rows(losses),
    limits: {
      dayEvents: near(ALL_EVENTS, LIMITS.dayEvents),
      dayInstalls: near(INSTALLS, LIMITS.dayInstalls),
      installsNearShare: used.filter((row) => row.key !== ALL_EVENTS && row.key !== INSTALLS).length,
    },
    statsOff: rows(statsOff),
  };
}

export const isQuiet = (d: Digest): boolean =>
  !d.crashes.length &&
  !d.errors.length &&
  !d.losses.length &&
  d.limits.dayEvents === null &&
  d.limits.dayInstalls === null &&
  !d.limits.installsNearShare &&
  !d.statsOff.length;

const values = (props: Record<string, string>) => Object.values(props).join(" · ");

export function renderDigest(d: Digest, t: Texts): { subject: string; text: string } {
  const section = (title: string, lines: string[]) => (lines.length ? [title, ...lines.map((line) => `- ${line}`), ""] : []);
  const limits = [
    ...(d.limits.dayEvents === null ? [] : [`${t.limits.events}: ${t.digest.of(d.limits.dayEvents, LIMITS.dayEvents)}`]),
    ...(d.limits.dayInstalls === null ? [] : [`${t.limits.installs}: ${t.digest.of(d.limits.dayInstalls, LIMITS.dayInstalls)}`]),
    ...(d.limits.installsNearShare ? [`${t.digest.nearShare}: ${d.limits.installsNearShare}`] : []),
  ];
  const text = [
    ...section(
      t.digest.crashes,
      d.crashes.map((c) => `${t.events[c.name] ?? c.name} · ${values(c.props)}: ${t.digest.times(c.count, c.installs)}`),
    ),
    ...section(
      t.digest.errors,
      d.errors.map((e) => `${values(e.props)}: ${t.digest.rising(e.installs, e.average.toFixed(1))}`),
    ),
    ...section(t.losses.title, d.losses.map((l) => `${t.losses.reasons[l.reason] ?? l.reason}: ${l.count}`)),
    ...section(t.digest.limits, limits),
    ...section(t.digest.statsOff, d.statsOff.map((s) => `${t.details.stats_off?.[s.where] ?? s.where}: ${s.count}`)),
    DASHBOARD,
  ].join("\n");
  return { subject: t.digest.subject(d.day), text };
}

/** The digest of the day before, to the owner's address. Without the mail binding or the address nothing is sent */
export async function sendDigest(env: Env, day: string): Promise<void> {
  if (!env.EMAIL || !env.DIGEST_TO) return;
  const digest = await loadDigest(env.DB, day);
  if (isQuiet(digest)) return;
  const { subject, text } = renderDigest(digest, TEXTS.ru);
  await env.EMAIL.send({ from: FROM, to: env.DIGEST_TO, subject, text });
}

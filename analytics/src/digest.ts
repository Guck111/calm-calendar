// The daily digest by email: what needs a look from the day before, in totals only, never an install id.
// A quiet day sends nothing.
import { EXAMPLE, SIGNATURE } from "./alerts";
import { ALL_EVENTS, INSTALLS, LIMITS } from "./limits";
import { crashLine, type ErrorSignature, errorLine } from "./names";
import { DASHBOARD, owner } from "./notify";
import { REFUSALS } from "./rejections";
import { reasonName, type Texts, TEXTS } from "./texts";

const DAY_MS = 24 * 60 * 60 * 1000;
/** a crash is new when nothing alike came in these days before the two days it is looked for in */
const NEW_FOR_DAYS = 30;
const AVERAGE_OF_DAYS = 7;
/** an error on fewer installs is left to the dashboard, or one computer would send the mail almost every day */
const RISING_FROM_INSTALLS = 2;
const NEAR_LIMIT = 0.8;

export interface NewCrash {
  name: string;
  /** what tells one crash from another: the props without the count */
  props: Record<string, string>;
  count: number;
  installs: number;
}

export interface RisingError {
  props: ErrorSignature;
  installs: number;
  /** installs a day over the week before */
  average: number;
}

export interface Digest {
  day: string;
  /** looked for on that day and the day before: a crash goes out with the next start, often on the next day */
  crashes: NewCrash[];
  errors: RisingError[];
  losses: { reason: string; count: number }[];
  /** what was used of a daily limit, when it was at least 80% */
  limits: { dayEvents: number | null; dayInstalls: number | null; installsNearShare: number };
  statsOff: { where: string; count: number }[];
}

/**
 * an error is the same across releases whatever line of our code it came from; one of a release before 0.19, which
 * told no cause, counts as the same error with any cause
 */
const ERROR_SIGNATURE = "json_remove(e.props_json, '$.count', '$.place')";

const daysBefore = (day: string, days: number) => new Date(Date.parse(day) - days * DAY_MS).toISOString().slice(0, 10);

export async function loadDigest(db: D1Database, day: string): Promise<Digest> {
  const [crashes, errors, losses, usage, statsOff] = await db.batch([
    db
      .prepare(
        `WITH earlier AS (
           SELECT DISTINCT e.name, ${SIGNATURE} AS signature
           FROM events AS e WHERE e.day >= ?3 AND e.day < ?2 AND e.name IN ('panic', 'window_error'))
         SELECT e.name AS name, ${EXAMPLE} AS props,
                SUM(COALESCE(CAST(json_extract(e.props_json, '$.count') AS INTEGER), 1)) AS count,
                COUNT(DISTINCT e.install_id) AS installs
         FROM events AS e
         LEFT JOIN earlier ON earlier.name = e.name AND earlier.signature = ${SIGNATURE}
         WHERE e.day >= ?2 AND e.day <= ?1 AND e.name IN ('panic', 'window_error') AND earlier.name IS NULL
         GROUP BY e.name, ${SIGNATURE}
         ORDER BY installs DESC, count DESC, name, props`,
      )
      .bind(day, daysBefore(day, 1), daysBefore(day, NEW_FOR_DAYS + 1)),
    db
      .prepare(
        `WITH that_day AS (
           SELECT ${ERROR_SIGNATURE} AS signature, ${SIGNATURE} AS failed, json_extract(e.props_json, '$.cause') AS cause,
                  ${EXAMPLE} AS props, COUNT(DISTINCT e.install_id) AS installs
           FROM events AS e WHERE e.day = ?1 AND e.name = 'error' GROUP BY signature),
         week AS (
           SELECT that_day.signature, COUNT(DISTINCT e.install_id || ' ' || e.day) AS install_days
           FROM that_day JOIN events AS e ON e.name = 'error' AND e.day >= ?2 AND e.day < ?1 AND ${SIGNATURE} = that_day.failed
             AND COALESCE(json_extract(e.props_json, '$.cause'), that_day.cause) IS that_day.cause
           GROUP BY that_day.signature)
         SELECT that_day.props, installs, COALESCE(install_days, 0) AS install_days
         FROM that_day LEFT JOIN week USING (signature)
         WHERE installs >= ?4 AND installs * ?3 >= 2 * COALESCE(install_days, 0)
         ORDER BY installs DESC, props`,
      )
      .bind(day, daysBefore(day, AVERAGE_OF_DAYS), AVERAGE_OF_DAYS, RISING_FROM_INSTALLS),
    db.prepare("SELECT reason, count FROM rejections WHERE day = ?1 ORDER BY count DESC, reason").bind(day),
    db
      .prepare("SELECT install_id AS key, events FROM usage WHERE day = ?1 AND (install_id IN (?2, ?3) OR events >= ?4)")
      .bind(day, ALL_EVENTS, INSTALLS, LIMITS.installEvents * NEAR_LIMIT),
    db
      .prepare(
        `SELECT json_extract(props_json, '$.where') AS "where", COUNT(DISTINCT install_id) AS count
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

export function renderDigest(d: Digest, t: Texts): { subject: string; text: string } {
  const section = (title: string, lines: string[], note?: string) =>
    lines.length ? [title, ...lines.map((line) => `- ${line}`), ...(note ? [note] : []), ""] : [];
  const limits = [
    ...(d.limits.dayEvents === null ? [] : [`${t.limits.events}: ${t.digest.of(d.limits.dayEvents, LIMITS.dayEvents)}`]),
    ...(d.limits.dayInstalls === null ? [] : [`${t.limits.installs}: ${t.digest.of(d.limits.dayInstalls, LIMITS.dayInstalls)}`]),
    ...(d.limits.installsNearShare ? [`${t.digest.nearShare}: ${d.limits.installsNearShare}`] : []),
  ];
  const text = [
    ...section(
      t.digest.crashes(daysBefore(d.day, 1), d.day),
      d.crashes.map((c) => `${crashLine(c.name, c.props, t)}: ${t.digest.times(c.count, c.installs)}`),
      t.alerts.crashKnown,
    ),
    ...section(
      t.digest.errors,
      d.errors.map((e) => `${errorLine(e.props, t)}: ${t.digest.rising(e.installs, e.average)}`),
    ),
    ...section(
      t.losses.title,
      d.losses.map((l) => `${reasonName(t, l.reason)}: ${l.count}`),
      d.losses.some((l) => (REFUSALS as readonly string[]).includes(l.reason)) ? t.digest.refusedOnce : undefined,
    ),
    ...section(t.digest.limits, limits),
    ...section(t.digest.statsOff, d.statsOff.map((s) => `${t.details.stats_off?.[s.where] ?? s.where}: ${s.count}`)),
    ...(d.crashes.length || d.errors.length ? [DASHBOARD.errors] : []),
    ...(d.losses.length || limits.length || d.statsOff.length ? [DASHBOARD.service] : []),
  ].join("\n");
  return { subject: t.digest.subject(d.day), text };
}

/** The digest of the day before, to the owner's address. Without the mail binding or the address nothing is sent */
export async function sendDigest(env: Env, day: string): Promise<void> {
  const notify = owner(env);
  if (!notify) return;
  const digest = await loadDigest(env.DB, day);
  if (isQuiet(digest)) return;
  await notify(renderDigest(digest, TEXTS.ru));
}

// Urgent alerts: what we can fix ourselves, told within minutes, an error within half an hour, instead of the next
// morning's digest. A connection error on the rise is left to that digest. Each problem is told once
// (a rise of an error and a broken sign-in once a UTC day). Totals only, never an install id.
// Crashes and sign-ins are looked at every 10 minutes, errors every half hour: they are most of what a check reads.
// Every check reads only the latest events of a few names (index events_name_day): what was seen before is kept in
// the signatures table.
import { crashLine, type ErrorSignature, errorLine } from "./names";
import { DASHBOARD, type Message, owner } from "./notify";
import { type Texts, TEXTS } from "./texts";

/** the trigger of the urgent alerts in wrangler.jsonc; the other one is the daily run */
export const ALERTS_CRON = "*/10 * * * *";
const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
/** a crash goes out with the next start of the app, which may be days later */
const CRASH_DAYS = 7;
/** a signature not seen for this long is news again */
const KNOWN_FOR_DAYS = 30;
const NEW_ERROR_INSTALLS = 2;
const RISING_INSTALLS = 3;
const RISING_TIMES = 3;
const AVERAGE_OF_DAYS = 7;
const SIGN_IN_HOURS = 6;
const SIGN_IN_FAILED_INSTALLS = 3;
/** sign-ins the person ended: closed the window, declined, or left calendar access unticked */
const SIGN_IN_CHOICES = "'cancelled', 'denied', 'missing_scope'";
const ALERTS_KEPT_DAYS = 2;
/** the last check of each half hour: the one before midnight still sees nearly the whole day */
export const looksForErrors = (now: number) => new Date(now).getUTCMinutes() % 30 >= 20;

const prop = (key: string) => `json_extract(e.props_json, '$.${key}')`;
const withoutLine = (place: string) => `CASE WHEN instr(${place}, ':') > 0 THEN substr(${place}, 1, instr(${place}, ':') - 1) ELSE ${place} END`;

/**
 * What tells a crash or an error from another, the same across releases: the file of a panic without its line, the
 * type and window of a window error without the frames of a bundle, what failed in an error without its cause and
 * place. The same expression fills the table in migrations/0004_alerts.sql, and the digest tells crashes by it
 */
export const SIGNATURE = `CASE e.name
  WHEN 'panic' THEN json_object('place', ${withoutLine(prop("place"))})
  WHEN 'window_error' THEN json_object('type', ${prop("type")}, 'window', ${prop("window")})
  ELSE json_object('op', ${prop("op")}, 'kind', ${prop("kind")}, 'status', ${prop("status")}, 'reason', ${prop("reason")})
END`;

/** one of the events of a signature as it came, for the message: one that tells its cause, when a release before 0.19 sent the same without */
export const EXAMPLE = "substr(MAX((json_extract(e.props_json, '$.cause') IS NOT NULL) || json_remove(e.props_json, '$.count')), 2)";

interface Seen {
  name: string;
  signature: string;
  /** the last UTC day it came */
  day: string;
}

type Problem =
  | { kind: "crash"; seen: Seen; props: Record<string, string>; count: number; installs: number }
  | { kind: "new_error"; seen: Seen; props: ErrorSignature; installs: number }
  | { kind: "rising_error"; key: string; props: ErrorSignature; installs: number; average: number }
  | { kind: "sign_in"; key: string; installs: number; kinds: { kind: string; installs: number }[] };

const utcDay = (time: number) => new Date(time).toISOString().slice(0, 10);

interface Found {
  problems: Problem[];
  /** signatures seen again, to keep them known */
  seenAgain: Seen[];
  /** what the check cost in rows of D1 */
  rowsRead: number;
}

interface Signature {
  signature: string;
  example: string;
  day: string;
  installs: number;
  known: string | null;
}

const rows = <T>(result: D1Result) => result.results as T[];
const readBy = (results: D1Result[]) => results.reduce((sum, result) => sum + (result.meta.rows_read ?? 0), 0);

async function findCrashesAndSignIns(db: D1Database, now: number): Promise<Found> {
  const knownFrom = utcDay(now - KNOWN_FOR_DAYS * DAY_MS);
  const signInFrom = now - SIGN_IN_HOURS * HOUR_MS;
  const signInKey = `sign_in ${utcDay(now)}`;
  const signInFailed = `e.name = 'sign_in_failed' AND e.day >= ?1 AND e.at >= ?2 AND ${prop("kind")} NOT IN (${SIGN_IN_CHOICES})`;
  const results = await db.batch([
    db
      .prepare(
        `SELECT e.name, ${SIGNATURE} AS signature, ${EXAMPLE} AS example, MAX(e.day) AS day,
                SUM(COALESCE(CAST(${prop("count")} AS INTEGER), 1)) AS count,
                COUNT(DISTINCT e.install_id) AS installs, MAX(s.last_day) AS known
         FROM events AS e
         LEFT JOIN signatures AS s ON s.name = e.name AND s.signature = ${SIGNATURE} AND s.last_day >= ?2
         WHERE e.name IN ('panic', 'window_error') AND e.day >= ?1
         GROUP BY e.name, ${SIGNATURE}
         ORDER BY installs DESC, count DESC, e.name, signature`,
      )
      .bind(utcDay(now - CRASH_DAYS * DAY_MS), knownFrom),
    db
      .prepare(
        `SELECT (SELECT COUNT(DISTINCT e.install_id) FROM events AS e WHERE ${signInFailed}) AS failed,
                (SELECT COUNT(*) FROM events AS e WHERE e.name = 'sign_in_ok' AND e.day >= ?1 AND e.at >= ?2) AS ok,
                EXISTS (SELECT 1 FROM alerts WHERE key = ?3) AS told`,
      )
      .bind(utcDay(signInFrom), signInFrom, signInKey),
    db
      .prepare(
        `SELECT ${prop("kind")} AS kind, COUNT(DISTINCT e.install_id) AS installs
         FROM events AS e WHERE ${signInFailed}
         GROUP BY kind ORDER BY installs DESC, kind`,
      )
      .bind(utcDay(signInFrom), signInFrom),
  ]);
  const [crashes, signIn, signInKinds] = results;
  const problems: Problem[] = [];
  const seenAgain: Seen[] = [];
  for (const c of rows<Signature & { name: string; count: number }>(crashes)) {
    const seen = { name: c.name, signature: c.signature, day: c.day };
    if (c.known) seenAgain.push(seen);
    else problems.push({ kind: "crash", seen, props: JSON.parse(c.example), count: c.count, installs: c.installs });
  }
  const [s] = rows<{ failed: number; ok: number; told: number }>(signIn);
  if (s && s.failed >= SIGN_IN_FAILED_INSTALLS && s.ok === 0 && !s.told) {
    problems.push({ kind: "sign_in", key: signInKey, installs: s.failed, kinds: rows(signInKinds) });
  }
  return { problems, seenAgain, rowsRead: readBy(results) };
}

async function findErrors(db: D1Database, now: number): Promise<Found> {
  const today = utcDay(now);
  const knownFrom = utcDay(now - KNOWN_FOR_DAYS * DAY_MS);
  const results = await db.batch([
    db
      .prepare(
        `SELECT ${SIGNATURE} AS signature, ${EXAMPLE} AS example, MAX(e.day) AS day,
                COUNT(DISTINCT e.install_id) AS installs, MAX(s.last_day) AS known
         FROM events AS e
         LEFT JOIN signatures AS s ON s.name = 'error' AND s.signature = ${SIGNATURE} AND s.last_day >= ?2
         WHERE e.name = 'error' AND e.day >= ?1
         GROUP BY ${SIGNATURE}
         HAVING installs >= ?3
         ORDER BY installs DESC, signature`,
      )
      .bind(utcDay(now - DAY_MS), knownFrom, NEW_ERROR_INSTALLS),
    db
      .prepare(
        `WITH that_day AS (
           SELECT ${SIGNATURE} AS signature, ${EXAMPLE} AS example, COUNT(DISTINCT e.install_id) AS installs
           FROM events AS e WHERE e.name = 'error' AND e.day = ?1 AND ${prop("kind")} <> 'network'
           GROUP BY signature HAVING installs >= ?3),
         week AS (
           SELECT ${SIGNATURE} AS signature, COUNT(DISTINCT e.install_id || ' ' || e.day) AS install_days
           FROM events AS e
           WHERE e.name = 'error' AND e.day >= ?2 AND e.day < ?1 AND ${SIGNATURE} IN (SELECT signature FROM that_day)
           GROUP BY signature)
         SELECT signature, example, installs, COALESCE(install_days, 0) AS install_days
         FROM that_day LEFT JOIN week USING (signature)
         WHERE installs * ?4 >= ?5 * COALESCE(install_days, 0)
           AND EXISTS (SELECT 1 FROM signatures WHERE name = 'error' AND signature = that_day.signature AND last_day >= ?6
                       AND (told_at IS NULL OR told_at <= ?7))
           AND NOT EXISTS (SELECT 1 FROM alerts WHERE key = 'rising ' || ?1 || ' ' || that_day.signature)
         ORDER BY installs DESC, signature`,
      )
      .bind(today, utcDay(now - AVERAGE_OF_DAYS * DAY_MS), RISING_INSTALLS, AVERAGE_OF_DAYS, RISING_TIMES, knownFrom, now - DAY_MS),
  ]);
  const [errors, risen] = results;
  const problems: Problem[] = [];
  const seenAgain: Seen[] = [];
  for (const e of rows<Signature>(errors)) {
    const seen = { name: "error", signature: e.signature, day: e.day };
    if (e.known) seenAgain.push(seen);
    else problems.push({ kind: "new_error", seen, props: JSON.parse(e.example), installs: e.installs });
  }
  for (const r of rows<{ signature: string; example: string; installs: number; install_days: number }>(risen)) {
    const key = `rising ${today} ${r.signature}`;
    problems.push({ kind: "rising_error", key, props: JSON.parse(r.example), installs: r.installs, average: r.install_days / AVERAGE_OF_DAYS });
  }
  return { problems, seenAgain, rowsRead: readBy(results) };
}

export async function findProblems(db: D1Database, now: number): Promise<Found> {
  const urgent = await findCrashesAndSignIns(db, now);
  if (!looksForErrors(now)) return urgent;
  const errors = await findErrors(db, now);
  return {
    problems: [...urgent.problems, ...errors.problems],
    seenAgain: [...urgent.seenAgain, ...errors.seenAgain],
    rowsRead: urgent.rowsRead + errors.rowsRead,
  };
}

function renderAlert(p: Problem, t: Texts): Message {
  const page = p.kind === "sign_in" ? DASHBOARD.overview : DASHBOARD.errors;
  const message = (subject: string, lines: string[]) => ({ subject, text: [...lines, "", page].join("\n") });
  switch (p.kind) {
    case "crash":
      return message(t.alerts.newCrash, [
        `${crashLine(p.seen.name, p.props, t)}: ${t.digest.times(p.count, p.installs)}`,
        "",
        t.alerts.crashKnown,
      ]);
    case "new_error":
      return message(t.alerts.newError, [`${errorLine(p.props, t)}: ${t.alerts.installs(p.installs)}`]);
    case "rising_error":
      return message(t.alerts.risingError, [`${errorLine(p.props, t)}: ${t.alerts.rising(p.installs, p.average)}`]);
    case "sign_in":
      return message(t.alerts.signIn, [
        t.alerts.signInFailed(SIGN_IN_HOURS, p.installs),
        ...p.kinds.map((k) => `- ${t.details.sign_in_failed?.[k.kind] ?? k.kind}: ${k.installs}`),
      ]);
  }
}

/**
 * A signature is known while its last day is not before knownFrom. toldAt is the time of the mail about it as new, kept
 * when it is seen again: the rise of an error is told only a day after it. first_day, the day of the check that first
 * saw it or saw it anew after knownFrom, is decided by nothing and kept to be read by hand
 */
const remembered = (db: D1Database, seen: Seen, today: string, knownFrom: string, toldAt: number | null) =>
  db
    .prepare(
      `INSERT INTO signatures (name, signature, first_day, last_day, told_at) VALUES (?1, ?2, ?5, ?3, ?6)
       ON CONFLICT (name, signature) DO UPDATE SET
         first_day = CASE WHEN last_day < ?4 THEN excluded.first_day ELSE first_day END, last_day = excluded.last_day,
         told_at = COALESCE(excluded.told_at, told_at)
       WHERE last_day < excluded.last_day`,
    )
    .bind(seen.name, seen.signature, seen.day, knownFrom, today, toldAt);

const told = (db: D1Database, p: Problem, now: number, knownFrom: string) =>
  p.kind === "crash" || p.kind === "new_error"
    ? remembered(db, p.seen, utcDay(now), knownFrom, now)
    : db.prepare("INSERT OR IGNORE INTO alerts (key, day) VALUES (?, ?)").bind(p.key, utcDay(now));

/**
 * One check. A problem whose message was not sent is told on the next one; one whose mark could not be written after
 * the message went is told again, which is better than never
 */
export async function checkAlerts(env: Env, now: number): Promise<void> {
  const notify = owner(env);
  if (!notify) return;
  const { problems, seenAgain, rowsRead } = await findProblems(env.DB, now);
  console.log(`statistics: the alert check read ${rowsRead} rows`);
  const today = utcDay(now);
  const knownFrom = utcDay(now - KNOWN_FOR_DAYS * DAY_MS);
  for (const problem of problems) {
    try {
      await notify(renderAlert(problem, TEXTS.ru));
      await told(env.DB, problem, now, knownFrom).run();
    } catch (error) {
      console.error(`statistics: the alert was not sent: ${problem.kind}`, error);
    }
  }
  if (seenAgain.length) await env.DB.batch(seenAgain.map((seen) => remembered(env.DB, seen, today, knownFrom, null)));
}

/** On the daily run: alerts told before yesterday and signatures not seen for 30 days are forgotten */
export function forgetOldAlerts(db: D1Database, now: number): D1PreparedStatement[] {
  return [
    db.prepare("DELETE FROM alerts WHERE day < ?").bind(utcDay(now - ALERTS_KEPT_DAYS * DAY_MS)),
    db.prepare("DELETE FROM signatures WHERE last_day < ?").bind(utcDay(now - KNOWN_FOR_DAYS * DAY_MS)),
  ];
}

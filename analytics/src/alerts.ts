// Urgent alerts: what we can fix ourselves, told within minutes instead of the next morning's digest. Each problem
// is told once (a rise of an error and a broken sign-in once a UTC day). Totals only, never an install id.
// Every check reads only the latest events: what was seen before is kept in the signatures table.
import { type ErrorSignature, errorLine, values } from "./names";
import { DASHBOARD, type Message, owner } from "./notify";
import { type Texts, TEXTS } from "./texts";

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
const ALERTS_KEPT_DAYS = 2;

interface Seen {
  name: string;
  signature: string;
  /** the last UTC day it came */
  day: string;
}

export type Problem =
  | { kind: "crash"; seen: Seen; props: Record<string, string>; count: number; installs: number }
  | { kind: "new_error"; seen: Seen; props: ErrorSignature; installs: number }
  | { kind: "rising_error"; key: string; props: ErrorSignature; installs: number; average: number }
  | { kind: "sign_in"; key: string; installs: number; kinds: { kind: string; installs: number }[] };

const utcDay = (time: number) => new Date(time).toISOString().slice(0, 10);

interface Found {
  problems: Problem[];
  /** signatures seen again, to keep them known */
  seenAgain: Seen[];
}

export async function findProblems(db: D1Database, now: number): Promise<Found> {
  const today = utcDay(now);
  const knownFrom = utcDay(now - KNOWN_FOR_DAYS * DAY_MS);
  const signInFrom = now - SIGN_IN_HOURS * HOUR_MS;
  const signInKey = `sign_in ${today}`;
  const [crashes, errors, rising, signIn, signInKinds] = await db.batch([
    db
      .prepare(
        `SELECT e.name, json_remove(e.props_json, '$.count') AS signature, MAX(e.day) AS day,
                SUM(COALESCE(CAST(json_extract(e.props_json, '$.count') AS INTEGER), 1)) AS count,
                COUNT(DISTINCT e.install_id) AS installs, MAX(s.last_day) AS known
         FROM events AS e
         LEFT JOIN signatures AS s ON s.name = e.name AND s.signature = json_remove(e.props_json, '$.count') AND s.last_day >= ?2
         WHERE e.day >= ?1 AND e.name IN ('panic', 'window_error')
         GROUP BY e.name, signature
         ORDER BY installs DESC, count DESC, e.name, signature`,
      )
      .bind(utcDay(now - CRASH_DAYS * DAY_MS), knownFrom),
    db
      .prepare(
        `SELECT json_remove(e.props_json, '$.count') AS signature, MAX(e.day) AS day,
                COUNT(DISTINCT e.install_id) AS installs, MAX(s.last_day) AS known
         FROM events AS e
         LEFT JOIN signatures AS s ON s.name = 'error' AND s.signature = json_remove(e.props_json, '$.count') AND s.last_day >= ?2
         WHERE e.day >= ?1 AND e.name = 'error'
         GROUP BY signature
         HAVING installs >= ?3
         ORDER BY installs DESC, signature`,
      )
      .bind(utcDay(now - DAY_MS), knownFrom, NEW_ERROR_INSTALLS),
    db
      .prepare(
        `WITH that_day AS (
           SELECT json_remove(props_json, '$.count') AS signature, COUNT(DISTINCT install_id) AS installs
           FROM events WHERE day = ?1 AND name = 'error' GROUP BY signature HAVING installs >= ?3),
         week AS (
           SELECT json_remove(props_json, '$.count') AS signature, COUNT(DISTINCT install_id || ' ' || day) AS install_days
           FROM events
           WHERE day >= ?2 AND day < ?1 AND name = 'error' AND json_remove(props_json, '$.count') IN (SELECT signature FROM that_day)
           GROUP BY signature)
         SELECT signature, installs, install_days
         FROM that_day JOIN week USING (signature)
         WHERE installs * ?4 >= ?5 * install_days
           AND NOT EXISTS (SELECT 1 FROM alerts WHERE key = 'rising ' || ?1 || ' ' || signature)
         ORDER BY installs DESC, signature`,
      )
      .bind(today, utcDay(now - AVERAGE_OF_DAYS * DAY_MS), RISING_INSTALLS, AVERAGE_OF_DAYS, RISING_TIMES),
    db
      .prepare(
        `SELECT (SELECT COUNT(DISTINCT install_id) FROM events WHERE day >= ?1 AND at >= ?2 AND name = 'sign_in_failed') AS failed,
                (SELECT COUNT(*) FROM events WHERE day >= ?1 AND at >= ?2 AND name = 'sign_in_ok') AS ok,
                EXISTS (SELECT 1 FROM alerts WHERE key = ?3) AS told`,
      )
      .bind(utcDay(signInFrom), signInFrom, signInKey),
    db
      .prepare(
        `SELECT json_extract(props_json, '$.kind') AS kind, COUNT(DISTINCT install_id) AS installs
         FROM events WHERE day >= ?1 AND at >= ?2 AND name = 'sign_in_failed'
         GROUP BY kind ORDER BY installs DESC, kind`,
      )
      .bind(utcDay(signInFrom), signInFrom),
  ]);
  const rows = <T>(result: D1Result) => result.results as T[];
  type Signature = { signature: string; day: string; installs: number; known: string | null };
  const problems: Problem[] = [];
  const seenAgain: Seen[] = [];
  for (const c of rows<Signature & { name: string; count: number }>(crashes)) {
    const seen = { name: c.name, signature: c.signature, day: c.day };
    if (c.known) seenAgain.push(seen);
    else problems.push({ kind: "crash", seen, props: JSON.parse(c.signature), count: c.count, installs: c.installs });
  }
  for (const e of rows<Signature>(errors)) {
    const seen = { name: "error", signature: e.signature, day: e.day };
    if (e.known) seenAgain.push(seen);
    else problems.push({ kind: "new_error", seen, props: JSON.parse(e.signature), installs: e.installs });
  }
  for (const r of rows<{ signature: string; installs: number; install_days: number }>(rising)) {
    const key = `rising ${today} ${r.signature}`;
    problems.push({ kind: "rising_error", key, props: JSON.parse(r.signature), installs: r.installs, average: r.install_days / AVERAGE_OF_DAYS });
  }
  const [s] = rows<{ failed: number; ok: number; told: number }>(signIn);
  if (s && s.failed >= SIGN_IN_FAILED_INSTALLS && s.ok === 0 && !s.told) {
    problems.push({ kind: "sign_in", key: signInKey, installs: s.failed, kinds: rows(signInKinds) });
  }
  return { problems, seenAgain };
}

export function renderAlert(p: Problem, t: Texts): Message {
  const message = (subject: string, lines: string[]) => ({ subject, text: [...lines, "", DASHBOARD].join("\n") });
  switch (p.kind) {
    case "crash":
      return message(t.alerts.newCrash, [`${t.events[p.seen.name] ?? p.seen.name} · ${values(p.props)}: ${t.digest.times(p.count, p.installs)}`]);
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

const remembered = (db: D1Database, seen: Seen) =>
  db
    .prepare(
      `INSERT INTO signatures (name, signature, last_day) VALUES (?1, ?2, ?3)
       ON CONFLICT (name, signature) DO UPDATE SET last_day = excluded.last_day WHERE last_day < excluded.last_day`,
    )
    .bind(seen.name, seen.signature, seen.day);

const told = (db: D1Database, p: Problem, today: string) =>
  p.kind === "crash" || p.kind === "new_error" ? remembered(db, p.seen) : db.prepare("INSERT OR IGNORE INTO alerts (key, day) VALUES (?, ?)").bind(p.key, today);

/** One check. A problem whose message was not sent is told on the next one */
export async function checkAlerts(env: Env, now: number): Promise<void> {
  const notify = owner(env);
  if (!notify) return;
  const { problems, seenAgain } = await findProblems(env.DB, now);
  const today = utcDay(now);
  for (const problem of problems) {
    try {
      await notify(renderAlert(problem, TEXTS.ru));
      await told(env.DB, problem, today).run();
    } catch (error) {
      console.error(`statistics: the alert was not sent: ${problem.kind}`, error);
    }
  }
  if (seenAgain.length) await env.DB.batch(seenAgain.map((seen) => remembered(env.DB, seen)));
}

/** On the daily run: alerts told before yesterday and signatures not seen for 30 days are forgotten */
export function forgetOldAlerts(db: D1Database, now: number): D1PreparedStatement[] {
  return [
    db.prepare("DELETE FROM alerts WHERE day < ?").bind(utcDay(now - ALERTS_KEPT_DAYS * DAY_MS)),
    db.prepare("DELETE FROM signatures WHERE last_day < ?").bind(utcDay(now - KNOWN_FOR_DAYS * DAY_MS)),
  ];
}

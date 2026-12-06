// Daily limits. The signature keeps strangers out, but its key can be dug out of an installed app.
// Whatever happens then, the database of the free plan is never filled up and a day never gets more
// made-up installs than the limit: above a limit no event is written, only a mark for the day (src/rejections.ts).

export const LIMITS = {
  /** events of one install on a UTC day; a real one sends a handful, or its queue of 200 after days offline */
  installEvents: 300,
  /** events of all installs on a UTC day. An event is four written rows (the table and its three indexes) and a
   *  batch up to three more, and the free plan of D1 takes 100,000 written rows a day */
  dayEvents: 12_500,
  /** installs seen on a UTC day */
  dayInstalls: 2_000,
} as const;

/** ok: counted, store the events. install_full: this install is over its share, drop the batch.
 *  day_full: the day is over a limit, the app should keep the batch and come back later */
export type Verdict = "ok" | "install_full" | "day_full";

/** rows of the usage table that count for all installs together */
export const ALL_EVENTS = "*";
export const INSTALLS = "+";

interface Used {
  key: string;
  events: number;
}

/** Counts `count` events of an install against today's limits, or says which limit is in the way.
 *  Reads at most three rows; writes nothing when a limit is reached */
export async function reserve(db: D1Database, installId: string, count: number, today: string): Promise<Verdict> {
  const { results } = await db
    .prepare("SELECT install_id AS key, events FROM usage WHERE day = ?1 AND install_id IN (?2, ?3, ?4)")
    .bind(today, installId, ALL_EVENTS, INSTALLS)
    .all<Used>();
  const used = (key: string) => results.find((row) => row.key === key)?.events;
  const seenToday = used(installId) !== undefined;

  if ((used(ALL_EVENTS) ?? 0) + count > LIMITS.dayEvents) return "day_full";
  if (!seenToday && (used(INSTALLS) ?? 0) >= LIMITS.dayInstalls) return "day_full";
  if ((used(installId) ?? 0) + count > LIMITS.installEvents) return "install_full";

  const add = db.prepare(
    "INSERT INTO usage (day, install_id, events) VALUES (?1, ?2, ?3) ON CONFLICT (day, install_id) DO UPDATE SET events = events + ?3",
  );
  await db.batch([add.bind(today, installId, count), add.bind(today, ALL_EVENTS, count), ...(seenToday ? [] : [add.bind(today, INSTALLS, 1)])]);
  return "ok";
}

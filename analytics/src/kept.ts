// Opening the dashboard often must not use up the rows D1 lets us read a day: above that limit the events of the apps
// are refused too. The rule: a page is counted anew only when its numbers of today are an hour old and the pages read
// fewer than DAY_ROWS rows this UTC day; otherwise the numbers kept from the last count are shown with their time.

const DAY_MS = 24 * 60 * 60 * 1000;
export const KEPT_MS = 60 * 60 * 1000;
/** of the 5 million rows a day of the free plan; the rest is for the alerts, the digest, the events and the last page
 *  counted, which may go over */
export const DAY_ROWS = 2_000_000;
/** what a count is taken to read until it is done: about what the dearest page read in December 2026 */
export const RESERVED_ROWS = 500_000;

export type Reader = Pick<D1Database, "prepare" | "batch">;

export interface Kept<T> {
  numbers: T;
  countedAt: number;
}

const startOfDay = (now: number) => now - (now % DAY_MS);

function metered(db: Reader): { reader: Reader; rowsRead: () => number } {
  let rows = 0;
  const reader: Reader = {
    prepare: (sql) => db.prepare(sql),
    batch: async <T>(statements: D1PreparedStatement[]) => {
      const results = await db.batch<T>(statements);
      rows += results.reduce((sum, result) => sum + result.meta.rows_read, 0);
      return results;
    },
  };
  return { reader, rowsRead: () => rows };
}

/** null: no numbers under this key, and the rows of the day are spent. `count` returns what survives JSON unchanged */
export async function kept<T>(db: Reader, key: string, now: number, count: (db: Reader) => Promise<T>): Promise<Kept<T> | null> {
  const last = await db
    .prepare("SELECT numbers, counted_at AS countedAt FROM pages WHERE key = ?1 AND numbers IS NOT NULL ORDER BY counted_at DESC LIMIT 1")
    .bind(key)
    .first<{ numbers: string; countedAt: number }>();
  const shown = last && { numbers: JSON.parse(last.numbers) as T, countedAt: last.countedAt };
  if (shown && now - shown.countedAt < KEPT_MS) return shown;

  // checked and written in one statement, before anything is read: visits at the same moment cannot pass the limit
  // together, and a count that fails has spent its rows
  const reserved = await db
    .prepare(
      `INSERT INTO pages (key, counted_at, rows_read)
       SELECT ?1, ?2, ?3 WHERE (SELECT COALESCE(SUM(rows_read), 0) FROM pages WHERE counted_at >= ?4) < ?5
       RETURNING rowid AS id`,
    )
    .bind(key, now, RESERVED_ROWS, startOfDay(now), DAY_ROWS)
    .first<{ id: number }>();
  if (!reserved) return shown;

  const { reader, rowsRead } = metered(db);
  const numbers = await count(reader);
  try {
    // the rows first and on their own: they are spent even when the numbers are too large to keep
    await db.prepare("UPDATE pages SET rows_read = ?2 WHERE rowid = ?1").bind(reserved.id, rowsRead()).run();
    await db.prepare("UPDATE pages SET numbers = ?2 WHERE rowid = ?1").bind(reserved.id, JSON.stringify(numbers)).run();
  } catch (error) {
    console.error("statistics: the numbers of a page were not kept", error);
  }
  return { numbers, countedAt: now };
}

/** On the daily run: the counts before yesterday are deleted */
export function forgetOldPages(db: D1Database, now: number): D1PreparedStatement {
  return db.prepare("DELETE FROM pages WHERE counted_at < ?").bind(startOfDay(now) - DAY_MS);
}

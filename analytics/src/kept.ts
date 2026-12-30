// Opening the dashboard often must not use up the rows D1 lets us read a day: above that limit the events of the apps
// are refused too. The rule: a page is counted anew only when its numbers are an hour old and the pages have read
// fewer than DAY_ROWS rows this UTC day; otherwise the numbers kept from the last count are shown with their time.

const DAY_MS = 24 * 60 * 60 * 1000;
export const KEPT_MS = 60 * 60 * 1000;
/** of the 5 million rows a day of the free plan; the rest is for the alerts, the digest, the events and the last page
 *  counted, which may go over */
export const DAY_ROWS = 2_000_000;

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

/** null: never counted, and the rows of the day are spent. `count` returns what survives JSON unchanged */
export async function kept<T>(db: Reader, key: string, now: number, count: (db: Reader) => Promise<T>): Promise<Kept<T> | null> {
  const [last, spent] = await db.batch<Record<string, unknown>>([
    db.prepare("SELECT numbers, counted_at FROM pages WHERE key = ?1 ORDER BY counted_at DESC LIMIT 1").bind(key),
    db.prepare("SELECT COALESCE(SUM(rows_read), 0) AS rows FROM pages WHERE counted_at >= ?1").bind(startOfDay(now)),
  ]);
  const row = last.results[0];
  const fresh = row && now - Number(row.counted_at) < KEPT_MS;
  if (fresh || Number(spent.results[0].rows) >= DAY_ROWS) {
    return row ? { numbers: JSON.parse(String(row.numbers)) as T, countedAt: Number(row.counted_at) } : null;
  }
  const { reader, rowsRead } = metered(db);
  const numbers = await count(reader);
  try {
    await db
      .prepare("INSERT INTO pages (key, counted_at, rows_read, numbers) VALUES (?1, ?2, ?3, ?4)")
      .bind(key, now, rowsRead(), JSON.stringify(numbers))
      .run();
  } catch (error) {
    console.error("statistics: the numbers of a page were not kept", error);
  }
  return { numbers, countedAt: now };
}

/** On the daily run: only yesterday's and today's numbers are kept */
export function forgetOldPages(db: D1Database, now: number): D1PreparedStatement {
  return db.prepare("DELETE FROM pages WHERE counted_at < ?").bind(startOfDay(now) - DAY_MS);
}

// What the server leaves out, counted so the dashboard can show how much it loses. Only signed requests get here:
// strangers cannot make the server write.
import type { Batch } from "./events";

/** A whole batch refused: it is marked once a day, so a repeat writes nothing */
export const REFUSALS = ["bad_request", "install_full", "day_full"] as const;
export type Refusal = (typeof REFUSALS)[number];

/** Adds the events a batch left out to the day's counts. They were counted against the daily limits first */
export const countRejected = (db: D1Database, day: string, rejected: Batch["rejected"]): D1PreparedStatement[] => {
  const add = db.prepare(
    "INSERT INTO rejections (day, reason, count) VALUES (?1, ?2, ?3) ON CONFLICT (day, reason) DO UPDATE SET count = count + ?3",
  );
  return Object.entries(rejected).map(([reason, count]) => add.bind(day, reason, count));
};

export const markRefusal = (db: D1Database, day: string, refusal: Refusal): Promise<D1Result> =>
  db.prepare("INSERT INTO rejections (day, reason, count) VALUES (?1, ?2, 1) ON CONFLICT (day, reason) DO NOTHING").bind(day, refusal).run();

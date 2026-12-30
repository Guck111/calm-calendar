import { VERSION } from "./events";
import { kept, type Reader } from "./kept";
import { renderErrors } from "./pages/errors";
import { renderLook } from "./pages/look";
import type { Place } from "./pages/layout";
import { PATHS, type Section } from "./sections";
import { renderOverview } from "./pages/overview";
import { renderService } from "./pages/service";
import { parsePeriod } from "./period";
import { loadErrors } from "./queries/errors";
import { loadLook } from "./queries/look";
import { loadOverview } from "./queries/overview";
import { loadService } from "./queries/service";
import { parseLang } from "./texts";

export function sectionOf(pathname: string): Section | null {
  return (Object.keys(PATHS) as Section[]).find((section) => PATHS[section] === pathname) ?? null;
}

/** null: the rows the dashboard may read a day are spent, and this page has no numbers kept */
export async function renderDashboard(env: Env, url: URL, section: Section, now: number): Promise<string | null> {
  const query = url.searchParams;
  const asked = query.get("version");
  const lang = parseLang(query.get("lang"));
  const period = parsePeriod(query.get("period"));
  const version = section === "errors" && asked && VERSION.test(asked) ? asked : null;
  const today = new Date(now).toISOString().slice(0, 10);
  // a new build may keep numbers of another shape, and "today" on a page is the day it was counted
  const key = [env.BUILD?.id, today, section, period, version].join(" ");

  async function page<T>(count: (db: Reader) => Promise<T>, render: (numbers: T, place: Place) => string): Promise<string | null> {
    const found = await kept(env.DB, key, now, count);
    return found && render(found.numbers, { section, lang, period, version, countedAt: found.countedAt });
  }

  if (section === "errors") return page((db) => loadErrors(db, today, period, version), renderErrors);
  if (section === "service") return page((db) => loadService(db, today, period), renderService);
  if (section === "look") return page((db) => loadLook(db, today, period), renderLook);
  return page((db) => loadOverview(db, today, period), renderOverview);
}

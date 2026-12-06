import { renderErrors } from "./pages/errors";
import type { Place } from "./pages/layout";
import { PATHS, type Section } from "./sections";
import { renderOverview } from "./pages/overview";
import { renderService } from "./pages/service";
import { parsePeriod } from "./period";
import { loadErrors } from "./queries/errors";
import { loadOverview } from "./queries/overview";
import { loadService } from "./queries/service";
import { parseLang } from "./texts";

const VERSION = /^\d{1,3}\.\d{1,3}\.\d{1,3}$/;

export function sectionOf(pathname: string): Section | null {
  return (Object.keys(PATHS) as Section[]).find((section) => PATHS[section] === pathname) ?? null;
}

export async function renderDashboard(db: D1Database, url: URL, section: Section, today: string): Promise<string> {
  const query = url.searchParams;
  const version = query.get("version");
  const place: Place = {
    section,
    lang: parseLang(query.get("lang")),
    period: parsePeriod(query.get("period")),
    version: section === "errors" && version && VERSION.test(version) ? version : null,
  };
  if (section === "errors") return renderErrors(await loadErrors(db, today, place.period, place.version), place);
  if (section === "service") return renderService(await loadService(db, today, place.period), place);
  return renderOverview(await loadOverview(db, today, place.period), place);
}

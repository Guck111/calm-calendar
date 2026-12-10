import { LIMITS } from "../limits";
import type { Service } from "../queries/service";
import { reasonName, TEXTS, type Texts } from "../texts";
import { card, counts, esc, eventNamer, layout, namer, type Place, table } from "./layout";

const WINDOWS_11_BUILD = 22000;
const OWN_PAGES = ["error", "panic", "window_error", "stats_off", "look"];

function windows(version: string): string {
  const build = Number(version.split(".")[2]);
  return Number.isFinite(build) ? `Windows ${build >= WINDOWS_11_BUILD ? 11 : 10} (${build})` : version;
}

function limits(s: Service, place: Place, t: Texts): string {
  const number = new Intl.NumberFormat(place.lang);
  const used = (count: number, limit: number) => t.of(number.format(count), number.format(limit));
  const reached = s.limits.events >= LIMITS.dayEvents || s.limits.installs >= LIMITS.dayInstalls;
  const rows = [
    [t.limits.events, used(s.limits.events, LIMITS.dayEvents)],
    [t.limits.installs, used(s.limits.installs, LIMITS.dayInstalls)],
  ];
  return card(t.limits.title, table(t, [t.limits.column, t.limits.used], rows) + (reached ? `<p class="alarm">${esc(t.limits.reached)}</p>` : ""), t.limits.note);
}

function page(s: Service, place: Place, t: Texts): string {
  const steps: Record<string, string> = {
    none: t.statsOff.nothing,
    launched: t.funnel.launched,
    started: t.funnel.started,
    signedIn: t.funnel.signedIn,
    created: t.funnel.created,
  };
  const statsOff = card(
    t.statsOff.title,
    table(t, [t.statsOff.where, t.statsOff.step, t.installs], s.statsOff.map((o) => [t.details.stats_off?.[o.where] ?? o.where, steps[o.step] ?? o.step, o.installs])),
    t.statsOff.note,
  );
  const losses = card(t.losses.title, table(t, [t.losses.reason, t.times, t.losses.days], s.losses.map((l) => [reasonName(t, l.reason), l.count, l.days])), t.losses.note);
  const names = eventNamer(t);
  const events = s.events
    .filter((e) => !OWN_PAGES.includes(e.name))
    .sort((a, b) => b.count - a.count || names.event(a).localeCompare(names.event(b), place.lang));
  const all = card(t.allEvents.title, table(t, [t.allEvents.column, t.times, t.installs], events.map((e) => [names.event(e), e.count, e.installs])));
  return [
    limits(s, place, t),
    `<div class="grid">${statsOff}${losses}</div>`,
    all,
    `<div class="grid">${counts(t, t.languages, s.languages, namer(place.lang, "language"))}${counts(t, t.windows, s.windows, windows)}</div>`,
  ].join("\n");
}

export function renderService(service: Service, place: Place): string {
  return layout(place, service.span, page(service, place, TEXTS[place.lang]));
}

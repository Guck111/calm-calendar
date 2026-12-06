import { causeName, crashType, EMPTY, failureName, kindName, placeName } from "../names";
import type { CrashCount, ErrorCount, Errors, ErrorSummary, Stability } from "../queries/errors";
import { TEXTS, type Texts } from "../texts";
import {
  type Bar,
  card,
  columns,
  countChange,
  esc,
  href,
  layout,
  legend,
  partsTip,
  type Part,
  PATHS,
  percent,
  type Place,
  previousTip,
  type Series,
  shareChange,
  shareValue,
  table,
  type Tile,
  tile,
} from "./layout";

const KINDS = ["network", "google", "timeout", "other", "denied", "missing_scope", "no_access"];
const REST_COLOR = "--c8";

function tiles(e: Errors, t: Texts): string {
  const before = e.span.previous;
  const shared = (label: string, pick: (s: ErrorSummary) => Part): Tile => ({
    label,
    ...shareValue(pick(e.summary), t),
    ...(before && e.previous && {
      change: { text: shareChange(pick(e.summary), pick(e.previous), t.periods.points), tip: previousTip(t, before, shareValue(pick(e.previous), t).value) },
    }),
  });
  const newKinds: Tile = {
    label: t.tiles.newKinds,
    value: e.summary.newKinds,
    note: t.tiles.newKindsNote,
    ...(before && e.previous && { change: { text: countChange(e.summary.newKinds, e.previous.newKinds), tip: previousTip(t, before, e.previous.newKinds) } }),
  };
  return `<div class="tiles">${[
    shared(t.tiles.withError, (s) => ({ part: s.withError, whole: s.active })),
    shared(t.tiles.withoutCrash, (s) => ({ part: s.active - s.crashed, whole: s.active })),
    newKinds,
  ]
    .map(tile)
    .join("")}</div>`;
}

function kindColor(kind: string): string {
  const index = KINDS.indexOf(kind);
  return index < 0 ? REST_COLOR : `--c${index + 1}`;
}

function daily(e: Errors, t: Texts): string {
  const seen = [...new Set(e.daily.flatMap((d) => Object.keys(d.kinds)))];
  const order = (kind: string) => (KINDS.includes(kind) ? KINDS.indexOf(kind) : KINDS.length);
  const series: Series[] = seen
    .sort((a, b) => order(a) - order(b) || a.localeCompare(b))
    .map((kind) => ({ key: kind, label: kindName(kind, t), color: kindColor(kind) }));
  const days: Bar[] = e.daily.map((d) => ({ label: d.day, values: d.kinds, tip: partsTip(d.day, series, d.kinds) }));
  return card(t.errorDays.title, legend(series) + columns(days, series), t.errorDays.note);
}

function filter(e: Errors, place: Place, t: Texts): string {
  const versions = e.version && !e.versions.includes(e.version) ? [e.version, ...e.versions] : e.versions;
  const options = [`<option value="">${esc(t.versionFilter.all)}</option>`, ...versions.map((v) => `<option value="${esc(v)}"${v === e.version ? " selected" : ""}>${esc(v)}</option>`)];
  return `<form class="filter" method="get" action="${PATHS.errors}"><input type="hidden" name="period" value="${place.period}"><input type="hidden" name="lang" value="${place.lang}"><label>${esc(t.versionFilter.label)} <select name="version">${options.join("")}</select></label><button>${esc(t.versionFilter.show)}</button>${
    e.version ? ` <a href="${esc(href({ ...place, version: null }))}">${esc(t.versionFilter.all)}</a>` : ""
  }</form>`;
}

function errorRow(e: ErrorCount, t: Texts): string {
  const list = (items: string[]) => `<ul>${items.map((item) => `<li>${esc(item)}</li>`).join("")}</ul>`;
  const places = e.places.length ? `<h3>${esc(t.errors.placesTitle)}</h3>${list(e.places.map((p) => `${placeName(p.place, t)}: ${p.days} (${p.installs})`))}` : "";
  const days = e.byDay.length ? `<h3>${esc(t.errors.daysTitle)}</h3>${list(e.byDay.map((d) => `${d.day}: ${d.installs}`))}` : "";
  const place = e.places.length > 1 ? t.errors.places(e.places.length) : placeName(e.places[0]?.place, t);
  const numbers = [e.installs, e.days, e.count, e.versions.join(", "), e.last];
  return `<tr><td><details><summary>${esc(failureName(e, t))}</summary>${places}${days}</details></td><td>${esc(causeName(e.cause, t))}</td><td>${esc(place)}</td>${numbers.map((c) => `<td class="num">${esc(c)}</td>`).join("")}</tr>`;
}

function errors(e: Errors, t: Texts): string {
  if (e.errors.length === 0) return card(t.errors.title, `<p class="empty">${esc(t.noData)}</p>`, t.errors.note);
  const head = [t.errors.column, t.errors.cause, t.errors.place, t.installs, t.errors.days, t.times, t.errors.versions, t.errors.last]
    .map((h, i) => `<th${i > 2 ? ' class="num"' : ""}>${esc(h)}</th>`)
    .join("");
  return card(t.errors.title, `<table><thead><tr>${head}</tr></thead><tbody>${e.errors.map((row) => errorRow(row, t)).join("")}</tbody></table>`, t.errors.note);
}

function crashName({ name, props, versions }: CrashCount, t: Texts): string {
  if (name === "panic") return `${t.crashes.panic}: ${props.place === "other" ? t.crashes.otherPlace : props.place}`;
  const frames = props.frames === "none" ? t.crashes.noFrames : `node scripts/crash-source.mjs --version ${versions[versions.length - 1]} "${props.frames}"`;
  return `${t.details.window_error?.[props.window] ?? props.window}: ${crashType(props.type, t)}, ${frames}`;
}

function stability(rows: Stability[], t: Texts): string {
  const per100 = (count: number, installs: number): string | number => (installs > 0 ? Math.round((100 * count) / installs) : EMPTY);
  const row = (s: Stability) => [
    s.version,
    s.installs,
    percent(s.installs - s.panicked, s.installs),
    percent(s.installs - s.windowFailed, s.installs),
    per100(s.errors, s.installs),
    per100(s.crashes, s.installs),
  ];
  const head = [t.stability.version, t.stability.installs, t.stability.withoutPanic, t.stability.withoutWindowError, t.stability.errors, t.stability.crashes];
  return card(t.stability.title, table(t, head, rows.map(row)), t.stability.note);
}

function page(e: Errors, place: Place, t: Texts): string {
  const crashes = card(
    t.crashes.title,
    table(t, [t.crashes.column, t.times, t.installs, t.errors.versions, t.crashes.last], e.crashes.map((c) => [crashName(c, t), c.count, c.installs, c.versions.join(", "), c.last])),
    t.crashes.note,
  );
  return [filter(e, place, t), tiles(e, t), daily(e, t), errors(e, t), crashes, stability(e.stability, t)].join("\n");
}

export function renderErrors(errors: Errors, place: Place): string {
  return layout(place, errors.span, page(errors, place, TEXTS[place.lang]));
}

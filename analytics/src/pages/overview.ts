import type { NewEvents, Overview, Share, Summary } from "../queries/overview";
import type { TaskCounts, TaskUse } from "../queries/tasks";
import { type Lang, TEXTS, type Texts } from "../texts";
import { EMPTY } from "../names";
import { daysIn } from "../period";
import {
  type Bar,
  bars,
  card,
  columns,
  counts,
  eventNamer,
  namer,
  countChange,
  esc,
  layout,
  legend,
  partsTip,
  type Part,
  percent,
  type Place,
  previousTip,
  type Series,
  shade,
  shareChange,
  shareValue,
  signed,
  sum,
  table,
  type Tile,
  tileRow,
} from "./layout";

const COUNTRIES_SHOWN = 20;

const SIGN_IN_STEPS = [
  ["demo_closed", ""],
  ["demo_used", ""],
  ["sign_in_started", ""],
  ["sign_in_step", "browser_opened"],
  ["sign_in_step", "page_reopened"],
  ["sign_in_step", "code_received"],
  ["sign_in_ok", ""],
] as const;

function stickiness(s: Summary): number | null {
  return s.stickiness.weekly > 0 ? (100 * s.stickiness.daily) / s.stickiness.weekly : null;
}

function tiles(o: Overview, t: Texts): string {
  const before = o.span.previous;
  const counted = (label: string, pick: (s: Summary) => number): Tile => ({
    label,
    value: pick(o.summary),
    ...(before && o.previous && { change: { text: countChange(pick(o.summary), pick(o.previous)), tip: previousTip(t, before, pick(o.previous)) } }),
  });
  const shared = (label: string, pick: (s: Summary) => Part): Tile => ({
    label,
    ...shareValue(pick(o.summary), t),
    ...(before && o.previous && {
      change: { text: shareChange(pick(o.summary), pick(o.previous), t.periods.points), tip: previousTip(t, before, shareValue(pick(o.previous), t).value) },
    }),
  });
  const now = stickiness(o.summary);
  const earlier = o.previous && stickiness(o.previous);
  const sticky: Tile = {
    label: t.tiles.stickiness,
    value: now === null ? t.none : `${Math.round(now)}%`,
    note: t.tiles.stickinessNote,
    ...(before && now !== null && earlier !== null && earlier !== undefined && {
      change: { text: `${signed(Math.round(now - earlier))} ${t.periods.points}`, tip: previousTip(t, before, `${Math.round(earlier)}%`) },
    }),
  };
  return tileRow(
    [
      counted(t.tiles.active, (s) => s.active),
      counted(t.tiles.fresh, (s) => s.launched),
      shared(t.tiles.signedIn, (s) => ({ part: s.signedIn, whole: s.launched })),
      shared(t.tiles.created, (s) => ({ part: s.created, whole: s.launched })),
      // a day against the week needs more than one day: over one day it is always 100%
      ...(daysIn(o.span.current) > 1 ? [sticky] : []),
    ],
    o.span,
    t,
  );
}

function daily(o: Overview, t: Texts): string {
  const series: Series[] = [
    { key: "fresh", label: t.daily.fresh, color: "--c1" },
    { key: "returning", label: t.daily.returning, color: "--gray" },
  ];
  const days: Bar[] = o.daily.map((d) => {
    const values = { fresh: d.fresh, returning: d.returning };
    return { label: d.day, values, tip: partsTip(d.day, series, values) };
  });
  return card(t.daily.title, legend(series) + columns(days, series), t.daily.note);
}

function funnel(s: Summary, t: Texts): string {
  if (s.launched === 0) return card(t.funnel.title, `<p class="empty">${esc(t.noData)}</p>`, t.funnel.note);
  const series: Series[] = [{ key: "count", label: "", color: "--c1" }];
  const steps: [string, number][] = [
    [t.funnel.launched, s.launched],
    [t.funnel.started, s.started],
    [t.funnel.signedIn, s.signedIn],
    [t.funnel.created, s.created],
  ];
  const rows = steps.map(([label, count]): Bar => ({ label, values: { count }, tip: `${label}: ${t.of(count, s.launched)}`, extra: percent(count, s.launched) }));
  return card(t.funnel.title, bars(rows, series, t), t.funnel.note);
}

function signIn(o: Overview, t: Texts): string {
  const names = eventNamer(t);
  const failures = o.signIn.filter((e) => e.name === "sign_in_failed").sort((a, b) => b.count - a.count);
  const steps = SIGN_IN_STEPS.map(([name, detail]) => {
    const step = o.signIn.find((e) => e.name === name && e.detail === detail) ?? { name, detail, count: 0, installs: 0 };
    return [names.event(step), step.count, step.installs];
  });
  return (
    card(t.failures.title, table(t, [t.failures.column, t.times, t.installs], failures.map((e) => [names.detail(e), e.count, e.installs]))) +
    card(t.signInSteps.title, table(t, [t.signInSteps.column, t.times, t.installs], steps), t.signInSteps.note) +
    card(t.demo.title, table(t, [t.demo.column, t.installs], [[t.demo.joined, o.demo.joined], [t.demo.unsigned, o.demo.unsigned]]))
  );
}

function retention({ cohorts, cohortsFrom }: Overview, t: Texts): string {
  const note = t.retention.note(cohortsFrom);
  const cell = (s: Share) => (s.eligible > 0 ? `<td class="num"${shade(s.retained, s.eligible)}>${esc(`${percent(s.retained, s.eligible)} (${t.of(s.retained, s.eligible)})`)}</td>` : `<td class="num">${EMPTY}</td>`);
  if (cohorts.length === 0) return card(t.retention.title, `<p class="empty">${esc(t.noData)}</p>`, note);
  const head = [t.retention.week, t.installs, t.retention.day1, t.retention.day7, t.retention.day30]
    .map((h, i) => `<th${i > 0 ? ' class="num"' : ""}>${esc(h)}</th>`)
    .join("");
  const rows = cohorts.map((c) => `<tr><td>${esc(c.week)}</td><td class="num">${c.installs}</td>${cell(c.day1)}${cell(c.day7)}${cell(c.day30)}</tr>`).join("");
  return card(t.retention.title, `<table><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table>`, note);
}

function countries(o: Overview, t: Texts, lang: Lang): string {
  const name = namer(lang, "region");
  const series: Series[] = [
    { key: "fresh", label: t.countries.fresh, color: "--c1" },
    { key: "earlier", label: t.countries.earlier, color: "--gray" },
    { key: "legacy", label: t.countries.legacy, color: "--c2" },
  ];
  const rows = o.countries.slice(0, COUNTRIES_SHOWN).map((c): Bar => {
    const label = c.value === "" ? t.unknown : name(c.value);
    const values = { fresh: c.fresh, earlier: c.earlier, legacy: c.legacy };
    return { label, values, tip: partsTip(label, series, values) };
  });
  const totals = Object.fromEntries(series.map((s) => [s.key, sum(o.countries.map((c) => c[s.key as "fresh"]))]));
  return card(t.countries.title, legend(series, totals) + bars(rows, series, t), t.countries.note);
}

function tasks(use: TaskUse, t: Texts, lang: Lang): string {
  const name = namer(lang, "region");
  const row = (label: string, c: TaskCounts) => [label, c.active, `${c.acted} (${percent(c.acted, c.active)})`, `${c.open} (${percent(c.open, c.active)})`];
  const rows = use.total.active === 0 ? [] : [row(t.tasks.all, use.total), ...use.countries.map((c) => row(c.value === "" ? t.unknown : name(c.value), c))];
  return card(t.tasks.title, table(t, [t.countries.column, t.tasks.active, t.tasks.acted, t.tasks.open], rows), t.tasks.note(use.since, use.total.active));
}

function fact(label: string, value: string | number): string {
  return `<dt>${esc(label)}</dt><dd>${esc(value)}</dd>`;
}

function duration(ms: number, t: Texts): string {
  const seconds = Math.round(ms / 1000);
  const units: [number, string][] = [
    [Math.floor(seconds / 86_400), t.duration.day],
    [Math.floor(seconds / 3600) % 24, t.duration.hour],
    [Math.floor(seconds / 60) % 60, t.duration.minute],
    [seconds % 60, t.duration.second],
  ];
  const first = units.findIndex(([value]) => value > 0);
  if (first < 0) return `0 ${t.duration.second}`;
  return units
    .slice(first, first + 2)
    .map(([value, unit]) => `${value} ${unit}`)
    .join(" ");
}

interface Block {
  title: string;
  note?: string;
  installs: number;
  since: string;
  facts: [string, string | number][];
}

function newEvents(n: NewEvents, t: Texts, lang: Lang): string {
  const texts = t.newEvents;
  const share = (part: number, whole: number) => shareValue({ part, whole }, t).value;
  const decimal = new Intl.NumberFormat(lang, { maximumFractionDigits: 1 });
  const onIt = { installs: n.installs, since: texts.since(n.installs) };
  const blocks: Block[] = [
    { title: texts.window.title, ...onIt, facts: [
      [texts.window.opened, share(n.windowOpened, n.installs)],
      [texts.window.trayOnly, share(n.installs - n.windowOpened, n.installs)],
    ] },
    { title: texts.autostart.title, note: texts.autostart.note, ...onIt, facts: [
      [texts.autostart.on, share(n.autostartOn, n.installs)],
      [texts.autostart.startup, n.startupLaunches],
      [texts.autostart.manual, n.manualLaunches],
    ] },
    { title: texts.clicks.title, ...onIt, facts: [
      [texts.clicks.perInstall, decimal.format((n.opened + n.joined) / Math.max(1, n.installs))],
      [texts.clicks.open, n.opened],
      [texts.clicks.join, n.joined],
      [texts.clicks.clickers, share(n.clickers, n.installs)],
    ] },
    { title: texts.wait.title, installs: n.launched, since: texts.newSince(n.launched), facts: [
      [texts.wait.median, n.medianWaitMs === null ? t.none : duration(n.medianWaitMs, t)],
      [texts.wait.loaded, share(n.loaded, n.launched)],
    ] },
    { title: texts.edits.title, ...onIt, facts: [
      [texts.edits.changed, `${n.changed} (${n.changedInstalls})`],
      [texts.edits.deleted, `${n.deleted} (${n.deletedInstalls})`],
    ] },
  ];
  const cards = blocks.map(({ title, note, installs, since, facts }) => {
    const caption = `<p class="note">${esc(since)}</p>`;
    return installs === 0
      ? `<section class="card placeholder"><h2>${esc(title)}</h2>${caption}</section>`
      : card(title, `${caption}<dl class="facts">${facts.map(([label, value]) => fact(label, value)).join("")}</dl>`, note);
  });
  return `<h2>${esc(texts.title)}</h2><div class="grid">${cards.join("")}</div>`;
}

function page(o: Overview, place: Place, t: Texts): string {
  const packages = (code: string) => t.packages.names[code] ?? code;
  const updates = card(
    t.updates.title,
    table(t, [t.updates.version, t.updates.released, t.updates.updated, t.updates.median], o.updates.map((u) => [u.version, u.released, u.updated, u.medianDays ?? EMPTY])),
    t.updates.note,
  );
  return [
    tiles(o, t),
    daily(o, t),
    `<div class="grid">${funnel(o.summary, t)}${signIn(o, t)}</div>`,
    retention(o, t),
    countries(o, t, place.lang),
    tasks(o.tasks, t, place.lang),
    `<div class="grid">${counts(t, t.packages, o.packages, packages)}${counts(t, t.versions, o.versions)}</div>`,
    updates,
    newEvents(o.newEvents, t, place.lang),
  ].join("\n");
}

export function renderOverview(overview: Overview, place: Place): string {
  return layout(place, overview.span, page(overview, place, TEXTS[place.lang]));
}

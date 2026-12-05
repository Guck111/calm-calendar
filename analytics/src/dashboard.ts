import type { Cohort, Count, CrashCount, ErrorCount, EventCount, FunnelDay, Share, Stability, Stats } from "./queries";
import { LIMITS } from "./limits";
import { type Lang, TEXTS, type Texts } from "./texts";

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const WINDOWS_11_BUILD = 22000;
/** events with a card of their own, left out of the list of all events */
const OWN_CARDS = ["error", "panic", "window_error", "stats_off"];
/** A sign-in from start to end, in the order its events happen */
const SIGN_IN_STEPS = [
  ["sign_in_started", ""],
  ["sign_in_step", "browser_opened"],
  ["sign_in_step", "page_reopened"],
  ["sign_in_step", "code_received"],
  ["sign_in_ok", ""],
] as const;

function esc(value: string | number): string {
  return String(value).replace(/[&<>"']/g, (c) => ESCAPES[c]);
}

function percent(part: number, whole: number): string {
  return whole > 0 ? `${Math.round((100 * part) / whole)}%` : "—";
}

function sum<T>(rows: T[], pick: (row: T) => number): number {
  return rows.reduce((total, row) => total + pick(row), 0);
}

function windows(version: string): string {
  const build = Number(version.split(".")[2]);
  return Number.isFinite(build) ? `Windows ${build >= WINDOWS_11_BUILD ? 11 : 10} (${build})` : version;
}

/** The name of a country or a language in the page language; a code Intl does not know stays as it is */
function namer(lang: Lang, type: "region" | "language"): (code: string) => string {
  const names = new Intl.DisplayNames(lang, { type, fallback: "code" });
  return (code) => {
    try {
      return names.of(code) ?? code;
    } catch {
      return code;
    }
  };
}

function card(title: string, body: string, note = ""): string {
  return `<section class="card"><h2>${esc(title)}</h2>${note && `<p class="note">${esc(note)}</p>`}${body}</section>`;
}

function tile(label: string, value: string | number, note = ""): string {
  return `<div class="tile"><span class="label">${esc(label)}</span> <span class="value">${esc(value)}</span>${note && ` <span class="note">${esc(note)}</span>`}</div>`;
}

function columns(daily: Stats["daily"]): string {
  const top = Math.max(1, ...daily.map((d) => d.installs));
  const bars = daily
    .map((d) => `<div class="column" title="${esc(d.day)}: ${d.installs}"><div style="height:${(100 * d.installs) / top}%"></div></div>`)
    .join("");
  return `<div class="chart"><div class="axis"><span>${top}</span><span>0</span></div><div class="plot">${bars}</div></div><div class="days"><span>${esc(daily[0].day)}</span><span>${esc(daily[daily.length - 1].day)}</span></div>`;
}

const STYLE = `
:root{color-scheme:light dark;--plane:#f9f9f7;--surface:#fcfcfb;--ink:#0b0b0b;--ink-2:#52514e;--muted:#898781;--line:#e1e0d9;--axis:#c3c2b7;--series:#2a78d6;--track:#cde2fb}
@media (prefers-color-scheme:dark){:root{--plane:#0d0d0d;--surface:#1a1a19;--ink:#f0efec;--ink-2:#c3c2b7;--line:#2c2c2a;--axis:#383835;--series:#3987e5;--track:#0d366b}}
*{box-sizing:border-box}
body{margin:0;padding:24px 16px 48px;background:var(--plane);color:var(--ink);font:14px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-inline-size:1080px;margin-inline:auto;display:grid;gap:16px}
header{display:flex;flex-wrap:wrap;align-items:baseline;justify-content:space-between;gap:4px 16px}
header .note{flex-basis:100%;margin:0}
header a{color:var(--ink-2);font-size:13px}
h1{font-size:22px;margin:0}
h2{font-size:15px;margin:0 0 4px}
.note{color:var(--ink-2);margin:0 0 12px;font-size:13px}
.muted,.empty{color:var(--muted)}
.empty{margin:8px 0 0}
.alarm{margin:12px 0 0;font-weight:600}
.card{background:var(--surface);border:1px solid var(--line);border-radius:10px;padding:16px;min-inline-size:0;overflow-x:auto}
.grid{display:grid;gap:16px;grid-template-columns:repeat(auto-fit,minmax(240px,1fr))}
.tiles{display:grid;gap:12px;grid-template-columns:repeat(auto-fit,minmax(150px,1fr))}
.tile{background:var(--surface);border:1px solid var(--line);border-radius:10px;padding:12px 14px;display:grid;gap:2px}
.tile .label{color:var(--ink-2);font-size:13px}
.tile .value{font-size:26px;font-weight:600;font-variant-numeric:tabular-nums}
.tile .note{margin:0;font-size:12px}
table{border-collapse:collapse;inline-size:100%;font-variant-numeric:tabular-nums}
th,td{text-align:start;padding:5px 12px 5px 0;border-block-end:1px solid var(--line);white-space:nowrap}
th:first-child,td:first-child{white-space:normal}
th{color:var(--ink-2);font-weight:500;font-size:13px}
tbody tr:last-child td{border-block-end:0}
.num{text-align:end;font-variant-numeric:tabular-nums}
.bars{display:grid;grid-template-columns:max-content 1fr max-content max-content;gap:10px 12px;align-items:center}
.track{block-size:16px;background:var(--track);border-radius:0 4px 4px 0}
.bar{block-size:100%;background:var(--series);border-radius:0 4px 4px 0;min-inline-size:2px}
.chart{display:grid;grid-template-columns:max-content 1fr;gap:8px;block-size:140px}
.axis{display:flex;flex-direction:column;justify-content:space-between;color:var(--muted);font-size:12px;text-align:end}
.plot{display:flex;align-items:flex-end;justify-content:space-between;gap:2px;border-block-end:1px solid var(--axis)}
.column{flex:1;max-inline-size:24px;block-size:100%;display:flex;align-items:flex-end}
.column div{inline-size:100%;background:var(--series);border-radius:4px 4px 0 0}
.column:hover div{filter:brightness(1.15)}
.days{display:flex;justify-content:space-between;color:var(--muted);font-size:12px;margin-block-start:4px;padding-inline-start:24px}
`;

/** The page in one language: every label comes from its texts, the codes of the database are turned into names */
function page(stats: Stats, lang: Lang, t: Texts): string {
  const other: Lang = lang === "ru" ? "en" : "ru";

  const table = (head: string[], rows: (string | number)[][]): string => {
    if (rows.length === 0) return `<p class="empty">${esc(t.noData)}</p>`;
    const th = head.map((h, i) => `<th${i > 0 ? ' class="num"' : ""}>${esc(h)}</th>`).join("");
    const body = rows
      .map((row) => `<tr>${row.map((cell, i) => `<td${i > 0 ? ' class="num"' : ""}>${esc(cell)}</td>`).join("")}</tr>`)
      .join("");
    return `<table><thead><tr>${th}</tr></thead><tbody>${body}</tbody></table>`;
  };

  const funnel = (days: FunnelDay[]): string => {
    const launched = sum(days, (d) => d.launched);
    if (launched === 0) return `<p class="empty">${esc(t.noData)}</p>`;
    const steps: [string, number][] = [
      [t.funnel.launched, launched],
      [t.funnel.started, sum(days, (d) => d.started)],
      [t.funnel.signedIn, sum(days, (d) => d.signedIn)],
      [t.funnel.created, sum(days, (d) => d.created)],
    ];
    return `<div class="bars">${steps
      .map(
        ([label, count]) =>
          `<div class="bar-label">${esc(label)}</div><div class="track"><div class="bar" style="width:${(100 * count) / launched}%"></div></div><div class="num">${count}</div><div class="num muted">${percent(count, launched)}</div>`,
      )
      .join("")}</div>`;
  };

  const share = (s: Share): string => (s.eligible > 0 ? `${percent(s.retained, s.eligible)} (${t.of(s.retained, s.eligible)})` : "—");
  const cohort = (c: Cohort) => [c.week, c.installs, share(c.day1), share(c.day7), share(c.day30)];

  const counts = (texts: { title: string; column: string }, rows: Count[], name: (value: string) => string = (v) => v): string =>
    card(texts.title, table([texts.column, t.installs], rows.map((r) => [r.value === "" ? t.unknown : name(r.value), r.installs])));

  const detailName = (e: EventCount): string => t.details[e.name]?.[e.detail] ?? e.detail;
  const eventName = (e: EventCount): string => {
    const name = t.events[e.name] ?? e.name;
    return e.detail ? `${name}: ${detailName(e)}` : name;
  };

  const errorName = (e: ErrorCount): string => {
    const name = (code: string) => t.details.error?.[code] ?? code;
    const status = { none: "", other: t.errors.otherStatus }[e.status] ?? e.status;
    const reason = { none: "", other: t.errors.otherReason }[e.reason] ?? e.reason;
    const cause = e.cause === undefined ? t.errors.noCause : e.cause === "none" ? "" : e.cause;
    return `${name(e.op)}: ${[name(e.kind), status, reason, cause].filter(Boolean).join(", ")}`;
  };
  const place = (code: string | undefined): string => (code === undefined || code === "none" ? "—" : code === "other" ? t.crashes.otherPlace : code);
  const errors = card(
    t.errors.title,
    table(
      [t.errors.column, t.times, t.errors.days, t.installs, t.errors.place, t.errors.versions],
      stats.errors.map((e) => [errorName(e), e.count, e.days, e.installs, place(e.place), e.versions.join(", ")]),
    ),
    t.errors.note,
  );

  const crashName = ({ name, props, versions }: CrashCount): string => {
    if (name === "panic") return `${t.crashes.panic}: ${props.place === "other" ? t.crashes.otherPlace : props.place}`;
    const type = props.type === "other" ? t.crashes.otherType : props.type;
    const frames =
      props.frames === "none" ? t.crashes.noFrames : `node scripts/crash-source.mjs --version ${versions[versions.length - 1]} "${props.frames}"`;
    return `${t.details.window_error?.[props.window] ?? props.window}: ${type}, ${frames}`;
  };
  const crashes = card(
    t.crashes.title,
    table(
      [t.crashes.column, t.times, t.installs, t.errors.versions, t.crashes.last],
      stats.crashes.map((c) => [crashName(c), c.count, c.installs, c.versions.join(", "), c.last]),
    ),
    t.crashes.note,
  );

  const number = new Intl.NumberFormat(lang);
  const used = (count: number, limit: number) => t.of(number.format(count), number.format(limit));
  const limitReached = stats.limits.events >= LIMITS.dayEvents || stats.limits.installs >= LIMITS.dayInstalls;
  const limits = card(
    t.limits.title,
    table(
      [t.limits.column, t.limits.used],
      [
        [t.limits.events, used(stats.limits.events, LIMITS.dayEvents)],
        [t.limits.installs, used(stats.limits.installs, LIMITS.dayInstalls)],
      ],
    ) + (limitReached ? `<p class="alarm">${esc(t.limits.reached)}</p>` : ""),
    t.limits.note,
  );

  const per100 = (count: number, installs: number): string | number => (installs > 0 ? Math.round((100 * count) / installs) : "—");
  const stable = (s: Stability) => [
    s.version,
    s.installs,
    percent(s.installs - s.panicked, s.installs),
    percent(s.installs - s.windowFailed, s.installs),
    per100(s.errors, s.installs),
    per100(s.crashes, s.installs),
  ];
  const stability = card(
    t.stability.title,
    table(
      [t.stability.version, t.stability.installs, t.stability.withoutPanic, t.stability.withoutWindowError, t.stability.errors, t.stability.crashes],
      stats.stability.map(stable),
    ),
    t.stability.note,
  );
  const updates = card(
    t.updates.title,
    table(
      [t.updates.version, t.updates.released, t.updates.updated, t.updates.median],
      stats.updates.map((u) => [u.version, u.released, u.updated, u.medianDays ?? "—"]),
    ),
    t.updates.note,
  );

  const steps: Record<string, string> = {
    none: t.statsOff.nothing,
    launched: t.funnel.launched,
    started: t.funnel.started,
    signedIn: t.funnel.signedIn,
    created: t.funnel.created,
  };
  const statsOff = card(
    t.statsOff.title,
    table(
      [t.statsOff.where, t.statsOff.step, t.installs],
      stats.statsOff.map((s) => [t.details.stats_off?.[s.where] ?? s.where, steps[s.step] ?? s.step, s.installs]),
    ),
    t.statsOff.note,
  );
  const losses = card(
    t.losses.title,
    table([t.losses.reason, t.times, t.losses.days], stats.losses.map((l) => [t.losses.reasons[l.reason] ?? l.reason, l.count, l.days])),
    t.losses.note,
  );

  const launched = sum(stats.funnel, (d) => d.launched);
  const signedIn = sum(stats.funnel, (d) => d.signedIn);
  // the most frequent first: the order of the codes means nothing to a reader
  const events = [...stats.events].sort((a, b) => b.count - a.count || eventName(a).localeCompare(eventName(b), lang));
  const failures = events.filter((e) => e.name === "sign_in_failed");
  const signInSteps = SIGN_IN_STEPS.map(([name, detail]) => {
    const step = events.find((e) => e.name === name && e.detail === detail) ?? { name, detail, count: 0, installs: 0 };
    return [eventName(step), step.count, step.installs];
  });

  return `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${esc(t.title)}</title>
<style>${STYLE}</style>
</head>
<body>
<main>
<header>
<h1>${esc(t.title)}</h1>
<a href="?lang=${other}" hreflang="${other}" lang="${other}">${esc(TEXTS[other].name)}</a>
<p class="note">${esc(t.intro(stats.today))}</p>
</header>
<div class="tiles">
${tile(t.tiles.today, stats.active.today)}
${tile(t.tiles.week, stats.active.week)}
${tile(t.tiles.month, stats.active.month)}
${tile(t.tiles.launches, launched)}
${tile(t.tiles.signedIn, percent(signedIn, launched), t.of(signedIn, launched))}
${tile(t.tiles.legacy, stats.legacy, t.tiles.legacyNote)}
</div>
${card(t.funnel.title, funnel(stats.funnel), t.funnel.note)}
${card(t.daily.title, columns(stats.daily), t.daily.note)}
<div class="grid">
${card(t.retention.title, table([t.retention.week, t.installs, t.retention.day1, t.retention.day7, t.retention.day30], stats.cohorts.map(cohort)), t.retention.note)}
${card(t.weekly.title, table([t.weekly.week, t.installs], stats.weekly.map((w) => [w.week, w.installs])))}
</div>
${card(
  t.launches.title,
  table(
    [t.launches.day, t.funnel.launched, t.funnel.started, t.funnel.signedIn, t.funnel.created],
    stats.funnel.map((d) => [d.day, d.launched, d.started, d.signedIn, d.created]),
  ),
)}
<div class="grid">
${counts(t.versions, stats.breakdowns.version)}
${counts(t.languages, stats.breakdowns.lang, namer(lang, "language"))}
${counts(t.countries, stats.breakdowns.country, namer(lang, "region"))}
${counts(t.packages, stats.breakdowns.pkg, (code) => t.packages.names[code] ?? code)}
${counts(t.windows, stats.breakdowns.os, windows)}
</div>
${crashes}
${errors}
${stability}
${updates}
<div class="grid">
${card(t.signInSteps.title, table([t.signInSteps.column, t.times, t.installs], signInSteps), t.signInSteps.note)}
${card(t.failures.title, table([t.failures.column, t.times, t.installs], failures.map((e) => [detailName(e), e.count, e.installs])), t.last30)}
${card(t.allEvents.title, table([t.allEvents.column, t.times, t.installs], events.filter((e) => !OWN_CARDS.includes(e.name)).map((e) => [eventName(e), e.count, e.installs])), t.last30)}
</div>
<div class="grid">
${statsOff}
${losses}
</div>
${limits}
</main>
</body>
</html>`;
}

export function renderDashboard(stats: Stats, lang: Lang): string {
  return page(stats, lang, TEXTS[lang]);
}

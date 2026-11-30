import type { Cohort, Count, EventCount, FunnelDay, Share, Stats } from "./queries";

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const WINDOWS_11_BUILD = 22000;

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

function table(head: string[], rows: (string | number)[][]): string {
  if (rows.length === 0) return `<p class="empty">No data yet</p>`;
  const th = head.map((h, i) => `<th${i > 0 ? ' class="num"' : ""}>${esc(h)}</th>`).join("");
  const body = rows
    .map((row) => `<tr>${row.map((cell, i) => `<td${i > 0 ? ' class="num"' : ""}>${esc(cell)}</td>`).join("")}</tr>`)
    .join("");
  return `<table><thead><tr>${th}</tr></thead><tbody>${body}</tbody></table>`;
}

function card(title: string, body: string, note = ""): string {
  return `<section class="card"><h2>${esc(title)}</h2>${note && `<p class="note">${esc(note)}</p>`}${body}</section>`;
}

function tile(label: string, value: string | number, note = ""): string {
  return `<div class="tile"><span class="label">${esc(label)}</span> <span class="value">${esc(value)}</span>${note && ` <span class="note">${esc(note)}</span>`}</div>`;
}

function funnel(days: FunnelDay[]): string {
  const launched = sum(days, (d) => d.launched);
  if (launched === 0) return `<p class="empty">No data yet</p>`;
  const steps: [string, number][] = [
    ["First launch", launched],
    ["Sign-in started", sum(days, (d) => d.started)],
    ["Signed in", sum(days, (d) => d.signedIn)],
    ["Created an event", sum(days, (d) => d.created)],
  ];
  return `<div class="bars">${steps
    .map(
      ([label, count]) =>
        `<div class="bar-label">${esc(label)}</div><div class="track"><div class="bar" style="width:${(100 * count) / launched}%"></div></div><div class="num">${count}</div><div class="num muted">${percent(count, launched)}</div>`,
    )
    .join("")}</div>`;
}

function columns(daily: Stats["daily"]): string {
  const top = Math.max(1, ...daily.map((d) => d.installs));
  const bars = daily
    .map((d) => `<div class="column" title="${esc(d.day)}: ${d.installs}"><div style="height:${(100 * d.installs) / top}%"></div></div>`)
    .join("");
  return `<div class="chart"><div class="axis"><span>${top}</span><span>0</span></div><div class="plot">${bars}</div></div><div class="days"><span>${esc(daily[0].day)}</span><span>${esc(daily[daily.length - 1].day)}</span></div>`;
}

function share(s: Share): string {
  return s.eligible > 0 ? `${percent(s.retained, s.eligible)} (${s.retained} of ${s.eligible})` : "—";
}

function counts(title: string, first: string, rows: Count[], name: (value: string) => string = (v) => v): string {
  return card(title, table([first, "Installs"], rows.map((r) => [r.value === "" ? "unknown" : name(r.value), r.installs])));
}

function eventRows(events: EventCount[]): (string | number)[][] {
  return events.map((e) => [e.detail ? `${e.name}: ${e.detail}` : e.name, e.count, e.installs]);
}

const STYLE = `
:root{color-scheme:light dark;--plane:#f9f9f7;--surface:#fcfcfb;--ink:#0b0b0b;--ink-2:#52514e;--muted:#898781;--line:#e1e0d9;--axis:#c3c2b7;--series:#2a78d6;--track:#cde2fb}
@media (prefers-color-scheme:dark){:root{--plane:#0d0d0d;--surface:#1a1a19;--ink:#f0efec;--ink-2:#c3c2b7;--line:#2c2c2a;--axis:#383835;--series:#3987e5;--track:#0d366b}}
*{box-sizing:border-box}
body{margin:0;padding:24px 16px 48px;background:var(--plane);color:var(--ink);font:14px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-inline-size:1080px;margin-inline:auto;display:grid;gap:16px}
h1{font-size:22px;margin:0}
h2{font-size:15px;margin:0 0 4px}
.note{color:var(--ink-2);margin:0 0 12px;font-size:13px}
.muted,.empty{color:var(--muted)}
.empty{margin:8px 0 0}
.card{background:var(--surface);border:1px solid var(--line);border-radius:10px;padding:16px;min-inline-size:0;overflow-x:auto}
.grid{display:grid;gap:16px;grid-template-columns:repeat(auto-fit,minmax(240px,1fr))}
.tiles{display:grid;gap:12px;grid-template-columns:repeat(auto-fit,minmax(150px,1fr))}
.tile{background:var(--surface);border:1px solid var(--line);border-radius:10px;padding:12px 14px;display:grid;gap:2px}
.tile .label{color:var(--ink-2);font-size:13px}
.tile .value{font-size:26px;font-weight:600;font-variant-numeric:tabular-nums}
.tile .note{margin:0;font-size:12px}
table{border-collapse:collapse;inline-size:100%;font-variant-numeric:tabular-nums}
th,td{text-align:start;padding:5px 12px 5px 0;border-block-end:1px solid var(--line);white-space:nowrap}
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

export function renderDashboard(stats: Stats): string {
  const launched = sum(stats.funnel, (d) => d.launched);
  const signedIn = sum(stats.funnel, (d) => d.signedIn);
  const failures = stats.events.filter((e) => e.name === "sign_in_failed");
  const cohort = (c: Cohort) => [c.week, c.installs, share(c.day1), share(c.day7), share(c.day30)];
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Calm Calendar statistics</title>
<style>${STYLE}</style>
</head>
<body>
<main>
<header>
<h1>Calm Calendar statistics</h1>
<p class="note">${esc(stats.today)} (UTC days). An install is a random id created on the first launch: a reinstall counts as a new one.</p>
</header>
<div class="tiles">
${tile("Active today", stats.active.today)}
${tile("Active in 7 days", stats.active.week)}
${tile("Active in 30 days", stats.active.month)}
${tile("First launches in 30 days", launched)}
${tile("Signed in after a first launch", percent(signedIn, launched), `${signedIn} of ${launched}`)}
</div>
${card("From first launch to first event", funnel(stats.funnel), "Installs first launched in the last 30 days; the later steps count whenever they happened.")}
${card("Active installs by day", columns(stats.daily), "Installs that sent any event on that day, last 30 days.")}
<div class="grid">
${card("Still active after the first day", table(["First week", "Installs", "1 day", "7 days", "30 days"], stats.cohorts.map(cohort)), "Share of the installs old enough that were seen that many days after their first day, or later.")}
${card("Active installs by week", table(["Week from", "Installs"], stats.weekly.map((w) => [w.week, w.installs])))}
</div>
${card(
  "First launches by day",
  table(
    ["Day", "First launch", "Sign-in started", "Signed in", "Created an event"],
    stats.funnel.map((d) => [d.day, d.launched, d.started, d.signedIn, d.created]),
  ),
)}
<div class="grid">
${counts("Versions", "Version", stats.breakdowns.version)}
${counts("Languages", "Language", stats.breakdowns.lang)}
${counts("Countries", "Country", stats.breakdowns.country)}
${counts("Packages", "Package", stats.breakdowns.pkg)}
${counts("Windows", "Release", stats.breakdowns.os, windows)}
</div>
<div class="grid">
${card("Sign-in failures", table(["Reason", "Times", "Installs"], failures.map((e) => [e.detail, e.count, e.installs])), "Last 30 days.")}
${card("All events", table(["Event", "Times", "Installs"], eventRows(stats.events)), "Last 30 days.")}
</div>
</main>
</body>
</html>`;
}

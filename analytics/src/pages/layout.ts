import { daysIn, type Period, PERIODS, type Span, type Window } from "../period";
import { EMPTY } from "../names";
import type { Count, EventCount } from "../queries/common";
import { PATHS, type Section } from "../sections";
import { type Lang, TEXTS, type Texts } from "../texts";

export interface Place {
  section: Section;
  lang: Lang;
  period: Period;
  version: string | null;
  /** when the numbers were counted, milliseconds since 1970 */
  countedAt: number;
}

export interface Part {
  part: number;
  whole: number;
}

export interface Series {
  key: string;
  label: string;
  color: string;
}

export interface Bar {
  label: string;
  values: Record<string, number>;
  tip: string;
  extra?: string;
}

const SMALL = 5;
const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

export function esc(value: string | number): string {
  return String(value).replace(/[&<>"']/g, (c) => ESCAPES[c]);
}

export function percent(part: number, whole: number): string {
  return whole > 0 ? `${Math.round((100 * part) / whole)}%` : EMPTY;
}

export function sum(values: number[]): number {
  return values.reduce((total, value) => total + value, 0);
}

export function href(place: Place): string {
  const query = new URLSearchParams({ period: place.period, lang: place.lang });
  if (place.version) query.set("version", place.version);
  return `${PATHS[place.section]}?${query}`;
}

export function signed(value: number): string {
  return value > 0 ? `+${value}` : value < 0 ? `−${-value}` : "0";
}

export function countChange(now: number, before: number): string {
  const difference = signed(now - before);
  return before >= SMALL ? `${difference} / ${signed(Math.round((100 * (now - before)) / before))}%` : difference;
}

export function shareChange(now: Part, before: Part, points: string): string {
  if (now.whole < SMALL || before.whole < SMALL) return signed(now.part - before.part);
  return `${signed(Math.round((100 * now.part) / now.whole - (100 * before.part) / before.whole))} ${points}`;
}

export function shareValue({ part, whole }: Part, t: Texts): { value: string; note: string } {
  return whole < SMALL ? { value: t.of(part, whole), note: "" } : { value: percent(part, whole), note: t.of(part, whole) };
}

function tipped(tip: string, role = ' role="img"'): string {
  return `data-tip="${esc(tip)}" title="${esc(tip)}"${role}`;
}

export function card(title: string, body: string, note = ""): string {
  return `<section class="card"><h2>${esc(title)}</h2>${note && `<p class="note">${esc(note)}</p>`}${body}</section>`;
}

export interface Tile {
  label: string;
  value: string | number;
  note?: string;
  change?: { text: string; tip: string };
}

export function tile({ label, value, note, change }: Tile): string {
  const changed = change ? `<span class="change" ${tipped(change.tip, "")}>${esc(change.text)}</span>` : "";
  return `<div class="tile"><span class="label">${esc(label)}</span><span class="value">${esc(value)}</span>${changed}${note ? `<span class="note">${esc(note)}</span>` : ""}</div>`;
}

function comparisonNote({ period, firstDay, current, previous }: Span, t: Texts): string {
  if (period === "all") return "";
  if (previous === null) return t.periods.noComparison(daysIn(current), firstDay);
  return period === "1" ? t.periods.todayCompared : "";
}

export function tileRow(tiles: Tile[], span: Span, t: Texts): string {
  const note = comparisonNote(span, t);
  return `<div class="tiles">${tiles.map(tile).join("")}</div>${note && `<p class="note">${esc(note)}</p>`}`;
}

export function previousTip(t: Texts, previous: Window, value: string | number): string {
  const { from, to } = previous;
  return from === to ? t.periods.day(from, String(value)) : t.periods.previous(from, to, String(value));
}

export function table(t: Texts, head: string[], rows: (string | number)[][]): string {
  if (rows.length === 0) return `<p class="empty">${esc(t.noData)}</p>`;
  const th = head.map((h, i) => `<th${i > 0 ? ' class="num"' : ""}>${esc(h)}</th>`).join("");
  const body = rows.map((row) => `<tr>${row.map((value, i) => `<td${i > 0 ? ' class="num"' : ""}>${esc(value)}</td>`).join("")}</tr>`).join("");
  return `<table><thead><tr>${th}</tr></thead><tbody>${body}</tbody></table>`;
}

export function legend(series: Series[], totals?: Record<string, number>): string {
  const items = series.map((s) => `<li><i style="background:var(${s.color})"></i>${esc(s.label)}${totals ? ` <b>${totals[s.key] ?? 0}</b>` : ""}</li>`);
  return `<ul class="legend">${items.join("")}</ul>`;
}

export function partsTip(label: string, series: Series[], values: Record<string, number>): string {
  return [label, ...series.map((s) => `${s.label}: ${values[s.key] ?? 0}`)].join("\n");
}

function segments(series: Series[], values: Record<string, number>): string {
  return series
    .filter((s) => (values[s.key] ?? 0) > 0)
    .map((s) => `<i style="flex:${values[s.key]};background:var(${s.color})"></i>`)
    .join("");
}

export function columns(days: Bar[], series: Series[]): string {
  const totals = days.map((d) => sum(series.map((s) => d.values[s.key] ?? 0)));
  const top = Math.max(1, ...totals);
  const bars = days
    .map((d, i) => `<div class="column" ${tipped(d.tip)}><div class="stack" style="height:${(100 * totals[i]) / top}%">${segments(series, d.values)}</div></div>`)
    .join("");
  const ends = days.length > 1 ? `<span>${esc(days[0].label)}</span><span>${esc(days[days.length - 1].label)}</span>` : `<span>${esc(days[0]?.label ?? "")}</span>`;
  return `<div class="chart"><div class="axis"><span>${top}</span><span>0</span></div><div class="plot">${bars}</div></div><div class="days">${ends}</div>`;
}

export function bars(rows: Bar[], series: Series[], t: Texts): string {
  if (rows.length === 0) return `<p class="empty">${esc(t.noData)}</p>`;
  const totals = rows.map((r) => sum(series.map((s) => r.values[s.key] ?? 0)));
  const top = Math.max(1, ...totals);
  return `<div class="bars">${rows
    .map(
      (r, i) =>
        `<div>${esc(r.label)}</div><div class="track" ${tipped(r.tip)}><div class="fill" style="width:${(100 * totals[i]) / top}%">${segments(series, r.values)}</div></div><div class="num">${totals[i]}</div><div class="num muted">${esc(r.extra ?? "")}</div>`,
    )
    .join("")}</div>`;
}

export function shade(part: number, whole: number): string {
  return whole > 0 ? ` style="background:color-mix(in srgb, var(--c1) ${Math.round((50 * part) / whole)}%, transparent)"` : "";
}

function periodLabel(period: Period, span: Span, t: Texts): string {
  if (period === "all") return t.periods.since(span.firstDay);
  return period === "1" ? t.periods.today : t.periods.days(Number(period));
}

function windowNote(span: Span, t: Texts): string {
  return span.period === "1" ? t.periods.todayWindow : t.periods.window(span.current.from, span.current.to);
}

export function namer(lang: Lang, type: "region" | "language"): (code: string) => string {
  const names = new Intl.DisplayNames(lang, { type, fallback: "code" });
  return (code) => {
    try {
      return names.of(code) ?? code;
    } catch {
      return code;
    }
  };
}

export function eventNamer(t: Texts): { event: (e: EventCount) => string; detail: (e: EventCount) => string } {
  const detail = (e: EventCount) =>
    e.detail
      .split(", ")
      .map((value) => t.details[e.name]?.[value] ?? value)
      .join(", ");
  const event = (e: EventCount) => {
    const name = t.events[e.name] ?? e.name;
    return e.detail ? `${name}: ${detail(e)}` : name;
  };
  return { event, detail };
}

export function counts(t: Texts, texts: { title: string; column: string }, rows: Count[], name: (value: string) => string = (v) => v): string {
  return card(texts.title, table(t, [texts.column, t.installs], rows.map((r) => [r.value === "" ? t.unknown : name(r.value), r.installs])));
}

const STYLE = `
:root{color-scheme:light dark;--plane:#f4f4f1;--surface:#fcfcfb;--ink:#0b0b0b;--ink-2:#52514e;--muted:#898781;--line:#e1e0d9;--axis:#c3c2b7;--track:#ecebe6;
--c1:#257de0;--c2:#f47230;--c3:#00b894;--c4:#f2a600;--c5:#ee7fac;--c6:#008a17;--c7:#6a4ce2;--c8:#ec4647;--gray:#a9a8a1}
@media (prefers-color-scheme:dark){:root{--plane:#0d0d0d;--surface:#1a1a19;--ink:#f0efec;--ink-2:#c3c2b7;--line:#2c2c2a;--axis:#383835;--track:#242422;
--c1:#338ced;--c2:#e76624;--c3:#00a888;--c4:#d28e05;--c5:#e24d8b;--c6:#0aac23;--c7:#9887ef;--c8:#eb6263;--gray:#62615c}}
*{box-sizing:border-box}
body{margin:0;padding:24px 16px 48px;background:var(--plane);color:var(--ink);font:14px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-inline-size:1120px;margin-inline:auto;display:grid;gap:16px}
header{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px 16px}
header .note{flex-basis:100%;margin:0}
h1{font-size:22px;margin:0}
h2{font-size:15px;margin:0 0 4px}
h3{font-size:13px;margin:12px 0 4px;color:var(--ink-2);font-weight:600}
nav{display:flex;flex-wrap:wrap;gap:4px}
nav a,.lang{color:var(--ink-2);text-decoration:none;padding:4px 10px;border-radius:6px;border:1px solid transparent}
nav a:hover,.lang:hover{border-color:var(--line)}
nav a[aria-current]{background:var(--surface);border-color:var(--line);color:var(--ink);font-weight:600}
.note{color:var(--ink-2);margin:0 0 12px;font-size:13px}
.muted,.empty{color:var(--muted)}
.empty{margin:8px 0 0}
.alarm{margin:12px 0 0;font-weight:600}
.card{background:var(--surface);border:1px solid var(--line);border-radius:10px;padding:16px;min-inline-size:0;overflow-x:auto}
.placeholder{background:transparent;border:1px dashed var(--axis)}
.grid{display:grid;gap:16px;grid-template-columns:repeat(auto-fit,minmax(280px,1fr))}
.tiles{display:grid;gap:12px;grid-template-columns:repeat(auto-fit,minmax(150px,1fr))}
.tile{background:var(--surface);border:1px solid var(--line);border-radius:10px;padding:12px 14px;display:grid;gap:2px;align-content:start}
.tile .label{color:var(--ink-2);font-size:13px}
.tile .value{font-size:26px;font-weight:600;font-variant-numeric:tabular-nums}
.tile .change{justify-self:start;font-size:13px;color:var(--ink-2);font-variant-numeric:tabular-nums;border-block-end:1px dotted var(--muted);cursor:help}
.tile .note{font-size:12px;color:var(--muted)}
table{border-collapse:collapse;inline-size:100%;font-variant-numeric:tabular-nums}
th,td{text-align:start;padding:5px 12px 5px 0;border-block-end:1px solid var(--line);white-space:nowrap;vertical-align:top}
th:first-child,td:first-child{white-space:normal}
th{color:var(--ink-2);font-weight:500;font-size:13px}
td.num{text-align:end}
tbody tr:last-child td{border-block-end:0}
.num{text-align:end;font-variant-numeric:tabular-nums}
summary{cursor:pointer}
details ul{margin:4px 0 0;padding-inline-start:18px;color:var(--ink-2)}
.bars{display:grid;grid-template-columns:max-content 1fr max-content max-content;gap:8px 12px;align-items:center}
.track{block-size:16px;background:var(--track);border-radius:0 4px 4px 0}
.fill{block-size:100%;display:flex;gap:2px;border-radius:0 4px 4px 0;overflow:hidden;min-inline-size:2px}
.fill i,.stack i{display:block;min-inline-size:0;min-block-size:0}
.track:hover .fill,.column:hover .stack{filter:brightness(1.12)}
.chart{display:grid;grid-template-columns:max-content 1fr;gap:8px;block-size:160px}
.axis{display:flex;flex-direction:column;justify-content:space-between;color:var(--muted);font-size:12px;text-align:end}
.plot{display:flex;align-items:flex-end;justify-content:space-between;border-block-end:1px solid var(--axis)}
.column{flex:1;max-inline-size:28px;block-size:100%;display:flex;align-items:flex-end;justify-content:center}
.stack{inline-size:76%;display:flex;flex-direction:column-reverse;gap:2px;border-radius:4px 4px 0 0;overflow:hidden}
.days{display:flex;justify-content:space-between;color:var(--muted);font-size:12px;margin-block-start:4px;padding-inline-start:24px}
.legend{display:flex;flex-wrap:wrap;gap:4px 16px;list-style:none;margin:0 0 12px;padding:0;color:var(--ink-2);font-size:13px}
.legend i{display:inline-block;inline-size:10px;block-size:10px;border-radius:2px;margin-inline-end:6px}
.legend b{color:var(--ink);font-weight:600}
.facts{display:grid;grid-template-columns:1fr max-content;gap:4px 12px;margin:0}
.facts dt{color:var(--ink-2)}
.facts dd{margin:0;text-align:end;font-weight:600;font-variant-numeric:tabular-nums}
.filter{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.filter select,.filter button{font:inherit;padding:3px 8px;border-radius:6px;border:1px solid var(--line);background:var(--surface);color:var(--ink)}
#tip{position:fixed;top:0;left:0;z-index:1;pointer-events:none;white-space:pre-line;background:var(--ink);color:var(--surface);padding:6px 10px;border-radius:6px;font-size:12px;max-inline-size:280px}
`;

const SCRIPT = `
const tip = document.getElementById("tip");
for (const el of document.querySelectorAll("[data-tip][title]")) {
  el.setAttribute(el.getAttribute("role") === "img" ? "aria-label" : "aria-description", el.title);
  el.removeAttribute("title");
}
const show = (e) => {
  const el = e.target.closest && e.target.closest("[data-tip]");
  tip.hidden = !el;
  if (!el) return;
  tip.textContent = el.dataset.tip;
  const x = Math.max(8, Math.min(e.clientX + 12, innerWidth - tip.offsetWidth - 8));
  const y = e.clientY + 16 + tip.offsetHeight > innerHeight ? e.clientY - tip.offsetHeight - 12 : e.clientY + 16;
  tip.style.translate = x + "px " + y + "px";
};
addEventListener("pointermove", show);
addEventListener("pointerdown", show);
addEventListener("scroll", () => (tip.hidden = true), { passive: true });
`;

export function layout(place: Place, span: Span, body: string): string {
  const t = TEXTS[place.lang];
  const other: Lang = place.lang === "ru" ? "en" : "ru";
  const link = (to: Partial<Place>, label: string, current: boolean) =>
    `<a href="${esc(href({ ...place, ...to }))}"${current ? ' aria-current="page"' : ""}>${esc(label)}</a>`;
  const sections = (["overview", "look", "errors", "service"] as const).map((section) =>
    link({ section, version: section === "errors" ? place.version : null }, t.menu[section], section === place.section),
  );
  const periods = PERIODS.map((period) => link({ period }, periodLabel(period, span, t), period === place.period));
  return `<!doctype html>
<html lang="${place.lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${esc(`${t.menu[place.section]} · ${t.title}`)}</title>
<style>${STYLE}</style>
</head>
<body>
<main>
<header>
<h1>${esc(t.title)}</h1>
<a class="lang" href="${esc(href({ ...place, lang: other }))}" hreflang="${other}" lang="${other}">${esc(TEXTS[other].name)}</a>
<nav class="menu" aria-label="${esc(t.menu.label)}">${sections.join("")}</nav>
<nav class="periods" aria-label="${esc(t.periods.label)}">${periods.join("")}</nav>
<p class="note">${esc(t.intro(span.current.to))} ${esc(windowNote(span, t))} ${esc(t.counted(new Date(place.countedAt).toISOString()))}</p>
</header>
${body}
</main>
<div id="tip" hidden></div>
<script>${SCRIPT}</script>
</body>
</html>`;
}

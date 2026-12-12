import type { Count } from "../queries/common";
import type { Look } from "../queries/look";
import { TEXTS, type Texts } from "../texts";
import { card, esc, layout, type Place, shareValue, table, tile } from "./layout";

function counts(t: Texts, title: string, column: string, rows: Count[], note = ""): string {
  return card(title, table(t, [column, t.installs], rows.map((r) => [t.details.look[r.value] ?? r.value, r.installs])), note);
}

function page(l: Look, t: Texts): string {
  const look = t.look;
  const told = (rows: Count[]) => (l.installs > 0 ? rows : []);
  const switches = table(t, [look.switches.column, t.installs], [
    [look.switches.fresh, l.fresh.installs],
    [look.switches.leftCalm, l.fresh.leftCalm],
    [look.switches.shown, l.updated.shown],
    [look.switches.toCalm, l.updated.toCalm],
    [look.switches.viaCard, l.updated.viaCard],
  ]);
  return [
    `<div class="tiles">${[
      tile({ label: look.installs, value: l.installs }),
      tile({ label: look.soundsOn, ...shareValue({ part: l.soundsOn, whole: l.installs }, t) }),
    ].join("")}</div><p class="note">${esc(look.note)}</p>`,
    `<div class="grid">${[
      counts(t, look.styles, look.style, told(l.styles)),
      counts(t, look.palettes, look.palette, told(l.palettes), look.palettesNote),
      counts(t, look.themes, look.theme, told(l.themes)),
      counts(t, look.widgets, look.widget, told(l.widgets), look.widgetsNote),
    ].join("")}</div>`,
    card(look.switches.title, switches, look.switches.note),
  ].join("\n");
}

export function renderLook(look: Look, place: Place): string {
  return layout(place, look.span, page(look, TEXTS[place.lang]));
}

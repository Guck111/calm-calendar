// Settings, Ctrl+K, search, the popups, the corner cards, sign-in and the error states: built from the designed parts
// through knobs, so every style follows the same rules and Calm takes the design's values
import { describe, expect, it } from "vitest";
import globalRaw from "./global.css?raw";
import stylesRaw from "./styles.css?raw";
import settingsRaw from "../ui/Settings.module.css?raw";
import popupRaw from "../ui/Popup.module.css?raw";
import commandsRaw from "../ui/CommandMenu.module.css?raw";
import searchRaw from "../ui/Search.module.css?raw";
import cornerRaw from "../ui/Welcome.module.css?raw";
import authRaw from "../ui/AuthScreen.module.css?raw";
import appRaw from "../app/App.module.css?raw";
import crashRaw from "../ui/ErrorBoundary.module.css?raw";
import shortcutsRaw from "../ui/Shortcuts.module.css?raw";
import freeRaw from "../ui/FreeSlots.module.css?raw";
import findTimeRaw from "../ui/FindTime.module.css?raw";
import buttonRaw from "../ui/Button.module.css?raw";
import signInRaw from "../ui/SignInActions.module.css?raw";
import riseRaw from "../ui/Rise.module.css?raw";
import fieldPopupRaw from "../ui/FieldPopup.module.css?raw";
import timeFieldRaw from "../ui/TimeField.module.css?raw";
import dateFieldRaw from "../ui/DateField.module.css?raw";

const flat = (raw: string) => raw.replace(/\r\n/g, "\n").replace(/\/\*[\s\S]*?\*\//g, "");

const declarations = (raw: string, selector: string): Map<string, string> => {
  const css = flat(raw);
  const start = css.indexOf(`${selector} {`);
  if (start < 0) return new Map();
  const body = css.slice(css.indexOf("{", start) + 1, css.indexOf("\n}", start));
  return new Map(
    [...body.matchAll(/([\w-]+):\s*([^;]+);/g)].map(([, name, value]) => [name, value.replace(/\s+/g, " ").replace(/\( /g, "(").replace(/ \)/g, ")")]),
  );
};

const rule = (raw: string, selector: string) => declarations(raw, selector);

const highContrast = (raw: string) => {
  const css = flat(raw);
  const start = css.indexOf("@media (forced-colors: active) {");
  return start < 0 ? "" : css.slice(start).replace(/\n {2}/g, "\n");
};

const classic = declarations(globalRaw, ":root");
const calm = declarations(stylesRaw, ':root[data-style="calm"],\n[data-style-preview="calm"]');
const ink = (share: string) => `color-mix(in srgb, var(--calm-ink) ${share}, transparent)`;
const sh = (share: string) => `color-mix(in srgb, var(--calm-sh) ${share}, transparent)`;

const CALM: Record<string, string> = {
  "--sheet-shadow": `inset 0 1px 0 rgb(255 255 255 / 0.12), inset 0 0 0 1px ${ink("9%")}, 0 2px 4px ${sh("40%")}, 0 28px 60px -18px ${sh("75%")}`,
  "--sheet-edge": "transparent",
  "--auth-card-shadow": "var(--sheet-shadow)",
  "--pane-title-weight": "400",
  "--option-active-bg": ink("4.5%"),
  "--option-active-ring": `inset 0 0 0 1px color-mix(in srgb, var(--calm-a-soft) 45%, transparent), 0 0 16px -6px color-mix(in srgb, var(--calm-a) calc(var(--glow) * 45%), transparent)`,
  "--switch-bg": "var(--check-bg)",
  "--switch-shadow": "var(--check-shadow)",
  "--switch-on-bg": "var(--check-on-bg)",
  "--switch-on-shadow": "var(--check-on-shadow)",
  "--state-size": "13.5px",
  "--kbd-shadow": "none",
  "--switch-knob": "var(--calm-dim)",
  "--switch-knob-on": "var(--check-tick)",
};

describe("screens built from the designed parts", () => {
  it("Calm takes the design's values", () => {
    expect(Object.fromEntries(Object.keys(CALM).map((name) => [name, calm.get(name)]))).toEqual(CALM);
  });

  it("every knob Calm sets has a value the other styles start from", () => {
    expect(Object.keys(CALM).filter((name) => !classic.has(name))).toEqual([]);
  });

  it("the other styles keep their sheets, chosen command and switches", () => {
    expect([
      classic.get("--sheet-shadow"),
      classic.get("--sheet-edge"),
      classic.get("--auth-card-shadow"),
      classic.get("--option-active-bg"),
      classic.get("--switch-bg"),
      classic.get("--switch-on-bg"),
    ]).toEqual([
      "var(--shadow)",
      "var(--border)",
      "none",
      "color-mix(in srgb, var(--accent) 14%, transparent)",
      "var(--border-strong)",
      "var(--accent)",
    ]);
  });

  it("settings, Ctrl+K and the popups are the card's glass over the form's backdrop", () => {
    const glass = { background: "var(--card-bg)", "backdrop-filter": "var(--card-blur)", "border-radius": "var(--card-radius)", "box-shadow": "var(--sheet-shadow)" };
    const backdrop = { background: "var(--backdrop-bg)", "backdrop-filter": "var(--backdrop-blur)" };
    for (const raw of [settingsRaw, popupRaw, commandsRaw]) {
      expect(Object.fromEntries([...rule(raw, ".dialog")].filter(([name]) => name in glass))).toEqual(glass);
      expect(Object.fromEntries([...rule(raw, ".backdrop")].filter(([name]) => name in backdrop))).toEqual(backdrop);
    }
  });

  it("a popup next to its button leaves the calendar undimmed and scrolls when it grows past the room under it", () => {
    expect(Object.fromEntries(rule(popupRaw, ".clear"))).toEqual({ background: "none", "backdrop-filter": "none" });
    expect(rule(popupRaw, ".beside").get("position")).toBe("fixed");
    expect(rule(popupRaw, ".dialog").get("overflow-y")).toBe("auto");
  });

  it("the popups and Ctrl+K rise like the event card from one shared animation", () => {
    for (const raw of [popupRaw, commandsRaw]) {
      expect(rule(raw, ".dialog").get("composes")).toBe('rise from "./Rise.module.css"');
      expect(raw).not.toContain("@keyframes");
    }
    expect(rule(riseRaw, ".rise").get("animation")).toBe("rise var(--card-rise)");
  });

  it("the time list and the calendar of a field are the same glass, with the chosen part lit like the accent buttons", () => {
    expect(Object.fromEntries(rule(fieldPopupRaw, ".popup"))).toMatchObject({
      background: "var(--card-bg)",
      "backdrop-filter": "var(--card-blur)",
      border: "1px solid var(--sheet-edge)",
      "border-radius": "var(--card-radius)",
      "box-shadow": "var(--sheet-shadow)",
    });
    const lit = { background: "var(--accent-glass-bg)", color: "var(--accent-glass-fg)", "box-shadow": "var(--accent-glass-shadow)" };
    expect(Object.fromEntries(rule(timeFieldRaw, ".selected,\n.selected:hover"))).toMatchObject(lit);
    expect(Object.fromEntries(rule(dateFieldRaw, ".chosen,\n.chosen:hover"))).toMatchObject(lit);
    for (const [raw, selector] of [[timeFieldRaw, ".option"], [dateFieldRaw, ".day"]]) {
      expect(rule(raw, selector).get("border-radius")).toBe("var(--row-radius)");
      expect(rule(raw, `${selector}:hover`).get("background")).toBe("var(--row-hover)");
    }
  });

  it("the search results, the corner cards and sign-in are the same glass", () => {
    for (const [raw, selector] of [
      [searchRaw, ".results"],
      [cornerRaw, ".card"],
      [authRaw, ".card"],
    ]) {
      const css = rule(raw, selector);
      expect([css.get("background"), css.get("backdrop-filter"), css.get("border")]).toEqual([
        "var(--card-bg)",
        "var(--card-blur)",
        "1px solid var(--sheet-edge)",
      ]);
    }
    expect(rule(authRaw, ".card").get("box-shadow")).toBe("var(--auth-card-shadow)");
    expect(rule(searchRaw, ".results").get("box-shadow")).toBe("var(--sheet-shadow)");
    expect(rule(cornerRaw, ".card").get("box-shadow")).toBe("var(--sheet-shadow)");
  });

  it("Ctrl+K: the input is the form's field, a command is a task row, the chosen one has the hover fill and a ring", () => {
    expect(Object.fromEntries(rule(commandsRaw, ".input"))).toMatchObject({
      background: "var(--field-bg)",
      "box-shadow": "var(--field-ring)",
      "border-radius": "var(--field-radius)",
    });
    expect(Object.fromEntries(rule(commandsRaw, ".input:focus"))).toEqual({ outline: "none", "box-shadow": "var(--field-focus-ring)" });
    expect(rule(commandsRaw, ".item").get("border-radius")).toBe("var(--row-radius)");
    expect([rule(commandsRaw, ".active").get("background"), rule(commandsRaw, ".active").get("box-shadow")]).toEqual([
      "var(--option-active-bg)",
      "var(--option-active-ring)",
    ]);
  });

  it("search results and found times are task rows", () => {
    expect([rule(searchRaw, ".item").get("border-radius"), rule(searchRaw, ".item:hover,\n.item:focus-visible").get("background")]).toEqual([
      "var(--row-radius)",
      "var(--row-hover)",
    ]);
    expect([rule(findTimeRaw, ".slot").get("border-radius"), rule(findTimeRaw, ".slot:hover").get("background")]).toEqual([
      "var(--row-radius)",
      "var(--row-hover)",
    ]);
    expect([rule(freeRaw, ".day").get("padding"), rule(freeRaw, ".day").get("border-radius")]).toEqual(["var(--task-row-pad)", "var(--row-radius)"]);
  });

  it("free time is one green in the event form and in the Free time window", () => {
    expect(classic.get("--free-fg")).toBe("color-mix(in srgb, #34d399 50%, var(--event-text))");
    expect([rule(findTimeRaw, ".slot").get("color"), rule(findTimeRaw, ".free.free").get("color"), rule(freeRaw, ".times").get("color")]).toEqual([
      "var(--free-fg)",
      "var(--free-fg)",
      "var(--free-fg)",
    ]);
  });

  it("settings: section headings are section labels, fields are the form's, switches are its checkboxes", () => {
    expect(Object.fromEntries(rule(settingsRaw, ".section h4"))).toMatchObject({
      "font-size": "var(--section-label-size)",
      "font-weight": "var(--section-label-weight)",
      "letter-spacing": "var(--section-label-tracking)",
      "text-transform": "uppercase",
      color: "var(--text-3)",
    });
    expect(Object.fromEntries(rule(settingsRaw, ".select,\n.message"))).toMatchObject({
      height: "var(--form-field-height)",
      "border-radius": "var(--field-radius)",
      background: "var(--field-bg)",
      "box-shadow": "var(--field-ring)",
    });
    expect(rule(settingsRaw, ".select:focus,\n.message:focus").get("box-shadow")).toBe("var(--field-focus-ring)");
    expect([rule(freeRaw, ".field").get("font-size"), rule(freeRaw, ".field").get("letter-spacing")]).toEqual([
      "var(--field-label-size)",
      "var(--field-label-tracking)",
    ]);
    for (const raw of [settingsRaw, cornerRaw]) {
      expect([rule(raw, ".toggle input").get("background"), rule(raw, ".toggle input").get("box-shadow")]).toEqual([
        "var(--switch-bg)",
        "var(--switch-shadow)",
      ]);
      expect([rule(raw, ".toggle input:checked").get("background"), rule(raw, ".toggle input:checked").get("box-shadow")]).toEqual([
        "var(--switch-on-bg)",
        "var(--switch-on-shadow)",
      ]);
    }
  });

  it("states: text in the state size, actions in the link color, errors red, empty lists centred and dim", () => {
    expect([rule(appRaw, ".banner").get("font-size"), rule(appRaw, ".banner").get("color")]).toEqual(["var(--state-size)", "var(--danger)"]);
    expect(rule(appRaw, ".retry").get("color")).toBe("var(--link)");
    expect(rule(signInRaw, ".link").get("color")).toBe("var(--link)");
    for (const raw of [commandsRaw, searchRaw, freeRaw]) {
      expect([rule(raw, ".empty").get("color"), rule(raw, ".empty").get("text-align"), rule(raw, ".empty").get("font-size")]).toEqual([
        "var(--text-3)",
        "center",
        "var(--state-size)",
      ]);
    }
  });

  it("the accent key and the crash screen's keys are the toolbar's glass", () => {
    expect([rule(buttonRaw, ".primary").get("background"), rule(buttonRaw, ".primary").get("color")]).toEqual([
      "var(--accent-glass-bg)",
      "var(--accent-glass-fg)",
    ]);
    expect(rule(crashRaw, ".actions button").get("background")).toBe("var(--glass-bg)");
    expect(rule(crashRaw, ".actions .primary").get("background")).toBe("var(--accent-glass-bg)");
    expect(rule(buttonRaw, ".button").get("transition")).toContain("box-shadow 0.12s");
  });

  it("shortcuts: group names are section labels, keys are the quick add's key caps", () => {
    expect(rule(shortcutsRaw, ".group h3").get("letter-spacing")).toBe("var(--section-label-tracking)");
    expect(Object.fromEntries(rule(shortcutsRaw, ".key"))).toMatchObject({
      composes: 'cap from "./QuickAdd.module.css"',
      "box-shadow": "var(--kbd-shadow)",
    });
  });

  it("fields, the chosen command, keys and accent keys keep their edges in Windows high contrast, where shadows are dropped", () => {
    const edges: [string, string, string, string][] = [
      [settingsRaw, ".select,\n.message", "border", "1px solid CanvasText"],
      [settingsRaw, ".select:focus,\n.message:focus", "outline", "2px solid Highlight"],
      [commandsRaw, ".input", "border", "1px solid CanvasText"],
      [commandsRaw, ".input:focus", "outline", "2px solid Highlight"],
      [commandsRaw, ".active", "outline", "2px solid Highlight"],
      [authRaw, ".field input,\n.field textarea", "border", "1px solid CanvasText"],
      [authRaw, ".field input:focus,\n.field textarea:focus", "outline", "2px solid Highlight"],
      [shortcutsRaw, ".key", "border", "1px solid CanvasText"],
      [buttonRaw, ".primary", "border-color", "ButtonBorder"],
      [crashRaw, ".actions button", "border", "1px solid ButtonBorder"],
    ];
    expect(edges.map(([raw, selector, name]) => rule(highContrast(raw), selector).get(name))).toEqual(edges.map(([, , , value]) => value));
  });

  it("nothing in these screens is left with a fixed backdrop", () => {
    expect([settingsRaw, popupRaw, commandsRaw].filter((raw) => raw.includes("rgba(0, 0, 0, 0.28)"))).toEqual([]);
  });
});

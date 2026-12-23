import { describe, expect, it } from "vitest";
import globalRaw from "./global.css?raw";
import stylesRaw from "./styles.css?raw";

const declarations = (raw: string, selector: string): Map<string, string> => {
  const css = raw.replace(/\r\n/g, "\n");
  const start = css.indexOf(`${selector} {`);
  const body = css.slice(css.indexOf("{", start) + 1, css.indexOf("\n}", start));
  return new Map(
    [...body.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map(([, name, value]) => [name, value.replace(/\s+/g, " ")]),
  );
};

const classic = declarations(globalRaw, ":root");
const calm = declarations(stylesRaw, ':root[data-style="calm"],\n[data-style-preview="calm"]');

const ink = (share: string) => `color-mix(in srgb, var(--calm-ink) ${share}, transparent)`;

const CALM: Record<string, string> = {
  "--danger": "light-dark(#c42335, #ff7a85)",
  "--link": "light-dark(var(--calm-on-a), var(--calm-a-soft2))",
  "--strong-weight": "400",
  "--text-weight": "300",
  "--hover-fg": "var(--calm-hi)",
  "--row-hover": ink("4.5%"),
  "--row-radius": "9px",
  "--row-gap": "1px",
  "--section-label-size": "11.5px",
  "--section-label-weight": "400",
  "--section-label-tracking": "0.08em",
  "--group-head-size": "11.5px",
  "--group-head-tracking": "0.04em",
  "--group-gap": "12px",
  "--calendar-gap": "12px",
  "--modes-radius": "10px",
  "--mode-tab-width": "30px",
  "--mode-tab-height": "24px",
  "--mode-tab-radius": "8px",
  "--list-swatch-on": "var(--calm-a)",
  "--list-swatch-ring": "var(--calm-a-deep)",
  "--list-swatch-radius": "3px",
  "--list-swatch-glow": "70%",
  "--task-row-pad": "4px 6px",
  "--task-row-gap": "9px",
  "--task-editing-ring": `inset 0 0 0 1px ${ink("8%")}`,
  "--subtask-indent": "31px",
  "--task-title-size": "13.5px",
  "--task-add-focus": "var(--calm-a-soft)",
  "--text-button-pad": "3px 6px",
  "--text-button-hover-bg": ink("6%"),
  "--text-button-hover-line": "none",
  "--task-field-ring": `inset 0 0 0 1px ${ink("10%")}`,
  "--task-field-focus-ring":
    "inset 0 0 0 1px var(--calm-a-soft), 0 0 0 3px color-mix(in srgb, var(--calm-a) 16%, transparent)",
  "--task-field-radius": "8px",
  "--task-field-height": "30px",
  "--task-notes-pad-block": "6px",
  "--task-editor-row-gap": "6px",
  "--task-nest-gap": "1px",
  "--task-check-hover": "var(--calm-a)",
  "--task-check-on-shadow":
    "inset 0 1px 0 rgb(255 255 255 / 0.35), 0 0 10px color-mix(in srgb, var(--calm-a-hot) calc(var(--glow) * 50%), transparent)",
  "--task-chip-height": "22px",
  "--task-chip-size": "12.5px",
  "--task-chip-radius": "7px",
  "--task-summary-radius": "7px",
  "--task-chip-hover": ink("5%"),
};

describe("the side panel lists and the grid tasks", () => {
  it("Calm takes the design values", () => {
    expect(Object.fromEntries(Object.keys(CALM).map((name) => [name, calm.get(name)]))).toEqual(CALM);
  });

  it("every knob Calm sets has a Classic value the other styles start from", () => {
    expect(Object.keys(CALM).filter((name) => !classic.has(name))).toEqual([]);
  });

  it("Classic keeps the look the panel had before", () => {
    expect(
      ["--link", "--strong-weight", "--row-hover", "--row-radius", "--task-field-ring", "--task-check-on-shadow", "--task-summary-radius"].map((name) =>
        classic.get(name),
      ),
    ).toEqual(["var(--accent)", "600", "var(--surface-2)", "var(--radius-sm)", "var(--field-ring)", "var(--check-on-shadow)", "var(--radius-sm)"]);
  });
});

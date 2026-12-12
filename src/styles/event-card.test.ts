// In the event card and form the accent is the event's own color (--c), not the palette's, in every style
import { describe, expect, it } from "vitest";
import globalRaw from "./global.css?raw";
import stylesRaw from "./styles.css?raw";
import formRaw from "../ui/EventEditor.module.css?raw";
import findTimeRaw from "../ui/FindTime.module.css?raw";

const declarations = (raw: string, selector: string): Map<string, string> => {
  const css = raw.replace(/\r\n/g, "\n");
  const start = css.indexOf(`${selector} {`);
  if (start < 0) return new Map();
  const body = css.slice(css.indexOf("{", start) + 1, css.indexOf("\n}", start));
  return new Map(
    [...body.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map(([, name, value]) => [
      name,
      value.replace(/\s+/g, " ").replace(/\( /g, "(").replace(/ \)/g, ")"),
    ]),
  );
};

const ACCENT = [
  "--accent",
  "--accent-soft",
  "--accent-text",
  "--link",
  "--event-focus",
  "--field-focus-ring",
  "--check-on-bg",
  "--check-on-shadow",
  "--check-tick",
  "--accent-glass-bg",
  "--accent-glass-bg-hover",
  "--accent-glass-fg",
  "--accent-glass-shadow",
  "--accent-glass-shadow-hover",
  "--ghost-hover-bg",
  "--card-strip-bg",
];

const fromEventColor = (value: string, own: Map<string, string>): boolean =>
  value.includes("var(--c)") || [...own].some(([name, v]) => value.includes(`var(${name})`) && v.includes("var(--c)"));

describe("the event card's accent", () => {
  const every = declarations(globalRaw, "[data-event-card]");
  const calm = declarations(stylesRaw, ':root[data-style="calm"] [data-event-card]');

  it("every style takes each accent tone from the event's color", () => {
    expect(ACCENT.filter((name) => !every.has(name))).toEqual([]);
    expect(ACCENT.filter((name) => !fromEventColor(every.get(name) ?? "", every))).toEqual([]);
  });

  it("Calm lights the card with the event's color and never with the palette's", () => {
    expect(calm.size).toBeGreaterThan(0);
    expect([...calm].filter(([, value]) => value.includes("--calm-a"))).toEqual([]);
    const accents = [...calm].filter(([name]) => ACCENT.includes(name));
    expect(accents.filter(([, value]) => !fromEventColor(value, calm))).toEqual([]);
  });

  it("Calm's strip, spill and glow are the design's", () => {
    expect(calm.get("--card-strip-shadow")).toBe(
      "0 0 4px color-mix(in srgb, var(--c) 90%, #ffffff), 0 0 12px color-mix(in srgb, var(--c) calc(var(--glow) * 90%), transparent), 0 0 30px color-mix(in srgb, var(--c) calc(var(--glow) * 55%), transparent)",
    );
    expect(calm.get("--card-spill")).toBe(
      "radial-gradient(60% 100% at 50% 0%, color-mix(in srgb, var(--c) calc(var(--glow) * 20%), transparent), transparent 75%)",
    );
    expect(calm.get("--accent-glass-fg")).toBe("color-mix(in srgb, var(--c) 30%, var(--calm-hi))");
  });
});

const flat = (raw: string) => raw.replace(/\s+/g, " ");

const rule = (raw: string, selector: string): string => {
  const css = flat(raw);
  const start = css.indexOf(`${selector} {`);
  return start < 0 ? "" : css.slice(css.indexOf("{", start) + 1, css.indexOf("}", start)).trim();
};

const highContrast = (raw: string): string => {
  const css = flat(raw);
  const start = css.indexOf("@media (forced-colors: active) {");
  return start < 0 ? "" : css.slice(start, css.indexOf("} }", start) + 3);
};

const selectorsWith = (raw: string, declaration: string): string[] => {
  const css = flat(raw);
  const end = css.indexOf(declaration);
  if (end < 0) return [];
  const open = css.lastIndexOf("{", end);
  const head = css.slice(Math.max(css.lastIndexOf("}", open), css.lastIndexOf("{", open - 1)) + 1, open);
  return head.split(",").map((s) => s.trim());
};

const FIELDS = [".times input", ".field input", ".field select", ".field textarea", '.custom input:not([type="radio"])', ".custom select"];

describe("the event form", () => {
  it("keeps the fields' borders, the focus, the chosen color and the strip in Windows high contrast, where shadows are dropped", () => {
    const block = highContrast(formRaw);
    expect(selectorsWith(block, "border: 1px solid CanvasText")).toEqual(expect.arrayContaining(FIELDS));
    expect(selectorsWith(block, "outline: 2px solid Highlight")).toEqual(
      expect.arrayContaining(FIELDS.map((field) => `${field}:focus`)),
    );
    expect(rule(block, ".colorOn")).toContain("outline: 2px solid CanvasText");
    expect(rule(block, ".dialog::before")).toContain("background: CanvasText");
  });

  it("rounds a description and guest chips no more than a small field, even in a pill-shaped style", () => {
    const form = flat(formRaw).replace(highContrast(formRaw), "");
    expect(rule(form, ".field textarea")).toContain("border-radius: min(var(--field-radius), 12px)");
    expect(rule(form, ".chips .guest")).toContain("border-radius: min(var(--field-radius), 10px)");
    expect(rule(form, ".chips .removeGuest")).toContain("border-radius: min(var(--field-radius), 8px)");
  });

  it("tints a free guest's note with the event text color, as the design does", () => {
    expect(rule(findTimeRaw, ".free.free")).toBe("color: var(--free-fg);");
    expect(rule(globalRaw, ":root")).toContain("--free-fg: color-mix(in srgb, #34d399 50%, var(--event-text));");
  });
});

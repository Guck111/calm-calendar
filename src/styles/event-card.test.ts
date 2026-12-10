// In the event card and form the accent is the event's own color (--c), not the palette's, in every style
import { describe, expect, it } from "vitest";
import globalRaw from "./global.css?raw";
import stylesRaw from "./styles.css?raw";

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

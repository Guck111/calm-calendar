import { describe, expect, it } from "vitest";
import raw from "./styles.css?raw";

const css = raw.replace(/\r\n/g, "\n");

const block = (selector: string): Map<string, string> => {
  const start = css.indexOf(`${selector} {`);
  if (start < 0) return new Map();
  const body = css.slice(css.indexOf("{", start) + 1, css.indexOf("}", start));
  return new Map(
    [...body.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map(([, name, value]) => [name, value.replace(/\s+/g, " ")]),
  );
};

describe("Calm palette tones", () => {
  const yellow = block(':root,\n[data-accent-preview="yellow"]');
  const custom = block(':root[data-accent="custom"]');

  it("the default palette sets the full set of tones", () => {
    expect(yellow.size).toBeGreaterThan(20);
  });

  it("a custom color drives every tone a palette sets, from the one picked color", () => {
    expect([...yellow.keys()].filter((name) => !custom.has(name))).toEqual([]);
    expect([...custom].filter(([, value]) => !value.includes("var(--calm-pick"))).toEqual([]);
  });

  it("the picked color is held in a safe lightness before the tones are built from it", () => {
    expect(custom.get("--calm-pick-safe")).toBe("oklch(from var(--calm-pick) clamp(0.65, l, 0.89) c h)");
  });
});

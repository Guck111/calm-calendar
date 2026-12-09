// The speaker in the toolbar glows while quiet sounds are on; Calm gives it the design's glow
import { describe, expect, it } from "vitest";
import stylesRaw from "./styles.css?raw";

const declarations = (raw: string, selector: string): Map<string, string> => {
  const css = raw.replace(/\r\n/g, "\n");
  const start = css.indexOf(`${selector} {`);
  const body = css.slice(css.indexOf("{", start) + 1, css.indexOf("\n}", start));
  return new Map(
    [...body.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map(([, name, value]) => [name, value.replace(/\s+/g, " ")]),
  );
};

const SOUND_ON = ["--sound-on-fg", "--sound-on-bg", "--sound-on-shadow"];

describe("the sound toggle when on", () => {
  it("Calm gives it the soft accent, a hot tint, a rim and a glow", () => {
    const calm = declarations(stylesRaw, ':root[data-style="calm"],\n[data-style-preview="calm"]');
    expect(SOUND_ON.map((name) => calm.get(name))).toEqual([
      "var(--calm-a-soft)",
      "color-mix(in srgb, var(--calm-a-hot) 12%, transparent)",
      "inset 0 0 0 1px color-mix(in srgb, var(--calm-a-soft) 35%, transparent), 0 0 16px color-mix(in srgb, var(--calm-a-hot) 35%, transparent)",
    ]);
  });
});

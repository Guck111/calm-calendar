import { describe, expect, it } from "vitest";

const FACADE = "/src/shared/telemetry";
const COMMANDS = /["'`](track|window_failed|set_usage_stats|stats_notice|stats_notice_answered)["'`]/;
const LOCAL_PATH = /["'`]((?:\.{1,2}|@)\/[^"'`]+)["'`]/g;

const sources = import.meta.glob<string>("/src/**/*.{ts,tsx}", { query: "?raw", import: "default", eager: true });
const outside = Object.entries(sources).filter(([file]) => !file.startsWith(`${FACADE}/`));

const resolve = (file: string, specifier: string): string => {
  const parts = specifier.startsWith("@/") ? ["", "src"] : file.split("/").slice(0, -1);
  for (const part of specifier.replace(/^@\//, "").split("/")) {
    if (part === "..") parts.pop();
    else if (part !== ".") parts.push(part);
  }
  return parts.join("/").replace(/\/$/, "").replace(/\.tsx?$/, "");
};

const deepImports = (file: string, text: string): string[] =>
  [...text.matchAll(LOCAL_PATH)]
    .map(([, specifier]) => specifier)
    .filter((specifier) => {
      const target = resolve(file, specifier);
      return target.startsWith(`${FACADE}/`) && target !== `${FACADE}/index`;
    });

describe("the statistics facade", () => {
  it("is reached through its index only", () => {
    const offenders = outside.flatMap(([file, text]) => deepImports(file, text).map((specifier) => `${file}: ${specifier}`));
    expect(offenders).toEqual([]);
  });

  it("is the only code that calls the statistics commands", () => {
    const offenders = outside.filter(([, text]) => COMMANDS.test(text)).map(([file]) => file);
    expect(offenders).toEqual([]);
  });

  it("sees the files it guards", () => {
    expect(Object.keys(sources)).toContain("/src/ui/Settings.tsx");
    expect(deepImports("/src/ui/Settings.tsx", 'import { track } from "../shared/telemetry/track";')).toEqual(["../shared/telemetry/track"]);
    expect(deepImports("/src/ui/Settings.tsx", 'import { track } from "../shared/telemetry";')).toEqual([]);
    expect(deepImports("/src/ui/Settings.tsx", 'import { track } from "../shared/telemetry/index.ts";')).toEqual([]);
    expect(deepImports("/src/ui/Settings.tsx", 'import { track } from "../shared/telemetry/";')).toEqual([]);
    const reaches = [
      'vi.mock("../shared/telemetry/crash", () => ({}));',
      'vi.doMock("../shared/telemetry/crash", () => ({}));',
      'await vi.importActual("../shared/telemetry/track");',
      'await vi.importMock("../shared/telemetry/track");',
      'await import("../shared/telemetry/track");',
      "await import(`../shared/telemetry/track`);",
    ];
    for (const text of reaches) {
      expect(deepImports("/src/ui/Settings.tsx", text), text).toHaveLength(1);
      expect(deepImports("/src/ui/Settings.tsx", text.replace("../", "@/")), `${text} by the alias`).toHaveLength(1);
    }
    expect(deepImports("/src/ui/Settings.tsx", 'import { track } from "@/shared/telemetry";')).toEqual([]);
  });

  it("knows the commands the facade calls", () => {
    expect(COMMANDS.test('invoke("window_failed", {})')).toBe(true);
    expect(sources[`${FACADE}/track.ts`]).toMatch(COMMANDS);
    expect(sources[`${FACADE}/crash.ts`]).toMatch(COMMANDS);
  });
});

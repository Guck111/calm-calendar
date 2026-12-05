import { describe, expect, it } from "vitest";

const FACADE = "/src/shared/telemetry";
const COMMANDS = /["'`](track|window_failed|set_usage_stats|stats_notice|stats_notice_answered)["'`]/;
const IMPORT = /(?:from|import|mock)\s*\(?\s*(?:import\()?\s*["']([^"']+)["']/g;

const sources = import.meta.glob<string>("/src/**/*.{ts,tsx}", { query: "?raw", import: "default", eager: true });
const outside = Object.entries(sources).filter(([file]) => !file.startsWith(`${FACADE}/`));

const resolve = (file: string, specifier: string): string => {
  const parts = file.split("/").slice(0, -1);
  for (const part of specifier.split("/")) {
    if (part === "..") parts.pop();
    else if (part !== ".") parts.push(part);
  }
  return parts.join("/");
};

const deepImports = (file: string, text: string): string[] =>
  [...text.matchAll(IMPORT)]
    .map(([, specifier]) => specifier)
    .filter((specifier) => specifier.startsWith("."))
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
    const offenders = outside.filter(([file, text]) => !/\.test\.tsx?$/.test(file) && COMMANDS.test(text)).map(([file]) => file);
    expect(offenders).toEqual([]);
  });

  it("sees the files it guards", () => {
    expect(Object.keys(sources)).toContain("/src/ui/Settings.tsx");
    expect(deepImports("/src/ui/Settings.tsx", 'import { track } from "../shared/telemetry/track";')).toEqual(["../shared/telemetry/track"]);
    expect(deepImports("/src/ui/Settings.tsx", 'import { track } from "../shared/telemetry";')).toEqual([]);
  });
});

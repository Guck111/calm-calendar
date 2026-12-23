import type { KnipConfig } from "knip";

declare const process: { env: Record<string, string | undefined> };
process.env.STRYKER_SHARD ??= "0";

const cssImports = (text: string) =>
  [...text.matchAll(/@import\s+(?:url\()?["']([^"']+)["']|\bfrom\s+["']([^"']+\.css)["']/g)]
    .map(([, imported, composed]) => `import "${imported ?? composed}";`)
    .join("\n");

const config: KnipConfig = {
  workspaces: {
    ".": {
      entry: ["scripts/*.mjs", "e2e/app/*.mjs", "e2e/live/fake/google.mjs", "site/*.{js,css}", "site/templates/parts/theme.js", "promo/vite.config.ts", "promo/mock.ts", "promo/dictionaries/*.ts"],
      vitest: { config: ["vite.config.ts", "e2e/live/**/vitest.config.ts"] },
      // scripts/lint.mjs starts oxlint by its path, and oxlint finds the other one itself
      ignoreDependencies: ["oxlint", "oxlint-tsgolint"],
      ignoreBinaries: ["reg", "cmdkey", "pwsh"],
    },
    analytics: {},
  },
  compilers: { css: cssImports },
};

export default config;

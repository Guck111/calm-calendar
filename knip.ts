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
      entry: ["scripts/*.mjs", "e2e/app/*.mjs", "site/*.{js,css}", "site/templates/parts/theme.js", "promo/vite.config.ts", "promo/mock.ts", "promo/dictionaries/*.ts"],
      ignoreBinaries: ["reg", "cmdkey", "pwsh"],
      ignoreDependencies: ["promo-dictionary"],
    },
    analytics: {},
  },
  compilers: { css: cssImports },
};

export default config;

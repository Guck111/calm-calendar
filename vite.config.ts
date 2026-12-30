import { configDefaults, defineConfig } from "vitest/config";
import type { Plugin } from "vite";
import react from "@vitejs/plugin-react";
// @ts-expect-error type error without @types/node package
import process from "node:process";
import { mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import { writeCssTypes } from "./scripts/css-types.mjs";
const host = process.env.TAURI_DEV_HOST;

/** The source maps of the windows' scripts stay out of the app: they go to sourcemaps/, which the release keeps
 *  for each version to read the place of a window crash from the statistics (scripts/crash-source.mjs) */
const sourceMapsAside = (): Plugin => {
  let maps = "";
  return {
    name: "source-maps-aside",
    apply: "build",
    configResolved({ root }) {
      maps = `${root}/sourcemaps`;
    },
    writeBundle({ dir }) {
      const assets = `${dir}/assets`;
      rmSync(maps, { recursive: true, force: true });
      mkdirSync(maps);
      for (const file of readdirSync(assets).filter((name: string) => name.endsWith(".map"))) {
        renameSync(`${assets}/${file}`, `${maps}/${file}`);
      }
    },
  };
};

/** While the dev server runs, the editor knows the classes of a CSS module as soon as it is saved */
const cssTypes = (): Plugin => ({
  name: "css-types",
  async hotUpdate({ file, server }) {
    if (this.environment.name === "client" && file.endsWith(".module.css")) await writeCssTypes(server.config);
  },
});

// https://vite.dev/config/
export default defineConfig(() => ({
  // "paths" of tsconfig.json
  resolve: { tsconfigPaths: true },
  plugins: [react(), sourceMapsAside(), cssTypes()],
  build: {
    // "hidden": the scripts do not point to their maps
    sourcemap: "hidden" as const,
    // the content security policy of the app refuses a font written into the styles
    assetsInlineLimit: (file: string) => (file.endsWith(".woff2") ? false : undefined),
  },

  // the statistics Worker has its own tests that run inside the Workers runtime: cd analytics && npm test
  test: {
    coverage: {
      // the share the README badge shows: the code of the app that the unit tests run
      include: ["src/**/*.{ts,tsx}"],
      exclude: ["src/**/*.{test,test-utils}.{ts,tsx}", "src/**/*.d.ts", "src/shared/i18n/!(index).ts", "src/shared/api/mock.ts", "src/shared/api/types.ts"],
      reporter: ["text-summary", "json-summary"],
    },
    exclude: [...configDefaults.exclude, "analytics/**"],
    // the slow machines of GitHub took up to 5.4 s for healthy tests, and the default is 5 s
    testTimeout: 30_000,
    alias: { "promo-dictionary": "/promo/dictionaries/ja.ts" },
    css: { include: [/(styles|global|(EventEditor|FindTime|ScheduleView|TaskChip|Settings|Popup|CommandMenu|Search|Welcome|AuthScreen|App|ErrorBoundary|Shortcuts|FreeSlots|Button|SignInActions|Rise|QuickAdd|TimeField|DateField|TaskPanel)\.module)\.css/] },
  },

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      ignored: ["**/src-tauri/**"],
    },
  },
}));

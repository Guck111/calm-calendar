import path from "node:path";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest(async () => ({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        // a test-only binding: the setup file applies these migrations to the local D1
        // STATS_KEY is a secret in production; the tests sign with this one (test/sign.ts)
        bindings: { TEST_MIGRATIONS: await readD1Migrations(path.join(import.meta.dirname, "migrations")), STATS_KEY: "test-key" },
      },
    })),
  ],
  test: { setupFiles: ["./test/apply-migrations.ts"] },
});

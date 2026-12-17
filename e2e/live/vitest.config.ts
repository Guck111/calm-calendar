import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["e2e/live/*.live.ts"],
    environment: "jsdom",
    setupFiles: ["e2e/live/bridge.ts"],
    fileParallelism: false,
    testTimeout: 180_000,
    hookTimeout: 300_000,
    reporters: ["verbose"],
  },
});

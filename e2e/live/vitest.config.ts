import { defineConfig } from "vitest/config";
import LiveReporter from "./reporter";

const literally = (name: string): string => name.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&").replaceAll(" > ", "(?: > | )");

/** the checks scripts/live-google.mjs repeats as another account, by full name */
const only = process.env.CALM_LIVE_ONLY ? (JSON.parse(process.env.CALM_LIVE_ONLY) as string[]) : undefined;

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    include: ["e2e/live/*.live.ts"],
    environment: "jsdom",
    setupFiles: ["e2e/live/bridge.ts"],
    fileParallelism: false,
    testTimeout: 180_000,
    hookTimeout: 300_000,
    reporters: ["verbose", new LiveReporter()],
    ...(only && { testNamePattern: new RegExp(`^(?:${only.map(literally).join("|")})$`) }),
  },
});

import live from "../vitest.config";

export default { test: { ...live.test, include: ["e2e/live/fake/*.live.ts"] } };

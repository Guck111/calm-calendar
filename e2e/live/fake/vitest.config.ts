import live from "../vitest.config";

export default { resolve: live.resolve, test: { ...live.test, include: ["e2e/live/fake/*.live.ts"] } };

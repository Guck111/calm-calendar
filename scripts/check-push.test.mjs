import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkPush } from "./check-push.mjs";

const HEAVY = ["test:ui", "test:mutation:changed"];
const EVERY_PART = ["typecheck", "typecheck:e2e", "lint", "knip", "test", "test:zones", ...HEAVY].sort();

/** npm run, with the given parts failing; each takes a tick, so what runs at the same time overlaps */
const npm = (...failing) => {
  const events = [];
  const calls = [];
  const run = async (command, env) => {
    const [name] = command.split(" ");
    calls.push({ name, command, env });
    events.push(`start ${name}`);
    const folder = command.match(/--output="(.+)"/)?.[1];
    if (folder) writeFileSync(join(folder, "trace.zip"), "");
    await new Promise((resolve) => setTimeout(resolve));
    events.push(`end ${name}`);
    return { status: failing.includes(name) ? 1 : 0, output: `output of ${name}` };
  };
  return { calls, events, run };
};
const outputFolder = ({ calls }) => calls.find(({ name }) => name === "test:ui").command.match(/--output="(.+)"/)[1];
const printed = () => console.log.mock.calls.join("\n");

beforeEach(() => vi.spyOn(console, "log").mockImplementation(() => {}));
afterEach(() => vi.restoreAllMocks());

describe("the check before a push", () => {
  it("runs every part and passes", async () => {
    const { calls, run } = npm();

    expect(await checkPush(run)).toBe(0);
    expect(calls.map(({ name }) => name).sort()).toEqual(EVERY_PART);
  });

  it("runs only scripts that package.json has, none that opens windows or calls Google", async () => {
    const { calls, run } = npm();
    const { scripts } = JSON.parse(readFileSync("package.json", "utf8"));

    await checkPush(run);

    for (const { name } of calls) expect(scripts).toHaveProperty([name]);
    expect(Object.keys(scripts)).toContain("check:push");
    expect(calls.map(({ name }) => name)).not.toEqual(expect.arrayContaining(["test:app", "test:live"]));
  });

  it("goes on after a failure, shows the output of each failed part and fails", async () => {
    const { calls, run } = npm("typecheck", "test", "test:ui");

    expect(await checkPush(run)).toBe(1);
    expect(calls).toHaveLength(EVERY_PART.length);
    expect(printed()).toContain("output of typecheck\n");
    expect(printed()).toContain("output of test:ui");
    expect(printed()).not.toContain("output of lint");
    expect(printed()).toContain("Failed: typecheck, test, test:ui");
  });

  it("runs the checks of the code beside the tests, then the interface tests alone and the mutants last", async () => {
    const { events, run } = npm();

    await checkPush(run);

    expect(events.indexOf("start test")).toBeLessThan(events.indexOf("end typecheck"));
    expect(events.slice(-4)).toEqual(["start test:ui", "end test:ui", "start test:mutation:changed", "end test:mutation:changed"]);
  });

  it("gives the interface tests a free port of their own and takes their files away, also after a failure", async () => {
    const run = npm("test:ui");

    await checkPush(run.run);

    const { env } = run.calls.find(({ name }) => name === "test:ui");
    expect(Number(env.UI_PORT)).toBeGreaterThan(0);
    expect(env.UI_PORT).not.toBe("1420");
    expect(existsSync(outputFolder(run))).toBe(false);
  });
});

describe("the interface tests on a port of their own", () => {
  afterEach(() => vi.unstubAllEnvs());
  const config = async (port) => {
    vi.resetModules();
    vi.stubEnv("UI_PORT", port);
    vi.stubEnv("CI", "");
    return (await import("../playwright.config.ts")).default;
  };

  it("start a dev server there and never take one that is already running", async () => {
    const { webServer, use } = await config("5123");

    expect(webServer.reuseExistingServer).toBe(false);
    expect(webServer.command).toContain("--port 5123");
    expect(webServer.url).toBe("http://localhost:5123");
    expect(use.baseURL).toBe("http://localhost:5123");
  });

  it("stay on 1420 and reuse the dev server there when no port is given", async () => {
    const { webServer } = await config(undefined);

    expect(webServer.reuseExistingServer).toBe(true);
    expect(webServer.url).toBe("http://localhost:1420");
  });
});

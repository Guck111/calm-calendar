import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkPush, npm as npmRun } from "./check-push.mjs";

const HEAVY = ["test:ui", "test:mutation:changed"];
const CODE = ["typecheck", "typecheck:e2e", "typecheck:promo", "typecheck:analytics", "lint", "knip"];
const EVERY_PART = [...CODE, "test", "test:analytics", "test:zones", ...HEAVY].sort();

/** npm run, with the given parts failing; each takes a tick, so what runs at the same time overlaps */
const npm = (...failing) => {
  let during = () => {};
  const events = [];
  const calls = [];
  const run = async (command, env) => {
    const [name] = command.split(" ");
    calls.push({ name, command, env });
    events.push(`start ${name}`);
    const folder = command.match(/--output="(.+)"/)?.[1];
    if (folder) writeFileSync(join(folder, "trace.zip"), "");
    if (name === "test:ui") during(folder);
    await new Promise((resolve) => setTimeout(resolve));
    events.push(`end ${name}`);
    return { status: failing.includes(name) ? 1 : 0, output: `output of ${name}` };
  };
  return { calls, events, run, duringInterfaceTests: (act) => (during = act) };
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

  it("runs the checks of the code beside each other, then the tests one at a time, as they time out under load", async () => {
    const { events, run } = npm();

    await checkPush(run);

    const alone = ["test", "test:zones", ...HEAVY].flatMap((name) => [`start ${name}`, `end ${name}`]);
    expect(events.slice(-alone.length)).toEqual(alone);
    expect(events.indexOf("start knip")).toBeLessThan(events.indexOf("end typecheck"));
    // lint reads the types typecheck writes
    expect(events.indexOf("end typecheck")).toBeLessThan(events.indexOf("start lint"));
  });

  it("gives the interface tests a free port of their own and takes their files away, also after a failure", async () => {
    const run = npm("test:ui");

    await checkPush(run.run);

    const { env } = run.calls.find(({ name }) => name === "test:ui");
    expect(Number(env.UI_PORT)).toBeGreaterThan(0);
    expect(env.UI_PORT).not.toBe("1420");
    expect(existsSync(outputFolder(run))).toBe(false);
  });

  it("writes no HTML report, which would be left in the project when CI is set", async () => {
    const { calls, run } = npm();

    await checkPush(run);

    expect(calls.find(({ name }) => name === "test:ui").command).toContain("--reporter=list");
  });

  it("on Ctrl+C takes the files away only when the interface tests have ended, as they still write, and stops there", async () => {
    let left;
    const exit = vi.spyOn(process, "exit").mockImplementation(() => (left = existsSync(outputFolder(stopped))));
    const before = process.listeners("SIGINT");
    const stopped = npm();
    let kept;
    stopped.duringInterfaceTests((folder) => {
      for (const listener of process.listeners("SIGINT")) if (!before.includes(listener)) listener("SIGINT");
      kept = existsSync(folder);
      writeFileSync(join(folder, "trace of the stopped run.zip"), "");
    });

    await checkPush(stopped.run);

    expect(kept).toBe(true);
    expect(exit).toHaveBeenCalledWith(130);
    expect(left).toBe(false);
    expect(stopped.calls.map(({ name }) => name)).not.toContain("test:mutation:changed");
    expect(process.listeners("SIGINT")).toEqual(before);
  });

  it("starts each part so that Ctrl+C reaches it and no question of cmd waits for an answer", async () => {
    let started;
    const spawn = (command, options) => {
      started = { command, options };
      const stream = { setEncoding: () => stream, on: () => stream };
      return { stdout: stream, stderr: stream, on: (_, close) => close(3) };
    };

    expect(await npmRun("lint", {}, spawn)).toEqual({ status: 3, output: "" });
    expect(started.command).toBe("npm run lint");
    expect(started.options.stdio).toEqual(["ignore", "pipe", "pipe"]);
    // a hidden console of its own would not get Ctrl+C
    expect(started.options.windowsHide).toBeFalsy();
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

  it.each([undefined, ""])("stay on 1420 and reuse the dev server there when the port is %j", async (port) => {
    const { webServer } = await config(port);

    expect(webServer.reuseExistingServer).toBe(true);
    expect(webServer.url).toBe("http://localhost:1420");
  });
});

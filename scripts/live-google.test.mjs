import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it as base } from "vitest";

const PLAIN = "plain";
const BRACKETS = "with (brackets) > 1+1?";
const LOST = "refusal lost on the way";
const EXPECTED = "another refusal expected";
const ALL = [PLAIN, BRACKETS, LOST, EXPECTED];
const [A, C, D] = ["a@example.invalid", "c@example.invalid", "d@example.invalid"];
const account = (number, address, guests) => {
  const suffix = number === 1 ? "" : `_${number}`;
  return { [`CALM_LIVE_ACCOUNT${suffix}`]: address, [`CALM_LIVE_GUESTS${suffix}`]: guests, [`CALM_LIVE_REFRESH_TOKEN${suffix}`]: `token of ${address}` };
};
const ONE = account(1, A, C);
const TWO = account(2, C, A);
const THREE = account(3, D, A);
const EVERY = { ...ONE, ...TWO, ...THREE };

const inherited = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(VITEST|CALM_|GITHUB_|RUNNER_|TEST$|NODE_ENV$|NODE_OPTIONS$)/.test(name)));
const START = `
  const { main } = await import(${JSON.stringify(new URL("./live-google.mjs", import.meta.url).href)});
  process.exitCode = await main(JSON.parse(process.env.ARGS), "e2e/live/fake/vitest.config.ts");`;

/** a folder of its own for each test, so that they run at the same time */
const it = base.extend({
  live: async ({}, use) => {
    const folder = mkdtempSync(join(tmpdir(), "live-google-"));
    await use(inFolder(folder));
    rmSync(folder, { recursive: true, force: true });
  },
});

const inFolder = (folder) => {
  const read = (file) => (existsSync(join(folder, file)) ? readFileSync(join(folder, file), "utf8") : "");

  const run = async (google, accounts, args = [], onGitHub = false) => {
    const env = {
      ...inherited,
      ...accounts,
      ARGS: JSON.stringify(args),
      CALM_GOOGLE_CLIENT_ID: "id",
      CALM_GOOGLE_CLIENT_SECRET: "secret",
      FAKE_GOOGLE: JSON.stringify(google),
      FAKE_GOOGLE_LOG: join(folder, "requests"),
      NODE_OPTIONS: `--import ${pathToFileURL("e2e/live/fake/google.mjs").href}`,
      ...(onGitHub && { GITHUB_ACTIONS: "true", RUNNER_TEMP: folder, GITHUB_STEP_SUMMARY: join(folder, "summary"), GITHUB_OUTPUT: join(folder, "output") }),
    };
    const child = spawn(process.execPath, ["--input-type=module", "-e", START], { env });
    let printed = "";
    child.stdout.on("data", (chunk) => (printed += chunk));
    child.stderr.on("data", (chunk) => (printed += chunk));
    const status = await new Promise((resolve) => child.on("close", resolve));
    return { status, printed, report: printed.slice(printed.indexOf("## Live Google checks")) };
  };

  /** who made which check, in the order of the requests */
  const made = () => read("requests").split("\n").filter(Boolean).map((line) => JSON.parse(line)).map(({ account, check }) => [account, check]);
  const step = (google, accounts, ...args) => run(google, accounts, args, true);
  return { folder, read, run, made, step };
};
const by = (address, checks) => checks.map((check) => [address, check]);
const limited = (address, checks) => Object.fromEntries(checks.map((check) => [`${address}|${check}`, "quota"]));

describe("the live Google checks run as one account after another", { timeout: 120_000, concurrent: true }, () => {
  it("all as the first when nothing is limited: the others make no request", async ({ live: { run, made } }) => {
    const { status, report } = await run({}, EVERY);

    expect(status).toBe(0);
    expect(report).toContain("4 checks: 4 passed, 0 failed, 0 not checked");
    expect(made()).toEqual(by(A, ALL));
  });

  it("repeats only what Google limits, as the next account, and what is limited there as the third", async ({ live: { run, made } }) => {
    const { status, report } = await run({ ...limited(A, [BRACKETS, EXPECTED]), ...limited(C, [BRACKETS]) }, EVERY);

    expect(status).toBe(0);
    expect(report).toContain("4 checks: 4 passed, 0 failed, 0 not checked");
    expect(report).toContain(`${BRACKETS} (account 3)`);
    expect(made()).toEqual([...by(A, ALL), ...by(C, [BRACKETS, EXPECTED]), ...by(D, [BRACKETS])]);
  });

  it("leaves a check limited on every account not checked, by name, which is neither a pass nor a failure", async ({ live: { run } }) => {
    const { status, report } = await run({ ...limited(A, [PLAIN]), ...limited(C, [PLAIN]), ...limited(D, [PLAIN]) }, EVERY);

    expect(status).toBe(2);
    expect(report).toContain("4 checks: 3 passed, 0 failed, 1 not checked");
    expect(report).toMatch(/### Not checked\n\n- .*plain: Google limits every account set here \(1, 2, 3\)/);
  });

  it("with one account set leaves a limited check not checked", async ({ live: { run } }) => {
    const { status, report } = await run(limited(A, [PLAIN]), ONE);

    expect(status).toBe(2);
    expect(report).toContain("4 checks: 3 passed, 0 failed, 1 not checked");
  });

  it("does not pass when nothing could be checked, as when Google limits the calendar list of every account", async ({ live: { run } }) => {
    const { status, report } = await run({ [`${A}|list`]: "quota", [`${C}|list`]: "quota" }, { ...ONE, ...TWO });

    expect(status).toBe(2);
    expect(report).toContain("4 checks: 0 passed, 0 failed, 4 not checked");
    expect(report).toMatch(/plain: Google limits every account set here \(1, 2\)/);
  });

  it("fails on a wrong result and repeats nothing as another account, not even a limited check", async ({ live: { run, made } }) => {
    const { status, report } = await run({ [`${A}|${PLAIN}`]: "wrong", ...limited(A, [BRACKETS]) }, EVERY);

    expect(status).toBe(1);
    expect(report).toContain("4 checks: 2 passed, 1 failed, 1 not checked");
    expect(report).toMatch(/### Failed\n\n- .*plain \(account 1\)/);
    expect(report).toMatch(/### Not checked\n\n- .*1\+1\?: Google limits account 1; the run failed and went no further/);
    expect(made()).toEqual(by(A, ALL));
  });

  it("fails on a wrong result of the second account", async ({ live: { run, made } }) => {
    const { status, report } = await run({ ...limited(A, [PLAIN]), [`${C}|${PLAIN}`]: "wrong" }, EVERY);

    expect(status).toBe(1);
    expect(report).toContain("plain (account 2)");
    expect(made()).toEqual([...by(A, ALL), ...by(C, [PLAIN])]);
  });

  it("fails when a check met the limit and then a wrong result, and says that the limit was there", async ({ live: { run, made } }) => {
    const { status, report } = await run({ [`${A}|${LOST}`]: "quota on read" }, EVERY);

    expect(status).toBe(1);
    expect(report).toMatch(/refusal lost on the way \(account 1\): Google also refused a request of this check for a limit/);
    expect(made()).toEqual(by(A, ALL));
  });

  it("takes a limit met where the check expects another refusal for a limit", async ({ live: { run, made } }) => {
    const { status } = await run({ [`${A}|${EXPECTED}`]: "quota on read" }, EVERY);

    expect(status).toBe(0);
    expect(made()).toEqual([...by(A, ALL), ...by(C, [EXPECTED])]);
  });

  it.for(["rate", "many"])("does not spend another account on too many requests a minute (%s): not checked, run again later", async (refusal, { live: { run, made } }) => {
    const { status, report } = await run({ [`${A}|${PLAIN}`]: refusal }, EVERY);

    expect(status).toBe(2);
    expect(report).toMatch(/plain: Google refused account 1 for too many requests a minute; run it again in a few minutes/);
    expect(made()).toEqual(by(A, ALL));
  });

  it("fails when Google refuses the sign-in of the second account, and goes no further", async ({ live: { run, made } }) => {
    const { status, printed, report } = await run({ ...limited(A, [PLAIN]), [`${C}|sign-in`]: "refused" }, EVERY);

    expect(status).toBe(1);
    expect(printed).toContain("Google refused the test account's sign-in (invalid_grant");
    expect(report).toContain("Account 2 could not run its checks");
    expect(report).toMatch(/plain: did not run as account 2/);
    expect(made()).toEqual(by(A, ALL));
  });

  it("fails when an account is its own guest, before any request as that account", async ({ live: { run, made } }) => {
    const { status, printed } = await run(limited(A, [PLAIN]), { ...ONE, ...account(2, C, ` ${C.toUpperCase()}`) });

    expect(status).toBe(1);
    expect(printed).toContain("CALM_LIVE_GUESTS_2 names the account itself");
    expect(made()).toEqual(by(A, ALL));
  });

  it("fails when an error was left outside the checks, passed or limited, and starts no other account", async ({ live: { run, made } }) => {
    const passed = await run({ [`${A}|${PLAIN}`]: "stray error" }, EVERY);
    expect(passed.status).toBe(1);
    const beside = await run({ [`${A}|${PLAIN}`]: "stray error", ...limited(A, [BRACKETS]) }, EVERY);
    expect(beside.status).toBe(1);
    expect(beside.report).toContain("Account 1 could not run its checks");
    expect(made()).toEqual([...by(A, ALL), ...by(A, ALL)]);
  });

  it("fails when Vitest ends with an error though every check passed", async ({ live: { run } }) => {
    const { status, report } = await run({ "exit code": 3 }, EVERY);

    expect(status).toBe(1);
    expect(report).toContain("4 checks: 4 passed, 0 failed, 0 not checked");
  });

  it("goes on with the third account when the second is not set", async ({ live: { run, made } }) => {
    const { status } = await run(limited(A, [PLAIN]), { ...ONE, ...THREE });

    expect(status).toBe(0);
    expect(made()).toEqual([...by(A, ALL), ...by(D, [PLAIN])]);
  });

  it("lets a run be narrowed by name, and fails one that fits no check", async ({ live: { run, made } }) => {
    const narrowed = await run(limited(A, [PLAIN]), EVERY, ["-t", "plain"]);
    expect(narrowed.status).toBe(0);
    expect(narrowed.report).toContain("1 check: 1 passed, 0 failed, 0 not checked");
    expect(made()).toEqual([...by(A, [PLAIN]), ...by(C, [PLAIN])]);

    expect((await run({}, EVERY, ["-t", "no such check"])).status).toBe(1);
  });

  it("shows each account's checks only its own settings, not the token of another", async ({ live: { read, run } }) => {
    await run(limited(A, [PLAIN]), EVERY);

    expect(read("requests").split("\n").filter(Boolean).flatMap((line) => JSON.parse(line).foreign)).toEqual([]);
  });
});

describe("on GitHub, a step for each account", { timeout: 120_000, concurrent: true }, () => {
  it("goes on where the step before stopped, with the settings of its own account alone, and the last step tells the result", async ({ live: { read, made, step } }) => {
    const google = limited(A, [PLAIN, BRACKETS]);
    expect((await step({ ...google, ...limited(C, [PLAIN]) }, ONE, "pass", "1")).status).toBe(0);
    expect((await step({ ...google, ...limited(C, [PLAIN]) }, TWO, "pass", "2")).status).toBe(0);
    const third = await step(google, { CALM_LIVE_ACCOUNT_3: "", CALM_LIVE_GUESTS_3: "" }, "pass", "3");
    expect([third.status, third.printed.trim()]).toEqual([0, "Account 3 is not set"]);
    expect(made()).toEqual([...by(A, ALL), ...by(C, [PLAIN, BRACKETS])]);

    const { status, printed } = await step({}, {}, "result");

    expect(status).toBe(2);
    expect(read("summary")).toContain("4 checks: 3 passed, 0 failed, 1 not checked");
    expect(read("summary")).toMatch(/plain: Google limits every account set here \(1, 2\)/);
    expect(read("output")).toBe("not_checked=1\n");
    expect(printed).toContain("::warning title=Not checked::1 of 4 checks");
  });

  it("starts nothing for an account no check is left for", async ({ live: { read, step } }) => {
    await step({}, ONE, "pass", "1");
    const second = await step({}, TWO, "pass", "2");

    expect([second.status, second.printed.trim()]).toEqual([0, "Nothing is left for account 2"]);
    expect((await step({}, {}, "result")).status).toBe(0);
    expect(read("output")).toBe("not_checked=0\n");
  });

  it("fails the step of the account at once on a wrong result, and the last step too", async ({ live: { step } }) => {
    expect((await step({ [`${A}|${PLAIN}`]: "wrong" }, ONE, "pass", "1")).status).toBe(1);
    const { status, printed } = await step({}, {}, "result");

    expect(status).toBe(1);
    expect(printed).toContain("::error title=Live Google checks failed::");
  });

  it("fails when no step left a result, or a damaged one", async ({ live: { folder, step } }) => {
    expect((await step({}, {}, "result")).status).toBe(1);
    writeFileSync(join(folder, "live-google.json"), "[");
    expect((await step({}, {}, "result")).status).toBe(1);
  });

  it("writes no address into the summary and hides each guest in the log", async ({ live: { read, step } }) => {
    const { printed } = await step(limited(A, ALL), account(1, A, `${C}, D@Example.invalid`), "pass", "1");
    await step({}, {}, "result");

    expect(printed).toContain(`::add-mask::${C}\n::add-mask::D@Example.invalid\n::add-mask::${D}\n`);
    expect(read("summary")).not.toContain("example.invalid");
  });
});

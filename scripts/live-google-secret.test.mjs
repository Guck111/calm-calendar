import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "live-google-secret.ps1");
const ACCOUNT = `live-secret-test-${process.pid}@example.invalid`;
const OLDER = "com.example.calm.older";
const SIGNED_IN = "com.example.calm.signed-in";
const ACCEPTANCE = "com.example.calm.check";
const ONLY_ACCEPTANCE = `live-secret-acceptance-${process.pid}@example.invalid`;
const TOKEN = `1//fake-token-${process.pid}`;
const target = (identifier, account = ACCOUNT) => `google-refresh-token:${account}.${identifier}`;

const FAKE_GH = `
import { appendFileSync, readFileSync } from "node:fs";
const args = process.argv.slice(2);
const piped = args[0] === "secret" && !args.includes("--body") ? readFileSync(0) : null;
appendFileSync(process.env.FAKE_GH_LOG, JSON.stringify({ args, piped: piped && [...piped] }) + "\\n");
const fail = process.env.FAKE_GH_FAIL;
if (fail && args.join(" ").includes(fail)) {
  console.error("gh: Problems parsing JSON (HTTP 400)");
  process.exit(1);
}
if (args.some((arg) => arg.endsWith("/deployment-branch-policies")) && !args.includes("POST")) console.log(process.env.FAKE_GH_BRANCHES ?? "");
`;

let folder;
beforeAll(() => {
  if (process.platform !== "win32") return;
  folder = mkdtempSync(join(tmpdir(), "live-secret-"));
  writeFileSync(join(folder, "fake-gh.mjs"), FAKE_GH);
  writeFileSync(join(folder, "gh.cmd"), `@node "%~dp0fake-gh.mjs" %*\r\n@exit /b %errorlevel%\r\n`);
  execFileSync("cmdkey", [`/generic:${target(OLDER)}`, "/user:calm", "/pass:1//older-fake-token"]);
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
  execFileSync("cmdkey", [`/generic:${target(SIGNED_IN)}`, "/user:calm", `/pass:${TOKEN}`]);
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
  execFileSync("cmdkey", [`/generic:${target(ACCEPTANCE)}`, "/user:calm", "/pass:1//acceptance-fake-token"]);
  execFileSync("cmdkey", [`/generic:${target(ACCEPTANCE, ONLY_ACCEPTANCE)}`, "/user:calm", "/pass:1//acceptance-fake-token"]);
}, 60_000);
afterAll(() => {
  if (!folder) return;
  for (const identifier of [OLDER, SIGNED_IN, ACCEPTANCE]) spawnSync("cmdkey", [`/delete:${target(identifier)}`]);
  spawnSync("cmdkey", [`/delete:${target(ACCEPTANCE, ONLY_ACCEPTANCE)}`]);
  rmSync(folder, { recursive: true, force: true });
});

const run = ({ account = ACCOUNT, identifier = SIGNED_IN, fail = "", branches = "" } = {}) => {
  const log = join(folder, `gh-${Math.random().toString(36).slice(2)}.log`);
  const command = `$OutputEncoding = [Text.Encoding]::UTF8; $PSNativeCommandUseErrorActionPreference = $true; [cultureinfo]::CurrentCulture = 'fi-FI'; & '${SCRIPT}' -Account '${account}' -Guests 'guest@example.invalid' ${identifier ? `-Identifier '${identifier}'` : ""} -Repo 'owner/repo' -Gh '${join(folder, "gh.cmd")}'`;
  const result = spawnSync("pwsh", ["-NoProfile", "-NonInteractive", "-Command", command], {
    encoding: "utf8",
    env: { ...process.env, FAKE_GH_LOG: log, FAKE_GH_FAIL: fail, FAKE_GH_BRANCHES: branches },
  });
  const calls = existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line)) : [];
  const unwrapped = (result.stdout + result.stderr).replace(/\x1b\[[0-9;]*m/g, "").replace(/\s*\n\s*\|\s*/g, " ");
  return { status: result.status, output: unwrapped, calls };
};
const SUCCESS = "The environment live-google of owner/repo has the sign-in";
const secretsSet = (calls) => calls.filter(({ args }) => args[0] === "secret").map(({ args }) => args[2]);

describe.runIf(process.platform === "win32")("live-google-secret.ps1", { timeout: 60_000 }, () => {
  it("creates the environment from fields, not piped JSON, and hands gh the token without a byte order mark", () => {
    const { status, output, calls } = run();
    expect(status).toBe(0);
    expect(output).toContain(SUCCESS);
    expect(output).toContain(`signing out of ${ACCOUNT} in any build with a client of the release project revokes it`);
    expect(output).not.toContain(TOKEN);
    const put = calls.find(({ args }) => args.includes("PUT")).args;
    expect(put).not.toContain("--input");
    expect(put).toEqual(expect.arrayContaining(["deployment_branch_policy[protected_branches]=false", "deployment_branch_policy[custom_branch_policies]=true"]));
    expect(calls.some(({ args }) => args.includes("POST") && args.includes("name=main"))).toBe(true);
    expect(secretsSet(calls)).toEqual(["CALM_LIVE_REFRESH_TOKEN", "CALM_LIVE_ACCOUNT", "CALM_LIVE_GUESTS"]);
    const piped = Buffer.from(calls.find(({ args }) => args[2] === "CALM_LIVE_REFRESH_TOKEN").piped).toString("utf8");
    expect(piped.trimEnd()).toBe(TOKEN);
  });

  it("runs again over an environment that already lets main in, without adding the branch twice", () => {
    const { status, output, calls } = run({ branches: "main" });
    expect(status).toBe(0);
    expect(output).toContain(SUCCESS);
    expect(calls.some(({ args }) => args.includes("POST"))).toBe(false);
    expect(secretsSet(calls)).toHaveLength(3);
  });

  it("stops at the first failed gh call: no secrets and no success line when the environment cannot be created", () => {
    const { status, output, calls } = run({ fail: "--method PUT" });
    expect(status).not.toBe(0);
    expect(output).toContain("could not create the environment live-google");
    expect(output).not.toContain(SUCCESS);
    expect(secretsSet(calls)).toEqual([]);
  });

  it("reports a secret gh could not set instead of success", () => {
    const { status, output, calls } = run({ fail: "CALM_LIVE_ACCOUNT" });
    expect(status).not.toBe(0);
    expect(output).toContain("could not set CALM_LIVE_ACCOUNT");
    expect(output).not.toContain(SUCCESS);
    expect(secretsSet(calls)).toEqual(["CALM_LIVE_REFRESH_TOKEN", "CALM_LIVE_ACCOUNT"]);
  });

  it("names the builds that do have a sign-in of the account when the given one has none, and calls no gh", () => {
    const { status, output, calls } = run({ identifier: "com.example.calm.other" });
    expect(status).not.toBe(0);
    expect(output).toContain(`No sign-in of ${ACCOUNT} in the build com.example.calm.other`);
    expect(output).toMatch(new RegExp(`${SIGNED_IN} \\(signed in \\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\d UTC\\), ${OLDER} \\(signed in`));
    expect(output).toContain("signing out of the account in any build with a client of the release project revokes the CI token");
    expect(output).not.toContain(TOKEN);
    expect(calls).toEqual([]);
  });

  it("takes the newest sign-in of the account outside the acceptance build when no build is named, and says which", () => {
    const { status, output, calls } = run({ identifier: "" });
    expect(status).toBe(0);
    expect(output).toContain(`using the newest outside the acceptance build, ${SIGNED_IN}`);
    expect(output).toContain(SUCCESS);
    const piped = Buffer.from(calls.find(({ args }) => args[2] === "CALM_LIVE_REFRESH_TOKEN").piped).toString("utf8");
    expect(piped.trimEnd()).toBe(TOKEN);
  });

  it("asks for a build of its own when only the acceptance build has a sign-in of the account, and calls no gh", () => {
    const { status, output, calls } = run({ account: ONLY_ACCEPTANCE, identifier: "" });
    expect(status).not.toBe(0);
    expect(output).toContain(`Only the acceptance build has a sign-in of ${ONLY_ACCEPTANCE}`);
    expect(output).not.toContain("1//acceptance-fake-token");
    expect(calls).toEqual([]);
  });

  it("asks to sign in first when no build on this computer has a sign-in of the account", () => {
    const { status, output, calls } = run({ account: "nobody@example.invalid" });
    expect(status).not.toBe(0);
    expect(output).toContain("No build on this computer has a sign-in of nobody@example.invalid: sign in to it first");
    expect(calls).toEqual([]);
  });
});

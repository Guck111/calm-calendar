import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "live-google-secret.ps1");
const ACCOUNT = `live-secret-test-${process.pid}@example.invalid`;
const OLDER = "com.example.calm.older";
const SIGNED_IN = "com.example.calm.signed-in";
const ACCEPTANCE = "com.example.calm.check";
const ACCEPTANCE_IN_CAPITALS = "com.example.calm.CHECK";
const ONLY_ACCEPTANCE = `live-secret-acceptance-${process.pid}@example.invalid`;
const UPPER_ACCEPTANCE = `live-secret-upper-acceptance-${process.pid}@example.invalid`;
const REVOKED = `live-secret-revoked-${process.pid}@example.invalid`;
const REVOKED_TOKEN = `1//revoked-fake-token-${process.pid}`;
const ACCESS_TOKEN = "ya29.fake-access-token";
const CLIENT = { id: "fake-client.apps.googleusercontent.com", secret: "fake-client-secret" };
const FILE_CLIENT = { id: "file-client.apps.googleusercontent.com", secret: "file-client-secret" };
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

const refreshes = [];
const google = createServer((request, response) => {
  let body = "";
  request.on("data", (chunk) => (body += chunk));
  request.on("end", () => {
    const form = Object.fromEntries(new URLSearchParams(body));
    refreshes.push(form);
    const known = [CLIENT, FILE_CLIENT].some(({ id, secret }) => form.client_id === id && form.client_secret === secret);
    const [status, answer] =
      form.grant_type !== "refresh_token" || !known
        ? [401, { error: "invalid_client" }]
        : form.refresh_token === REVOKED_TOKEN
          ? [400, { error: "invalid_grant", error_description: "Token has been expired or revoked." }]
          : [200, { access_token: ACCESS_TOKEN, expires_in: 3599 }];
    response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(answer));
  });
});

let folder;
let tokenUrl;
beforeAll(async () => {
  if (process.platform !== "win32") return;
  await new Promise((resolve) => google.listen(0, "127.0.0.1", resolve));
  tokenUrl = `http://127.0.0.1:${google.address().port}/token`;
  folder = mkdtempSync(join(tmpdir(), "live-secret-"));
  writeFileSync(join(folder, "fake-gh.mjs"), FAKE_GH);
  writeFileSync(join(folder, "gh.cmd"), `@node "%~dp0fake-gh.mjs" %*\r\n@exit /b %errorlevel%\r\n`);
  execFileSync("cmdkey", [`/generic:${target(OLDER)}`, "/user:calm", "/pass:1//older-fake-token"]);
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
  execFileSync("cmdkey", [`/generic:${target(SIGNED_IN)}`, "/user:calm", `/pass:${TOKEN}`]);
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
  execFileSync("cmdkey", [`/generic:${target(ACCEPTANCE)}`, "/user:calm", "/pass:1//acceptance-fake-token"]);
  execFileSync("cmdkey", [`/generic:${target(ACCEPTANCE, ONLY_ACCEPTANCE)}`, "/user:calm", "/pass:1//acceptance-fake-token"]);
  execFileSync("cmdkey", [`/generic:${target(SIGNED_IN, UPPER_ACCEPTANCE)}`, "/user:calm", `/pass:${TOKEN}`]);
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
  execFileSync("cmdkey", [`/generic:${target(ACCEPTANCE_IN_CAPITALS, UPPER_ACCEPTANCE)}`, "/user:calm", "/pass:1//acceptance-fake-token"]);
  execFileSync("cmdkey", [`/generic:${target(SIGNED_IN, REVOKED)}`, "/user:calm", `/pass:${REVOKED_TOKEN}`]);
  mkdirSync(join(folder, "appdata", SIGNED_IN), { recursive: true });
  writeFileSync(join(folder, "appdata", SIGNED_IN, "google-client.json"), JSON.stringify({ installed: { client_id: FILE_CLIENT.id, client_secret: FILE_CLIENT.secret } }));
}, 60_000);
afterAll(() => {
  google.close();
  if (!folder) return;
  for (const identifier of [OLDER, SIGNED_IN, ACCEPTANCE]) spawnSync("cmdkey", [`/delete:${target(identifier)}`]);
  spawnSync("cmdkey", [`/delete:${target(ACCEPTANCE, ONLY_ACCEPTANCE)}`]);
  spawnSync("cmdkey", [`/delete:${target(SIGNED_IN, REVOKED)}`]);
  for (const identifier of [SIGNED_IN, ACCEPTANCE_IN_CAPITALS]) spawnSync("cmdkey", [`/delete:${target(identifier, UPPER_ACCEPTANCE)}`]);
  rmSync(folder, { recursive: true, force: true });
});

const run = async ({ account = ACCOUNT, identifier = SIGNED_IN, fail = "", branches = "", client = CLIENT, appData, number } = {}) => {
  const log = join(folder, `gh-${Math.random().toString(36).slice(2)}.log`);
  const command = `$OutputEncoding = [Text.Encoding]::UTF8; $PSNativeCommandUseErrorActionPreference = $true; [cultureinfo]::CurrentCulture = 'fi-FI'; & '${SCRIPT}' -Account '${account}' -Guests 'guest@example.invalid' ${identifier ? `-Identifier '${identifier}'` : ""} ${number ? `-Number ${number}` : ""} -Repo 'owner/repo' -Gh '${join(folder, "gh.cmd")}' -TokenUrl '${tokenUrl}'`;
  const env = { ...process.env, FAKE_GH_LOG: log, FAKE_GH_FAIL: fail, FAKE_GH_BRANCHES: branches, ...(appData && { APPDATA: appData }) };
  delete env.CALM_GOOGLE_CLIENT_ID;
  delete env.CALM_GOOGLE_CLIENT_SECRET;
  if (client) Object.assign(env, { CALM_GOOGLE_CLIENT_ID: client.id, CALM_GOOGLE_CLIENT_SECRET: client.secret });
  const child = spawn("pwsh", ["-NoProfile", "-NonInteractive", "-Command", command], { env });
  let printed = "";
  child.stdout.on("data", (chunk) => (printed += chunk));
  child.stderr.on("data", (chunk) => (printed += chunk));
  const status = await new Promise((resolve) => child.on("close", resolve));
  const calls = existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line)) : [];
  const unwrapped = printed.replace(/\x1b\[[0-9;]*m/g, "").replace(/\s*\n\s*\|\s*/g, " ");
  return { status, output: unwrapped, calls };
};
const SUCCESS = "The environment live-google of owner/repo has the sign-in";
const secretsSet = (calls) => calls.filter(({ args }) => args[0] === "secret").map(({ args }) => args[2]);

describe.runIf(process.platform === "win32")("live-google-secret.ps1", { timeout: 60_000 }, () => {
  it("creates the environment from fields, not piped JSON, and hands gh the token without a byte order mark", async () => {
    const { status, output, calls } = await run();
    expect(status).toBe(0);
    expect(output).toContain(SUCCESS);
    expect(output).toContain(`signing out of ${ACCOUNT} in any build with a client of the testing project revokes it`);
    expect(output).not.toContain(TOKEN);
    const put = calls.find(({ args }) => args.includes("PUT")).args;
    expect(put).not.toContain("--input");
    expect(put).toEqual(expect.arrayContaining(["deployment_branch_policy[protected_branches]=false", "deployment_branch_policy[custom_branch_policies]=true"]));
    expect(calls.some(({ args }) => args.includes("POST") && args.includes("name=main"))).toBe(true);
    expect(secretsSet(calls)).toEqual(["CALM_LIVE_REFRESH_TOKEN", "CALM_LIVE_ACCOUNT", "CALM_LIVE_GUESTS"]);
    const piped = Buffer.from(calls.find(({ args }) => args[2] === "CALM_LIVE_REFRESH_TOKEN").piped).toString("utf8");
    expect(piped.trimEnd()).toBe(TOKEN);
    expect(refreshes.at(-1)).toEqual({ grant_type: "refresh_token", refresh_token: TOKEN, client_id: CLIENT.id, client_secret: CLIENT.secret });
    expect(output).not.toContain(ACCESS_TOKEN);
    expect(output).not.toContain(CLIENT.secret);
  });

  it.each([2, 3])("stores the sign-in of test account %i under names of its own and leaves the first account's as they are", async (number) => {
    const { status, output, calls } = await run({ number });
    expect(status).toBe(0);
    expect(output).toContain(SUCCESS);
    expect(secretsSet(calls)).toEqual([`CALM_LIVE_REFRESH_TOKEN_${number}`, `CALM_LIVE_ACCOUNT_${number}`, `CALM_LIVE_GUESTS_${number}`]);
    const piped = Buffer.from(calls.find(({ args }) => args[2] === `CALM_LIVE_REFRESH_TOKEN_${number}`).piped).toString("utf8");
    expect(piped.trimEnd()).toBe(TOKEN);
    expect(output).not.toContain(TOKEN);
  });

  it("refuses an account number the workflow has no step for, and calls no gh", async () => {
    const { status, calls } = await run({ number: 4 });
    expect(status).not.toBe(0);
    expect(calls).toEqual([]);
  });

  it("stores no token Google no longer accepts: it stops before any gh call and asks to sign in again in the build", async () => {
    const { status, output, calls } = await run({ account: REVOKED });
    expect(status).not.toBe(0);
    expect(output).toContain(`Google no longer accepts the sign-in of ${REVOKED} in ${SIGNED_IN} (invalid_grant)`);
    expect(output).toContain(`sign in to ${REVOKED} again in ${SIGNED_IN} and run this script again`);
    expect(output).not.toContain(REVOKED_TOKEN);
    expect(calls).toEqual([]);
  });

  it("stops before any gh call when Google refuses the client, and names Google's error", async () => {
    const { status, output, calls } = await run({ client: { id: "other.apps.googleusercontent.com", secret: "other" } });
    expect(status).not.toBe(0);
    expect(output).toContain(`Google refused to check the sign-in of ${ACCOUNT} in ${SIGNED_IN} (invalid_client)`);
    expect(output).not.toContain(TOKEN);
    expect(calls).toEqual([]);
  });

  it("never checks the sign-in with a client from the build's settings, which may be another project's, and calls no gh", async () => {
    const before = refreshes.length;
    const { status, output, calls } = await run({ client: null, appData: join(folder, "appdata") });
    expect(status).not.toBe(0);
    expect(output).toContain("Set CALM_GOOGLE_CLIENT_ID and CALM_GOOGLE_CLIENT_SECRET to the testing client");
    expect(refreshes.length).toBe(before);
    expect(calls).toEqual([]);
  });

  it("checks the sign-in with the testing client set for the run, not the one in the build's settings", async () => {
    const { status } = await run({ appData: join(folder, "appdata") });
    expect(status).toBe(0);
    expect(refreshes.at(-1)).toMatchObject({ refresh_token: TOKEN, client_id: CLIENT.id, client_secret: CLIENT.secret });
  });

  it("asks for the testing client when none is set to check the sign-in with, and calls no gh", async () => {
    const { status, output, calls } = await run({ client: null });
    expect(status).not.toBe(0);
    expect(output).toContain("Set CALM_GOOGLE_CLIENT_ID and CALM_GOOGLE_CLIENT_SECRET to the testing client, the one the live-google workflow uses");
    expect(calls).toEqual([]);
  });

  it.each([ACCEPTANCE, ACCEPTANCE_IN_CAPITALS])("refuses the acceptance build named as the source of the token, as %s, and calls no gh", async (identifier) => {
    const { status, output, calls } = await run({ identifier });
    expect(status).not.toBe(0);
    expect(output).toContain(`The live checks take the sign-in of a build of their own, not of the acceptance build ${identifier}`);
    expect(output).not.toContain("1//acceptance-fake-token");
    expect(calls).toEqual([]);
  });

  it("runs again over an environment that already lets main in, without adding the branch twice", async () => {
    const { status, output, calls } = await run({ branches: "main" });
    expect(status).toBe(0);
    expect(output).toContain(SUCCESS);
    expect(calls.some(({ args }) => args.includes("POST"))).toBe(false);
    expect(secretsSet(calls)).toHaveLength(3);
  });

  it("stops at the first failed gh call: no secrets and no success line when the environment cannot be created", async () => {
    const { status, output, calls } = await run({ fail: "--method PUT" });
    expect(status).not.toBe(0);
    expect(output).toContain("could not create the environment live-google");
    expect(output).not.toContain(SUCCESS);
    expect(secretsSet(calls)).toEqual([]);
  });

  it("reports a secret gh could not set instead of success", async () => {
    const { status, output, calls } = await run({ fail: "CALM_LIVE_ACCOUNT" });
    expect(status).not.toBe(0);
    expect(output).toContain("could not set CALM_LIVE_ACCOUNT");
    expect(output).not.toContain(SUCCESS);
    expect(secretsSet(calls)).toEqual(["CALM_LIVE_REFRESH_TOKEN", "CALM_LIVE_ACCOUNT"]);
  });

  it("names the builds that do have a sign-in of the account when the given one has none, and calls no gh", async () => {
    const { status, output, calls } = await run({ identifier: "com.example.calm.other" });
    expect(status).not.toBe(0);
    expect(output).toContain(`No sign-in of ${ACCOUNT} in the build com.example.calm.other`);
    expect(output).toMatch(new RegExp(`${SIGNED_IN} \\(signed in \\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\d UTC\\), ${OLDER} \\(signed in`));
    expect(output).toContain("signing out of the account in any build with a client of the testing project revokes the CI token");
    expect(output).not.toContain(TOKEN);
    expect(calls).toEqual([]);
  });

  it("takes the newest sign-in of the account outside the acceptance build when no build is named, and says which", async () => {
    const { status, output, calls } = await run({ identifier: "" });
    expect(status).toBe(0);
    expect(output).toContain(`using the newest outside the acceptance build, ${SIGNED_IN}`);
    expect(output).toContain(SUCCESS);
    const piped = Buffer.from(calls.find(({ args }) => args[2] === "CALM_LIVE_REFRESH_TOKEN").piped).toString("utf8");
    expect(piped.trimEnd()).toBe(TOKEN);
  });

  it("passes over a newer sign-in of the acceptance build stored in capitals when no build is named", async () => {
    const { status, output, calls } = await run({ account: UPPER_ACCEPTANCE, identifier: "" });
    expect(status).toBe(0);
    expect(output).toContain(`using the newest outside the acceptance build, ${SIGNED_IN}`);
    const piped = Buffer.from(calls.find(({ args }) => args[2] === "CALM_LIVE_REFRESH_TOKEN").piped).toString("utf8");
    expect(piped.trimEnd()).toBe(TOKEN);
  });

  it("asks for a build of its own when only the acceptance build has a sign-in of the account, and calls no gh", async () => {
    const { status, output, calls } = await run({ account: ONLY_ACCEPTANCE, identifier: "" });
    expect(status).not.toBe(0);
    expect(output).toContain(`Only the acceptance build has a sign-in of ${ONLY_ACCEPTANCE}`);
    expect(output).toContain(`sign in to ${ONLY_ACCEPTANCE} in the build of the live checks`);
    expect(output).not.toContain("Its sign-out revokes the CI token");
    expect(output).not.toContain("1//acceptance-fake-token");
    expect(calls).toEqual([]);
  });

  it("asks to sign in first when no build on this computer has a sign-in of the account", async () => {
    const { status, output, calls } = await run({ account: "nobody@example.invalid" });
    expect(status).not.toBe(0);
    expect(output).toContain("No build on this computer has a sign-in of nobody@example.invalid: sign in to it first");
    expect(calls).toEqual([]);
  });
});

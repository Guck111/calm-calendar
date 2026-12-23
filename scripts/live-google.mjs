import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** The live checks as one test account after another: what Google limits on one is repeated as the next.
 *    live-google.mjs [vitest arguments]   every account set, then the result
 *    live-google.mjs pass <number>        one account; on GitHub each has a step, so that each sees one token
 *    live-google.mjs result               the result of the passes before
 *  Exit code: 0 all passed, 1 a failure, 2 no failure, but something is not checked */

const ACCOUNTS = [1, 2, 3];
const SETTINGS = ["CALM_LIVE_ACCOUNT", "CALM_LIVE_GUESTS", "CALM_LIVE_REFRESH_TOKEN"];
const CONFIG = "e2e/live/vitest.config.ts";
const VITEST = fileURLToPath(new URL("../node_modules/vitest/vitest.mjs", import.meta.url));

const nameOf = (setting, number) => (number === 1 ? setting : `${setting}_${number}`);
const settingOf = (setting, number) => process.env[nameOf(setting, number)] ?? "";
const addresses = (text) => text.split(",").map((address) => address.trim()).filter(Boolean);

const same = (a) => (b) => a.file === b.file && a.name === b.name;

const outcomeOf = (passes) => {
  const outcome = { passed: [], failed: [], left: [], limited: [], broken: [] };
  passes.forEach(({ account, broken, checks }, i) => {
    const asked = outcome.limited;
    const ran = i ? checks.filter((check) => asked.some(same(check))) : checks;
    const lost = asked.filter((check) => !ran.some(same(check)));
    const having = (result) => ran.filter((check) => check.result === result).map((check) => ({ ...check, account }));
    outcome.passed.push(...having("passed"));
    outcome.failed.push(...having("failed"));
    outcome.left.push(
      ...having("minute").map((check) => ({ ...check, why: `Google refused account ${account} for too many requests a minute; run it again in a few minutes` })),
      ...[...having("not run"), ...lost].map((check) => ({ ...check, why: `did not run as account ${account}` })),
    );
    outcome.limited = having("account");
    if (broken) outcome.broken.push(account);
  });
  const red = outcome.failed.length > 0 || outcome.broken.length > 0 || !passes.length;
  return { ...outcome, red };
};

const settingsFor = (number) => {
  const others = ACCOUNTS.flatMap((n) => SETTINGS.map((setting) => nameOf(setting, n)));
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !others.includes(name)));
  return { ...env, ...Object.fromEntries(SETTINGS.map((setting) => [setting, settingOf(setting, number)])) };
};

const ownGuest = (number) => {
  const account = settingOf("CALM_LIVE_ACCOUNT", number).trim().toLowerCase();
  return Boolean(account) && addresses(settingOf("CALM_LIVE_GUESTS", number).toLowerCase()).includes(account);
};

/** a process of its own: the fence and the sign-in of bridge.ts are set once for the account */
const checksAs = (number, only, args, config) => {
  if (ownGuest(number)) {
    console.error(`${nameOf("CALM_LIVE_GUESTS", number)} names the account itself: give another test account`);
    return { broken: true, checks: [] };
  }
  const folder = mkdtempSync(join(tmpdir(), "live-google-"));
  const report = join(folder, "report.json");
  try {
    const { status } = spawnSync(process.execPath, [VITEST, "run", "-c", config, ...args], {
      stdio: "inherit",
      env: { ...settingsFor(number), CALM_LIVE_REPORT: report, ...(only && { CALM_LIVE_ONLY: JSON.stringify(only.map(({ name }) => name)) }) },
    });
    const { broken, checks } = existsSync(report) ? JSON.parse(readFileSync(report, "utf8")) : { broken: true, checks: [] };
    const unexplained = status !== 0 && checks.every(({ result }) => result === "passed");
    return { broken: broken || unexplained || !checks.length, checks };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
};

/** @returns the passes with one more, or as they were when this account has nothing to do */
const withPass = (passes, number, args, config) => {
  const { limited, red } = outcomeOf(passes);
  if (number !== 1 && (red || !limited.length)) {
    console.log(red ? `Account ${number} is not started: the run has failed` : `Nothing is left for account ${number}`);
    return passes;
  }
  if (number > 1 && !settingOf("CALM_LIVE_ACCOUNT", number)) {
    console.log(`Account ${number} is not set`);
    return passes;
  }
  // GitHub hides a secret only as it is written, and the list of guests is one secret
  const guests = addresses(settingOf("CALM_LIVE_GUESTS", number));
  if (process.env.GITHUB_ACTIONS) for (const guest of new Set(guests.flatMap((g) => [g, g.toLowerCase()]))) console.log(`::add-mask::${guest}`);
  const only = number === 1 ? undefined : limited;
  if (only) console.log(`\nAs account ${number}: ${only.length} that Google limits on the account before\n`);
  return [...passes, { account: number, ...checksAs(number, only, only ? [] : args, config) }];
};

const list = (title, lines) => (lines.length ? [`### ${title}`, "", ...lines.map((line) => `- ${line}`), ""] : []);

const told = (passes) => {
  const { passed, failed, left, limited, broken, red } = outcomeOf(passes);
  const why = red
    ? (account) => `Google limits account ${account}; the run failed and went no further`
    : () => `Google limits every account set here (${passes.map(({ account }) => account).join(", ")})`;
  const notChecked = [...left, ...limited.map((check) => ({ ...check, why: why(check.account) }))];
  const total = passed.length + failed.length + notChecked.length;
  const alsoLimited = ": Google also refused a request of this check for a limit; look first at whether the app hid that refusal";
  const text = [
    "## Live Google checks",
    "",
    `${total} ${total === 1 ? "check" : "checks"}: ${passed.length} passed, ${failed.length} failed, ${notChecked.length} not checked`,
    "",
    ...(passes.length ? [] : ["No account left a result: see the log of the steps before.", ""]),
    ...broken.flatMap((account) => [`Account ${account} could not run its checks: the error is in its log.`, ""]),
    ...list("Failed", failed.map(({ name, account, refused }) => `${name} (account ${account})${refused ? alsoLimited : ""}`)),
    ...list("Not checked", notChecked.map((check) => `${check.name}: ${check.why}`)),
    ...list("Passed", passed.map(({ name, account }) => `${name} (account ${account})`)),
  ].join("\n");
  return { text, total, notChecked: notChecked.length, code: red ? 1 : notChecked.length ? 2 : 0 };
};

const tell = (passes) => {
  const { text, total, notChecked, code } = told(passes);
  console.log(`\n${text}`);
  if (process.env.GITHUB_ACTIONS) {
    if (code === 1) console.log("::error title=Live Google checks failed::a check or an account failed, see the summary of the run");
    if (notChecked) console.log(`::warning title=Not checked::${notChecked} of ${total} checks, see the summary of the run`);
  }
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `not_checked=${notChecked}\n`);
  return code;
};

const saved = (file) => {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return [];
  }
};

export const main = (args, config = CONFIG) => {
  const [command, number] = args;
  if (command !== "pass" && command !== "result") return tell(ACCOUNTS.reduce((passes, n) => withPass(passes, n, args, config), []));
  const file = join(process.env.RUNNER_TEMP ?? tmpdir(), "live-google.json");
  const before = number === "1" ? [] : saved(file);
  if (command === "result") return tell(before);
  const passes = withPass(before, Number(number), [], config);
  writeFileSync(file, JSON.stringify(passes));
  return outcomeOf(passes).red ? 1 : 0;
};

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));

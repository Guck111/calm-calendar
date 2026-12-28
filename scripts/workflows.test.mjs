import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseDocument } from "yaml";
import { describe, expect, it } from "vitest";

const GITHUB = join(dirname(fileURLToPath(import.meta.url)), "..", ".github");
const FILES = readdirSync(GITHUB, { recursive: true })
  .filter((file) => /\.ya?ml$/.test(file))
  .map((file) => file.replaceAll("\\", "/"));
const NOT_PRINTABLE = /[^\t\n\r\x20-\x7E\x85\u{A0}-\u{D7FF}\u{E000}-\u{FFFD}\u{10000}-\u{10FFFF}]/u;

const NAMES_IN_ANY_CASE = [
  "github", "env", "vars", "secrets", "needs", "steps", "matrix", "strategy", "inputs", "job", "jobs", "runner",
  "always", "success", "failure", "cancelled", "contains", "startsWith", "endsWith", "format", "join", "toJSON", "fromJSON", "hashFiles",
].map((name) => name.toLowerCase());
const LITERALS = ["true", "false", "null"];
const unknownNames = (expression) =>
  [...expression.replace(/'(?:[^']|'')*'/g, "''").matchAll(/(?<![\w.-])([A-Za-z_][\w-]*)/g)].map(([, name]) => name).filter((name) => !LITERALS.includes(name) && !NAMES_IN_ANY_CASE.includes(name.toLowerCase()));
const expressionProblems = (text) =>
  text.split("\n").flatMap((line, i) => {
    const at = `line ${i + 1}`;
    const opened = line.split("${{").length - 1;
    const closed = [...line.matchAll(/\$\{\{(.*?)\}\}/g)].map(([, expression]) => expression);
    if (closed.length < opened) return [`${at}: unclosed expression`];
    const condition = line.match(/^\s*(?:- )?if:\s*(?![\s$])(.+)$/)?.[1];
    return [...closed, ...(condition ? [condition] : [])].flatMap(unknownNames).map((name) => `${at}: unknown name ${name}`);
  });

const problemsOf = (text) => {
  const document = parseDocument(text);
  const characters = [...text.matchAll(new RegExp(NOT_PRINTABLE, "gu"))].map(({ index }) => {
    const line = text.slice(0, index).split("\n").length;
    return `line ${line}: character U+${text.codePointAt(index).toString(16).toUpperCase().padStart(4, "0")}`;
  });
  return [...document.errors.map((error) => error.message.split("\n")[0]), ...characters, ...expressionProblems(text)];
};

describe("GitHub configuration files", () => {
  it("covers every workflow and the Dependabot settings", () => {
    expect(FILES).toEqual(expect.arrayContaining(["dependabot.yml", "workflows/ci.yml", "workflows/release.yml"]));
  });

  it.each(FILES)("%s is YAML that GitHub can read", (file) => {
    expect(problemsOf(readFileSync(join(GITHUB, file), "utf8"))).toEqual([]);
  });

  it("finds an unclosed expression and an unknown name in an expression or a condition, reading names as GitHub does, in any case", () => {
    expect(problemsOf("env:\n  A: ${{ env.X }\n")).toEqual(["line 2: unclosed expression"]);
    expect(problemsOf("jobs:\n  a:\n    if: ${{ evn.X == 'y' }}\n")).toEqual(["line 3: unknown name evn"]);
    expect(problemsOf("jobs:\n  a:\n    if: startwith(github.ref, 'refs/tags/v')\n")).toEqual(["line 3: unknown name startwith"]);
    expect(problemsOf("jobs:\n  a:\n    if: STARTSWITH(GitHub.ref, 'refs/tags/v') && toJson(Env) != null\n")).toEqual([]);
    expect(problemsOf("jobs:\n  a:\n    if: ${{ TRUE }}\n")).toEqual(["line 3: unknown name TRUE"]);
    const good = "jobs:\n  a:\n    if: startsWith(github.ref, 'refs/tags/v') || github.ref == 'refs/heads/main'\n    steps:\n      - run: echo ${{ !cancelled() && needs.changes.outputs.app != 'false' }} ${{ matrix.shard }}\n";
    expect(problemsOf(good)).toEqual([]);
  });

  it("finds a broken file and a control character in a comment, which YAML forbids even there", () => {
    expect(problemsOf("on:\n  push:\njobs: [build\n")).not.toEqual([]);
    expect(problemsOf("# Actions \x1A release\non: push\n")).toEqual(["line 1: character U+001A"]);
    expect(problemsOf("# Actions → release\non: push\n")).toEqual([]);
  });

  it("gives each step of the live checks the token and the addresses of one test account at most", () => {
    const live = parseDocument(readFileSync(join(GITHUB, "workflows/live-google.yml"), "utf8")).toJS();
    const secretsOf = (value) => [...JSON.stringify(value).matchAll(/secrets\.(CALM_LIVE_\w+)/g)].map(([, name]) => name);
    const settings = (suffix) => ["CALM_LIVE_ACCOUNT", "CALM_LIVE_GUESTS", "CALM_LIVE_REFRESH_TOKEN"].map((name) => `${name}${suffix}`);
    const steps = live.jobs.live.steps.map(secretsOf).filter((names) => names.length);
    expect(steps).toEqual([settings(""), settings("_2"), settings("_3")]);
    expect(secretsOf(live)).toHaveLength(9);
    expect(live.jobs.live.steps.flatMap(({ env = {} }) => Object.entries(env)).filter(([name, value]) => name.startsWith("CALM_") && value !== `\${{ secrets.${name} }}`)).toEqual([]);
  });

  it("gives the test account's Google token only to the live checks, run on schedule or by hand from main", () => {
    const live = parseDocument(readFileSync(join(GITHUB, "workflows/live-google.yml"), "utf8")).toJS();
    expect(Object.keys(live.on).sort()).toEqual(["schedule", "workflow_dispatch"]);
    const withSecrets = Object.values(live.jobs).filter((job) => job.environment || JSON.stringify(job).includes("secrets."));
    expect(withSecrets.map((job) => [job.environment, job.if])).toEqual([["live-google", "github.ref == 'refs/heads/main'"]]);
    const others = FILES.filter((file) => file !== "workflows/live-google.yml").map((file) => readFileSync(join(GITHUB, file), "utf8"));
    expect(others.filter((text) => text.includes("CALM_LIVE_"))).toEqual([]);
  });
});

describe("live checks Google's limits left not checked", () => {
  const { live, complete } = parseDocument(readFileSync(join(GITHUB, "workflows/live-google.yml"), "utf8")).toJS().jobs;
  const bash = process.platform === "win32" ? "C:\\Program Files\\Git\\bin\\bash.exe" : "bash";
  const passes = (script, env = {}) => spawnSync(bash, ["-e", "-c", script], { env: { ...process.env, ...env } }).status === 0;
  const last = live.steps.at(-1);

  it("reach the job that shows them from the step that counts them", () => {
    expect(live.outputs).toEqual({ not_checked: `\${{ steps.${last.id}.outputs.not_checked }}` });
    expect(last.if).toBe("${{ !cancelled() }}");
    expect([complete.needs, complete.if]).toEqual(["live", undefined]);
    expect(complete.steps[0].env).toEqual({ NOT_CHECKED: "${{ needs.live.outputs.not_checked }}" });
  });

  it("turn that job red, and so does a count that is missing", () => {
    expect(["0", "1", ""].map((count) => passes(complete.steps[0].run, { NOT_CHECKED: count }))).toEqual([true, false, false]);
  });

  it("leave the job of the checks green, which a failure does not", () => {
    const command = "node scripts/live-google.mjs result";
    expect(last.run).toContain(command);
    expect([0, 1, 2].map((code) => passes(last.run.replace(command, `(exit ${code})`)))).toEqual([true, false, true]);
  });
});

describe("the actions of other people", () => {
  it.each(FILES)("%s pins each one by its full commit, with the version in a comment", (file) => {
    const uses = readFileSync(join(GITHUB, file), "utf8").split("\n").filter((line) => /^\s*(- )?uses:/.test(line));
    expect(uses.filter((line) => !/uses: (\.\/|[\w./-]+@[0-9a-f]{40} # \S+)/.test(line))).toEqual([]);
  });
});

describe("the numbers of the README badges", () => {
  const workflow = (name) => parseDocument(readFileSync(join(GITHUB, `workflows/${name}`), "utf8")).toJS();
  const pages = workflow("pages.yml");
  const notOfAPullRequest = "github.event.workflow_run.event != 'pull_request'";

  it("never make the publishing of the site wait for tests", () => {
    expect(Object.keys(pages.jobs).sort()).toEqual(["build", "deploy", "indexnow"]);
    expect(pages.jobs.build.needs).toBeUndefined();
    expect(JSON.stringify(pages.jobs)).not.toContain("npm ");
    expect(pages.on.push.paths).toEqual(["site/**", ".github/workflows/pages.yml"]);
  });

  it("are published again when main has new ones, with read access only", () => {
    expect(pages.on.workflow_run).toEqual({ workflows: ["ci", "mutation"], types: ["completed"], branches: ["main"] });
    expect(pages.jobs.build.permissions).toEqual({ contents: "read", actions: "read", pages: "read" });
  });

  it("are not published by a run of a pull request, which also cancels no publishing", () => {
    expect(pages.jobs.build.if).toBe(notOfAPullRequest);
    expect(pages.concurrency.group).toBe("${{ github.event.workflow_run.event == 'pull_request' && format('pages-skipped-{0}', github.run_id) || 'pages' }}");
  });

  it("count the coverage on main only, and a failure there leaves the checks green", () => {
    const { coverage } = workflow("ci.yml").jobs;
    expect([coverage.if, coverage["continue-on-error"], coverage.permissions]).toEqual(["github.event_name == 'push'", true, { contents: "read" }]);
    expect(coverage["timeout-minutes"]).toBeLessThanOrEqual(20);
    expect(coverage.steps.find((step) => step.with?.name === "badge-coverage")).toBeDefined();
  });

  it("take the mutation score only from a run of main", () => {
    const upload = workflow("mutation.yml").jobs.ts.steps.find((step) => step.with?.name === "badge-mutation");
    expect(upload.if).toContain("github.ref == 'refs/heads/main'");
  });
});

describe("the release", () => {
  it("runs the Rust tests of the tagged commit before it builds the installers", () => {
    const steps = parseDocument(readFileSync(join(GITHUB, "workflows/release.yml"), "utf8")).toJS().jobs.build.steps;
    const rustTests = steps.findIndex((step) => step["working-directory"] === "src-tauri" && step.run === "cargo test --locked");
    expect(rustTests).toBeGreaterThanOrEqual(0);
    expect(rustTests).toBeLessThan(steps.findIndex((step) => step.name === "Build installers"));
    expect(Object.values(steps[rustTests].env).join()).not.toContain("secrets.");
  });

  it("builds the Rust tests without debug info, as CI does", () => {
    const workflow = (name) => parseDocument(readFileSync(join(GITHUB, `workflows/${name}`), "utf8")).toJS();
    const rustTests = workflow("release.yml").jobs.build.steps.find((step) => step.run === "cargo test --locked");
    const { CARGO_PROFILE_DEV_DEBUG, CARGO_PROFILE_TEST_DEBUG } = workflow("ci.yml").env;
    expect(rustTests.env).toMatchObject({ CARGO_PROFILE_DEV_DEBUG, CARGO_PROFILE_TEST_DEBUG });
  });
});

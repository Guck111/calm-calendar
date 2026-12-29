import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { added, compare, grown, lint, listGrowth, listOf, unexplained, violations } from "./lint.mjs";

const LIST = "scripts/lint-old-violations.json";
const ALLOWED = "scripts/allowed-mutants.json";
const COMPLEX = "eslint(complexity): function has a complexity of 21. Maximum allowed is 20.";
const DUE = "typescript(no-non-null-assertion): Forbidden non-null assertion.";
const due = (file, line) => ({ file, line, rule: "typescript(no-non-null-assertion)", message: "Forbidden non-null assertion." });

describe("the list of old violations", () => {
  const old = listOf([due("a.ts", 1), due("a.ts", 5)]);

  it("accepts the same violations on other lines", () => {
    expect(compare([due("a.ts", 30), due("a.ts", 90)], old)).toEqual({ fresh: [], fixed: [] });
  });

  it("does not accept one more, even in a file that has old ones", () => {
    const { fresh, fixed } = compare([due("a.ts", 1), due("a.ts", 5), due("a.ts", 9)], old);
    expect(fresh).toEqual([{ file: "a.ts", what: DUE, listed: 2, lines: [1, 5, 9] }]);
    expect(fixed).toEqual([]);
  });

  it("does not accept another violation in place of a fixed one", () => {
    const cycle = { file: "a.ts", line: 5, rule: "import(no-cycle)", message: "Dependency cycle detected" };
    const { fresh, fixed } = compare([due("a.ts", 1), cycle], old);
    expect(fresh.map(({ what }) => what)).toEqual(["import(no-cycle): Dependency cycle detected"]);
    expect(fixed.map(({ what }) => what)).toEqual([DUE]);
  });

  it("wants a fixed one taken off, also when its file is gone", () => {
    expect(compare([], old).fixed).toEqual([{ file: "a.ts", what: DUE, listed: 2, lines: [] }]);
  });

  const functions = (...sizes) => ({ "a.ts": Object.fromEntries(sizes.map((n) => [COMPLEX.replace("21", n), 1])) });

  it("is updated only with what got better: fewer places, a simpler function, a shorter file", () => {
    expect(added(listOf([due("a.ts", 9)]), old)).toEqual([]);
    expect(added(functions(24, 30), functions(25, 31))).toEqual([]);
    const long = (n) => ({ "a.ts": { [`eslint(max-lines): File has too many lines (${n}).`]: 1 } });
    expect(added(long(600), long(641))).toEqual([]);
    expect(added(long(642), long(641))).toEqual(["a.ts: eslint(max-lines): File has too many lines (642)."]);
    const wide = (n) => ({ "a.ts": { [`eslint(max-params): Function 'f' has too many parameters (${n}). Maximum allowed is 4.`]: 1 } });
    expect(added(wide(6), wide(8))).toEqual([]);
    expect(added(wide(8), wide(6))).toHaveLength(1);
    const deep = (n) => ({ "a.ts": { [`eslint(max-depth): Blocks are nested too deeply (${n}). Maximum allowed is 3.`]: 1 } });
    expect(added(deep(4), deep(5))).toEqual([]);
    expect(added(deep(5), deep(4))).toHaveLength(1);
  });

  it("a violation in another file, another one of the same rule or a more complex function is an added one", () => {
    expect(added(listOf([due("a.ts", 1), due("b.ts", 5)]), old)).toEqual([`b.ts: ${DUE}`]);
    expect(added({ "a.ts": { "react(deps): missing b": 1 } }, { "a.ts": { "react(deps): missing a": 1 } })).toEqual(["a.ts: react(deps): missing b"]);
    expect(added(functions(24, 32), functions(25, 31))).toEqual([`a.ts: ${COMPLEX.replace("21", 32)}`]);
    expect(added(functions(22, 23), functions(45))).toEqual([`a.ts: ${COMPLEX.replace("21", 22)}`]);
  });

  it("with moved code no rule gets more in all the files together", () => {
    expect(grown(listOf([due("a.ts", 1), due("b.ts", 5)]), old)).toEqual([]);
    expect(grown(listOf([due("a.ts", 1), due("a.ts", 5), due("b.ts", 5)]), old)).toEqual(["typescript(no-non-null-assertion)"]);
    expect(grown({ "a.ts": { [COMPLEX]: 1 } }, { "a.ts": { [COMPLEX.replace("21", "25")]: 1 } })).toEqual([]);
    expect(grown({ "a.ts": { [COMPLEX.replace("21", "25")]: 1 } }, { "a.ts": { [COMPLEX]: 1 } })).toEqual(["eslint(complexity)"]);
  });
});

describe("the list next to the one of the base branch", () => {
  let root;
  const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: root, stdio: "pipe" });
  const writeList = (files, nestedTernaries = 0) => {
    mkdirSync(join(root, "scripts"), { recursive: true });
    writeFileSync(join(root, LIST), JSON.stringify({ nestedTernaries, files }));
  };
  const commit = () => {
    git("add", ".");
    git("commit", "-q", "--allow-empty", "-m", "base");
  };

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "lint-base-"));
    git("init", "-q");
  });
  afterEach(() => rmSync(root, { recursive: true }));

  it("may be shorter or name another file, but an entry added by hand fails", () => {
    writeList({ "a.ts": { [DUE]: 2 } }, 3);
    commit();
    expect(listGrowth(root, "HEAD")).toEqual([]);
    writeList({ "a.ts": { [DUE]: 1 }, "b.ts": { [DUE]: 1 } }, 2);
    expect(listGrowth(root, "HEAD")).toEqual([]);
    writeList({ "a.ts": { [DUE]: 2 }, "b.ts": { [DUE]: 1 } }, 3);
    expect(listGrowth(root, "HEAD")).toEqual([`${LIST} allows more than HEAD: typescript(no-non-null-assertion)`]);
    writeList({ "a.ts": { [DUE]: 2 } }, 4);
    expect(listGrowth(root, "HEAD")).toEqual([`${LIST} allows more than HEAD: eslint(no-nested-ternary)`]);
  });

  it("an allowed mutant added by hand, allowed more often or rewritten fails; one taken off, or with another reason, does not", () => {
    const entry = (over) => ({ line: "if (n > 0) return n;", mutator: "EqualityOperator", original: "n > 0", replacement: "n >= 0", times: 1, why: "n is never 0", ...over });
    const allow = (...entries) => writeFileSync(join(root, ALLOWED), JSON.stringify(entries));
    writeList({});
    allow(entry(), entry({ line: "b > 0" }));
    commit();
    allow(entry({ why: "n is at least 1" }));
    expect(listGrowth(root, "HEAD")).toEqual([]);
    for (const more of [{ line: "if (n > 0) return 1;" }, { times: 2 }, { in: "f" }, { replacement: "n < 0" }, { original: "n" }, { mutator: "Regex" }]) {
      allow(entry(more));
      expect(listGrowth(root, "HEAD"), JSON.stringify(more)).toHaveLength(1);
    }
    allow(entry(), entry({ line: "c > 0" }));
    expect(listGrowth(root, "HEAD")).toEqual([`${ALLOWED} allows more than HEAD: EqualityOperator in "c > 0"`]);
  });

  it("the first list of allowed mutants passes, and the other list is still compared", () => {
    writeList({ "a.ts": { [DUE]: 1 } });
    commit();
    writeFileSync(join(root, ALLOWED), JSON.stringify([{ line: "a", mutator: "Regex", original: "a", replacement: "b", times: 1, why: "c" }]));
    expect(listGrowth(root, "HEAD")).toEqual([]);
    writeList({ "a.ts": { [DUE]: 2 } });
    expect(listGrowth(root, "HEAD")).toEqual([`${LIST} allows more than HEAD: typescript(no-non-null-assertion)`]);
  });

  it("passes where the base has no list yet, and fails where the base cannot be read", () => {
    commit();
    writeList({ "a.ts": { [DUE]: 1 } }, 1);
    expect(listGrowth(root, "HEAD")).toEqual([]);
    expect(() => listGrowth(root, "HEAD~1")).toThrow("HEAD~1");
  });

  it("is compared on every pull request, with the commit it is merged into", () => {
    const { steps } = parse(readFileSync(".github/workflows/ci.yml", "utf8")).jobs.checks;
    expect(steps.find(({ uses }) => uses?.startsWith("actions/checkout")).with["fetch-depth"]).toBe(2);
    const step = steps.find(({ run }) => run === "npm run lint -- --base HEAD~1");
    expect(step.if).toBe("github.event_name == 'pull_request' && !contains(github.event.pull_request.labels.*.name, 'more old violations')");
  });
});

it("of the conditions only those on numbers count", () => {
  const found = (message) => ({ code: "typescript(strict-boolean-expressions)", message, filename: "src\\a.ts", labels: [{ span: { line: 3 } }] });
  expect(violations([found("Unexpected nullable number value in conditional."), found("Unexpected object value in conditional.")])).toEqual([
    { file: "src/a.ts", line: 3, rule: "typescript(strict-boolean-expressions)", message: "Unexpected nullable number value in conditional." },
  ]);
});

it("an exception in the code says why", () => {
  // put together here, or the check would find them in this file
  const off = "oxlint-" + "disable-next-line eqeqeq";
  expect(unexplained(`a();\r\n// ${off}\r\n/* ${off} */\r\n{/* ${off} -- */}\r\n// ${off} --`)).toEqual([2, 3, 4, 5]);
  expect(unexplained(`// ${off} -- null and undefined\n{/* ${off} -- both */}\n// ${off.replace("ox", "es")} -- why`)).toEqual([]);
  expect(unexplained(`// ${off.replace("ox", "es")}`)).toEqual([1]);
});

const branches = (n) => Array.from({ length: n }, (_, i) => `  if (x === ${i}) return ${i};`).join("\n");

/** a violation of each kind the project checks, in the smallest code that has it */
const VIOLATIONS = {
  "src/model/floating.ts": ["export const f = () => { Promise.resolve(); };", "typescript(no-floating-promises)"],
  "src/model/misused.ts": ["export const f = () => [1].forEach(async () => { await Promise.resolve(); });", "typescript(no-misused-promises)"],
  "src/model/thenable.ts": ["export const f = async () => { await 1; };", "typescript(await-thenable)"],
  "src/model/any.ts": ["export const f = (x: any): unknown => x;", "typescript(no-explicit-any)"],
  "src/model/switch.ts": ['export const f = (x: "a" | "b") => { switch (x) { case "a": return 1; } return 2; };', "typescript(switch-exhaustiveness-check)"],
  "src/model/deprecated.ts": ["/** @deprecated use another */\nconst old = () => 1;\nexport const f = () => old();", "typescript(no-deprecated)"],
  "src/model/non-null.ts": ["export const f = (x?: string) => x!.length;", "typescript(no-non-null-assertion)"],
  "src/model/zero.ts": ["export const f = (n?: number) => (n ? 1 : 2);", "typescript(strict-boolean-expressions)"],
  "src/model/complex.ts": [`export const f = (x: number) => {\n${branches(20)}\n  return -1;\n};`, "eslint(complexity)"],
  "src/model/long.ts": [Array.from({ length: 501 }, (_, i) => `export const a${i} = ${i};`).join("\n"), "eslint(max-lines)"],
  "src/model/params.ts": ["export const f = (a: number, b: number, c: number, d: number, e: number) => a + b + c + d + e;", "eslint(max-params)"],
  "src/model/deep.ts": ["export const f = (n: number) => { if (n > 1) { if (n > 2) { if (n > 3) { if (n > 4) { return 1; } } } } return 2; };", "eslint(max-depth)"],
  "src/model/cycle-a.ts": ['import { b } from "./cycle-b";\nexport const a = () => b;', "import(no-cycle)"],
  "src/model/cycle-b.ts": ['import { a } from "./cycle-a";\nexport const b = () => a;', "import(no-cycle)"],
  "src/model/alias-cycle-a.ts": ['import { b } from "@/model/alias-cycle-b";\nexport const a = () => b;', "import(no-cycle)"],
  "src/model/alias-cycle-b.ts": ['import { a } from "@/model/alias-cycle-a";\nexport const b = () => a;', "import(no-cycle)"],
  "src/shared/lib/layer.ts": ['import { f } from "@/model/any";\nexport const g = f;', "shared knows nothing of model"],
  "src/shared/lib/lazy-layer.ts": ['export const g = () => import("@/ui/P");', "shared knows nothing of model"],
  "src/model/layer.ts": ['import type { P } from "@/ui/P";\nexport type Q = P;', "model knows nothing of ui"],
  "src/ui/layer.ts": ['export { f } from "@/app/App";', "ui knows nothing of the windows"],
  "src/up.ts": ['export { f } from "./ui/../app/App";', "write @/ for src/"],
  "src/app/up.ts": ['import type { P } from "../ui/P";\nexport type Q = P;', "write @/ for src/"],
  "src/shared/lib/up.ts": ['import { f } from "../../model/any";\nexport const g = f;', "write @/ for src/"],
  "src/model/up.test.ts": ['import { f } from "../app/App";\nexport const g = f;', "write @/ for src/"],
  "src/shared/lib/root.ts": ['import type { P } from "@root/src/ui/P";\nexport type Q = P;', "write @/ for src/"],
  "src/model/mock.test.ts": ['import { vi } from "vitest";\nvi.mock("../app/App", () => ({}));', "write @/ for src/"],
  "src/model/actual.test.ts": ['import { vi } from "vitest";\nexport const real = vi.importActual<object>(\n  "../app/App",\n);', "write @/ for src/"],
  "src/model/typeof.test.ts": ['export type App = typeof import("../app/App");', "write @/ for src/"],
  "src/shared/lib/type.ts": ['export type Q = import("../../ui/P").P;', "write @/ for src/"],
  "e2e/live/mock.test.ts": ['import { vi } from "vitest";\nvi.mock("../../src/app/App", () => ({}));', "write @/ for src/"],
  "e2e/ui/up.ts": ['import { f } from "../../src/app/App";\nexport const g = f;', "write @/ for src/"],
  "src/ui/Conditional.tsx": ["export const C = ({ x }: { x: boolean }) => { if (x) useState(1); return null; };", "react-hooks(rules-of-hooks)"],
  "src/ui/Deps.tsx": ["export const C = ({ x }: { x: number }) => { useEffect(() => { console.log(x); }, []); return null; };", "react-hooks(exhaustive-deps)"],
  "src/ui/Refs.tsx": ["export const C = () => { const r = useRef(1); return <p>{r.current}</p>; };", "react(refs)"],
  "src/ui/Submit.tsx": ["export const C = () => <button>Go</button>;", "react(button-has-type)"],
  "src/ui/Role.tsx": ['export const C = () => <div role="switch" tabIndex={0}>On</div>;', "jsx-a11y(role-has-required-aria-props)"],
  "src/ui/Name.tsx": ['export const C = () => <img src="a.png" />;', "jsx-a11y(alt-text)"],
  "src/ui/Mouse.tsx": ['export const C = () => <p onClick={() => {}}>Open</p>;', "jsx-a11y(click-events-have-key-events)"],
};

describe("the check with the project's settings", () => {
  let root;
  const write = (file, text) => {
    mkdirSync(join(root, dirname(file)), { recursive: true });
    writeFileSync(join(root, file), text);
  };
  const writeList = (files = {}, nestedTernaries = 0) => write(LIST, JSON.stringify({ nestedTernaries, files }));
  const hooks = 'import { useEffect, useRef, useState } from "react";\nexport const used = [useEffect, useRef, useState];\n';

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "lint-"));
    copyFileSync(".oxlintrc.json", join(root, ".oxlintrc.json"));
    write("tsconfig.json", JSON.stringify({ compilerOptions: { target: "ES2022", module: "ESNext", moduleResolution: "bundler", strict: true, jsx: "react-jsx", paths: { "@/*": ["./src/*"] } }, include: ["src"] }));
    write("src/app/App.ts", "export const f = 1;");
    write("src/ui/P.ts", "export type P = 1;");
    writeList();
  });
  afterEach(() => rmSync(root, { recursive: true }));

  it("fails on a new violation of each kind", () => {
    for (const [file, [text]] of Object.entries(VIOLATIONS)) write(file, file.endsWith(".tsx") ? hooks + text : text);
    const problems = lint(root);
    for (const [file, [, rule]] of Object.entries(VIOLATIONS)) {
      expect(problems.filter((p) => p.startsWith(`${file}:`)).join("\n"), file).toContain(rule);
    }
  }, 30_000);

  it("lets a file import from its own folder, from the layers below and, in a test, from any", () => {
    write("src/model/a.ts", 'import { g } from "@/shared/lib/g";\nexport const f = g;');
    write("src/model/b.ts", 'import { f } from "./a";\nexport const h = f;');
    write("src/shared/lib/g.ts", "export const g = 1;");
    write("src/shared/lib/g.test.ts", 'import { f } from "@/app/App";\nexport const h = f;');
    write("e2e/ui/kit.ts", "export const kit = 1;");
    write("src/model/b.test.ts", 'import { vi } from "vitest";\nvi.mock("@/app/App", () => ({}));\nexport const text = \'await vi.importActual("../app/App");\';');
    write("e2e/ui/fake/a.test.ts", 'import { vi } from "vitest";\nvi.mock("../kit", () => ({}));');
    write("e2e/ui/fake/a.ts", 'import { f } from "@/app/App";\nimport { kit } from "../kit";\nexport const all = [f, kit];');
    expect(lint(root)).toEqual([]);
  }, 30_000);

  it("allows four parameters and three levels of nesting", () => {
    write("src/model/a.ts", "export const f = (a: number, b: number, c: number, d: number) => { if (a > 1) { if (b > 2) { if (c > 3) { return d; } } } return 0; };");
    expect(lint(root)).toEqual([]);
  }, 30_000);

  it("allows an old violation, and asks to take it off once it is fixed", () => {
    write("src/model/a.ts", VIOLATIONS["src/model/non-null.ts"][0]);
    writeList({ "src/model/a.ts": { [DUE]: 1 } });
    expect(lint(root)).toEqual([]);
    write("src/model/a.ts", "export const f = (x: string) => x.length;");
    expect(lint(root)).toEqual([`src/model/a.ts: 1 fixed, take it off the list with npm run lint -- --update: ${DUE}`]);
    expect(lint(root, { update: true })).toEqual([]);
    expect(JSON.parse(readFileSync(join(root, LIST), "utf8")).files).toEqual({});
    expect(lint(root)).toEqual([]);
  }, 30_000);

  it("does not put a new violation on the list", () => {
    write("src/model/a.ts", VIOLATIONS["src/model/non-null.ts"][0]);
    const before = readFileSync(join(root, LIST), "utf8");
    expect(lint(root, { update: true })[0]).toBe(`src/model/a.ts: ${DUE}`);
    expect(lint(root, { update: true, moved: true })).toEqual(["The list was not changed, it would allow more of: typescript(no-non-null-assertion)"]);
    expect(readFileSync(join(root, LIST), "utf8")).toBe(before);
  }, 30_000);

  it("takes a violation to another file only when told that the code moved, and shows it", () => {
    write("src/model/new.ts", VIOLATIONS["src/model/non-null.ts"][0]);
    writeList({ "src/model/old.ts": { [DUE]: 1 } });
    const before = readFileSync(join(root, LIST), "utf8");
    const line = `src/model/new.ts: ${DUE}`;
    expect(lint(root, { update: true })).toEqual([`${line}`, "The list was not changed: fix these, or, if the code only moved or the message changed after a partial fix, add --moved"]);
    expect(readFileSync(join(root, LIST), "utf8")).toBe(before);
    const shown = [];
    expect(lint(root, { update: true, moved: true, show: (text) => shown.push(text) })).toEqual([]);
    expect(shown).toEqual([`moved: ${line}`]);
    expect(JSON.parse(readFileSync(join(root, LIST), "utf8")).files).toEqual({ "src/model/new.ts": { [DUE]: 1 } });
  }, 30_000);

  it("fails when there are more nested ternaries than before", () => {
    write("src/model/a.ts", "export const f = (x: number) => (x > 1 ? 1 : x > 0 ? 2 : 3);");
    expect(lint(root).at(-1)).toBe("1 nested ternaries, at most 0 allowed: write the new one without nesting");
    writeList({}, 1);
    expect(lint(root)).toEqual([]);
    writeList({}, 2);
    expect(lint(root)).toEqual(["1 nested ternaries, 2 on the list: npm run lint -- --update"]);
    expect(lint(root, { update: true })).toEqual([]);
    expect(lint(root)).toEqual([]);
  }, 30_000);

  it("fails on an exception without a reason and on one that excepts nothing", () => {
    const off = "oxlint-" + "disable-next-line typescript/no-explicit-any";
    write("src/model/a.ts", `// ${off}\nexport const f = (x: any): unknown => x;\n// ${off} -- not needed\nexport const g = 1;\n`);
    const problems = lint(root);
    expect(problems).toHaveLength(2);
    expect(problems[0]).toBe('src/model/a.ts:1 an exception without a reason: add " -- why" after the rule');
    expect(problems[1]).toMatch(/^src\/model\/a\.ts:3 .*[Uu]nused/);
  }, 30_000);

  it("a file that was too long before the limit neither grows nor keeps room to grow back", () => {
    const lines = (n) => Array.from({ length: n }, (_, i) => `export const a${i} = ${i};\n`).join("\n// a comment\n");
    writeList({ "src/model/a.ts": { "eslint(max-lines): File has too many lines (520).": 1 } });
    write("src/model/a.ts", lines(520));
    expect(lint(root)).toEqual([]);
    write("src/model/a.ts", lines(521));
    expect(lint(root).join("\n")).toContain("File has too many lines (521)");
    expect(lint(root, { update: true })[0]).toContain("File has too many lines (521)");
    write("src/model/a.ts", lines(510));
    expect(lint(root).join("\n")).toContain("--update");
    expect(lint(root, { update: true })).toEqual([]);
    expect(lint(root)).toEqual([]);
  }, 30_000);

  it("says so when oxlint itself fails", () => {
    write(".oxlintrc.json", "{ broken");
    expect(() => lint(root)).toThrow("oxlint gave no report");
  }, 30_000);
});

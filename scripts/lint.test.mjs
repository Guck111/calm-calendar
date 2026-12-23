import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { compare, grown, lint, listOf, unexplained, violations } from "./lint.mjs";

const LIST = "scripts/lint-old-violations.json";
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

  it("lets code move to another file and a function get simpler, but nothing grow", () => {
    expect(grown(listOf([due("a.ts", 1), due("b.ts", 5)]), old)).toEqual([]);
    expect(grown(listOf([due("a.ts", 1), due("a.ts", 5), due("b.ts", 5)]), old)).toEqual(["typescript(no-non-null-assertion)"]);
    expect(grown({ "a.ts": { [COMPLEX]: 1 } }, { "a.ts": { [COMPLEX.replace("21", "25")]: 1 } })).toEqual([]);
    expect(grown({ "a.ts": { [COMPLEX.replace("21", "25")]: 1 } }, { "a.ts": { [COMPLEX]: 1 } })).toEqual(["eslint(complexity)"]);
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
  "src/model/cycle-a.ts": ['import { b } from "./cycle-b";\nexport const a = () => b;', "import(no-cycle)"],
  "src/model/cycle-b.ts": ['import { a } from "./cycle-a";\nexport const b = () => a;', "import(no-cycle)"],
  "src/shared/lib/layer.ts": ['import { f } from "../../model/any";\nexport const g = f;', "eslint(no-restricted-imports)"],
  "src/model/layer.ts": ['import type { P } from "../ui/P";\nexport type Q = P;', "eslint(no-restricted-imports)"],
  "src/ui/layer.ts": ['import { f } from "../app/App";\nexport const g = f;', "eslint(no-restricted-imports)"],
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
    write("tsconfig.json", JSON.stringify({ compilerOptions: { target: "ES2022", module: "ESNext", moduleResolution: "bundler", strict: true, jsx: "react-jsx" }, include: ["src"] }));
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
    expect(lint(root, { update: true })).toEqual(["The list was not changed, it would allow more of: typescript(no-non-null-assertion)"]);
    expect(readFileSync(join(root, LIST), "utf8")).toBe(before);
  }, 30_000);

  it("fails when there are more nested ternaries than before", () => {
    write("src/model/a.ts", "export const f = (x: number) => (x > 1 ? 1 : x > 0 ? 2 : 3);");
    expect(lint(root).at(-1)).toBe("1 nested ternaries, at most 0 allowed: write the new one without nesting");
    writeList({}, 1);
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

  it("a file that was too long before the limit may not grow", () => {
    const { overrides } = JSON.parse(readFileSync(".oxlintrc.json", "utf8").replace(/^\s*\/\/.*$/gm, ""));
    const [file, max] = overrides.flatMap(({ files, rules }) => (rules["eslint/max-lines"]?.[1]?.max ? [[files[0], rules["eslint/max-lines"][1].max]] : []))[0];
    const lines = (n) => Array.from({ length: n }, (_, i) => `export const a${i} = ${i};\n`).join("\n// a comment\n");
    write(file, lines(max));
    expect(lint(root)).toEqual([]);
    write(file, lines(max + 1));
    expect(lint(root).join("\n")).toContain("eslint(max-lines)");
  }, 30_000);

  it("says so when oxlint itself fails", () => {
    write(".oxlintrc.json", "{ broken");
    expect(() => lint(root)).toThrow("oxlint gave no report");
  }, 30_000);
});

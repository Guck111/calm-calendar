import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolveConfig } from "vite";
import { TYPES_FOLDER, writeCssTypes } from "./css-types.mjs";

const PACKAGE = createRequire(import.meta.url).resolve("typescript/package.json");
const TSC = join(PACKAGE, "..", JSON.parse(readFileSync(PACKAGE, "utf8")).bin.tsc);

describe("the types of the CSS modules", () => {
  let root;
  const write = (file, text) => {
    mkdirSync(join(root, file, ".."), { recursive: true });
    writeFileSync(join(root, file), text);
  };
  const generate = async () => writeCssTypes(await resolveConfig({ root, configFile: false, logLevel: "silent" }, "build"));
  /** the project's own tsconfig.json and declarations, on a small src/ */
  const typeErrors = () => spawnSync(process.execPath, [TSC, "--noEmit"], { cwd: root, encoding: "utf8" }).stdout;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "css-types-"));
    for (const file of ["tsconfig.json", "tsconfig.node.json"]) cpSync(file, join(root, file));
    // the project's node_modules by its path: a link to the folder would need rights on Windows
    write("src/vite-env.d.ts", readFileSync("src/vite-env.d.ts", "utf8").replaceAll("vite/types", resolve("node_modules/vite/types").replaceAll("\\", "/")));
    write("src/ui/Title.module.css", ".title { color: red; }\n:global(.outside) .own-name { color: red; }");
    write("src/ui/Card.module.css", '.card { composes: title from "./Title.module.css"; }\n@keyframes rise { to { opacity: 1; } }\n@media (width > 1px) { .picked:hover > .inner { color: red; } }');
  });
  afterEach(() => rmSync(root, { recursive: true }));

  it("a misspelled class is a type error, also one of a neighbor folder, and a class of the file is not", async () => {
    await generate();
    write("src/ui/Card.ts", 'import s from "./Card.module.css";\nexport const all = [s.card, s.picked, s.inner];');
    write("src/app/App.ts", 'import s from "../ui/Title.module.css";\nexport const all = [s.title, s["own-name"]];');
    expect(typeErrors()).toBe("");
    write("src/ui/Card.ts", 'import s from "./Card.module.css";\nexport const all = [s.card,\ns.piked,\ns.outside];');
    write("src/app/App.ts", 'import s from "../ui/Title.module.css";\nexport const a = s.titel;');
    const errors = typeErrors();
    expect(errors).toMatch(/src\/ui\/Card\.ts\(3,3\).*'piked' does not exist/);
    expect(errors).toMatch(/src\/ui\/Card\.ts\(4,3\).*'outside' does not exist/);
    expect(errors).toMatch(/src\/app\/App\.ts\(2,20\).*'titel' does not exist/);
  }, 30_000);

  it("without the generated types the check fails instead of taking any name", () => {
    write("src/ui/Card.ts", 'import s from "./Card.module.css";\nexport const a = s.card;');
    expect(typeErrors()).toMatch(/Card\.ts\(2,20\).*'card' does not exist/);
  }, 30_000);

  it("forgets a CSS file that is gone", async () => {
    await generate();
    rmSync(join(root, "src/ui/Card.module.css"));
    await generate();
    expect(readdirSync(join(root, TYPES_FOLDER), { recursive: true }).filter((file) => file.endsWith(".ts"))).toEqual([join("src", "ui", "Title.module.css.d.ts")]);
  });
});

it("the types are made by the installation of the packages and before every build", () => {
  const { scripts } = JSON.parse(readFileSync("package.json", "utf8"));
  expect(scripts.prepare).toBe("node scripts/css-types.mjs");
  for (const name of ["build", "build:e2e", "typecheck"]) expect(scripts[name], name).toMatch(/^node scripts\/css-types\.mjs && tsc\b/);
});

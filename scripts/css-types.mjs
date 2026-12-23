// The class names of every src/**/*.module.css as types, so that a misspelled `s.pikced` is a type error.
// The names come from Vite itself. The files go to .css-types/, which is not in git; "rootDirs" and "paths" in
// tsconfig.json lay that folder over src/. Runs on npm ci, before a build, in npm run typecheck and, while
// npm run dev is on, at every change of a CSS module.
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { preprocessCSS, resolveConfig } from "vite";

export const TYPES_FOLDER = ".css-types";

/** `config`: the resolved configuration of Vite */
export async function writeCssTypes(config) {
  const files = readdirSync(join(config.root, "src"), { recursive: true }).filter((file) => file.endsWith(".module.css"));
  const types = await Promise.all(
    files.map(async (file) => {
      const path = join(config.root, "src", file);
      const { modules } = await preprocessCSS(readFileSync(path, "utf8"), path, config);
      const names = Object.keys(modules).map((name) => `  readonly ${JSON.stringify(name)}: string;\n`);
      return [`${file}.d.ts`, `declare const classes: {\n${names.join("")}};\nexport default classes;\n`];
    }),
  );
  const folder = join(config.root, TYPES_FOLDER, "src");
  mkdirSync(folder, { recursive: true });
  // only what changed: a type check may be reading the folder right now
  const written = readdirSync(folder, { recursive: true }).filter((file) => file.endsWith(".d.ts"));
  for (const file of written) if (!types.some(([name]) => name === file)) rmSync(join(folder, file));
  for (const [file, text] of types) {
    const path = join(folder, file);
    if (written.includes(file) && readFileSync(path, "utf8") === text) continue;
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  }
}

// without the project's configuration: it imports this very file, and nothing in it is about the names of classes
if (process.argv[1]?.endsWith("css-types.mjs")) await writeCssTypes(await resolveConfig({ configFile: false, logLevel: "warn" }, "build"));

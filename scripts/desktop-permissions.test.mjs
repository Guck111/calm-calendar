// @vitest-environment jsdom
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { clearMocks, mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { afterEach, beforeEach, expect, it } from "vitest";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const json = (path) => JSON.parse(readFileSync(join(ROOT, "src-tauri", path), "utf8"));
const { app: { security }, identifier } = json("tauri.conf.json");
const grants = readdirSync(join(ROOT, "src-tauri", "capabilities")).map((file) => json("capabilities/" + file));
const windows = ["main", "widget", "settings", "agenda", "alert", "quick"];

it("enables only the reviewed local capabilities", () => {
  expect(security.capabilities?.toSorted()).toEqual(grants.map((grant) => grant.identifier).sort());
  for (const grant of grants) {
    expect(grant.remote).toBeUndefined();
    expect(grant.webviews).toBeUndefined();
    expect(grant.local).not.toBe(false);
    expect(grant.windows.every((name) => windows.includes(name))).toBe(true);
  }
});

const SRC = join(ROOT, "src");
const ENTRY = join(SRC, "main.tsx");
const WINDOW_CODE = {
  main: "app/App.tsx",
  widget: "widget/Widget.tsx",
  settings: "settings/SettingsWindow.tsx",
  agenda: "agenda/AgendaWindow.tsx",
  alert: "alert/AlertWindow.tsx",
  quick: "quick/QuickWindow.tsx",
};
const SCOPES = { "opener:allow-open-url": ["opener:allow-default-urls"] };

const sourceOf = (file) => readFileSync(file, "utf8");
const isFile = (path) => existsSync(path) && statSync(path).isFile();
const localImports = (file) =>
  [...sourceOf(file).matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)["'](\.[^"'?]+)["']/g)]
    .map(([, path]) => ["", ".ts", ".tsx", "/index.ts", "/index.tsx"].map((end) => resolve(dirname(file), path + end)).find(isFile))
    .filter((path) => path && /\.tsx?$/.test(path));
const reached = (from, stop = new Set()) => {
  const seen = new Set();
  const next = [from];
  while (next.length) {
    const file = next.pop();
    if (seen.has(file) || stop.has(file)) continue;
    seen.add(file);
    next.push(...localImports(file));
  }
  return seen;
};
const windowFiles = new Set(Object.values(WINDOW_CODE).map((file) => join(SRC, file)));
const startup = reached(ENTRY, windowFiles);
const codeOf = (name) => new Set([...startup, ...reached(join(SRC, WINDOW_CODE[name]))]);

const tauriImports = (text) => {
  const lists = [
    ...[...text.matchAll(/import\s*\{([^{}]*)\}\s*from\s*["'](@tauri-apps\/[^"']+)["']/g)].map(([, names, module]) => [module, names]),
    ...[...text.matchAll(/\{([^{}]*)\}\s*=\s*await\s+import\(\s*["'](@tauri-apps\/[^"']+)["']\s*\)/g)].map(([, names, module]) => [module, names]),
    ...[...text.matchAll(/import\(\s*["'](@tauri-apps\/[^"']+)["']\s*\)\.then\(\s*\(\s*\{([^{}]*)\}/g)].map(([, module, names]) => [module, names]),
  ];
  return lists.flatMap(([module, names]) =>
    names
      .split(",")
      .map((name) => name.trim().replace(/^type\s+/, ""))
      .filter(Boolean)
      .map((name) => {
        const [exported, local = exported] = name.split(/\s+as\s+/);
        return [module, exported, local];
      }),
  );
};

let commands = [];
beforeEach(() => {
  mockWindows("main");
  mockIPC((command) => {
    commands.push(command);
    return 1;
  });
});
afterEach(() => clearMocks());

const commandsOf = async (call) => {
  commands = [];
  const result = await Promise.resolve().then(call).catch(() => undefined);
  if (typeof result === "function") await Promise.resolve().then(result).catch(() => undefined);
  return commands;
};

const calls = (text, callee) => new RegExp(`${callee}\\s*(?:<[^<>()]*>)?\\(`).test(text);
const isClass = (value) => /^class\b/.test(Function.prototype.toString.call(value));
const methodsOf = (object) => {
  const methods = new Set();
  for (let proto = Object.getPrototypeOf(object); proto && proto !== Object.prototype; proto = Object.getPrototypeOf(proto)) {
    for (const method of Object.getOwnPropertyNames(proto)) if (method !== "constructor") methods.add(method);
  }
  return methods;
};
const permissionsOf = (module, command) => {
  const [plugin, name] = command.replace(/^plugin:/, "").split("|");
  const permission = `${module.startsWith("@tauri-apps/api/") ? "core:" : ""}${plugin}:allow-${name.replaceAll("_", "-")}`;
  return [permission, ...(SCOPES[permission] ?? [])];
};

const neededBy = async (texts) => {
  const needed = new Set();
  const take = (module, commands) => {
    const pluginCommands = commands.filter((command) => String(command).startsWith("plugin:"));
    for (const command of pluginCommands) for (const permission of permissionsOf(module, command)) needed.add(permission);
  };
  const windowMethods = new Map();
  for (const text of texts) {
    expect(text).not.toMatch(/import\s*\*\s*as\s+\w+\s+from\s*["']@tauri-apps\//);
    if (text.includes("@tauri-apps/")) expect(tauriImports(text).length).toBeGreaterThan(0);
    for (const [module, name, local] of tauriImports(text)) {
      const value = (await import(module))[name];
      if (typeof value !== "function" || isClass(value) || !calls(text, `\\b${local}`)) continue;
      const made = value();
      if (!(made instanceof Promise)) {
        for (const method of methodsOf(made)) windowMethods.set(method, [module, value]);
        continue;
      }
      await made.catch(() => {});
      const direct = await commandsOf(() => value());
      expect(direct.length, name).toBeGreaterThan(0);
      take(module, direct);
    }
  }
  for (const [method, [module, factory]] of windowMethods) {
    if (!texts.some((text) => calls(text, `(?<!\\bt\\.[\\w.]*)\\.${method}`))) continue;
    const called = await commandsOf(() => factory()[method]());
    expect(called.length, method).toBeGreaterThan(0);
    take(module, called);
  }
  return [...needed].sort();
};

const neededByWindow = (name) => neededBy([...codeOf(name)].map(sourceOf));

it.each(windows)("gives %s exactly the permissions of the Tauri calls its code makes", async (name) => {
  const granted = grants.filter((grant) => grant.windows.includes(name)).flatMap((grant) => grant.permissions);
  expect(await neededByWindow(name)).toEqual(granted.sort());
});

it("finds a window method called in a helper the window is passed to, under any import name, but not a text of the dictionary", async () => {
  const window = 'import { getCurrentWindow as current } from "@tauri-apps/api/window";\nconst win = current();\nvoid heightOf(win);';
  const helper = "export const heightOf = (w) => w.innerSize();\nexport const label = () => t.update.title(1);";
  expect(await neededBy([window, helper])).toEqual(["core:window:allow-inner-size"]);
  await expect(neededBy(['import * as tauri from "@tauri-apps/api/window";\nimport { emit } from "@tauri-apps/api/event";'])).rejects.toThrow();
});

it("reads the Tauri calls of a window from its code: the widget resizes and moves its own window", async () => {
  const widget = await neededByWindow("widget");
  expect(widget).toEqual(expect.arrayContaining(["core:window:allow-set-size", "core:window:allow-set-position", "core:window:allow-current-monitor"]));
  expect(Object.keys(WINDOW_CODE).sort()).toEqual([...windows].sort());
});

it("limits connections to local IPC and keeps pages, forms and scripts local", () => {
  const directives = Object.fromEntries(security.csp.split(";").map((line) => {
    const [name, ...sources] = line.trim().split(/\s+/);
    return [name, sources];
  }));
  expect(directives["connect-src"]).toEqual(["ipc:", "http://ipc.localhost"]);
  expect(directives["default-src"]).toEqual(["'self'"]);
  expect(directives["script-src"]).toEqual(["'self'"]);
  for (const key of ["base-uri", "object-src", "frame-src", "form-action"]) expect(directives[key]).toEqual(["'none'"]);
});

it("keeps development and test profiles separate without overriding the release policy", () => {
  for (const profile of ["dev", "e2e"]) {
    const config = json(`tauri.${profile}.conf.json`);
    expect(config.identifier).toBe(identifier + "." + profile);
    expect(config.app?.security).toBeUndefined();
  }
});

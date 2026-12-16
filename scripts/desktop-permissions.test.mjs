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
    names.split(",").map((name) => name.trim().replace(/^type\s+/, "").split(/\s+as\s+/)[0]).filter(Boolean).map((name) => [module, name]),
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

const commandsIn = async (text) => {
  const found = [];
  for (const [module, name] of tauriImports(text)) {
    const value = (await import(module))[name];
    if (typeof value !== "function" || isClass(value) || !calls(text, `\\b${name}`)) continue;
    const made = value();
    if (made instanceof Promise) {
      await made.catch(() => {});
      const direct = await commandsOf(() => value());
      expect(direct.length, name).toBeGreaterThan(0);
      found.push(...direct.map((command) => [module, command]));
      continue;
    }
    for (const method of methodsOf(made)) {
      if (!calls(text, `\\.${method}`)) continue;
      const called = await commandsOf(() => value()[method]());
      expect(called.length, `${name}().${method}`).toBeGreaterThan(0);
      found.push(...called.map((command) => [module, command]));
    }
  }
  return found;
};

const neededBy = async (files) => {
  const needed = new Set();
  for (const file of files) {
    const text = sourceOf(file);
    if (text.includes("@tauri-apps/")) expect(tauriImports(text).length, file).toBeGreaterThan(0);
    for (const [module, command] of await commandsIn(text)) for (const permission of permissionsOf(module, command)) needed.add(permission);
  }
  return [...needed].sort();
};

it.each(windows)("gives %s exactly the permissions of the Tauri calls its code makes", async (name) => {
  const granted = grants.filter((grant) => grant.windows.includes(name)).flatMap((grant) => grant.permissions);
  expect(await neededBy(codeOf(name))).toEqual(granted.sort());
});

it("reads the Tauri calls of a window from its code: the widget resizes and moves its own window", async () => {
  const widget = await neededBy(codeOf("widget"));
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

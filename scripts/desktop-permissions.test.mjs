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
  [...sourceOf(file).matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)["']((?:\.|@\/)[^"'?]+)["']/g)]
    .map(([, path]) => ["", ".ts", ".tsx", "/index.ts", "/index.tsx"].map((end) => (path.startsWith("@/") ? join(SRC, path.slice(2) + end) : resolve(dirname(file), path + end))).find(isFile))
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

const TAURI_IMPORT = /(?:\bfrom\s*|\bimport\s*\(\s*)["']@tauri-apps\//g;
const tauriImports = (text) => {
  const lists = [
    ...[...text.matchAll(/import\s+(?:type\s+)?\{([^{}]*)\}\s*from\s*["'](@tauri-apps\/[^"']+)["']/g)].map(([, names, module]) => [module, names]),
    ...[...text.matchAll(/\{([^{}]*)\}\s*=\s*await\s+import\(\s*["'](@tauri-apps\/[^"']+)["']\s*\)/g)].map(([, names, module]) => [module, names]),
    ...[...text.matchAll(/import\(\s*["'](@tauri-apps\/[^"']+)["']\s*\)\.then\(\s*\(\s*\{([^{}]*)\}/g)].map(([, module, names]) => [module, names]),
  ];
  expect(lists.length, "every import from Tauri names what it takes").toBe(text.match(TAURI_IMPORT)?.length ?? 0);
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
const CORE_PLUGINS = ["app", "event", "image", "menu", "path", "resources", "tray", "webview", "window"];
const permissionsOf = (command) => {
  const [plugin, name] = command.replace(/^plugin:/, "").split("|");
  const permission = `${CORE_PLUGINS.includes(plugin) ? "core:" : ""}${plugin}:allow-${name.replaceAll("_", "-")}`;
  return [permission, ...(SCOPES[permission] ?? [])];
};

const placesOf = async (sources) => {
  const places = new Map();
  const take = (place, commands) => {
    for (const command of commands.filter((command) => String(command).startsWith("plugin:"))) {
      for (const permission of permissionsOf(command)) places.set(permission, [...(places.get(permission) ?? []), place]);
    }
  };
  const windowMethods = new Map();
  for (const [place, text] of sources) {
    for (const [, command] of text.matchAll(/["'`](plugin:[\w-]+\|[\w-]+)["'`]/g)) take(place, [command]);
    for (const [module, name, local] of tauriImports(text)) {
      const value = (await import(module))[name];
      if (typeof value !== "function") continue;
      if (isClass(value)) {
        if (new RegExp(`\\bnew\\s+${local}\\s*\\(`).test(text)) take(place, await commandsOf(() => new value("x")));
        for (const method of Object.getOwnPropertyNames(value).filter((key) => typeof value[key] === "function")) {
          if (calls(text, `\\b${local}\\.${method}`)) take(place, await commandsOf(() => value[method]("main")));
        }
        continue;
      }
      if (!calls(text, `\\b${local}`)) continue;
      const made = value();
      if (!(made instanceof Promise)) {
        for (const method of methodsOf(made)) windowMethods.set(method, value);
        continue;
      }
      await made.catch(() => {});
      const direct = await commandsOf(() => value());
      expect(direct.length, name).toBeGreaterThan(0);
      take(place, direct);
    }
  }
  for (const [method, factory] of windowMethods) {
    const callers = sources.filter(([, text]) => calls(text, `(?<!\\bt\\.[\\w.]*)\\.${method}`));
    if (!callers.length) continue;
    const called = await commandsOf(() => factory()[method]());
    expect(called.length, method).toBeGreaterThan(0);
    for (const [place] of callers) take(`${place} .${method}()`, called);
  }
  return places;
};

const neededBy = async (texts) => [...(await placesOf(texts.map((text, i) => [String(i), text]))).keys()].sort();
const placesInWindow = (name) => placesOf([...codeOf(name)].map((file) => [file.slice(SRC.length + 1).replaceAll("\\", "/"), sourceOf(file)]));
const neededByWindow = async (name) => [...(await placesInWindow(name)).keys()].sort();

it.each(windows)("gives %s exactly the permissions of the Tauri calls its code makes", async (name) => {
  const granted = grants.filter((grant) => grant.windows.includes(name)).flatMap((grant) => grant.permissions);
  const places = await placesInWindow(name);
  const ungranted = [...places].filter(([permission]) => !granted.includes(permission)).map(([permission, where]) => `${permission}: ${where.join(", ")}`);
  expect(ungranted, "calls that need a permission the window lacks; a call on something that is not a window needs none").toEqual([]);
  expect([...places.keys()].sort()).toEqual(granted.sort());
});

it("finds a window method called in a helper the window is passed to, under any import name, but not a text of the dictionary", async () => {
  const window = 'import { getCurrentWindow as current } from "@tauri-apps/api/window";\nconst win = current();\nvoid heightOf(win);';
  const helper = "export const heightOf = (w) => w.innerSize();\nexport const label = () => t.update.title(1);";
  expect(await neededBy([window, helper])).toEqual(["core:window:allow-inner-size"]);
  await expect(neededBy(['import * as tauri from "@tauri-apps/api/window";\nimport { emit } from "@tauri-apps/api/event";'])).rejects.toThrow();
});

it("finds static window methods, new windows, plugin commands named as text and refuses a Tauri module kept whole", async () => {
  const lookup = 'import { Window } from "@tauri-apps/api/window";\nvoid Window.getByLabel("main");';
  expect(await neededBy([lookup])).toEqual(["core:window:allow-get-all-windows"]);
  const created = 'import { WebviewWindow } from "@tauri-apps/api/webviewWindow";\nnew WebviewWindow("x");';
  expect(await neededBy([created])).toEqual(["core:webview:allow-create-webview-window"]);
  const typed = 'import type { Window } from "@tauri-apps/api/window";\nexport const sizeOf = (w: Window) => w.label;';
  expect(await neededBy([typed])).toEqual([]);
  expect(await neededBy(['invoke("plugin:window|inner_size");', "invoke('plugin:opener|open_path');"])).toEqual(["core:window:allow-inner-size", "opener:allow-open-path"]);
  const whole = 'import { emit } from "@tauri-apps/api/event";\nconst m = await import("@tauri-apps/api/app");\nvoid m.getVersion();';
  await expect(neededBy([whole])).rejects.toThrow();
});

const builtWindows = (sources) => {
  const code = sources.map((source) => source.replace(/#\[cfg\(test\)\]\r?\nmod tests\b[\s\S]*$/, "")).join("\n");
  const constants = Object.fromEntries([...code.matchAll(/const (\w+): &str = "([^"]+)";/g)].map(([, name, value]) => [name, value]));
  const built = [...code.matchAll(/WebviewWindowBuilder::new\(\s*[^,()]+,\s*(?:"([\w-]+)"|(?:[\w:]+::)?(\w+)),\s*(?:tauri::)?WebviewUrl::App\((?:format!\()?"index\.html\?window=([\w-]+)(?:\{\w+\})?"/g)]
    .map(([, text, name, query]) => ({ label: text ?? constants[name], query }));
  const calls = code.split("WebviewWindowBuilder::new(").length - 1;
  if (built.length !== calls) throw new Error(`${calls - built.length} of ${calls} WebviewWindowBuilder::new calls do not open index.html?window= under a label this test can read`);
  return built;
};

it("reads every window the Rust code builds outside its tests, under a constant or a text label", () => {
  const constant = 'const NOTES: &str = "notes";\ntauri::WebviewWindowBuilder::new(&app, crate::NOTES, tauri::WebviewUrl::App("index.html?window=notes".into()));';
  const text = 'WebviewWindowBuilder::new(app, "notes", WebviewUrl::App("index.html?window=notes".into()))';
  const added = 'WebviewWindowBuilder::new(app, "notes", WebviewUrl::App(format!("index.html?window=notes{page}").into()))';
  const test = '#[cfg(test)]\nmod tests {\n    WebviewWindowBuilder::new(&app, MAIN, Default::default());\n}';
  expect(builtWindows([constant, text, added, test])).toEqual([{ label: "notes", query: "notes" }, { label: "notes", query: "notes" }, { label: "notes", query: "notes" }]);
  expect(() => builtWindows(['WebviewWindowBuilder::new(app, label(), WebviewUrl::App(page.into()))'])).toThrow("1 of 1");
});

it("knows every window the app opens, from its config and its Rust code, each with its own code", () => {
  const rust = readdirSync(join(ROOT, "src-tauri", "src"), { recursive: true })
    .filter((file) => file.endsWith(".rs"))
    .map((file) => readFileSync(join(ROOT, "src-tauri", "src", file), "utf8"));
  const built = builtWindows(rust);
  expect(built.length).toBeGreaterThan(0);
  for (const { label, query } of built) expect(label, query).toBe(query);
  const configured = json("tauri.conf.json").app.windows.map((window) => window.label);
  const opened = [...new Set([...configured, ...built.map(({ query }) => query)])].sort();
  expect(opened).toEqual([...windows].sort());
  const entry = sourceOf(ENTRY);
  for (const name of windows.filter((name) => name !== "main")) expect(entry, name).toContain(`kind === "${name}"`);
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
  expect(directives["img-src"]).toEqual(["'self'", "data:"]);
});

it("keeps development and test profiles separate without overriding the release policy", () => {
  for (const profile of ["dev", "e2e"]) {
    const config = json(`tauri.${profile}.conf.json`);
    expect(config.identifier).toBe(identifier + "." + profile);
    expect(config.app?.security).toBeUndefined();
  }
});

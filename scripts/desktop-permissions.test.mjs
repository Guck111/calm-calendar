import { readFileSync, readdirSync } from "node:fs";
import { expect, it } from "vitest";

const root = new URL("../src-tauri/", import.meta.url);
const json = (path) => JSON.parse(readFileSync(new URL(path, root), "utf8"));
const { app: { security }, identifier } = json("tauri.conf.json");
const grants = readdirSync(new URL("capabilities/", root)).map((file) => json("capabilities/" + file));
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

it.each(windows)("limits %s to the plugin calls it uses", (name) => {
  const permissions = grants.filter((grant) => grant.windows.includes(name)).flatMap((grant) => grant.permissions);
  const expected = ["core:event:allow-listen", "core:event:allow-unlisten", "core:event:allow-emit", "core:window:allow-set-theme"];
  if (name !== "quick") expected.push("opener:allow-open-url", "opener:allow-default-urls");
  if (["settings", "widget", "alert"].includes(name)) expected.push("core:window:allow-start-dragging");
  if (["widget", "alert"].includes(name)) expected.push("core:window:allow-set-size");
  if (name === "widget") {
    for (const op of ["set-position", "outer-position", "outer-size", "scale-factor", "current-monitor"]) {
      expected.push("core:window:allow-" + op);
    }
  }
  expect(permissions.sort()).toEqual(expected.sort());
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

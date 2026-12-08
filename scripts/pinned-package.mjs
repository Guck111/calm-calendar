// One package of package-lock.json with a lock file of its own, so that npm ci installs it checked against the hashes
// of ours without the rest: the job that signs the updater installers runs the Tauri CLI and nothing else.
// node scripts/pinned-package.mjs package-lock.json @tauri-apps/cli <folder>
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** the package and the optional ones named after it, which hold its binary for each platform */
export const pinned = (lock, name) => {
  const own = `node_modules/${name}`;
  const pinnedVersion = lock.packages[own]?.version;
  if (!pinnedVersion) throw new Error(`package-lock.json has no ${name}`);
  const devDependencies = { [name]: pinnedVersion };
  const packages = Object.fromEntries(
    Object.entries(lock.packages).filter(([path]) => path === own || path.startsWith(`${own}-`)),
  );
  return {
    manifest: { private: true, devDependencies },
    lock: { lockfileVersion: 3, requires: true, packages: { "": { devDependencies }, ...packages } },
  };
};

export const writePinned = (lock, name, dir) => {
  const { manifest, lock: alone } = pinned(lock, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify(manifest, null, 2));
  writeFileSync(join(dir, "package-lock.json"), JSON.stringify(alone, null, 2));
};

if (process.argv[1]?.endsWith("pinned-package.mjs")) {
  const [lockFile, name, dir] = process.argv.slice(2);
  writePinned(JSON.parse(readFileSync(lockFile, "utf8")), name, dir);
}

// latest.json for the updater of the GitHub installer builds (src-tauri/src/updater.rs), attached to the release.
// Each install gets the installer of its own kind; one of unknown kind gets the per-user NSIS installer.
// node scripts/updater-manifest.mjs 0.20.0 release-notes.md > latest.json
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const RELEASES = "https://github.com/Guck111/calm-calendar/releases/download";

/** GitHub stores a release file with dots in place of spaces */
const assetUrl = (version, name) => `${RELEASES}/v${version}/${name.replaceAll(" ", ".")}`;

export const manifestFor = ({ version, notes, date, nsis, msi }) => {
  const platform = ({ name, signature }) => ({ url: assetUrl(version, name), signature });
  return {
    version,
    notes,
    pub_date: date.toISOString(),
    platforms: {
      "windows-x86_64": platform(nsis),
      "windows-x86_64-nsis": platform(nsis),
      "windows-x86_64-msi": platform(msi),
    },
  };
};

const signedInstaller = (dir, kind, version) => {
  const folder = join(dir, kind);
  const name = existsSync(folder)
    ? readdirSync(folder).find((file) => file.includes(`_${version}_`) && !file.endsWith(".sig") && existsSync(join(folder, `${file}.sig`)))
    : undefined;
  if (!name) throw new Error(`no signed ${kind} installer of ${version}`);
  return { name, signature: readFileSync(join(folder, `${name}.sig`), "utf8").trim() };
};

/** dir: src-tauri/target/release/bundle */
export const readBundles = (dir, version) => ({
  nsis: signedInstaller(dir, "nsis", version),
  msi: signedInstaller(dir, "msi", version),
});

if (process.argv[1]?.endsWith("updater-manifest.mjs")) {
  const version = (process.argv[2] ?? "").replace(/^v/, "");
  const notes = readFileSync(process.argv[3], "utf8").trim();
  const bundle = fileURLToPath(new URL("../src-tauri/target/release/bundle", import.meta.url));
  const manifest = manifestFor({ version, notes, date: new Date(), ...readBundles(bundle, version) });
  console.log(JSON.stringify(manifest, null, 2));
}

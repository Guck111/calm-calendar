// latest.json for the updater of the GitHub installer builds (src-tauri/src/updater.rs), attached to the release.
// Each install gets the installer of its own kind; one of unknown kind gets the per-user NSIS installer.
// node scripts/updater-manifest.mjs 0.20.0 release-notes.md > latest.json
import { createHash, createPublicKey, verify } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const REPOSITORY = "https://github.com/Guck111/calm-calendar";
/** the name the release workflow uploads the manifest under, which the installed apps ask for */
export const MANIFEST = "latest.json";
const RELEASES = `${REPOSITORY}/releases/download`;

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

/** a minisign file in base64, as `tauri signer` writes it: its lines */
const minisignLines = (base64) => Buffer.from(base64, "base64").toString("utf8").split("\n");

/** Ed25519 key of a minisign public key: two bytes of algorithm, eight of key id, then the key */
const verifyingKey = (publicKey) =>
  createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: Buffer.from(minisignLines(publicKey)[1], "base64").subarray(10).toString("base64url") }, format: "jwk" });

/** What the installed app checks (minisign, prehashed): the file and the trusted comment signed by the key */
const checkSignature = (name, file, signature, publicKey, version) => {
  const [, signed, trusted, global] = minisignLines(signature);
  const fileSignature = Buffer.from(signed, "base64").subarray(10);
  const comment = trusted.replace(/^trusted comment: /, "");
  const key = verifyingKey(publicKey);
  const made =
    verify(null, createHash("blake2b512").update(file).digest(), key, fileSignature) &&
    verify(null, Buffer.concat([fileSignature, Buffer.from(comment)]), key, Buffer.from(global, "base64"));
  if (!made) throw new Error(`the signature of ${name} was not made by the updater key of tauri.conf.json`);
  if (!comment.split("\t").includes(`version:${version}`)) throw new Error(`the signature of ${name} does not name version ${version}`);
};

const signedInstaller = (dir, kind, version, publicKey) => {
  const folder = join(dir, kind);
  const names = existsSync(folder)
    ? readdirSync(folder).filter((file) => file.includes(`_${version}_`) && !file.endsWith(".sig") && existsSync(join(folder, `${file}.sig`)))
    : [];
  if (names.length === 0) throw new Error(`no signed ${kind} installer of ${version}`);
  if (names.length > 1) throw new Error(`more than one signed ${kind} installer of ${version}`);
  const [name] = names;
  const signature = readFileSync(join(folder, `${name}.sig`), "utf8").trim();
  checkSignature(name, readFileSync(join(folder, name)), signature, publicKey, version);
  return { name, signature };
};

/** dir: src-tauri/target/release/bundle; publicKey: the updater's key the installed apps trust */
export const readBundles = (dir, version, publicKey) => ({
  nsis: signedInstaller(dir, "nsis", version, publicKey),
  msi: signedInstaller(dir, "msi", version, publicKey),
});

if (process.argv[1]?.endsWith("updater-manifest.mjs")) {
  const version = (process.argv[2] ?? "").replace(/^v/, "");
  const notes = readFileSync(process.argv[3], "utf8").trim();
  const bundle = fileURLToPath(new URL("../src-tauri/target/release/bundle", import.meta.url));
  const publicKey = JSON.parse(readFileSync(new URL("../src-tauri/tauri.conf.json", import.meta.url), "utf8")).plugins.updater.pubkey;
  const manifest = manifestFor({ version, notes, date: new Date(), ...readBundles(bundle, version, publicKey) });
  console.log(JSON.stringify(manifest, null, 2));
}

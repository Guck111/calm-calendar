// Retakes the screenshots of the Store listing: node scripts/retake-screenshots.mjs [frame]
// It starts a dev server of this checkout on a port of its own and stops it at the end.
// With a frame name (hero, quickAdd, …) only that image is retaken; "site" retakes those of the website instead,
// and "site strips" only those whose names start so.
import { spawn } from "node:child_process";
import { createServer } from "vite";

const run = (script, args, url) =>
  new Promise((resolve, reject) => {
    spawn(process.execPath, [script, ...args], { stdio: "inherit", env: { ...process.env, SHOTS_URL: url } })
      .on("error", reject)
      .on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`${script} ended with code ${code}`))));
  });

const server = await createServer({ server: { port: 1520, strictPort: false, hmr: false } });
try {
  await server.listen();
  const url = server.resolvedUrls.local[0].replace(/\/$/, "");
  const [what, only] = process.argv.slice(2);
  if (what === "site") await run("scripts/screenshots.mjs", ["site/shots", ...(only ? [only] : [])], url);
  else await run("scripts/screenshot-store.mjs", ["docs/store", ...(what ? [what] : [])], url);
} finally {
  await server.close();
}

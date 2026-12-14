// Retakes every screenshot of the website and of the Store listing: node scripts/retake-screenshots.mjs [Store frame]
// It starts a dev server of this checkout on a port of its own and stops it at the end.
// With a frame name (hero, quickAdd, …) only that Store image is retaken.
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
  const frame = process.argv[2];
  if (!frame) await run("scripts/screenshots.mjs", ["site"], url);
  await run("scripts/screenshot-store.mjs", ["docs/store", ...(frame ? [frame] : [])], url);
} finally {
  await server.close();
}

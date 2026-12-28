// npm run check:push: everything to run before a push but Rust. It opens no windows and leaves no files behind.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Two lanes at a time: more, and tests time out under the load. typecheck goes first, as lint reads what it writes */
const BESIDE = [
  ["typecheck", "typecheck:e2e", "lint", "knip"],
  ["test", "test:zones"],
];

const npm = (command, env) =>
  new Promise((resolve) => {
    let output = "";
    const child = spawn(`npm run ${command}`, { shell: true, env, windowsHide: true });
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", (text) => (output += text));
    child.on("close", (status) => resolve({ status, output }));
  });

const freePort = () =>
  new Promise((resolve) => {
    const server = createServer().listen(0, () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });

/** The exit code: 1 when a part failed */
export async function checkPush(run = npm) {
  const failed = [];
  const part = async (command, env = process.env) => {
    const [name] = command.split(" ");
    const start = Date.now();
    const { status, output } = await run(command, env);
    console.log(`${status === 0 ? "ok" : "FAILED"}  ${name}  ${Math.round((Date.now() - start) / 1000)} s`);
    if (status === 0) return;
    failed.push(name);
    console.log(output);
  };
  const lane = async (commands) => {
    for (const command of commands) await part(command);
  };

  await Promise.all(BESIDE.map(lane));
  // on a port of its own, so that no dev server of another checkout is tested (playwright.config.ts)
  const results = mkdtempSync(join(tmpdir(), "check-push-"));
  try {
    await part(`test:ui -- --output="${results}"`, { ...process.env, UI_PORT: String(await freePort()) });
  } finally {
    rmSync(results, { recursive: true, force: true });
  }
  // says so itself when src has no changed line
  await part("test:mutation:changed");

  console.log(failed.length > 0 ? `\nFailed: ${failed.join(", ")}` : "\nEverything passed");
  return failed.length > 0 ? 1 : 0;
}

if (process.argv[1]?.endsWith("check-push.mjs")) process.exitCode = await checkPush();

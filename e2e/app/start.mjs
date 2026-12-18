import { setTimeout as sleep } from "node:timers/promises";
import { startWindowsLoaded, startWindowsSeen } from "./pages.mjs";

export const fetchTargets = async (port, budget = Infinity) => {
  const url = `http://127.0.0.1:${port}/json/list`;
  const timeout = Math.min(5_000, Math.max(100, budget));
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(timeout) });
    if (!response.ok) throw new Error(`status ${response.status}`);
    const targets = await response.json();
    if (!Array.isArray(targets)) throw new Error("the answer is not a list");
    return targets;
  } catch (e) {
    throw new Error(e.name === "TimeoutError" ? `${url} did not answer in ${timeout / 1000} s` : `${url} failed: ${e.cause?.code ?? e.message}`);
  }
};

export const exitOf = (child) => child.exitCode ?? child.signalCode;

export const startOrStop = (start, stop) =>
  start().catch(async (e) => {
    throw await stop().then(
      () => e,
      (failed) => new Error(`${e.message}; then ${failed.message}`),
    );
  });

export const waitFor = async (check, what, deadline = Date.now() + 30_000) => {
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(typeof what === "function" ? what() : what);
    await sleep(200);
  }
};

export const waitForStart = async ({ port, timeout, exited, portOpen, listTargets }) => {
  const started = Date.now();
  const deadline = started + timeout;
  const waited = () => `${Math.round((Date.now() - started) / 1000)} s`;
  await waitFor(
    async () => exited() !== null || (await portOpen()),
    () => `the app opened no remote debugging port ${port} in ${waited()}`,
    deadline,
  );
  // a window the driver attaches to while it is still about:blank never loads the app's page
  let targets = [];
  let failure = "";
  const loaded = async () => {
    try {
      targets = await listTargets(deadline - Date.now());
      failure = "";
    } catch (e) {
      failure = `; ${e.message}`;
    }
    return startWindowsLoaded(targets);
  };
  await waitFor(
    async () => exited() !== null || (await loaded()),
    () => `the app's windows did not load their pages in ${waited()}: ${startWindowsSeen(targets)}${failure}`,
    deadline,
  );
  if (exited() !== null) throw new Error(`the app exited (${exited()}) before its windows loaded`);
};

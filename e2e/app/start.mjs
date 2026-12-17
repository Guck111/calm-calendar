import { setTimeout as sleep } from "node:timers/promises";
import { startWindowsLoaded, startWindowsSeen } from "./pages.mjs";

export const waitFor = async (check, what, deadline = Date.now() + 30_000) => {
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(typeof what === "function" ? what() : what);
    await sleep(200);
  }
};

/** The started app has its debugging port and every window its page, within one budget for both.
 *  exited() is null while the app runs, its exit code or signal after */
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
  await waitFor(
    async () => exited() !== null || startWindowsLoaded((targets = await listTargets())),
    () => `the app's windows did not load their pages in ${waited()}: ${startWindowsSeen(targets)}`,
    deadline,
  );
  if (exited() !== null) throw new Error(`the app exited (${exited()}) before its windows loaded`);
};

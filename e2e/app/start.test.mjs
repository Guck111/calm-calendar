// Waiting for a started app: its debugging port, then the pages of its windows, within one budget
import { describe, expect, it } from "vitest";
import { waitForStart } from "./start.mjs";

const MAIN = { type: "page", url: "http://tauri.localhost/", title: "Calm Calendar" };
const WIDGET = { type: "page", url: "http://tauri.localhost/index.html?window=widget", title: "Calm Calendar" };
const BLANK_WIDGET = { ...WIDGET, title: "about:blank" };

const after = (ms) => {
  const at = Date.now() + ms;
  return () => Date.now() >= at;
};

const app = (overrides) => ({
  port: 9339,
  timeout: 2_000,
  exited: () => null,
  portOpen: async () => true,
  listTargets: async () => [MAIN, WIDGET],
  ...overrides,
});

const timed = async (promise) => {
  const started = Date.now();
  const result = await promise.then(
    () => "ready",
    (e) => e.message,
  );
  return { result, ms: Date.now() - started };
};

describe("waiting for the app's start", () => {
  it("is over once the port is open and every window has its page", async () => {
    const portOpen = after(300);
    const { result } = await timed(waitForStart(app({ portOpen: async () => portOpen() })));
    expect(result).toBe("ready");
  });

  it("waits for a window that is still about:blank to get its page", async () => {
    const loaded = after(300);
    const { result } = await timed(waitForStart(app({ listTargets: async () => [MAIN, loaded() ? WIDGET : BLANK_WIDGET] })));
    expect(result).toBe("ready");
  });

  it("fails at once when the app exits before its port opens, with its exit code", async () => {
    const { result, ms } = await timed(waitForStart(app({ timeout: 10_000, exited: () => 1, portOpen: async () => false })));
    expect(result).toBe("the app exited (1) before its windows loaded");
    expect(ms).toBeLessThan(1_000);
  });

  it("fails at once when the app exits after its port opened, with its exit code", async () => {
    const gone = after(100);
    const { result, ms } = await timed(
      waitForStart(
        app({
          timeout: 10_000,
          exited: () => (gone() ? 1 : null),
          portOpen: async () => !gone(),
          listTargets: async () => [],
        }),
      ),
    );
    expect(result).toBe("the app exited (1) before its windows loaded");
    expect(ms).toBeLessThan(1_000);
  });

  it("names the seconds waited when the port never opens", async () => {
    const { result } = await timed(waitForStart(app({ timeout: 500, portOpen: async () => false })));
    expect(result).toMatch(/^the app opened no remote debugging port 9339 in \d+ s$/);
  });

  it("gives the pages only what the port left of the budget", async () => {
    const portOpen = after(2_000);
    const { result, ms } = await timed(
      waitForStart(app({ timeout: 3_000, portOpen: async () => portOpen(), listTargets: async () => [MAIN, BLANK_WIDGET] })),
    );
    expect(result).toMatch(/^the app's windows did not load their pages/);
    expect(ms).toBeLessThan(4_000);
  });

  it("names the windows it saw when their pages never load", async () => {
    const { result } = await timed(waitForStart(app({ timeout: 500, listTargets: async () => [MAIN, BLANK_WIDGET] })));
    expect(result).toMatch(/^the app's windows did not load their pages in \d+ s: /);
    expect(result).toContain(
      "http://tauri.localhost/ (Calm Calendar), http://tauri.localhost/index.html?window=widget (about:blank)",
    );
  });
});

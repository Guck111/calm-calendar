import { createServer } from "node:http";
import { describe, expect, it } from "vitest";
import { exitOf, fetchTargets, startOrStop, waitForStart } from "./start.mjs";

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

  const clean = { exitCode: 0, signalCode: null };
  const signal = { exitCode: null, signalCode: "SIGTERM" };
  it.each([
    ["a clean exit", "before its port opens", clean, "0", false],
    ["a signal", "before its port opens", signal, "SIGTERM", false],
    ["a clean exit", "after its port opened", clean, "0", true],
    ["a signal", "after its port opened", signal, "SIGTERM", true],
  ])("fails at once when the app exits with %s %s", async (_, __, child, code, portOpen) => {
    const { result, ms } = await timed(
      waitForStart(
        app({ timeout: 10_000, exited: () => exitOf(child), portOpen: async () => portOpen, listTargets: async () => [] }),
      ),
    );
    expect(result).toBe(`the app exited (${code}) before its windows loaded`);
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

  it("counts a request that failed as windows not loaded yet and goes on asking", async () => {
    let asked = 0;
    const listing = async () => {
      if (++asked === 1) throw new Error("http://127.0.0.1:9339/json/list did not answer in 5 s");
      return [MAIN, WIDGET];
    };
    const { result } = await timed(waitForStart(app({ listTargets: listing })));
    expect(result).toBe("ready");
  });

  it("names no failed request when the last one answered", async () => {
    let asked = 0;
    const listing = async () => {
      if (++asked === 1) throw new Error("http://127.0.0.1:9339/json/list did not answer in 5 s");
      return [MAIN, BLANK_WIDGET];
    };
    const { result } = await timed(waitForStart(app({ timeout: 500, listTargets: listing })));
    expect(result).not.toContain("did not answer");
    expect(result).toContain("(about:blank)");
  });

  it("names the windows of the last answer and the request that failed after it", async () => {
    let asked = 0;
    const listing = async () => {
      if (++asked === 1) return [MAIN, BLANK_WIDGET];
      throw new Error("http://127.0.0.1:9339/json/list did not answer in 5 s");
    };
    const { result } = await timed(waitForStart(app({ timeout: 500, listTargets: listing })));
    expect(result).toMatch(/: http:\/\/tauri\.localhost\/ \(Calm Calendar\), .*\(about:blank\); http:\/\/127\.0\.0\.1:9339\/json\/list did not answer in 5 s$/);
  });
});

describe("asking the app for its windows", () => {
  const serving = async (handler) => {
    const server = createServer(handler);
    await new Promise((done) => server.listen(0, "127.0.0.1", done));
    return { port: server.address().port, close: () => (server.closeAllConnections(), server.close()) };
  };

  it("gets the windows the port lists", async () => {
    const server = await serving((req, res) => res.end(JSON.stringify(req.url === "/json/list" ? [MAIN, WIDGET] : [])));
    try {
      expect(await fetchTargets(server.port)).toEqual([MAIN, WIDGET]);
    } finally {
      server.close();
    }
  });

  it("says what failed when the port answers with no list", async () => {
    const server = await serving((req, res) => res.end("<html>"));
    try {
      await expect(fetchTargets(server.port)).rejects.toThrow(/\/json\/list failed: .*JSON/);
    } finally {
      server.close();
    }
  });

  it.each([
    ["is not a list", 200, "{}", "the answer is not a list"],
    ["is null", 200, "null", "the answer is not a list"],
    ["is an error status", 500, "[]", "status 500"],
  ])("says what failed when the answer %s", async (_, status, body, reason) => {
    const server = await serving((req, res) => {
      res.writeHead(status);
      res.end(body);
    });
    try {
      await expect(fetchTargets(server.port)).rejects.toThrow(`http://127.0.0.1:${server.port}/json/list failed: ${reason}`);
    } finally {
      server.close();
    }
  });

  it("says why the request failed when nothing listens on the port", async () => {
    const server = await serving(() => {});
    server.close();
    await expect(fetchTargets(server.port)).rejects.toThrow(`http://127.0.0.1:${server.port}/json/list failed: ECONNREFUSED`);
  });

  it("gives up on an answer that stops in the middle of its list", async () => {
    const server = await serving((req, res) => {
      res.writeHead(200);
      res.write("[{");
    });
    try {
      const { result, ms } = await timed(fetchTargets(server.port, 200));
      expect(result).toBe(`http://127.0.0.1:${server.port}/json/list did not answer in 0.2 s`);
      expect(ms).toBeLessThan(1_000);
    } finally {
      server.close();
    }
  });

  it("waits for an answer at least 0.1 s, even with the budget already spent", async () => {
    const server = await serving(() => {});
    try {
      const { result } = await timed(fetchTargets(server.port, -37));
      expect(result).toBe(`http://127.0.0.1:${server.port}/json/list did not answer in 0.1 s`);
    } finally {
      server.close();
    }
  });

  it("waits for an answer no longer than 5 s, whatever budget is left", async () => {
    const server = await serving((req, res) => {
      res.writeHead(200);
      res.write("[{");
    });
    try {
      const { result } = await timed(fetchTargets(server.port, 60_000));
      expect(result).toBe(`http://127.0.0.1:${server.port}/json/list did not answer in 5 s`);
    } finally {
      server.close();
    }
  }, 10_000);

  it("keeps the start budget when the port takes the request and never answers, and names that request", async () => {
    const server = await serving(() => {});
    try {
      const { result, ms } = await timed(
        waitForStart(app({ timeout: 1_000, listTargets: (left) => fetchTargets(server.port, left) })),
      );
      expect(result).toMatch(/^the app's windows did not load their pages in \d+ s: no windows; /);
      expect(result).toMatch(new RegExp(`http://127\\.0\\.0\\.1:${server.port}/json/list did not answer in [\\d.]+ s$`));
      expect(ms).toBeLessThan(1_500);
    } finally {
      server.close();
    }
  }, 10_000);
});

describe("stopping the app when its session can't start", () => {
  it("stops it and gives the reason the session failed", async () => {
    let stopped = false;
    const start = async () => {
      throw new Error("the app exited (1) before its windows loaded");
    };
    const { result } = await timed(startOrStop(start, async () => (stopped = true)));
    expect(result).toBe("the app exited (1) before its windows loaded");
    expect(stopped).toBe(true);
  });

  it("keeps the reason the session failed when the app does not stop either", async () => {
    const start = async () => {
      throw new Error("the app exited (1) before its windows loaded");
    };
    const stop = async () => {
      throw new Error("the test app did not stop");
    };
    const { result } = await timed(startOrStop(start, stop));
    expect(result).toBe("the app exited (1) before its windows loaded; then the test app did not stop");
  });

  it("gives the session when it starts", async () => {
    let stopped = false;
    expect(await startOrStop(async () => "session", async () => (stopped = true))).toBe("session");
    expect(stopped).toBe(false);
  });
});

// @vitest-environment jsdom
// Tasks of the main window shown from saved answers at a start without a network
import { allSettled, fork } from "effector";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { clearCache, onConnectionChange } from "@/shared/api/cache";
import type { Account } from "@/shared/api/types";
import { fetchStatusFx } from "./auth";
import { connectionChanged } from "./connection";
import { $tasks } from "./tasks";
import { syncTasksFx } from "./tasks-requests";
import { tasksRetryFx } from "./tasks-reading";
import { retryFx } from "./sync";
import "./tasks-shared";

const googleRequest = vi.hoisted(() => vi.fn());
vi.mock("@/shared/api/bridge", async (original) => ({ ...(await original<typeof import("@/shared/api/bridge")>()), googleRequest }));

const ME = "me@gmail.com";
const me: Account = { email: ME, signedIn: true, features: ["tasks"] };

/** Google as it answers when the network is there */
const online =
  (title = "Call the bank") =>
  async (_account: string, _method: string, path: string) => {
    if (path === "/tasks/v1/users/@me/lists") return { items: [{ id: "mine", title: "My Tasks", updated: "2026-12-01T10:00:00.000Z" }] };
    return { items: [{ id: "bank", title, status: "needsAction", position: "1", updated: "2026-12-15T08:00:00.000Z" }] };
  };
const offline = async () => Promise.reject({ kind: "network", message: "offline" });

const start = async () => {
  const scope = fork({ handlers: [
    [fetchStatusFx, async () => ({ clientSource: "file" as const, accounts: [me] })],
    // The test drives reconnection explicitly, before the calendar's first retry.
    [retryFx, async () => { throw new Error("stay offline"); }],
    [tasksRetryFx, async () => { throw new Error("stay offline"); }],
  ] });
  await allSettled(fetchStatusFx, { scope });
  return scope;
};

beforeEach(() => {
  clearCache();
  googleRequest.mockReset();
});

describe("a start without a network", () => {
  it("shows the saved tasks and reads them from Google once it answers again", async () => {
    googleRequest.mockImplementation(online());
    await start();
    googleRequest.mockImplementation(offline);
    const scope = await start();
    expect(scope.getState($tasks).map((x) => x.title)).toEqual(["Call the bank"]);
    // the calendar says how old the saved answers it shows are
    await allSettled(connectionChanged, { scope, params: Date.now() - 60_000 });

    googleRequest.mockImplementation(online("Call the bank today"));
    await allSettled(connectionChanged, { scope, params: null });
    expect(scope.getState($tasks).map((x) => x.title)).toEqual(["Call the bank today"]);
  });

  it("gives no age of saved tasks it could not show", async () => {
    const refused = { kind: "google", status: 403, message: "forbidden" };
    googleRequest.mockImplementation(async (_account: string, _method: string, path: string, query: Record<string, string>) => {
      if (!path.startsWith("/tasks/")) throw refused;
      if (path === "/tasks/v1/users/@me/lists") return { items: [{ id: "mine", title: "My Tasks" }] };
      if (query.pageToken) throw refused;
      return { items: [{ id: "bank", title: "Call the bank", status: "needsAction", position: "1" }], nextPageToken: "next" };
    });
    await start();
    googleRequest.mockImplementation(async (_account: string, _method: string, path: string) => {
      if (!path.startsWith("/tasks/")) throw refused;
      return offline();
    });
    const told: (number | null)[] = [];
    const stop = onConnectionChange((at) => told.push(at));
    const scope = await start();
    stop();
    expect(scope.getState($tasks)).toEqual([]);
    expect(told).toEqual([]);
  });

  it("gives no age of a saved list of lists when the changes in them could not be read", async () => {
    googleRequest.mockImplementation(online());
    await start();
    googleRequest.mockImplementation(offline);
    const told: (number | null)[] = [];
    const stop = onConnectionChange((at) => told.push(at));
    const mine = { id: `${ME}\u0000mine`, googleId: "mine", account: ME, title: "My Tasks" };
    const known = { [ME]: { lists: [mine], mark: "2026-12-15T08:00:00.000Z" } };
    const synced = await allSettled(syncTasksFx, { scope: fork(), params: { accounts: [ME], known, kind: "lists", id: 1 } });
    stop();
    expect(synced.status).toBe("fail");
    expect(told).toEqual([]);
  });
});

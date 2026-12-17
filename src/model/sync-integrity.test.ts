import { allSettled, createWatch, fork, scopeBind } from "effector";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { clearCache, markOnline, onConnectionChange } from "../shared/api/cache";
import { fetchStatusFx } from "./auth";
import { $visibleCalendars } from "./calendars";
import { $displayedOfflineSince, $offlineText, connectionChanged, savedDataText } from "./connection";
import { $events, $loadError, refreshRequested } from "./events";
import { sendRemindersFx } from "./reminders";
import { $lastSynced, retryFx } from "./sync";

const request = vi.hoisted(() => vi.fn());
vi.mock("../shared/api/bridge", async (original) => ({
  ...(await original<typeof import("../shared/api/bridge")>()),
  googleRequest: request,
}));

const now = new Date("2026-11-04T10:00:00Z");
const accounts = ["work@x", "home@x"].map((email) => ({ email, signedIn: true, features: [] }));
const call = {
  id: "call", summary: "Call",
  start: { dateTime: "2026-11-04T10:12:00Z" }, end: { dateTime: "2026-11-04T11:00:00Z" },
  reminders: { useDefault: false, overrides: [{ method: "popup", minutes: 10 }] },
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
  clearCache();
  markOnline();
  request.mockReset();
});
let unbind = () => {};
afterEach(() => {
  vi.useRealTimers();
  unbind();
});

const setup = () => {
  const wait = vi.fn(async () => { throw new Error("stop before retry"); });
  const scope = fork({ handlers: [
    [fetchStatusFx, () => ({ clientSource: "file", accounts })],
    [retryFx, wait],
  ] });
  const scheduled: number[] = [];
  createWatch({ unit: sendRemindersFx.doneData, scope, fn: (n) => scheduled.push(n) });
  unbind = onConnectionChange(scopeBind(connectionChanged, { scope }));
  return { scope, wait, scheduled };
};

it.each([true, false])("keeps a failed account's schedule and retries until confirmed removal (events fail: %s)", async (failEvents) => {
  let phase = "initial";
  request.mockImplementation(async (account: string, _method: string, path: string) => {
    const work = account === "work@x";
    if (work && phase === "failure" && (failEvents || path.endsWith("calendarList"))) {
      throw { kind: "google", status: 503, message: "busy" };
    }
    if (path.endsWith("calendarList")) {
      return { items: work && phase === "removed" ? [] : [{ id: account, selected: true, accessRole: "owner" }] };
    }
    return { items: work ? [call] : [] };
  });
  const { scope, wait, scheduled } = setup();
  await allSettled(fetchStatusFx, { scope });
  expect(scheduled.at(-1)).toBe(1);
  expect(scope.getState($lastSynced)).toBe(now.getTime());

  vi.setSystemTime(now.getTime() + 30_000);
  phase = "failure";
  await allSettled(refreshRequested, { scope });
  expect(scheduled.at(-1)).toBe(1);
  expect(scope.getState($visibleCalendars).map((c) => c.account)).toEqual(["work@x", "home@x"]);
  expect(scope.getState($lastSynced)).toBe(now.getTime());
  expect(scope.getState($loadError)).toBeTruthy();
  expect(wait).toHaveBeenCalledWith(5000);

  phase = "removed";
  await allSettled(refreshRequested, { scope });
  expect(scheduled.at(-1)).toBe(0);
  expect(scope.getState($lastSynced)).toBe(Date.now());
  expect(scope.getState($loadError)).toBeNull();
});

it.each(["calendarList", "events", "second page"])("keeps the warning for a cached %s through later live reads", async (cached) => {
  let offline = false;
  request.mockImplementation(async (account: string, _method: string, path: string, query: Record<string, string>) => {
    const work = account === "work@x";
    const list = path.endsWith("calendarList");
    const page = list ? "calendarList" : query.pageToken ? "second page" : "events";
    if (offline && work && page === cached) throw { kind: "network", message: "offline" };
    // Finish the other account's live read last.
    if (!work) await new Promise((resolve) => setTimeout(resolve, 1));
    if (list) return { items: [{ id: account, selected: true, accessRole: "owner" }] };
    if (work && !query.pageToken) return { items: [], nextPageToken: "next" };
    return { items: work ? [call] : [] };
  });
  const { scope, wait } = setup();
  await allSettled(fetchStatusFx, { scope });
  expect(scope.getState($lastSynced)).toBe(now.getTime());
  vi.setSystemTime(now.getTime() + 30_000);
  offline = true;
  await allSettled(refreshRequested, { scope });
  expect(scope.getState($events).map((e) => e.title)).toEqual(["Call"]);
  expect(scope.getState($displayedOfflineSince)).toBe(now.getTime());
  expect(scope.getState($offlineText)).toBe(savedDataText(now.getTime()));
  expect(scope.getState($lastSynced)).toBe(now.getTime());
  expect(wait).toHaveBeenCalledWith(5000);

  offline = false;
  await allSettled(refreshRequested, { scope });
  expect(scope.getState($displayedOfflineSince)).toBeNull();
  expect(scope.getState($offlineText)).toBeNull();
  expect(scope.getState($lastSynced)).toBe(Date.now());
  expect(wait).toHaveBeenCalledTimes(1);
});

it("keeps live changes to healthy accounts and treats a permanent refusal as a finished sync", async () => {
  let status = 200;
  request.mockImplementation(async (account: string, _method: string, path: string) => {
    if (!path.endsWith("calendarList")) return { items: [] };
    if (account === "work@x" && status !== 200) throw { kind: "google", status, message: "refused" };
    return { items: [{ id: account, summary: String(status), selected: true, accessRole: "owner" }] };
  });
  const { scope, wait } = setup();
  const names = () => scope.getState($visibleCalendars).map((c) => c.name);
  await allSettled(fetchStatusFx, { scope });
  status = 503;
  await allSettled(refreshRequested, { scope });
  expect(names()).toEqual(["200", "503"]);
  status = 403;
  vi.setSystemTime(now.getTime() + 30_000);
  await allSettled(refreshRequested, { scope });
  expect(names()).toEqual(["403"]);
  expect(scope.getState($lastSynced)).toBe(now.getTime() + 30_000);
  expect(scope.getState($loadError)).toBeTruthy();
  expect(wait).toHaveBeenCalledTimes(1);
});

it("keeps the warning while a temporarily failed account shows calendars from the saved copy", async () => {
  let failure: unknown = null;
  request.mockImplementation(async (account: string, _method: string, path: string) => {
    if (!path.endsWith("calendarList")) return { items: [] };
    if (account === "work@x" && failure) throw failure;
    return { items: [{ id: account, selected: true, accessRole: "owner" }] };
  });
  const { scope } = setup();
  await allSettled(fetchStatusFx, { scope });
  vi.setSystemTime(now.getTime() + 30_000);
  failure = { kind: "network", message: "offline" };
  await allSettled(refreshRequested, { scope });
  expect(scope.getState($displayedOfflineSince)).toBe(now.getTime());

  failure = { kind: "google", status: 503, message: "busy" };
  await allSettled(refreshRequested, { scope });
  expect(scope.getState($visibleCalendars).map((c) => c.account)).toEqual(["work@x", "home@x"]);
  expect(scope.getState($displayedOfflineSince)).toBe(now.getTime());

  failure = null;
  await allSettled(refreshRequested, { scope });
  expect(scope.getState($displayedOfflineSince)).toBeNull();
});

it("treats a permanent refusal to read a calendar's events as a finished sync and names the calendar", async () => {
  let refused = false;
  request.mockImplementation(async (account: string, _method: string, path: string) => {
    if (path.endsWith("calendarList")) return { items: [{ id: account, summary: account, selected: true, accessRole: "owner" }] };
    if (account === "work@x" && refused) throw { kind: "google", status: 403, message: "forbidden" };
    return { items: [] };
  });
  const { scope, wait } = setup();
  await allSettled(fetchStatusFx, { scope });
  refused = true;
  vi.setSystemTime(now.getTime() + 30_000);
  await allSettled(refreshRequested, { scope });
  expect(scope.getState($lastSynced)).toBe(now.getTime() + 30_000);
  expect(scope.getState($loadError)).toContain("work@x");
  expect(wait).not.toHaveBeenCalled();
});

it("retries when Google limits the rate of one calendar's events with a 403", async () => {
  let limited = false;
  request.mockImplementation(async (account: string, _method: string, path: string) => {
    if (path.endsWith("calendarList")) return { items: [{ id: account, summary: account, selected: true, accessRole: "owner" }] };
    if (account === "work@x" && limited) {
      throw { kind: "google", status: 403, reason: "rateLimitExceeded", message: "Ошибка Google 403. Rate Limit Exceeded" };
    }
    return { items: [] };
  });
  const { scope, wait } = setup();
  await allSettled(fetchStatusFx, { scope });
  limited = true;
  vi.setSystemTime(now.getTime() + 30_000);
  await allSettled(refreshRequested, { scope });
  expect(scope.getState($lastSynced)).toBe(now.getTime());
  expect(wait).toHaveBeenCalledWith(5000);
});

it("stops retrying once every account refuses its calendar list for good after one was busy", async () => {
  let phase = "busy";
  request.mockImplementation(async (account: string, _method: string, path: string) => {
    if (path.endsWith("calendarList")) {
      if (phase === "refused") throw { kind: "google", status: 403, message: "forbidden" };
      if (account === "work@x") throw { kind: "google", status: 503, message: "busy" };
      return { items: [{ id: account, selected: true, accessRole: "owner" }] };
    }
    return { items: [] };
  });
  const { scope, wait } = setup();
  await allSettled(fetchStatusFx, { scope });
  expect(wait).toHaveBeenCalledTimes(1);
  phase = "refused";
  await allSettled(refreshRequested, { scope });
  expect(wait).toHaveBeenCalledTimes(1);
});

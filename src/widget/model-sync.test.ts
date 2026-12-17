// @vitest-environment jsdom
import { allSettled, fork, scopeBind } from "effector";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { $offlineText, connectionChanged, offlineText, savedDataText } from "../model/connection";
import { clearCache, markOnline, onConnectionChange } from "../shared/api/cache";
import { $accounts, $calendars, $monthEvents, $upcoming, authChanged, monthShifted, monthShown, refreshRequested, scheduleShown, widgetStarted } from "./model";

const request = vi.hoisted(() => vi.fn());
const signedIn = vi.hoisted(() => ({ accounts: ["work@x", "home@x"] }));
vi.mock("../shared/api/bridge", async (original) => ({
  ...(await original<typeof import("../shared/api/bridge")>()),
  googleRequest: request,
  getAuthStatus: async () => ({
    clientSource: "file",
    accounts: ["work@x", "home@x"].map((email) => ({ email, signedIn: signedIn.accounts.includes(email), features: [] })),
  }),
}));

const now = new Date("2026-11-04T10:00:00Z");
const DAY = 86_400_000;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
  clearCache();
  markOnline();
  request.mockReset();
  signedIn.accounts = ["work@x", "home@x"];
});
afterEach(() => vi.useRealTimers());

let unbind = () => {};
afterEach(() => unbind());

const started = async () => {
  const scope = fork();
  unbind = onConnectionChange(scopeBind(connectionChanged, { scope }));
  await allSettled(scheduleShown, { scope });
  await allSettled(monthShown, { scope });
  await allSettled(widgetStarted, { scope });
  return scope;
};

const call = (account: string) => ({
  id: `call-${account}`, summary: `Call ${account}`,
  start: { dateTime: "2026-11-04T12:00:00Z" }, end: { dateTime: "2026-11-04T13:00:00Z" },
});

it("keeps a temporarily failed account's calendars and drops them on a permanent refusal", async () => {
  let status = 200;
  request.mockImplementation(async (account: string, _method: string, path: string) => {
    if (!path.endsWith("calendarList")) return { items: [] };
    if (account === "work@x" && status !== 200) throw { kind: "google", status, message: "refused" };
    return { items: [{ id: account, summary: account, selected: true, accessRole: "owner" }] };
  });
  const scope = await started();
  const accounts = () => scope.getState($calendars).map((c) => c.account);
  expect(accounts()).toEqual(["work@x", "home@x"]);
  status = 503;
  await allSettled(refreshRequested, { scope });
  expect(accounts()).toEqual(["work@x", "home@x"]);
  status = 403;
  await allSettled(refreshRequested, { scope });
  expect(accounts()).toEqual(["home@x"]);
});

it.each(["calendarList", "upcoming", "month"])("keeps the warning for a cached %s read after another account answers live", async (cached) => {
  let offline = false;
  request.mockImplementation(async (account: string, _method: string, path: string, query: Record<string, string>) => {
    const work = account === "work@x";
    const list = path.endsWith("calendarList");
    const read = list ? "calendarList" : Date.parse(query.timeMax) - Date.parse(query.timeMin) > 43 * DAY ? "upcoming" : "month";
    if (offline && work && read === cached) throw { kind: "network", message: "offline" };
    if (!work) await new Promise((resolve) => setTimeout(resolve, 1));
    return list ? { items: [{ id: account, selected: true, accessRole: "owner" }] } : { items: [call(account)] };
  });
  const scope = await started();
  expect(scope.getState($offlineText)).toBeNull();
  vi.setSystemTime(now.getTime() + 30_000);
  offline = true;
  await allSettled(refreshRequested, { scope });
  expect(scope.getState($upcoming).length + scope.getState($monthEvents).length).toBeGreaterThan(0);
  expect(scope.getState($offlineText)).toBe(savedDataText(now.getTime()));

  offline = false;
  await allSettled(refreshRequested, { scope });
  expect(scope.getState($offlineText)).toBeNull();
});

const readOf = (path: string, query: Record<string, string>) =>
  path.endsWith("calendarList") ? "calendarList" : Date.parse(query.timeMax) - Date.parse(query.timeMin) > 43 * DAY ? "upcoming" : "month";

/** work@x answers the given read from the saved copy, home@x answers live; the calendar lists asked after it never answer */
const workCached = async (cached: string) => {
  let offline = false;
  let listsHeld = false;
  request.mockImplementation(async (account: string, _method: string, path: string, query: Record<string, string>) => {
    const read = readOf(path, query);
    if (listsHeld && read === "calendarList") return new Promise(() => {});
    if (offline && account === "work@x" && read === cached) throw { kind: "network", message: "offline" };
    if (account !== "work@x") await new Promise((resolve) => setTimeout(resolve, 1));
    return read === "calendarList" ? { items: [{ id: account, selected: true, accessRole: "owner" }] } : { items: [call(account)] };
  });
  const scope = await started();
  vi.setSystemTime(now.getTime() + 30_000);
  offline = true;
  await allSettled(refreshRequested, { scope });
  expect(scope.getState($offlineText)).toBe(savedDataText(now.getTime()));
  listsHeld = true;
  return scope;
};

it.each(["calendarList", "upcoming", "month"])("drops the warning for a cached %s read once every account signs out", async (cached) => {
  const scope = await workCached(cached);
  signedIn.accounts = [];
  await allSettled(authChanged, { scope });
  expect(scope.getState($offlineText)).toBeNull();
});

it.each(["calendarList", "upcoming", "month"])("drops the warning for a cached %s read of an account that signs out", async (cached) => {
  const scope = await workCached(cached);
  signedIn.accounts = ["home@x"];
  scopeBind(authChanged, { scope })();
  await vi.waitFor(() => expect(scope.getState($accounts)).toEqual(["home@x"]));
  expect(scope.getState($offlineText)).toBeNull();
});

it.each(["calendarList", "upcoming", "month"])("keeps the warning for a cached %s read of an account that stays signed in", async (cached) => {
  const scope = await workCached(cached);
  signedIn.accounts = ["work@x"];
  scopeBind(authChanged, { scope })();
  await vi.waitFor(() => expect(scope.getState($accounts)).toEqual(["work@x"]));
  expect(scope.getState($offlineText)).toBe(savedDataText(now.getTime()));
});

it("without network a sign-out takes the age of that account's saved data off the warning", async () => {
  const down = new Set<string>();
  let held = false;
  request.mockImplementation(async (account: string, _method: string, path: string) => {
    if (held) return new Promise(() => {});
    if (down.has(account)) throw { kind: "network", message: "offline" };
    return path.endsWith("calendarList") ? { items: [{ id: account, selected: true, accessRole: "owner" }] } : { items: [call(account)] };
  });
  const scope = await started();
  const homeSavedAt = now.getTime() + 5 * 60_000;
  vi.setSystemTime(homeSavedAt);
  down.add("work@x");
  await allSettled(refreshRequested, { scope });
  vi.setSystemTime(now.getTime() + 10 * 60_000);
  down.add("home@x");
  await allSettled(refreshRequested, { scope });
  expect(scope.getState($offlineText)).toBe(offlineText(now.getTime()));

  held = true;
  signedIn.accounts = ["home@x"];
  scopeBind(authChanged, { scope })();
  await vi.waitFor(() => expect(scope.getState($accounts)).toEqual(["home@x"]));
  expect(scope.getState($offlineText)).toBe(offlineText(homeSavedAt));

  signedIn.accounts = [];
  scopeBind(authChanged, { scope })();
  await vi.waitFor(() => expect(scope.getState($accounts)).toEqual([]));
  expect(scope.getState($offlineText)).toBeNull();
});

it("says the network is down only while no read answers live", async () => {
  let offline = false;
  request.mockImplementation(async (account: string, _method: string, path: string) => {
    if (offline) throw { kind: "network", message: "offline" };
    return path.endsWith("calendarList") ? { items: [{ id: account, selected: true, accessRole: "owner" }] } : { items: [call(account)] };
  });
  const scope = await started();
  vi.setSystemTime(now.getTime() + 30_000);
  offline = true;
  await allSettled(refreshRequested, { scope });
  expect(scope.getState($offlineText)).toBe(offlineText(now.getTime()));
});

it("drops the warning of a cached month once another month is shown", async () => {
  let offline = false;
  let hang = false;
  request.mockImplementation(async (account: string, _method: string, path: string, query: Record<string, string>) => {
    if (path.endsWith("calendarList")) return { items: [{ id: account, selected: true, accessRole: "owner" }] };
    const month = Date.parse(query.timeMax) - Date.parse(query.timeMin) <= 43 * DAY;
    if (hang && month) return new Promise(() => {});
    if (offline && month) throw { kind: "network", message: "offline" };
    if (!month) await new Promise((resolve) => setTimeout(resolve, 1));
    return { items: [call(account)] };
  });
  const scope = await started();
  vi.setSystemTime(now.getTime() + 30_000);
  offline = true;
  await allSettled(refreshRequested, { scope });
  expect(scope.getState($offlineText)).toBe(savedDataText(now.getTime()));
  hang = true;
  scopeBind(monthShifted, { scope })(1);
  expect(scope.getState($offlineText)).toBeNull();
});

it("keeps the warning while a temporarily failed account shows calendars from the saved copy", async () => {
  let failure: unknown = null;
  request.mockImplementation(async (account: string, _method: string, path: string) => {
    if (!path.endsWith("calendarList")) return { items: [] };
    if (account === "work@x" && failure) throw failure;
    return { items: [{ id: account, selected: true, accessRole: "owner" }] };
  });
  const scope = await started();
  vi.setSystemTime(now.getTime() + 30_000);
  failure = { kind: "network", message: "offline" };
  await allSettled(refreshRequested, { scope });
  expect(scope.getState($offlineText)).toBe(savedDataText(now.getTime()));

  failure = { kind: "google", status: 503, message: "busy" };
  await allSettled(refreshRequested, { scope });
  expect(scope.getState($calendars).map((c) => c.account)).toEqual(["work@x", "home@x"]);
  expect(scope.getState($offlineText)).toBe(savedDataText(now.getTime()));

  failure = null;
  await allSettled(refreshRequested, { scope });
  expect(scope.getState($offlineText)).toBeNull();
});

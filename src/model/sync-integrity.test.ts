import { allSettled, createWatch, fork } from "effector";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { clearCache, markOnline } from "../shared/api/cache";
import { fetchStatusFx } from "./auth";
import { $visibleCalendars } from "./calendars";
import { $loadError, refreshRequested } from "./events";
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
afterEach(() => vi.useRealTimers());

const setup = () => {
  const wait = vi.fn(async () => { throw new Error("stop before retry"); });
  const scope = fork({ handlers: [
    [fetchStatusFx, () => ({ clientSource: "file", accounts })],
    [retryFx, wait],
  ] });
  const scheduled: number[] = [];
  createWatch({ unit: sendRemindersFx.doneData, scope, fn: (n) => scheduled.push(n) });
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

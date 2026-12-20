// Time of the last load from Google and retry when Google didn't respond
import { allSettled, fork, type Scope } from "effector";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppError } from "../shared/api/types";
import { appStarted, fetchStatusFx, sessionLost } from "./auth";
import { $loadError, fetchEventsFx, refreshRequested } from "./events";
import { calendarsRequested, fetchCalendarsFx } from "./calendars";
import { connectionChanged } from "./connection";
import { isTransient } from "../shared/api/bridge";
import { $lastSynced, retryClicked, retryDelay, retryFx, syncedText } from "./sync";
import { t } from "../shared/i18n";

afterEach(() => vi.useRealTimers());

const request = { calendars: [], range: { start: new Date(2026, 10, 9), end: new Date(2026, 10, 16) }, id: 0 };
const ok = { events: [], failed: [], lost: false, id: 0 };

const network: AppError = { kind: "network", message: "нет сети" };

describe("retry on failure", () => {
  it("retry network failures and temporary Google errors, but not access denied", () => {
    expect(isTransient(network)).toBe(true);
    for (const status of [429, 500, 502, 503, 504]) expect(isTransient({ kind: "google", message: "", status })).toBe(true);
    expect(isTransient({ kind: "google", message: "", status: 403 })).toBe(false);
    for (const reason of ["rateLimitExceeded", "userRateLimitExceeded", "RATE_LIMIT_EXCEEDED"]) {
      expect(isTransient({ kind: "google", message: "", status: 403, reason })).toBe(true);
    }
    expect(isTransient({ kind: "google", message: "", status: 403, reason: "quotaExceeded" })).toBe(false);
    expect(isTransient({ kind: "google", message: "", status: 404, reason: "rateLimitExceeded" })).toBe(false);
    expect(isTransient({ kind: "other", message: "", status: 503 })).toBe(false);
    expect(isTransient({ kind: "not_signed_in", message: "" })).toBe(false);
  });

  it("after 5 seconds, 15 seconds, a minute — and that's it: then the regular refresh every 5 minutes", () => {
    expect([0, 1, 2, 3].map(retryDelay)).toEqual([5_000, 15_000, 60_000, null]);
  });

  it("a failed load starts retries with growing delay, a successful one resets the count", async () => {
    const waits: number[] = [];
    const refresh = vi.fn();
    const off = calendarsRequested.watch(refresh);
    const scope = fork({
      handlers: [
        [retryFx, async (ms: number) => void waits.push(ms)],
        [fetchEventsFx, async () => Promise.reject(network)],
      ],
    });
    for (let i = 0; i < 4; i++) await allSettled(fetchEventsFx, { scope, params: request });
    expect(waits).toEqual([5_000, 15_000, 60_000]);
    expect(refresh).toHaveBeenCalledTimes(3);

    // "Retry" in the error bar starts the count over
    await allSettled(retryClicked, { scope });
    expect(refresh).toHaveBeenCalledTimes(4);
    await allSettled(fetchEventsFx, { scope, params: request });
    expect(waits).toEqual([5_000, 15_000, 60_000, 5_000]);
    off();
  });

  it("reads the accounts again after a read that failed, says why meanwhile and stops once they are read", async () => {
    const account = { clientSource: "file" as const, accounts: [{ email: "me@x", signedIn: true, features: [] }] };
    const locked: AppError = { kind: "unavailable", message: "file locked" };
    const waits: number[] = [];
    const retry = vi.fn<() => void>();
    const read = vi.fn().mockResolvedValueOnce(account).mockRejectedValueOnce(locked).mockRejectedValueOnce(locked).mockResolvedValue(account);
    const scope = fork({ handlers: [
      [fetchStatusFx, read],
      [fetchCalendarsFx, async () => ({ calendars: [], failed: [], lost: [] })],
      [fetchEventsFx, async ({ id }: { id: number }) => ({ ...ok, id })],
      [retryFx, (ms: number) => new Promise<void>((done) => { waits.push(ms); retry.mockImplementation(done); })],
    ] });
    await allSettled(fetchStatusFx, { scope });
    expect(waits).toEqual([]);
    const all = allSettled(sessionLost, { scope });
    await vi.waitFor(() => expect(waits).toEqual([5_000]));
    expect(scope.getState($loadError)).toBe("file locked");
    retry();
    await vi.waitFor(() => expect(waits).toEqual([5_000, 15_000]));
    retry();
    await all;
    expect(read).toHaveBeenCalledTimes(4);
    expect(waits).toEqual([5_000, 15_000]);
    expect(scope.getState($loadError)).toBeNull();
    await allSettled(refreshRequested, { scope });
    expect(read).toHaveBeenCalledTimes(4);
  });

  it("goes on reading the accounts every minute for as long as they are not read: nothing else reads them before the calendar is shown", async () => {
    const waits: number[] = [];
    const locked: AppError = { kind: "unavailable", message: "file locked" };
    const read = vi.fn().mockResolvedValue({ clientSource: "file", accounts: [{ email: "me@x", signedIn: false, features: [] }] });
    for (let i = 0; i < 6; i++) read.mockRejectedValueOnce(locked);
    const scope = fork({ handlers: [[fetchStatusFx, read], [retryFx, async (ms: number) => void waits.push(ms)]] });
    await allSettled(appStarted, { scope });
    expect(waits).toEqual([5_000, 15_000, 60_000, 60_000, 60_000, 60_000]);
    expect(read).toHaveBeenCalledTimes(7);
    expect(scope.getState($loadError)).toBeNull();
  });

  it("a first load that fails after the accounts were read at last is tried again soon", async () => {
    const waits: number[] = [];
    const read = vi.fn().mockResolvedValue({ clientSource: "file", accounts: [{ email: "me@x", signedIn: true, features: [] }] });
    for (let i = 0; i < 4; i++) read.mockRejectedValueOnce({ kind: "unavailable", message: "file locked" });
    const calendars = vi.fn().mockRejectedValueOnce(network).mockResolvedValue({ calendars: [], failed: [], lost: [] });
    const scope = fork({ handlers: [[fetchStatusFx, read], [fetchCalendarsFx, calendars], [fetchEventsFx, async ({ id }: { id: number }) => ({ ...ok, id })],
      [retryFx, async (ms: number) => void waits.push(ms)]] });
    await allSettled(appStarted, { scope });
    expect(waits).toEqual([5_000, 15_000, 60_000, 60_000, 5_000]);
    expect(calendars).toHaveBeenCalledTimes(2);
  });

  it("retries a partially failed event load without changing the last sync time", async () => {
    const wait = vi.fn(async () => {});
    const scope = fork({
      handlers: [
        [retryFx, wait],
        [fetchEventsFx, async () => ({ ...ok, failed: ["work"], temporarilyFailed: ["work"] })],
      ],
    });
    await allSettled(fetchEventsFx, { scope, params: request });
    expect(scope.getState($lastSynced)).toBeNull();
    expect(wait).toHaveBeenCalledWith(5_000);
  });

  it("a refusal retries only when another part of the same load failed for a while", async () => {
    const denied: AppError = { kind: "google", message: "", status: 403 };
    const waitsAfter = async (events: AppError, calendars: AppError) => {
      const waits: number[] = [];
      const scope = fork({
        handlers: [
          [retryFx, async (ms: number) => void waits.push(ms)],
          [fetchEventsFx, async () => Promise.reject(events)],
          [fetchCalendarsFx, async () => Promise.reject(calendars)],
        ],
      });
      await allSettled(fetchEventsFx, { scope, params: request });
      await allSettled(fetchCalendarsFx, { scope, params: { accounts: ["me@x"], id: 0 } });
      return waits;
    };
    expect(await waitsAfter(denied, denied)).toEqual([]);
    expect(await waitsAfter({ ...denied, retry: true }, denied)).toEqual([5_000]);
    expect(await waitsAfter(denied, { ...denied, retry: true })).toEqual([5_000]);
  });

  it("events refused for good still retry while a calendar list or saved data waits for Google", async () => {
    const denied: AppError = { kind: "google", message: "", status: 403 };
    const waitsAfter = async (before: (scope: Scope) => Promise<unknown>) => {
      const waits: number[] = [];
      const scope = fork({
        handlers: [
          [retryFx, async (ms: number) => void waits.push(ms)],
          [fetchCalendarsFx, async () => ({ calendars: [], failed: ["work@x"], temporarilyFailed: ["work@x"], lost: [] })],
          [fetchEventsFx, async () => Promise.reject(denied)],
        ],
      });
      await before(scope);
      waits.length = 0;
      await allSettled(fetchEventsFx, { scope, params: request });
      return waits;
    };
    expect(await waitsAfter(async () => {})).toEqual([]);
    expect(await waitsAfter((scope) => allSettled(fetchCalendarsFx, { scope, params: { accounts: ["work@x"], id: 0 } })))
      .toEqual([5_000]);
    expect(await waitsAfter((scope) => allSettled(connectionChanged, { scope, params: Date.now() - 60_000 }))).toEqual([5_000]);
  });

  it("data shown from saved copies (offline): retry too", async () => {
    const waits: number[] = [];
    const scope = fork({
      handlers: [
        [retryFx, async (ms: number) => void waits.push(ms)],
        [fetchEventsFx, async () => ok],
      ],
    });
    await allSettled(connectionChanged, { scope, params: Date.now() - 60_000 });
    await allSettled(fetchEventsFx, { scope, params: request });
    expect(waits).toEqual([5_000]);
    expect(scope.getState($lastSynced)).toBeNull();
  });
});

describe("time of the last load", () => {
  it("remembered after a successful load from Google", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 10, 11, 10, 42));
    const wait = vi.fn(async () => {});
    const scope = fork({ handlers: [[fetchEventsFx, async () => ok], [retryFx, wait]] });
    await allSettled(fetchEventsFx, { scope, params: request });
    expect(wait).not.toHaveBeenCalled();
    expect(scope.getState($lastSynced)).toBe(new Date(2026, 10, 11, 10, 42).getTime());
  });

  it("today — only time, earlier — date and time", () => {
    const now = new Date(2026, 10, 11, 12, 0);
    expect(syncedText(new Date(2026, 10, 11, 10, 42).getTime(), now)).toBe(t.sync.updated("10:42"));
    expect(syncedText(new Date(2026, 10, 10, 18, 5).getTime(), now)).toMatch(/18:05/);
    expect(syncedText(new Date(2026, 10, 10, 18, 5).getTime(), now)).not.toBe(t.sync.updated("18:05"));
  });
});

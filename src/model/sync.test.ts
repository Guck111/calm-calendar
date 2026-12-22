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

  describe("while Google refuses accounts for too many requests", () => {
    const paused = (retryIn: number): AppError => ({ kind: "paused", message: "too many requests", retryIn });
    type Answer = Partial<Record<"events" | "calendars", () => Promise<unknown>>>;
    const waiting = ({ events = async () => ok, calendars = async () => ({ calendars: [], failed: [], lost: [] }) }: Answer) => {
      const waits: number[] = [];
      const scope = fork({ handlers: [[retryFx, async (ms: number) => void waits.push(ms)], [fetchEventsFx, events], [fetchCalendarsFx, calendars]] });
      return {
        scope, waits,
        load: () => allSettled(fetchEventsFx, { scope, params: request }),
        list: () => allSettled(fetchCalendarsFx, { scope, params: { accounts: ["me@x", "work@x"], id: 0 } }),
      };
    };

    it("the next retry waits for the end of the pause, however many there were", async () => {
      const pauses = [60_000, 120_000, 240_000, 480_000, 480_000];
      const { waits, load } = waiting({ events: async () => Promise.reject(paused(pauses[waits.length])) });
      for (const _ of pauses) await load();
      expect(waits).toEqual(pauses);
    });

    it("the same when only a part of the calendars or of the accounts waits: until the first of the pauses ends", async () => {
      const part = waiting({ events: async () => ({ ...ok, failed: ["work"], temporarilyFailed: ["work"], retryIn: 90_000 }) });
      for (let i = 0; i < 4; i++) await part.load();
      expect(part.waits).toEqual([90_000, 90_000, 90_000, 90_000]);
      const lists = waiting({
        events: async () => ({ ...ok, failed: ["work"], temporarilyFailed: ["work"], retryIn: 90_000 }),
        calendars: async () => ({ calendars: [], failed: ["work@x"], temporarilyFailed: ["work@x"], retryIn: 70_000, lost: [] }),
      });
      await lists.list();
      lists.waits.length = 0;
      await lists.load();
      expect(lists.waits).toEqual([70_000]);
    });

    it("an account that failed for another reason is tried again soon, and with the pause once its retries are over", async () => {
      const { waits, list, load } = waiting({
        events: async () => Promise.reject(network),
        calendars: async () => ({ calendars: [], failed: ["work@x"], temporarilyFailed: ["work@x"], retryIn: 480_000, lost: [] }),
      });
      await list();
      waits.length = 0;
      for (let i = 0; i < 4; i++) await load();
      expect(waits).toEqual([5_000, 15_000, 60_000, 480_000]);
    });

    it("a retry due sooner does not wait for the one at the end of the pause, a later one is not added", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      const waits: number[] = [];
      const ends: (() => void)[] = [];
      const answers = [paused(480_000), network, network, paused(60_000)];
      const scope = fork({ handlers: [
        [retryFx, (ms: number) => new Promise<void>((done) => { waits.push(ms); ends.push(done); })],
        [fetchEventsFx, async () => Promise.reject(answers.shift())],
      ] });
      const loads = [];
      for (const expected of [1, 2, 2, 2]) {
        loads.push(allSettled(fetchEventsFx, { scope, params: request }));
        await vi.waitFor(() => expect(waits).toHaveLength(expected));
        await Promise.resolve();
        vi.setSystemTime(Date.now() + 1_000);
      }
      expect(answers).toEqual([]);
      expect(waits).toEqual([480_000, 5_000]);
      answers.push(paused(60_000));
      ends[1]();
      await vi.waitFor(() => expect(scope.getState(retryFx.inFlight)).toBe(1));
      loads.push(allSettled(fetchEventsFx, { scope, params: request }));
      await vi.waitFor(() => expect(waits).toEqual([480_000, 5_000, 60_000]));
      ends.forEach((end) => end());
      await Promise.all(loads);
    });

    it("one retry comes at the end of a pause, however many failures and sooner retries there were during it", async () => {
      vi.useFakeTimers({ now: new Date(2026, 10, 11, 9) });
      const end = Date.now() + 480_000;
      const left = () => paused(end - Date.now());
      const waits: number[] = [];
      const retried = vi.fn();
      const answers = [left, () => network, left, left, () => network, left];
      const scope = fork({ handlers: [
        [retryFx, (ms: number) => (waits.push(ms), new Promise<void>((done) => setTimeout(done, ms)))],
        [fetchEventsFx, async () => Promise.reject((answers.shift() as () => AppError)())],
      ] });
      const off = retryFx.done.watch(retried);
      while (answers.length) {
        void allSettled(fetchEventsFx, { scope, params: request });
        await vi.advanceTimersByTimeAsync(5_500);
      }
      await vi.advanceTimersByTimeAsync(end - Date.now() - 1);
      retried.mockClear();
      await vi.advanceTimersByTimeAsync(60_000);
      off();
      expect(waits).toEqual([480_000, 5_000, 15_000]);
      expect(retried).toHaveBeenCalledTimes(1);
    });

    it("the same end of a pause told a moment apart is one retry, a clearly sooner one is another", async () => {
      vi.useFakeTimers({ now: new Date(2026, 10, 11, 9) });
      const waits: number[] = [];
      const answers = [60_000, 59_000, 58_999].map(paused);
      const scope = fork({ handlers: [
        [retryFx, (ms: number) => (waits.push(ms), new Promise<void>(() => {}))],
        [fetchEventsFx, async () => Promise.reject(answers.shift())],
      ] });
      for (let i = 0; i < 3; i++) {
        void allSettled(fetchEventsFx, { scope, params: request });
        await vi.advanceTimersByTimeAsync(0);
      }
      expect(waits).toEqual([60_000, 58_999]);
    });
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

  it("is of the calendar read the longest ago, as a change reads only its own", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const [older, now] = [new Date(2026, 10, 11, 10, 40), new Date(2026, 10, 11, 10, 42)].map((d) => d.getTime());
    vi.setSystemTime(now);
    const answers = { a: { range: request.range, events: [], at: now }, b: { range: request.range, events: [], at: older } };
    const scope = fork({ handlers: [[fetchEventsFx, async () => ({ ...ok, answers })]] });
    await allSettled(fetchEventsFx, { scope, params: request });
    expect(scope.getState($lastSynced)).toBe(older);
  });

  it("today — only time, earlier — date and time", () => {
    const now = new Date(2026, 10, 11, 12, 0);
    expect(syncedText(new Date(2026, 10, 11, 10, 42).getTime(), now)).toBe(t.sync.updated("10:42"));
    expect(syncedText(new Date(2026, 10, 10, 18, 5).getTime(), now)).toMatch(/18:05/);
    expect(syncedText(new Date(2026, 10, 10, 18, 5).getTime(), now)).not.toBe(t.sync.updated("18:05"));
  });
});

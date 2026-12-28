// @vitest-environment jsdom
// A small window whose events never came: it asks the main window again, more rarely each time, and not for ever
import { act, cleanup, render } from "@testing-library/react";
import { allSettled, fork, type Scope } from "effector";
import { Provider } from "effector-react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthStatus } from "@/shared/api/types";
import { CALENDARS, ME } from "@/ui/app-scope.test-utils";
import { fetchStatusFx, minuteTicked, scheduleShared, tasksShared, windowShown } from "./model";
import { schedule } from "./schedule.test-utils";
import { useSmallWindow } from "./useSmallWindow";

const broadcast = vi.hoisted(() => vi.fn((_name: string, _payload?: unknown) => {}));
vi.mock("@/shared/api/bus", async (real) => ({ ...(await real<object>()), inTauri: true, broadcast, subscribe: () => () => {} }));

const HOUR = 3_600_000;
const asked = (name = "events-asked") => broadcast.mock.calls.filter(([sent]) => sent === name).length;
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

const Small = ({ list }: { list: boolean }) => {
  useSmallWindow({ schedule: list });
  return null;
};

const open = async (list: boolean, accounts = [ME]) => {
  const status: AuthStatus = { clientSource: "build", accounts: accounts.map((email) => ({ email, signedIn: true, features: ["tasks"] })) };
  const scope = fork({ handlers: [[fetchStatusFx, async () => status]] as never });
  render(<Provider value={scope}><Small list={list} /></Provider>);
  await wait(0);
  // once the accounts are read, and not once more for waiting
  expect(asked()).toBe(1);
  broadcast.mockClear();
  return scope;
};
const send = (scope: Scope, sent: Parameters<typeof schedule>[0]) => act(() => allSettled(scheduleShared, { scope, params: schedule(sent) }));

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  broadcast.mockClear();
});

describe("a small window left waiting", () => {
  it.each([["the widget and the tray agenda", true, 1], ["quick add", false, 0]])("%s: asks again after 5 seconds, then more and more rarely, and stops", async (_, list, tasks) => {
    await open(list);
    await wait(4_999);
    expect(asked()).toBe(0);
    await wait(1);
    expect([asked(), asked("tasks-asked")]).toEqual([1, tasks]);
    await wait(9_999);
    expect(asked()).toBe(1);
    await wait(1);
    expect(asked()).toBe(2);
    await wait(HOUR);
    expect(asked()).toBe(7);
    await wait(24 * HOUR);
    expect(asked()).toBe(7);
  });

  it("asks again for the tasks alone while only they are missing", async () => {
    const scope = await open(true);
    await send(scope, { accounts: [ME], calendars: CALENDARS, events: [] });
    await wait(15_000);
    expect([asked(), asked("tasks-asked")]).toEqual([0, 2]);
    await act(() => allSettled(tasksShared, { scope, params: { tasks: [] } }));
    await wait(HOUR);
    expect([asked(), asked("tasks-asked")]).toEqual([0, 2]);
  });

  it("asks at once and anew when it comes on screen again", async () => {
    const scope = await open(true);
    await wait(HOUR);
    broadcast.mockClear();
    await act(() => allSettled(windowShown, { scope }));
    expect(asked()).toBe(1);
    await wait(5_000);
    expect(asked()).toBe(2);
  });

  it("asks no more once the events are there, and calendars without events are not enough for a list", async () => {
    const scope = await open(true);
    await send(scope, { accounts: [ME], calendars: CALENDARS, events: null });
    await wait(5_000);
    expect(asked()).toBe(1);
    await send(scope, { accounts: [ME], calendars: CALENDARS, events: [] });
    await wait(HOUR);
    expect(asked()).toBe(1);
  });

  it("quick add needs the calendars alone", async () => {
    const scope = await open(false);
    await send(scope, { accounts: [ME], calendars: CALENDARS, events: null });
    await wait(HOUR);
    expect(asked()).toBe(0);
  });

  it("asks nothing when the main window said it could not read them, or without an account", async () => {
    const scope = await open(true);
    await send(scope, { accounts: [ME], calendars: null, events: null, failed: true });
    await wait(HOUR);
    expect(asked()).toBe(0);
    cleanup();
    await open(true, []);
    await wait(HOUR);
    expect(asked()).toBe(0);
  });

  it("whose accounts could not be read reads them once when it comes on screen, not for each thing that happens then", async () => {
    const read = vi.fn(async (): Promise<AuthStatus> => {
      throw { kind: "unavailable", message: "locked" };
    });
    const scope = fork({ handlers: [[fetchStatusFx, read]] as never });
    await allSettled(fetchStatusFx, { scope }).catch(() => {});
    read.mockClear();
    await Promise.all([allSettled(minuteTicked, { scope, params: new Date() }), allSettled(windowShown, { scope })]);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("asks nothing after it is closed", async () => {
    await open(true);
    cleanup();
    await wait(HOUR);
    expect(asked()).toBe(0);
  });
});

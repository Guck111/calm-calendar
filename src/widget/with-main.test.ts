// @vitest-environment jsdom
// The widget beside the main window: messages go between the two as in the app, and only Google is faked
import { written } from "@/shared/api/changes.test-utils";
import { fork, scopeBind, type EventCallable, type Scope } from "effector";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appStarted, fetchStatusFx as readAccounts } from "@/model/auth";
import { calendarsTouched, copiesLagFx, eventsChanged, rereadRequested } from "@/model/events";
import { askShownWindowsFx, scheduleAsked as widgetAsks, shareScheduleFx, windowsShown } from "@/model/schedule";
import { retryFx } from "@/model/sync";
import { clearCache, markOnline } from "@/shared/api/cache";
import type { FromJson } from "@/shared/lib/json";
import { received, type SharedSchedule } from "@/shared/api/schedule";
import type { AuthStatus } from "@/shared/api/types";
import { addMonths, startOfMonth, toDateKey } from "@/shared/lib/date";
import { $calendars, $loading, $monthEvents, $upcoming, askScheduleFx, authChanged, fetchStatusFx, monthShifted, monthShown, scheduleAsked, scheduleShared, widgetStarted } from "./model";

const google = vi.hoisted(() => vi.fn());
vi.mock("@/shared/api/bridge", async (original) => ({ ...(await original<object>()), googleRequest: google }));

const inHours = (hours: number, from = Date.now()) => new Date(from + hours * 3_600_000).toISOString();
const raw = (id: string, start = inHours(1), end = inHours(2)) => ({ id, summary: id, start: { dateTime: start }, end: { dateTime: end } });

let accounts: string[];
let events: ReturnType<typeof raw>[];
let reads: string[];
let main: Scope | null;
let widget: Scope;
/** what Rust answers when asked which windows are on screen; its own message at the start may be lost */
let onScreen: { widget: boolean; agenda: boolean };
let told: number;

const status = async (): Promise<AuthStatus> => ({ clientSource: "file", accounts: accounts.map((email) => ({ email, signedIn: true, features: [] })) });
/** each window goes on by itself, so both are given time to exchange their messages */
const run = async <T>(unit: EventCallable<T>, { scope, params }: { scope: Scope; params?: NoInfer<T> }) => {
  scopeBind(unit, { scope })(params as T);
  for (let i = 0; i < 5; i++) await new Promise((done) => setTimeout(done));
};
const asMessage = <T>(payload: T): FromJson<T> => JSON.parse(JSON.stringify(payload));

/** hidden in the tray, as after a start with Windows: nothing but the messages reaches it */
const startMain = async ({ toldAtStart = true } = {}) => {
  const scope: Scope = fork({
    handlers: [
      [readAccounts, status],
      [retryFx, () => new Promise(() => {})],
      [copiesLagFx, () => {}],
      [askShownWindowsFx, () => scopeBind(windowsShown, { scope })({ ...onScreen, number: ++told })],
      [shareScheduleFx, (sent: SharedSchedule) => scopeBind(scheduleShared, { scope: widget })(received(asMessage(sent)))],
    ] as never,
  });
  main = scope;
  if (toldAtStart) await run(windowsShown, { scope, params: { ...onScreen, number: ++told } });
  await run(appStarted, { scope });
};
const openWidget = async () => {
  widget = fork({
    handlers: [
      [fetchStatusFx, status],
      [
        askScheduleFx,
        ({ month }: { month?: Date }) => {
          if (main) scopeBind(widgetAsks, { scope: main })({ month: month && toDateKey(month) });
          return null;
        },
      ],
    ] as never,
  });
  await run(monthShown, { scope: widget });
  await run(widgetStarted, { scope: widget });
  await run(scheduleAsked, { scope: widget });
};
const listed = () => widget.getState($upcoming).map((e) => e.title).sort();

beforeEach(() => {
  clearCache();
  markOnline();
  main = null;
  onScreen = { widget: true, agenda: false };
  told = 0;
  accounts = ["me@x"];
  events = [raw("Standup")];
  reads = [];
  google.mockImplementation(async (account: string, _method: string, path: string, query: Record<string, string>) => {
    if (path.endsWith("/calendarList")) return { items: [{ id: "c", summary: account, accessRole: "owner", selected: true }] };
    reads.push(account);
    return { items: events.filter((e) => e.start.dateTime < query.timeMax && e.end.dateTime > query.timeMin).map((e) => ({ ...e, id: `${account} ${e.id}` })) };
  });
});
afterEach(() => void vi.clearAllMocks());

describe("the widget beside the main window", () => {
  it("opened first, waits for it and shows the events once it has read them", async () => {
    await openWidget();
    expect(widget.getState($loading)).toBe(true);
    await startMain();
    expect(listed()).toEqual(["Standup"]);
    expect(widget.getState($loading)).toBe(false);
  });

  it.each(["widget", "agenda"] as const)("the main window never heard that the %s is on screen: its question brings the events", async (window) => {
    onScreen = { widget: false, agenda: false, [window]: true };
    await openWidget();
    await startMain({ toldAtStart: false });
    expect(widget.getState($loading)).toBe(true);
    await run(scheduleAsked, { scope: widget });
    expect(listed()).toEqual(["Standup"]);
    expect(widget.getState($loading)).toBe(false);
  });

  it("a hidden window that asks does not make the main window read from Google", async () => {
    onScreen = { widget: false, agenda: false };
    await openWidget();
    await startMain({ toldAtStart: false });
    reads = [];
    await run(scheduleAsked, { scope: widget });
    expect(reads).toEqual([]);
    expect(widget.getState($loading)).toBe(true);
  });

  it("opened later, gets what the main window has without a new read", async () => {
    await openWidget();
    await startMain();
    reads = [];
    await openWidget();
    expect(listed()).toEqual(["Standup"]);
    expect(reads).toEqual([]);
  });

  it("shows an event created in it at once, before the main window reads that calendar", async () => {
    await openWidget();
    await startMain();
    const scope = main!;
    const [{ id: calendarId }] = widget.getState($calendars);
    reads = [];
    await run(eventsChanged, { scope, params: asMessage(written({ calendarId, raw: raw("Gym") })) });
    expect(listed()).toEqual(["Gym", "Standup"]);
    expect(reads).toEqual([]);
    events.push(raw("Gym"));
    await run(calendarsTouched, { scope, params: { calendarIds: [calendarId] } });
    await run(rereadRequested, { scope });
    expect(reads).not.toEqual([]);
    expect(listed()).toEqual(["Gym", "Standup"]);
  });

  it("has the dots of a month it is turned to", async () => {
    const later = addMonths(startOfMonth(new Date()), 4);
    events.push(raw("Far away", inHours(24 * 9, +later), inHours(24 * 9 + 1, +later)));
    await openWidget();
    await startMain();
    const dots = () => widget.getState($monthEvents).map((e) => e.title);
    expect(dots()).not.toContain("Far away");
    for (let i = 0; i < 4; i++) await run(monthShifted, { scope: widget, params: 1 });
    await vi.waitFor(() => expect(dots()).toContain("Far away"));
    expect(listed()).toEqual(["Standup"]);
  });

  it("follows a sign-in and a sign-out made in the main window", async () => {
    await openWidget();
    await startMain();
    const accountsShown = () => widget.getState($upcoming).map((e) => e.account).sort();
    const changeAccounts = async (now: string[]) => {
      accounts = now;
      await run(appStarted, { scope: main! });
      await run(authChanged, { scope: widget });
    };
    await changeAccounts(["me@x", "work@x"]);
    expect(accountsShown()).toEqual(["me@x", "work@x"]);
    await changeAccounts(["work@x"]);
    expect(accountsShown()).toEqual(["work@x"]);
    await changeAccounts([]);
    expect(accountsShown()).toEqual([]);
  });
});

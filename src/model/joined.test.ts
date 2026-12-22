// @vitest-environment jsdom
// The screen, the reminders and the small windows of the whole main window share the requests to Google
import { invoke } from "@tauri-apps/api/core";
import { allSettled, fork, scopeBind, type Scope } from "effector";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearCache, markOnline } from "../shared/api/cache";
import type { SharedSchedule } from "../shared/api/schedule";
import { appStarted } from "./auth";
import { $events, $loading, refreshRequested } from "./events";
import "./reminders";
import { windowsShown } from "./schedule";
import { retryFx } from "./sync";
import { $now, $today, dateSelected, nextClicked, prevClicked, viewChanged } from "./view";

const google = vi.hoisted(() => vi.fn());
const broadcast = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => undefined) }));
vi.mock("../shared/api/bus", async (original) => ({ ...(await original<object>()), inTauri: true, broadcast }));
vi.mock("../shared/api/bridge", async (original) => ({
  ...(await original<object>()),
  googleRequest: google,
  getAuthStatus: async () => ({ clientSource: "file", accounts: [{ email: "work@x", signedIn: true, features: [] }] }),
}));

const NOW = new Date(2026, 10, 11, 10);
const OFFLINE = { kind: "network", message: "offline" };
const raw = (id: string, day: number, month = 10) => {
  const start = new Date(2026, month, day, 12);
  return { id, summary: id, start: { dateTime: start.toISOString() }, end: { dateTime: new Date(+start + 3_600_000).toISOString() }, reminders: { useDefault: false, overrides: [{ method: "popup", minutes: 10 }] } };
};
let events = [raw("Standup", 12)];
let failure: object | null = null;
let asked: string[] = [];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  clearCache();
  markOnline();
  localStorage.clear();
  events = [raw("Monday", 9), raw("Standup", 12), raw("Party", 5, 11)];
  failure = null;
  asked = [];
  google.mockImplementation(async (_account: string, _method: string, path: string, query: Record<string, string>) => {
    if (path.endsWith("calendarList")) return { items: ["team", "home"].map((id) => ({ id, summary: id, selected: true, accessRole: "owner" })) };
    asked.push(path.split("/")[4]);
    if (failure) throw failure;
    return { items: path.includes("team") ? events.filter((e) => e.start.dateTime < query.timeMax && e.end.dateTime > query.timeMin) : [] };
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

const run = async (fire: () => void) => {
  asked = [];
  fire();
  for (let i = 0; i < 5; i++) await new Promise((done) => setTimeout(done, 0));
};
const started = async (screen = NOW, waits: number[] = []): Promise<Scope> => {
  const scope = fork({
    values: [[$now, NOW], [$today, new Date(2026, 10, 11)]] as never,
    handlers: [[retryFx, (ms: number) => { waits.push(ms); return new Promise(() => {}); }]] as never,
  });
  scopeBind(viewChanged, { scope })("week");
  scopeBind(dateSelected, { scope })(screen);
  await run(() => {
    void allSettled(windowsShown, { scope, params: { widget: true, agenda: false, number: 1 } });
    scopeBind(appStarted, { scope })();
  });
  return scope;
};
const refreshed = (scope: Scope) => run(() => scopeBind(refreshRequested, { scope })());

const reminded = () => {
  const sent = vi.mocked(invoke).mock.calls.filter(([command]) => command === "schedule_reminders").at(-1);
  return sent && [...new Set((sent[1] as { items: { title: string }[] }).items.map((r) => r.title))];
};
const shown = (scope: Scope) => ({
  screen: scope.getState($events).map((e) => e.title).sort(),
  reminders: reminded(),
  widget: (broadcast.mock.calls.filter(([name]) => name === "events-shared").at(-1)?.[1] as SharedSchedule).events?.map((e) => e.title).sort(),
});
const ALL = { screen: ["Monday", "Standup"], reminders: ["Standup"], widget: ["Monday", "Party", "Standup"] };

describe("the events of the screen, the reminders and the small windows", () => {
  it("come with one request to each calendar, at the start and on a refresh", async () => {
    const scope = await started();
    expect(asked.sort()).toEqual(["home", "team"]);
    expect(shown(scope)).toEqual(ALL);
    events = [raw("Moved", 12)];
    await refreshed(scope);
    expect(asked.sort()).toEqual(["home", "team"]);
    expect(shown(scope)).toEqual({ screen: ["Moved"], reminders: ["Moved"], widget: ["Moved"] });
  });

  it("keep one without a length at the first midnight of the week, which Google leaves out of the answer for the week alone", async () => {
    const midnight = { dateTime: new Date(2026, 10, 9).toISOString() };
    events = [{ ...raw("Midnight", 9), start: midnight, end: midnight }];
    const scope = await started();
    const seen = () => [shown(scope).screen, shown(scope).widget];
    const both = [["Midnight"], ["Midnight"]];
    expect(seen()).toEqual(both);
    await refreshed(scope);
    expect(seen()).toEqual(both);
    await run(() => scopeBind(nextClicked, { scope })());
    await vi.waitFor(() => expect(asked).not.toEqual([]));
    await run(() => scopeBind(prevClicked, { scope })());
    await vi.waitFor(() => expect(seen()).toEqual(both));
    await refreshed(scope);
    expect(seen()).toEqual(both);
    // the turning of the pages does not go on into the next test
    await vi.waitFor(() => expect(scope.getState($loading)).toBe(false));
  });

  it("of a far month on screen are a request of their own", async () => {
    await started(new Date(2027, 5, 9));
    expect(asked.sort()).toEqual(["home", "home", "team", "team"]);
  });

  it.each([OFFLINE, { kind: "google", status: 503, message: "busy" }])("stay as they were after a failed request, and are asked for again in 5 seconds: $kind", async (error) => {
    const waits: number[] = [];
    const scope = await started(NOW, waits);
    failure = error;
    await refreshed(scope);
    expect(asked.sort()).toEqual(["home", "team"]);
    expect(shown(scope)).toEqual(ALL);
    expect(waits).toEqual([5_000]);
  });

  it("are the saved ones at a start without a network, but nothing is reminded of from them", async () => {
    await started();
    vi.mocked(invoke).mockClear();
    failure = OFFLINE;
    const scope = await started();
    expect(shown(scope)).toEqual({ ...ALL, reminders: [] });
    failure = null;
    await refreshed(scope);
    expect(shown(scope)).toEqual(ALL);
  });
});

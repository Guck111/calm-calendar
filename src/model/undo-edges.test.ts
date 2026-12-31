// "Undo" edge cases: timers, the bar's token, undoing a move, and sign-out during a deletion
import { allSettled, createWatch, fork, scopeBind, type Scope as EffectorScope } from "effector";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { toCalendarEvent } from "@/shared/api/google-events";
import { googleThatKeeps } from "@/shared/api/memory.test-utils";
import { mineOn } from "@/shared/api/mine.test-utils";
import type { AppError, CalendarEvent } from "@/shared/api/types";
import { t } from "@/shared/i18n";
import { localTimeZone } from "@/shared/lib/date";
import { logError } from "@/shared/lib/log";
import { $status, fetchStatusFx, signOutClicked, signOutFx } from "./auth";
import { $deletions, deletionTakenBack } from "./deletions";
import "./deletions-send";
import { deleteRequested, eventMoved, moveFx } from "./editor";
import { $actionError, $events, $eventsRequestId, $loadedEvents, fetchEventsFx, rereadRequested } from "./events";
import { fetchCalendarsFx } from "./calendars";
import { $undo, undoClicked, undoDismissed, undoExpired, undoPaused, undoResumed, undoTimerFx } from "./undo-bar";
import { restoreMoveFx } from "./undo-move";

vi.mock("@/shared/lib/log", async (original) => ({ ...(await original<typeof import("@/shared/lib/log")>()), logError: vi.fn() }));
const googleRequest = vi.hoisted(() => vi.fn());
vi.mock("@/shared/api/bridge", async (original) => ({ ...(await original<typeof import("@/shared/api/bridge")>()), ...mineOn(new Map()), googleRequest }));
let google: ReturnType<typeof googleThatKeeps>;
beforeEach(() => {
  google = googleThatKeeps();
  // also an answer that a failed test has left behind
  googleRequest.mockReset().mockImplementation(google.request);
});
afterEach(() => {
  vi.clearAllMocks();
  vi.useRealTimers();
});

const [ME, WORK] = ["me@example.com", "work@example.com"];
const [CAL, WORK_CAL] = [ME, WORK].map((account) => `${account}\u0000primary`);
const at = (h: number) => ({ dateTime: new Date(2026, 10, 11, h).toISOString() });
const rawOf = (id: string, h: number) => ({ id, summary: id, start: at(h), end: at(h + 1), organizer: { self: true } });
const event = (id: string, h: number, calendar = CAL) => toCalendarEvent(calendar, rawOf(id, h)) as CalendarEvent;
const dentist = event("dentist", 16);
const lunch = event("lunch", 13);
const statusOf = (...emails: string[]) => ({ clientSource: "file" as const, accounts: emails.map((email) => ({ email, signedIn: true, features: [] })) });
/** two accounts are signed in, and what is on the screen is in Google */
const appWith = (events: CalendarEvent[], handlers: [unknown, unknown][] = []) => {
  google.calendars = { [CAL]: [], [WORK_CAL]: [] };
  for (const e of events) google.calendars[e.calendarId].push(rawOf(e.id, e.start.getHours()));
  return fork({
    values: [[$status, statusOf(ME, WORK)], [$loadedEvents, events]],
    handlers: [
      [undoTimerFx, () => -1],
      [fetchEventsFx, async ({ id }: { id: number }) => ({ events: google.events(), failed: [], lost: false, id })],
      ...handlers,
    ] as never,
  });
};
const request = (event: CalendarEvent) => ({ scope: "this" as const, event });
const deletes = () => google.writes.filter((write) => write.startsWith("DELETE"));
const watch = (scope: EffectorScope, unit: Parameters<typeof createWatch>[0]["unit"]) => {
  const fn = vi.fn();
  createWatch({ unit, fn, scope });
  return fn;
};

describe("real undo effects", () => {
  it("the bar's timer answers with its token after the given time", async () => {
    vi.useFakeTimers();
    const done = allSettled(undoTimerFx, { scope: fork(), params: { ms: 8000, token: 3 } });
    await vi.advanceTimersByTimeAsync(8000);
    expect(await done).toEqual({ status: "done", value: 3 });
  });

  it("undoing a move saves the event with its previous time", async () => {
    const start = new Date(2026, 10, 11, 9);
    const end = new Date(2026, 10, 11, 10);
    await allSettled(restoreMoveFx, { scope: appWith([dentist]), params: { event: dentist, start, end } });
    expect(google.writes).toEqual(["PATCH dentist"]);
    expect(google.events()).toEqual([{ ...dentist, start, end, timeZone: localTimeZone() }]);
  });
});

/** timers that end when the test says so, by token */
const manualTimers = () => {
  const waiting = new Map<number, () => void>();
  const handler = ({ token }: { token: number }) => new Promise<number>((done) => waiting.set(token, () => done(token)));
  return { handler, end: (token: number) => waiting.get(token)?.(), tokens: () => [...waiting.keys()] };
};

describe("the bar's timer", () => {
  it("the deletion goes to Google when the current bar's timer ends, not a paused one's", async () => {
    const timers = manualTimers();
    const scope = appWith([dentist, lunch], [[undoTimerFx, timers.handler]]);
    scopeBind(deleteRequested, { scope })(request(dentist));
    const [first] = timers.tokens();
    scopeBind(undoPaused, { scope })();
    scopeBind(undoResumed, { scope })();
    timers.end(first);
    await new Promise((done) => setTimeout(done, 0));
    expect(deletes()).toEqual([]);
    const resumed = timers.tokens().at(-1) as number;
    expect(resumed).not.toBe(first);
    timers.end(resumed);
    await allSettled(scope);
    expect(deletes()).toEqual(["DELETE dentist"]);
    expect(scope.getState($undo)).toBeNull();
  });

  it("the time left after a pause does not end the bar under the mouse again", async () => {
    const timers = manualTimers();
    const scope = appWith([dentist], [[undoTimerFx, timers.handler]]);
    scopeBind(deleteRequested, { scope })(request(dentist));
    scopeBind(undoPaused, { scope })();
    scopeBind(undoResumed, { scope })();
    scopeBind(undoPaused, { scope })();
    timers.end(timers.tokens().at(-1) as number);
    await new Promise((done) => setTimeout(done));
    expect(deletes()).toEqual([]);
    expect(scope.getState($undo)).toMatchObject({ kind: "deleted" });
  });

  it.each(["deletion", "move"])("the time left after a pause does not end the bar of the next %s, which has a time of its own", async (next) => {
    const timers = manualTimers();
    const scope = appWith([dentist, lunch], [[undoTimerFx, timers.handler]]);
    scopeBind(deleteRequested, { scope })(request(dentist));
    scopeBind(undoPaused, { scope })();
    scopeBind(undoResumed, { scope })();
    const paused = timers.tokens().at(-1) as number;
    if (next === "deletion") scopeBind(deleteRequested, { scope })(request(lunch));
    else scopeBind(eventMoved, { scope })({ event: lunch, start: dentist.start, end: dentist.end });
    const shown = { kind: next === "deletion" ? "deleted" : "moved", title: "lunch" };
    await vi.waitFor(() => expect(scope.getState($undo)).toMatchObject(shown));
    timers.end(paused);
    await new Promise((done) => setTimeout(done));
    expect(scope.getState($undo)).toMatchObject(shown);
    expect(deletes()).toEqual(["DELETE dentist"]);
  });

  it("the mouse on it does not make it another bar, the next deletion does", async () => {
    const scope = appWith([dentist, lunch]);
    const bar = () => scope.getState($undo)?.bar;
    scopeBind(deleteRequested, { scope })(request(dentist));
    const first = bar();
    scopeBind(undoPaused, { scope })();
    expect([first, bar()]).toEqual([expect.any(Number), first]);
    scopeBind(deleteRequested, { scope })(request(lunch));
    expect(bar()).not.toBe(first);
  });

  it("ends the bar of a move too, and after the bar was closed does nothing", async () => {
    // effector tells of an error in a step only there
    const errors = vi.spyOn(console, "error");
    onTestFinished(() => errors.mockRestore());
    const timers = manualTimers();
    const scope = appWith([dentist], [[undoTimerFx, timers.handler]]);
    const move = async () => {
      void allSettled(eventMoved, { scope, params: { event: dentist, start: lunch.start, end: lunch.end } });
      await vi.waitFor(() => expect(scope.getState($undo)).toMatchObject({ kind: "moved" }));
      return timers.tokens().at(-1) as number;
    };
    timers.end(await move());
    await vi.waitFor(() => expect(scope.getState($undo)).toBeNull());
    const closed = await move();
    scopeBind(undoDismissed, { scope })();
    timers.end(closed);
    scopeBind(undoExpired, { scope })(closed);
    await allSettled(scope);
    expect(scope.getState($undo)).toBeNull();
    expect(errors).not.toHaveBeenCalled();
  });
});

it("a deletion taken back while Google is asked about the event does not go", async () => {
  const scope = appWith([dentist]);
  await allSettled(deleteRequested, { scope, params: request(dentist) });
  let answer!: () => void;
  googleRequest.mockImplementationOnce(async (...asked: Parameters<typeof google.request>) => {
    await new Promise<void>((done) => (answer = done));
    return google.request(...asked);
  });
  const sending = allSettled(undoDismissed, { scope });
  await vi.waitFor(() => expect(answer).toBeDefined());
  scopeBind(deletionTakenBack, { scope })(scope.getState($deletions)[0].id);
  answer();
  await sending;
  expect(google.writes).toEqual([]);
  expect(scope.getState($events)).toEqual([dentist]);
});

const OFFLINE: AppError = { kind: "network", message: "offline" };
const failWith = (error: AppError) => {
  google.onTheWay = () => {
    throw error;
  };
};

describe("undoing a move", () => {
  const setup = () => {
    const scope = appWith([lunch, dentist], [[signOutFx, async () => undefined]]);
    const move = (e: CalendarEvent) => allSettled(moveFx, { scope, params: { event: e, start: new Date(2026, 10, 12, 9), end: new Date(2026, 10, 12, 10) } });
    return { scope, move };
  };

  it("restores the moved event, not another one, and reloads once", async () => {
    const { scope, move } = setup();
    await move(dentist);
    expect(google.events()).toMatchObject([{ id: "lunch", start: lunch.start }, { id: "dentist", start: new Date(2026, 10, 12, 9) }]);
    const reloads = watch(scope, rereadRequested);
    await allSettled(undoClicked, { scope });
    expect(google.events()).toMatchObject([lunch, dentist].map(({ id, start, end }) => ({ id, start, end })));
    expect(reloads).toHaveBeenCalledTimes(1);
  });

  it("a move over another move's bar sends no deletion", async () => {
    const { scope, move } = setup();
    await move(dentist);
    await allSettled(eventMoved, { scope, params: { event: lunch, start: new Date(2026, 10, 12, 9), end: new Date(2026, 10, 12, 10) } });
    await move(lunch);
    expect(deletes()).toEqual([]);
  });

  it("the bar of a move stays until the next move is saved, or it could not be undone if that one fails", async () => {
    let fail = () => {};
    const { scope, move } = setup();
    await move(dentist);
    const slow = appWith([lunch, dentist]);
    google.onTheWay = (id) => (id === "dentist" ? undefined : new Promise((_, no) => (fail = () => no(OFFLINE))));
    const to = { start: new Date(2026, 10, 12, 9), end: new Date(2026, 10, 12, 10) };
    await allSettled(eventMoved, { scope: slow, params: { event: dentist, ...to } });
    const second = allSettled(eventMoved, { scope: slow, params: { event: lunch, ...to } });
    await new Promise((done) => setTimeout(done));
    fail();
    await second;
    expect(slow.getState($undo)).toMatchObject({ kind: "moved", title: "dentist" });
    expect(scope.getState($undo)).toMatchObject({ kind: "moved" });
  });

  it("a failed undo is reported, and logged when it is a failure of the app itself", async () => {
    const { scope, move } = setup();
    await move(dentist);
    failWith({ kind: "other", message: "bug" });
    await allSettled(undoClicked, { scope });
    expect(scope.getState($actionError)).toBe(t.errors.moveFailed("bug"));
    expect(vi.mocked(logError)).toHaveBeenCalledWith("undo move failed", { kind: "other", message: "bug" });
  });

  it("a network failure of the undo is reported but not logged", async () => {
    const { scope, move } = setup();
    await move(dentist);
    failWith(OFFLINE);
    await allSettled(undoClicked, { scope });
    expect(scope.getState($actionError)).toBe(t.errors.moveFailed("offline"));
    expect(vi.mocked(logError)).not.toHaveBeenCalled();
  });

  it("sign-out closes a move's bar", async () => {
    const { scope, move } = setup();
    await move(dentist);
    expect(scope.getState($undo)).toMatchObject({ kind: "moved" });
    await allSettled(signOutFx, { scope, params: undefined });
    expect(scope.getState($undo)).toBeNull();
  });
});

/** Google is slow with every write until it is let go */
const held = () => {
  let letGo!: () => void;
  const gate = new Promise<void>((done) => (letGo = done));
  google.onTheWay = () => gate;
  return letGo;
};

describe("sign-out during a deletion", () => {
  const meeting = event("meeting", 10, WORK_CAL);

  it("a deletion chosen while another account signs out stays hidden with its bar, and goes once", async () => {
    let leave!: () => void;
    const timers = manualTimers();
    const scope = appWith([dentist, meeting, event("lunch", 13, WORK_CAL)], [
      [signOutFx, () => new Promise<void>((done) => (leave = done))],
      [fetchStatusFx, () => statusOf(WORK)],
      [fetchCalendarsFx, async () => ({ calendars: [], failed: [], lost: [] })],
      [undoTimerFx, timers.handler],
    ]);
    void allSettled(signOutFx, { scope, params: "me@example.com" });
    void allSettled(deleteRequested, { scope, params: request(meeting) });
    delete google.calendars[CAL];
    leave();
    await new Promise((done) => setTimeout(done));
    expect(scope.getState($undo)).toMatchObject({ kind: "deleted", title: "meeting" });
    void allSettled(fetchEventsFx, { scope, params: { id: scope.getState($eventsRequestId) + 1 } as never });
    await vi.waitFor(() => expect(scope.getState($events).map((e) => e.id)).toEqual(["lunch"]));
    timers.end(timers.tokens().at(-1) as number);
    await allSettled(scope);
    expect(deletes()).toEqual(["DELETE meeting"]);
  });

  it("a deletion chosen in the account that is signing out goes with it: nothing is sent or hidden at its next sign-in", async () => {
    let leave!: () => void;
    let accounts = [ME];
    const scope = appWith([dentist], [
      [signOutFx, () => new Promise<void>((done) => (leave = done))],
      [fetchStatusFx, async () => statusOf(...accounts)],
      [fetchCalendarsFx, async () => ({ calendars: [], failed: [], lost: [] })],
    ]);
    await allSettled(fetchStatusFx, { scope });
    void allSettled(signOutFx, { scope, params: "me@example.com" });
    void allSettled(deleteRequested, { scope, params: request(dentist) });
    accounts = [];
    leave();
    await allSettled(scope);
    expect(scope.getState($undo)).toBeNull();
    expect(deletes()).toEqual([]);
    accounts = [ME];
    await allSettled(fetchStatusFx, { scope });
    expect([deletes(), scope.getState($deletions)]).toEqual([[], []]);
  });

  it.each([["me@example.com", null], [undefined, null], ["work@example.com", "moved"]])("the bar of a move goes with its account (signing out of %s)", async (account, bar) => {
    const scope = appWith([dentist], [[signOutFx, async () => undefined], [fetchStatusFx, () => null]]);
    await allSettled(eventMoved, { scope, params: { event: dentist, start: lunch.start, end: lunch.end } });
    expect(scope.getState($undo)?.kind).toBe("moved");
    await allSettled(signOutFx, { scope, params: account });
    expect(scope.getState($undo)?.kind ?? null).toBe(bar);
  });

  it.each([["me@example.com", null], [undefined, null], ["work@example.com", "moved"]])("a move confirmed after a sign-out of %s shows no bar with an event of an account that is gone", async (account, bar) => {
    const scope = appWith([dentist], [[signOutFx, async () => undefined], [fetchStatusFx, () => null]]);
    const confirm = held();
    void allSettled(eventMoved, { scope, params: { event: dentist, start: lunch.start, end: lunch.end } });
    void allSettled(signOutFx, { scope, params: account });
    await new Promise((done) => setTimeout(done));
    confirm();
    await allSettled(scope);
    expect(scope.getState($undo)?.kind ?? null).toBe(bar);
  });

  it("a sign-out that failed, or a move made after it, leaves the bar of the move", async () => {
    const signOut = vi.fn(async () => Promise.reject({ kind: "unavailable", message: "locked" })).mockImplementationOnce(async () => undefined as never);
    const scope = appWith([dentist], [[signOutFx, signOut], [fetchStatusFx, () => null]]);
    const confirm = held();
    await allSettled(signOutFx, { scope, params: "me@example.com" });
    void allSettled(eventMoved, { scope, params: { event: dentist, start: lunch.start, end: lunch.end } });
    void allSettled(signOutFx, { scope, params: "me@example.com" });
    await new Promise((done) => setTimeout(done));
    confirm();
    await allSettled(scope);
    expect(signOut).toHaveBeenCalledTimes(2);
    expect(scope.getState($undo)?.kind).toBe("moved");
  });

  it("two sign-outs, each waiting for its own deletion, both happen", async () => {
    const answers: Record<string, () => void> = {};
    const signedOut = vi.fn(async (_: string) => undefined);
    google.onTheWay = (id) => new Promise<void>((done) => (answers[id] = done));
    const scope = appWith([dentist, meeting], [[signOutFx, signedOut], [fetchStatusFx, () => null]]);
    for (const e of [dentist, meeting]) {
      void allSettled(deleteRequested, { scope, params: request(e) });
      void allSettled(signOutClicked, { scope, params: e.account });
      await new Promise((done) => setTimeout(done));
      // it is on its way: too late to undo
      expect(scope.getState($undo)).toBeNull();
    }
    expect(signedOut).not.toHaveBeenCalled();
    expect(Object.keys(answers)).toEqual(["dentist", "meeting"]);
    answers.meeting();
    await vi.waitFor(() => expect(signedOut.mock.calls).toEqual([["work@example.com"]]));
    answers.dentist();
    await allSettled(scope);
    expect(signedOut.mock.calls).toEqual([["work@example.com"], ["me@example.com"]]);
  });

  it("with only a move to undo, sign-out happens right away", async () => {
    const signedOut = vi.fn(async () => undefined);
    const scope = appWith([dentist], [[signOutFx, signedOut], [fetchStatusFx, () => null]]);
    await allSettled(moveFx, { scope, params: { event: dentist, start: new Date(2026, 10, 12, 9), end: new Date(2026, 10, 12, 10) } });
    await allSettled(signOutClicked, { scope, params: "me@example.com" });
    expect(signedOut.mock.calls).toEqual([["me@example.com"]]);
  });
});

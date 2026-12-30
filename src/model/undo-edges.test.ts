// "Undo" edge cases: timers, the bar's token, undoing a move, and sign-out during a deletion
import { allSettled, createWatch, fork, scopeBind, type Scope as EffectorScope } from "effector";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import * as api from "@/shared/api/event-save";
import type { AppError, CalendarEvent, Scope } from "@/shared/api/types";
import { t } from "@/shared/i18n";
import { logError } from "@/shared/lib/log";
import { fetchStatusFx, signOutClicked, signOutFx } from "./auth";
import { $deletions } from "./deletions";
import "./deletions-send";
import { deleteRequested, eventMoved, moveFx } from "./editor";
import { fromEvent } from "./event-draft";
import { $actionError, $events, $eventsRequestId, $loadedEvents, fetchEventsFx, rereadRequested } from "./events";
import { fetchCalendarsFx } from "./calendars";
import { $undo, undoClicked, undoDismissed, undoExpired, undoPaused, undoResumed, undoTimerFx } from "./undo-bar";
import { restoreMoveFx } from "./undo-move";

vi.mock("@/shared/api/event-save", async (original) => ({
  ...(await original<typeof import("@/shared/api/event-save")>()),
  moveEvent: vi.fn(async () => undefined),
}));
vi.mock("@/shared/lib/log", async (original) => ({ ...(await original<typeof import("@/shared/lib/log")>()), logError: vi.fn() }));
const { sendDeletion } = vi.hoisted(() => ({ sendDeletion: vi.fn() }));
vi.mock("@/shared/api/deletion-send", async (original) => ({ ...(await original<typeof import("@/shared/api/deletion-send")>()), sendDeletion }));
vi.mock("@/shared/api/bridge", async (original) => ({ ...(await original<typeof import("@/shared/api/bridge")>()), mineWrite: async () => {} }));
/** the deletions that went to Google, by the event and how much of its series */
let deleted: string[];
beforeEach(() => {
  deleted = [];
  sendDeletion.mockReset().mockImplementation(async ({ copies, scope }: { copies: { id: string }[]; scope: Scope }) => {
    deleted.push(`${copies[0].id} ${scope}`);
    return { done: copies, refused: [], waits: [] };
  });
});
afterEach(() => {
  vi.clearAllMocks();
  vi.useRealTimers();
});

const CAL = "me@example.com\u0000primary";
const event = (id: string, h: number): CalendarEvent => ({
  key: `${CAL}\u0000${id}`, id, calendarId: CAL, account: "me@example.com", title: id,
  start: new Date(2026, 10, 11, h), end: new Date(2026, 10, 11, h + 1), allDay: false, recurring: false,
});
const dentist = event("dentist", 16);
const lunch = event("lunch", 13);
const request = (event: CalendarEvent) => ({ draft: fromEvent(event), scope: "this" as const, event });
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
    await allSettled(restoreMoveFx, { scope: fork(), params: { event: dentist, start, end } });
    expect(vi.mocked(api.moveEvent)).toHaveBeenCalledWith({ ...fromEvent({ ...dentist, start, end }), id: "dentist" });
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
    const scope = fork({
      values: [[$loadedEvents, [dentist, lunch]]],
      handlers: [[undoTimerFx, timers.handler]],
    });
    scopeBind(deleteRequested, { scope })(request(dentist));
    const [first] = timers.tokens();
    scopeBind(undoPaused, { scope })();
    scopeBind(undoResumed, { scope })();
    timers.end(first);
    await new Promise((done) => setTimeout(done, 0));
    expect(deleted).toEqual([]);
    const resumed = timers.tokens().at(-1) as number;
    expect(resumed).not.toBe(first);
    timers.end(resumed);
    await allSettled(scope);
    expect(deleted).toEqual(["dentist this"]);
    expect(scope.getState($undo)).toBeNull();
  });

  it("the time left after a pause does not end the bar under the mouse again", async () => {
    const timers = manualTimers();
    const scope = fork({ values: [[$loadedEvents, [dentist]]], handlers: [[undoTimerFx, timers.handler]] });
    scopeBind(deleteRequested, { scope })(request(dentist));
    scopeBind(undoPaused, { scope })();
    scopeBind(undoResumed, { scope })();
    scopeBind(undoPaused, { scope })();
    timers.end(timers.tokens().at(-1) as number);
    await new Promise((done) => setTimeout(done));
    expect(deleted).toEqual([]);
    expect(scope.getState($undo)).toMatchObject({ kind: "deleted" });
  });

  it.each(["deletion", "move"])("the time left after a pause does not end the bar of the next %s, which has a time of its own", async (next) => {
    const timers = manualTimers();
    const scope = fork({
      values: [[$loadedEvents, [dentist, lunch]]],
      handlers: [[undoTimerFx, timers.handler], [moveFx, () => undefined]],
    });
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
    expect(deleted).toEqual(["dentist this"]);
  });

  it("the mouse on it does not make it another bar, the next deletion does", async () => {
    const scope = fork({ values: [[$loadedEvents, [dentist, lunch]]], handlers: [[undoTimerFx, () => -1]] });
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
    const scope = fork({ values: [[$loadedEvents, [dentist]]], handlers: [[undoTimerFx, timers.handler], [moveFx, () => undefined]] });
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

describe("undoing a move", () => {
  const setup = (fail?: AppError) => {
    const restored: { event: CalendarEvent }[] = [];
    const scope = fork({
      values: [[$loadedEvents, [lunch, dentist]]],
      handlers: [
        [moveFx, async () => undefined],
        [restoreMoveFx, (r: { event: CalendarEvent }) => (restored.push(r), fail ? Promise.reject(fail) : undefined)],
        [undoTimerFx, () => -1],
        [fetchEventsFx, async ({ id }: { id: number }) => ({ events: [], failed: [], lost: false, id })],
        [signOutFx, async () => undefined],
      ],
    });
    const move =(e: CalendarEvent) => allSettled(moveFx, { scope, params: { event: e, start: new Date(2026, 10, 12, 9), end: new Date(2026, 10, 12, 10) } });
    return { scope, restored, move };
  };

  it("restores the moved event, not another one, and reloads once", async () => {
    const { scope, restored, move } = setup();
    await move(dentist);
    const reloads = watch(scope, rereadRequested);
    await allSettled(undoClicked, { scope });
    expect(restored.map((r) => r.event.key)).toEqual([dentist.key]);
    expect(reloads).toHaveBeenCalledTimes(1);
  });

  it("a move over another move's bar sends no deletion", async () => {
    const { scope, move } = setup();
    await move(dentist);
    await allSettled(eventMoved, { scope, params: { event: lunch, start: new Date(2026, 10, 12, 9), end: new Date(2026, 10, 12, 10) } });
    await move(lunch);
    expect(deleted).toEqual([]);
  });

  it("the bar of a move stays until the next move is saved, or it could not be undone if that one fails", async () => {
    let fail = () => {};
    const { scope, move } = setup();
    await move(dentist);
    const slow = fork({
      values: [[$loadedEvents, [lunch, dentist]]],
      handlers: [[undoTimerFx, () => -1], [moveFx, ({ event: e }: { event: CalendarEvent }) => (e === dentist ? undefined : new Promise((_, no) => (fail = () => no({ kind: "network", message: "" }))))]],
    });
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
    const { scope, move } = setup({ kind: "other", message: "bug" });
    await move(dentist);
    await allSettled(undoClicked, { scope });
    expect(scope.getState($actionError)).toBe(t.errors.moveFailed("bug"));
    expect(vi.mocked(logError)).toHaveBeenCalledWith("undo move failed", { kind: "other", message: "bug" });
  });

  it("a network failure of the undo is reported but not logged", async () => {
    const { scope, move } = setup({ kind: "network", message: "offline" });
    await move(dentist);
    await allSettled(undoClicked, { scope });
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

describe("sign-out during a deletion", () => {
  const WORK_CAL = "work@example.com\u0000primary";
  const meeting: CalendarEvent = { ...event("meeting", 10), key: `${WORK_CAL}\u0000meeting`, calendarId: WORK_CAL, account: "work@example.com" };

  it("a deletion chosen while another account signs out stays hidden with its bar, and goes once", async () => {
    let leave!: () => void;
    const timers = manualTimers();
    const scope = fork({
      values: [[$loadedEvents, [dentist, meeting]]],
      handlers: [
        [signOutFx, () => new Promise<void>((done) => (leave = done))],
        [fetchStatusFx, () => null],
        [fetchEventsFx, async ({ id }: { id: number }) => ({ events: [meeting, { ...lunch, calendarId: WORK_CAL }], failed: [], lost: false, id })],
        [undoTimerFx, timers.handler],
      ],
    });
    void allSettled(signOutFx, { scope, params: "me@example.com" });
    void allSettled(deleteRequested, { scope, params: request(meeting) });
    leave();
    await new Promise((done) => setTimeout(done));
    expect(scope.getState($undo)).toMatchObject({ kind: "deleted", title: "meeting" });
    void allSettled(fetchEventsFx, { scope, params: { id: scope.getState($eventsRequestId) + 1 } as never });
    await vi.waitFor(() => expect(scope.getState($events).map((e) => e.id)).toEqual(["lunch"]));
    timers.end(timers.tokens().at(-1) as number);
    await allSettled(scope);
    expect(deleted).toEqual(["meeting this"]);
  });

  it("a deletion chosen in the account that is signing out goes with it: nothing is sent or hidden at its next sign-in", async () => {
    let leave!: () => void;
    let accounts = [{ email: "me@example.com", signedIn: true, features: [] }];
    const scope = fork({
      values: [[$loadedEvents, [dentist]]],
      handlers: [
        [signOutFx, () => new Promise<void>((done) => (leave = done))],
        [fetchStatusFx, async () => ({ clientSource: "file" as const, accounts })],
        [fetchCalendarsFx, async () => ({ calendars: [], failed: [], lost: [] })],
        [fetchEventsFx, async ({ id }: { id: number }) => ({ events: [], failed: [], lost: false, id })],
        [undoTimerFx, () => -1],
      ],
    });
    await allSettled(fetchStatusFx, { scope });
    void allSettled(signOutFx, { scope, params: "me@example.com" });
    void allSettled(deleteRequested, { scope, params: request(dentist) });
    accounts = [];
    leave();
    await allSettled(scope);
    expect(scope.getState($undo)).toBeNull();
    expect(deleted).toEqual([]);
    accounts = [{ email: "me@example.com", signedIn: true, features: [] }];
    await allSettled(fetchStatusFx, { scope });
    expect([deleted, scope.getState($deletions)]).toEqual([[], []]);
  });

  it.each([["me@example.com", null], [undefined, null], ["work@example.com", "moved"]])("the bar of a move goes with its account (signing out of %s)", async (account, bar) => {
    const scope = fork({
      values: [[$loadedEvents, [dentist]]],
      handlers: [[moveFx, async () => undefined], [undoTimerFx, () => -1], [signOutFx, async () => undefined], [fetchStatusFx, () => null]],
    });
    await allSettled(eventMoved, { scope, params: { event: dentist, start: lunch.start, end: lunch.end } });
    expect(scope.getState($undo)?.kind).toBe("moved");
    await allSettled(signOutFx, { scope, params: account });
    expect(scope.getState($undo)?.kind ?? null).toBe(bar);
  });

  it.each([["me@example.com", null], [undefined, null], ["work@example.com", "moved"]])("a move confirmed after a sign-out of %s shows no bar with an event of an account that is gone", async (account, bar) => {
    let confirm!: () => void;
    const scope = fork({
      values: [[$loadedEvents, [dentist]]],
      handlers: [[moveFx, () => new Promise<void>((done) => (confirm = done))], [undoTimerFx, () => -1], [signOutFx, async () => undefined], [fetchStatusFx, () => null]],
    });
    void allSettled(eventMoved, { scope, params: { event: dentist, start: lunch.start, end: lunch.end } });
    void allSettled(signOutFx, { scope, params: account });
    await new Promise((done) => setTimeout(done));
    confirm();
    await allSettled(scope);
    expect(scope.getState($undo)?.kind ?? null).toBe(bar);
  });

  it("a sign-out that failed, or a move made after it, leaves the bar of the move", async () => {
    let confirm!: () => void;
    const signOut = vi.fn(async () => Promise.reject({ kind: "unavailable", message: "locked" })).mockImplementationOnce(async () => undefined as never);
    const scope = fork({
      values: [[$loadedEvents, [dentist]]],
      handlers: [[moveFx, () => new Promise<void>((done) => (confirm = done))], [undoTimerFx, () => -1], [signOutFx, signOut], [fetchStatusFx, () => null]],
    });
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
    const answers: (() => void)[] = [];
    const signedOut = vi.fn(async (_: string) => undefined);
    sendDeletion.mockImplementation(({ copies }: { copies: object[] }) => new Promise((done) => answers.push(() => done({ done: copies, refused: [], waits: [] }))));
    const scope = fork({
      values: [[$loadedEvents, [dentist, meeting]]],
      handlers: [
        [signOutFx, signedOut],
        [fetchStatusFx, () => null],
        [undoTimerFx, () => -1],
      ],
    });
    for (const e of [dentist, meeting]) {
      void allSettled(deleteRequested, { scope, params: request(e) });
      void allSettled(signOutClicked, { scope, params: e.account });
      await new Promise((done) => setTimeout(done));
    }
    expect(signedOut).not.toHaveBeenCalled();
    answers[1]();
    await vi.waitFor(() => expect(signedOut.mock.calls).toEqual([["work@example.com"]]));
    answers[0]();
    await allSettled(scope);
    expect(signedOut.mock.calls).toEqual([["work@example.com"], ["me@example.com"]]);
  });

  it("with only a move to undo, sign-out happens right away", async () => {
    const signedOut = vi.fn(async () => undefined);
    const scope = fork({ values: [[$loadedEvents, [dentist]]], handlers: [[moveFx, async () => undefined], [undoTimerFx, () => -1], [signOutFx, signedOut]] });
    await allSettled(moveFx, { scope, params: { event: dentist, start: new Date(2026, 10, 12, 9), end: new Date(2026, 10, 12, 10) } });
    await allSettled(signOutClicked, { scope, params: "me@example.com" });
    expect(signedOut.mock.calls).toEqual([["me@example.com"]]);
  });
});

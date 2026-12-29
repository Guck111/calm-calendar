// "Undo" edge cases: timers, the bar's token, undoing a move, the deletion log and sign-out during a deletion
import { allSettled, createWatch, fork, scopeBind, type Scope as EffectorScope } from "effector";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import * as api from "@/shared/api/event-save";
import type { EventsChanged, Moment } from "@/shared/api/changes";
import { DEMO } from "@/shared/api/demo";
import type { AppError, CalendarEvent, EventDraft, Scope } from "@/shared/api/types";
import { t } from "@/shared/i18n";
import { logError } from "@/shared/lib/log";
import { computerWith } from "@/shared/lib/storage.test-utils";
import { fetchStatusFx, signInFx, signOutClicked, signOutFx, signOutResumed } from "./auth";
import { deleteFx, deleteRequested, eventMoved, moveFx, patchFx, rsvpFx, saveFx } from "./editor";
import { fromEvent } from "./event-draft";
import { $events, $actionError, $hidden, $eventsRequestId, actionFailed, copiesLagFx, eventsChanged, fetchEventsFx, hides, refreshRequested, rereadRequested } from "./events";
import { fetchCalendarsFx } from "./calendars";
import { retryFx } from "./sync";
import { $deleteJournal, $leftoverDeletes, persistDeleteFx } from "./undo";
import { $undo, undoClicked, undoDismissed, undoExpired, undoPaused, undoResumed, undoTimerFx } from "./undo-bar";
import { restoreMoveFx } from "./undo-move";

vi.mock("@/shared/api/event-save", async (original) => ({
  ...(await original<typeof import("@/shared/api/event-save")>()),
  moveEvent: vi.fn(async () => undefined),
}));
vi.mock("@/shared/lib/log", async (original) => ({ ...(await original<typeof import("@/shared/lib/log")>()), logError: vi.fn() }));
let computer: ReturnType<typeof computerWith>;
beforeEach(() => {
  computer = computerWith();
  vi.stubGlobal("localStorage", computer.open());
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  vi.useRealTimers();
});

type Change = { draft: EventDraft; scope: Scope };
const CAL = "me@example.com\u0000primary";
const event = (id: string, h: number): CalendarEvent => ({
  key: `${CAL}\u0000${id}`, id, calendarId: CAL, account: "me@example.com", title: id,
  start: new Date(2026, 10, 11, h), end: new Date(2026, 10, 11, h + 1), allDay: false, recurring: false,
});
const dentist = event("dentist", 16);
const lunch = event("lunch", 13);
const change = (e: CalendarEvent): Change => ({ draft: { ...fromEvent(e), id: e.id, originalCalendarId: e.calendarId }, scope: "this" });
const request = (e: CalendarEvent) => ({ ...change(e), event: e });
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
    const deleted: Change[] = [];
    const scope = fork({
      values: [[$events, [dentist, lunch]]],
      handlers: [[undoTimerFx, timers.handler], [deleteFx, (c: Change) => void deleted.push(c)]],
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
    expect(deleted.map((c) => c.draft.id)).toEqual(["dentist"]);
    expect(scope.getState($undo)).toBeNull();
  });

  it("the time left after a pause does not end the bar under the mouse again", async () => {
    const timers = manualTimers();
    const deleted: Change[] = [];
    const scope = fork({ values: [[$events, [dentist]]], handlers: [[undoTimerFx, timers.handler], [deleteFx, (c: Change) => void deleted.push(c)]] });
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
    const deleted: (string | undefined)[] = [];
    const scope = fork({
      values: [[$events, [dentist, lunch]]],
      handlers: [[undoTimerFx, timers.handler], [deleteFx, ({ draft }: Change) => void deleted.push(draft.id)], [moveFx, () => undefined], [persistDeleteFx, () => undefined]],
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
    expect(deleted).toEqual(["dentist"]);
  });

  it("the mouse on it does not make it another bar, the next deletion does", async () => {
    const scope = fork({ values: [[$events, [dentist, lunch]]], handlers: [[undoTimerFx, () => -1], [deleteFx, () => undefined], [persistDeleteFx, () => undefined]] });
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
    const scope = fork({ values: [[$events, [dentist]]], handlers: [[undoTimerFx, timers.handler], [moveFx, () => undefined]] });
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

describe("an event deleted while its save to another calendar was on its way", () => {
  const SPORT = "me@example.com\u0000sport";
  const WORK = "me@example.com\u0000work";
  const now: Moment = { run: "test", n: 1, wall: Date.now() };
  const savedTo = (id: string, from: string, calendarId: string): EventsChanged =>
    ({ goes: [], touched: [], comes: [
      { calendarId: from, raw: { id: "copy", status: "confirmed" }, sent: [], began: now, at: now },
      { calendarId, from, raw: { id, status: "confirmed" }, sent: [], began: now, at: now },
    ] });
  const deletedDentist = async () => {
    const scope = fork({
      values: [[$events, [dentist, lunch]]],
      handlers: [
        [undoTimerFx, () => new Promise<number>(() => {})],
        [fetchEventsFx, () => new Promise(() => {})],
        [fetchCalendarsFx, () => new Promise(() => {})],
        [copiesLagFx, () => undefined],
      ],
    });
    scopeBind(deleteRequested, { scope })(request(dentist));
    return { scope, saved: (...move: Parameters<typeof savedTo>) => scopeBind(eventsChanged, { scope })(savedTo(...move)) };
  };
  const places = (scope: EffectorScope) => scope.getState($deleteJournal).map(({ draft }) => [draft.id, draft.originalCalendarId, draft.movingTo]);
  const isHidden = (scope: EffectorScope, id: string, calendarId: string) => scope.getState($hidden).some((h) => hides(h, { ...event(id, 16), calendarId }));

  it("the deletion kept for the next start names the new calendar, after a second save too", async () => {
    const { scope, saved } = await deletedDentist();
    saved("dentist", CAL, SPORT);
    expect(places(scope)).toEqual([["dentist", CAL, SPORT]]);
    saved("dentist", SPORT, WORK);
    expect(places(scope)).toEqual([["dentist", CAL, WORK]]);
    expect([CAL, SPORT, WORK].map((calendar) => isHidden(scope, "dentist", calendar))).toEqual([true, true, true]);
  });

  it("sent again after a failure, it goes with its new calendar", async () => {
    const sent: (string | undefined)[] = [];
    const me = { email: "me@example.com", signedIn: true, features: [] };
    const scope = fork({
      values: [[$events, [dentist]]],
      handlers: [
        [deleteFx, ({ draft }: Change) => (sent.push(draft.movingTo), sent.length === 1 ? Promise.reject({ kind: "network", message: "offline" }) : undefined)],
        [undoTimerFx, () => new Promise<number>(() => {})],
        [fetchStatusFx, () => ({ clientSource: "file", accounts: [me] })],
        [fetchEventsFx, () => new Promise(() => {})],
        [fetchCalendarsFx, () => new Promise(() => {})],
        [copiesLagFx, () => undefined],
      ],
    });
    scopeBind(deleteRequested, { scope })(request(dentist));
    scopeBind(undoDismissed, { scope })();
    scopeBind(eventsChanged, { scope })(savedTo("dentist", CAL, SPORT));
    await vi.waitFor(() => expect(scope.getState($leftoverDeletes)).toHaveLength(1));
    void scopeBind(fetchStatusFx, { scope })();
    await vi.waitFor(() => expect(sent).toEqual([undefined, SPORT]));
  });

  it.each([
    ["no answer to the move came: it is looked for in the new calendar too", { originalCalendarId: CAL, movingTo: SPORT }, SPORT],
    ["the move was refused: only in the old one", { originalCalendarId: CAL, movingTo: undefined }, undefined],
    ["nothing was tried", undefined, undefined],
  ])("the save failed, %s", async (_, draft, expected) => {
    // effector tells of an error in a step only there
    const errors = vi.spyOn(console, "error");
    const failure: AppError = { kind: "timeout", message: "30 s", draft };
    const scope = fork({ handlers: [
      [saveFx, () => new Promise((_done, fail) => setTimeout(() => fail(failure)))],
      [undoTimerFx, () => new Promise<number>(() => {})],
      [fetchEventsFx, () => new Promise(() => {})],
      [fetchCalendarsFx, () => new Promise(() => {})],
    ] });
    const saving = scopeBind(saveFx, { scope })({ draft: { ...change(dentist).draft, calendarId: SPORT }, scope: "this" }).catch(() => undefined);
    scopeBind(deleteRequested, { scope })(request(dentist));
    await saving;
    expect(places(scope)).toEqual([["dentist", CAL, expected]]);
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });

  it("another event, or the same one saved from elsewhere, changes nothing", async () => {
    const { scope, saved } = await deletedDentist();
    saved("lunch", CAL, SPORT);
    saved("dentist", WORK, SPORT);
    expect(places(scope)).toEqual([["dentist", CAL, undefined]]);
    expect([isHidden(scope, "lunch", SPORT), isHidden(scope, "dentist", SPORT)]).toEqual([false, false]);
    scopeBind(undoClicked, { scope })();
    expect(scope.getState($events).find(({ id }) => id === "dentist")?.calendarId).toBe(CAL);
  });

  it("undone, the event is at once in its new calendar, though nothing can be read", async () => {
    const { scope, saved } = await deletedDentist();
    saved("dentist", CAL, SPORT);
    scopeBind(undoClicked, { scope })();
    expect(scope.getState($events).map(({ id, calendarId, key }) => [id, calendarId, key])).toEqual([
      ["lunch", CAL, lunch.key], ["dentist", SPORT, `${SPORT}\u0000dentist`],
    ]);
  });

  it("a save with no deletion waiting, or under the bar of a move, brings no bar and no deletion", async () => {
    // effector tells of an error in a store only there
    const errors = vi.spyOn(console, "error");
    const scope = fork({ handlers: [[moveFx, async () => undefined], [undoTimerFx, () => new Promise<number>(() => {})]] });
    scopeBind(eventsChanged, { scope })(savedTo("dentist", CAL, SPORT));
    expect([scope.getState($undo), scope.getState($deleteJournal)]).toEqual([null, []]);
    void scopeBind(moveFx, { scope })({ event: dentist, start: dentist.start, end: dentist.end });
    await vi.waitFor(() => expect(scope.getState($undo)?.kind).toBe("moved"));
    scopeBind(eventsChanged, { scope })(savedTo("dentist", CAL, SPORT));
    expect(scope.getState($undo)?.kind).toBe("moved");
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });
});

describe("undoing a move", () => {
  const setup = (fail?: AppError) => {
    const restored: { event: CalendarEvent }[] = [];
    const deleted: Change[] = [];
    const scope = fork({
      values: [[$events, [lunch, dentist]]],
      handlers: [
        [moveFx, async () => undefined],
        [restoreMoveFx, (r: { event: CalendarEvent }) => (restored.push(r), fail ? Promise.reject(fail) : undefined)],
        [deleteFx, (c: Change) => void deleted.push(c)],
        [undoTimerFx, () => -1],
        [fetchEventsFx, async ({ id }: { id: number }) => ({ events: [], failed: [], lost: false, id })],
        [signOutFx, async () => undefined],
      ],
    });
    const move =(e: CalendarEvent) => allSettled(moveFx, { scope, params: { event: e, start: new Date(2026, 10, 12, 9), end: new Date(2026, 10, 12, 10) } });
    return { scope, restored, deleted, move };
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
    const { scope, deleted, move } = setup();
    await move(dentist);
    await allSettled(eventMoved, { scope, params: { event: lunch, start: new Date(2026, 10, 12, 9), end: new Date(2026, 10, 12, 10) } });
    await move(lunch);
    expect(deleted).toEqual([]);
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

describe("deletion log edge cases", () => {
  const scopeWith = (values: { left?: Change[]; journal?: Change[] } = {}, deleteHandler: (c: Change) => unknown = () => undefined) =>
    fork({
      values: [[$events, [dentist, lunch]], [$leftoverDeletes, values.left ?? []], [$deleteJournal, values.journal ?? []]],
      handlers: [[deleteFx, deleteHandler], [undoTimerFx, () => -1],
        // an expired sign-in makes the app re-read who is signed in: nobody, so nothing is resent in a loop
        [fetchStatusFx, async () => ({ clientSource: "file" as const, accounts: [] })], [fetchEventsFx, async ({ id }: { id: number }) => ({ events: [dentist], failed: [], lost: false, id })]],
    });
  const ids = (list: Change[]) => list.map((c) => c.draft.id);

  it("deleting the same event again keeps one entry in the log", async () => {
    const scope = scopeWith({}, () => Promise.reject({ kind: "network", message: "offline" }));
    await allSettled(deleteRequested, { scope, params: request(dentist) });
    await allSettled(undoClicked, { scope });
    await allSettled(deleteRequested, { scope, params: request(dentist) });
    await allSettled(deleteRequested, { scope, params: request(dentist) });
    expect(ids(scope.getState($deleteJournal))).toEqual(["dentist"]);
  });

  it("a leftover deletion leaves the retry queue when deleted anew, undone or answered by Google", async () => {
    const scope = scopeWith({ left: [change(dentist), change(lunch)], journal: [change(dentist), change(lunch)] });
    await allSettled(deleteRequested, { scope, params: request(dentist) });
    expect(ids(scope.getState($leftoverDeletes))).toEqual(["lunch"]);
    const undoScope = scopeWith({ left: [change(dentist)], journal: [change(dentist)] });
    await allSettled(deleteRequested, { scope: undoScope, params: request(lunch) });
    await allSettled(undoClicked, { scope: undoScope });
    expect(ids(undoScope.getState($leftoverDeletes))).toEqual(["dentist"]);
    const settledScope = scopeWith({ left: [change(dentist), change(lunch)], journal: [change(dentist), change(lunch)] });
    await allSettled(deleteFx, { scope: settledScope, params: change(lunch) });
    expect(ids(settledScope.getState($leftoverDeletes))).toEqual(["dentist"]);
  });

  it("only deletions still in the log are resent at sign-in, and a failure re-queues only those", async () => {
    const resend = async (left: Change[], journal: Change[]) => {
      const deleted: Change[] = [];
      const scope = fork({
        values: [[$leftoverDeletes, left], [$deleteJournal, journal]],
        handlers: [[deleteFx, (c: Change) => void deleted.push(c)],
          [fetchStatusFx, async () => ({ clientSource: "file" as const, accounts: [{ email: "me@example.com", signedIn: true, features: [] }] })]],
      });
      await allSettled(fetchStatusFx, { scope });
      return ids(deleted);
    };
    expect(await resend([change(dentist)], [change(dentist), change(lunch)])).toEqual(["dentist"]);
    expect(await resend([change(dentist)], [change(lunch)])).toEqual([]);
    const scope = scopeWith({}, () => Promise.reject({ kind: "network", message: "offline" }));
    await allSettled(deleteFx, { scope, params: change(lunch) });
    expect(scope.getState($leftoverDeletes)).toEqual([]);
  });

  it("an expired sign-in, a missing client or a computer that does not give the sign-in out keeps the deletion for later, once", async () => {
    for (const kind of ["not_signed_in", "not_configured", "unavailable"] as const) {
      const scope = scopeWith({ journal: [change(dentist)] }, () => Promise.reject({ kind, message: kind }));
      await allSettled(deleteFx, { scope, params: change(dentist) });
      await allSettled(deleteFx, { scope, params: change(dentist) });
      expect(ids(scope.getState($deleteJournal))).toEqual(["dentist"]);
      expect(ids(scope.getState($leftoverDeletes))).toEqual(["dentist"]);
    }
  });

  it("a deletion that failed for a while goes once Google gives the calendars of its account again, and not before", async () => {
    const answers: { failed?: string[]; cachedAt?: Record<string, number> }[] = [{}, { failed: ["me@example.com"] }, { cachedAt: { "me@example.com": 5 } }, {}, {}];
    const locked = { kind: "unavailable", message: "locked" };
    const deleted = vi.fn<(c: Change) => Promise<undefined>>().mockRejectedValueOnce(locked).mockRejectedValueOnce(locked).mockResolvedValue(undefined);
    const scope = fork({
      handlers: [
        [fetchStatusFx, async () => ({ clientSource: "file" as const, accounts: [{ email: "me@example.com", signedIn: true, features: [] }] })],
        [fetchCalendarsFx, async () => ({ calendars: [], failed: [], lost: [], ...answers.shift() })],
        [fetchEventsFx, async ({ id }: { id: number }) => ({ events: [], failed: [], lost: false, id })],
        [retryFx, async () => Promise.reject(new Error("no retry here"))],
        [deleteFx, deleted],
      ],
    });
    await allSettled(fetchStatusFx, { scope });
    await allSettled($deleteJournal, { scope, params: [change(dentist), change(lunch)] });
    await allSettled(deleteFx, { scope, params: change(dentist) });
    await allSettled(deleteFx, { scope, params: change(lunch) });
    await allSettled(refreshRequested, { scope });
    await allSettled(refreshRequested, { scope });
    expect(deleted).toHaveBeenCalledTimes(2);
    await allSettled(refreshRequested, { scope });
    expect(deleted).toHaveBeenCalledTimes(4);
    expect(scope.getState($deleteJournal)).toEqual([]);
    await allSettled(refreshRequested, { scope });
    expect(deleted).toHaveBeenCalledTimes(4);
  });

  it("a deletion Google is busy for is not sent at every refresh", async () => {
    const deleted = vi.fn(async () => Promise.reject({ kind: "google", status: 503, message: "busy" }));
    const scope = fork({
      handlers: [
        [fetchStatusFx, async () => ({ clientSource: "file" as const, accounts: [{ email: "me@example.com", signedIn: true, features: [] }] })],
        [fetchCalendarsFx, async () => ({ calendars: [], failed: [], lost: [] })],
        [fetchEventsFx, async ({ id }: { id: number }) => ({ events: [], failed: [], lost: false, id })],
        [deleteFx, deleted],
      ],
    });
    await allSettled(fetchStatusFx, { scope });
    await allSettled($deleteJournal, { scope, params: [change(dentist)] });
    await allSettled(deleteFx, { scope, params: change(dentist) });
    await allSettled(refreshRequested, { scope });
    expect(deleted).toHaveBeenCalledTimes(1);
    expect(ids(scope.getState($deleteJournal))).toEqual(["dentist"]);
  });

  describe("refused for too many requests", () => {
    const limit = { kind: "google", status: 403, reason: "rateLimitExceeded", message: "Too many requests" } as const;
    const offline = { kind: "network", message: "offline" } as const;
    const WORK = "work@example.com";
    const inWork = (id: string): CalendarEvent => ({ ...event(id, 9), key: `${WORK}\u0000primary\u0000${id}`, calendarId: `${WORK}\u0000primary`, account: WORK });

    const google = async ({ events, left = [], answers = [] }: { events: CalendarEvent[]; left?: Change[]; answers?: (AppError | null)[] }) => {
      const state = { events, accounts: ["me@example.com", WORK], paused: [] as string[], atOnce: 0, most: 0 };
      const sent: string[] = [];
      const scopes: string[] = [];
      const read = vi.fn(async ({ id }: { id: number }) => ({ events: state.events, failed: [], lost: false, id }));
      const scope = fork({
        values: [[$leftoverDeletes, left], [$deleteJournal, left]],
        handlers: [
          [fetchStatusFx, async () => ({ clientSource: "file" as const, accounts: state.accounts.map((email) => ({ email, signedIn: true, features: [] })) })],
          [signOutFx, async (account: string | void) => {
            state.accounts = state.accounts.filter((a) => account && a !== account);
            state.events = state.events.filter((e) => state.accounts.includes(e.account));
          }],
          [fetchCalendarsFx, async () => ({ calendars: [], failed: state.paused, lost: [], temporarilyFailed: state.paused })],
          [fetchEventsFx, read],
          [retryFx, async () => Promise.reject(new Error("no retry here"))],
          [undoTimerFx, () => -1],
          [saveFx, async () => undefined],
          [patchFx, async () => undefined],
          [moveFx, async () => undefined],
          [rsvpFx, async () => undefined],
          [deleteFx, async ({ draft, scope: days }: Change) => {
            sent.push(draft.id as string);
            scopes.push(`${draft.id} ${days}`);
            state.most = Math.max(state.most, ++state.atOnce);
            await new Promise((done) => setTimeout(done));
            state.atOnce--;
            const refusal = answers.shift();
            if (refusal) throw refusal;
            state.events = state.events.filter((e) => e.id !== draft.id);
          }],
        ],
      });
      await allSettled(fetchStatusFx, { scope });
      const remove = async (e: CalendarEvent) => {
        await allSettled(deleteRequested, { scope, params: request(e) });
        await allSettled(undoDismissed, { scope });
      };
      return { state, scope, sent, scopes, read, remove, shown: () => ids2(scope), refresh: () => allSettled(refreshRequested, { scope }) };
    };
    const ids2 = (scope: EffectorScope) => scope.getState($events).map((e) => e.id);

    it("the event stays off the screen with no error, and is deleted once Google answers again", async () => {
      const { state, scope, sent, remove, shown, refresh } = await google({ events: [dentist, lunch], answers: [limit] });
      state.paused = ["me@example.com"];
      await remove(dentist);
      expect(shown()).toEqual(["lunch"]);
      expect(scope.getState($actionError)).toBeNull();
      await refresh();
      expect(sent).toEqual(["dentist"]);
      expect(shown()).toEqual(["lunch"]);
      state.paused = [];
      await refresh();
      expect(sent).toEqual(["dentist", "dentist"]);
      expect(scope.getState($deleteJournal)).toEqual([]);
      expect(shown()).toEqual(["lunch"]);
      await refresh();
      expect(sent).toHaveLength(2);
    });

    it("the event comes back with the reason when Google then refuses the deletion for good", async () => {
      const denied: AppError = { kind: "google", status: 403, message: "Forbidden" };
      const { scope, remove, shown, refresh } = await google({ events: [dentist, lunch], answers: [limit, denied] });
      await remove(dentist);
      expect(shown()).toEqual(["lunch"]);
      await refresh();
      expect(shown()).toEqual(["dentist", "lunch"]);
      expect(scope.getState($actionError)).toBe(t.errors.deleteFailed("Forbidden"));
      expect(scope.getState($deleteJournal)).toEqual([]);
    });

    it("an event Google could not be reached for comes back, as its deletion waits for the network", async () => {
      const { remove, shown } = await google({ events: [dentist, lunch], answers: [{ kind: "network", message: "offline" }] });
      await remove(dentist);
      expect(shown()).toEqual(["dentist", "lunch"]);
    });

    describe("of a calendar two accounts have", () => {
      const inTeam = (account: string): CalendarEvent => ({ ...event("standup", 9), key: `${account}\u0000team\u0000standup`, calendarId: `${account}\u0000team`, account });
      const [mine, atWork] = [inTeam("me@example.com"), inTeam(WORK)];

      it("the event is shown in the other one after a sign-out of the account that deleted it, until a new sign-in", async () => {
        const { state, scope, sent, remove, shown, refresh } = await google({ events: [mine, atWork, lunch], answers: [limit] });
        await remove(mine);
        expect(shown()).toEqual(["lunch"]);
        await allSettled(signOutFx, { scope, params: "me@example.com" });
        await refresh();
        expect(shown()).toEqual(["standup"]);
        expect(sent).toEqual(["standup"]);
        state.accounts.push("me@example.com");
        await allSettled(fetchStatusFx, { scope });
        expect(sent).toEqual(["standup", "standup"]);
        expect(shown()).toEqual([]);
      });

      it("the event stays off the screen after a sign-out of the other account", async () => {
        const { state, scope, remove, shown, refresh } = await google({ events: [mine, atWork, lunch], answers: [limit] });
        state.paused = ["me@example.com"];
        await remove(mine);
        await allSettled(signOutFx, { scope, params: WORK });
        await refresh();
        expect(shown()).toEqual(["lunch"]);
      });

      it("the event is shown to an account added after a sign-out of all", async () => {
        const { state, scope, remove, shown } = await google({ events: [mine, lunch], answers: [limit] });
        await remove(mine);
        await allSettled(signOutFx, { scope, params: undefined });
        state.accounts = [WORK];
        state.events = [atWork];
        await allSettled(fetchStatusFx, { scope });
        await allSettled(refreshRequested, { scope });
        expect(shown()).toEqual(["standup"]);
      });
    });

    it("an event refused again and again is kept once among the hidden ones, and hides no other one's place there", async () => {
      const walk = event("walk", 18);
      const offline: AppError = { kind: "network", message: "offline" };
      const { scope, remove, shown, refresh } = await google({ events: [dentist, lunch, walk], answers: [limit, limit, offline, limit, limit] });
      await remove(dentist);
      await remove(lunch);
      expect(shown()).toEqual(["walk"]);
      await remove(walk);
      expect(shown()).toEqual(["walk"]);
      await refresh();
      expect(scope.getState($hidden).map((h) => h.key).sort()).toEqual([dentist.key, lunch.key, walk.key]);
      expect(shown()).toEqual([]);
    });

    it("an event whose calendar was changed in the form is hidden where it is, and a later save of it keeps it", async () => {
      const { scope, sent, shown, refresh } = await google({ events: [dentist, lunch], answers: [limit] });
      const draft = { ...change(dentist).draft, calendarId: `${WORK}\u0000primary` };
      await allSettled(deleteRequested, { scope, params: { draft, scope: "this", event: dentist } });
      await allSettled(undoDismissed, { scope });
      expect(shown()).toEqual(["lunch"]);
      await allSettled(saveFx, { scope, params: { draft: { ...change(dentist).draft, title: "Keep" }, scope: "this" } });
      expect(shown()).toEqual(["dentist", "lunch"]);
      await refresh();
      expect(sent).toEqual(["dentist"]);
    });

    it("the copies of a meeting deleted with it stay off the screen too", async () => {
      const copy = inWork("dentist-copy");
      const both = { ...dentist, alsoIn: [{ calendarId: copy.calendarId, id: copy.id, own: true as const }] };
      const { state, remove, shown } = await google({ events: [both, lunch], answers: [limit] });
      state.events = [both, copy, lunch];
      await remove(both);
      expect(shown()).toEqual(["lunch"]);
    });

    describe.each([["this"], ["following"]] as const)("a deletion (%s) an older version left, chosen in the copy of the guest, and the organizer's copy on screen now", (days) => {
      const organizers = { ...inWork("copy"), recurringEventId: "s" };
      const left: Change = { draft: { ...change(dentist).draft, recurringEventId: "s", alsoIn: [{ calendarId: organizers.calendarId, id: organizers.id, recurringEventId: "s", own: true }] }, scope: days };
      const waiting = async () => google({ events: [organizers], left: [left], answers: [limit, limit, limit] });

      it("a change of that day by hand takes back the deletion of that day, not the one of all the following", async () => {
        const { state, scope, refresh, sent } = await waiting();
        await allSettled(saveFx, { scope, params: { draft: { ...change(organizers).draft, title: "Keep" }, scope: "this" } });
        const tries = sent.length;
        state.paused = [];
        await refresh();
        expect(ids(scope.getState($deleteJournal))).toEqual(days === "this" ? [] : ["dentist"]);
        if (days === "this") expect(sent).toHaveLength(tries);
      });
    });

    it.each([
      ["this", "the event itself", {}],
      ["following", "its series from here on", { recurringEventId: "s" }],
    ] as const)("a deletion (%s) chosen in a calendar both accounts have is taken back by a change of %s made in the other one", async (scopeOf, _, series) => {
      const team = (e: CalendarEvent, account: string): CalendarEvent => ({ ...e, ...series, account, calendarId: `${account}\u0000team@group.calendar.google.com` });
      const [chosen, seenByWork] = ["me@example.com", WORK].map((account) => team(dentist, account));
      const { state, scope, refresh, sent } = await google({ events: [seenByWork], left: [{ ...change(chosen), scope: scopeOf }], answers: [limit] });
      await allSettled(saveFx, { scope, params: { draft: { ...change(seenByWork).draft, title: "Keep" }, scope: scopeOf } });
      const tries = sent.length;
      await refresh();
      expect(scope.getState($deleteJournal)).toEqual([]);
      expect(sent).toHaveLength(tries);
      expect(state.events).toEqual([seenByWork]);
    });

    it("a change of a series from here on takes back its deletions chosen in both accounts, and a later one that waited for them goes at once", async () => {
      const team = (e: CalendarEvent, account: string): CalendarEvent => ({ ...e, recurringEventId: "s", account, calendarId: `${account}\u0000team@group.calendar.google.com` });
      const later = { ...team(dentist, WORK), id: "later", start: new Date(2026, 10, 18, 16), end: new Date(2026, 10, 18, 17) };
      const left: Change[] = [change(team(dentist, "me@example.com")), { ...change(team(dentist, WORK)), scope: "following" }, change(later)];
      const { scope, sent } = await google({ events: [team(dentist, WORK)], left, answers: [limit, limit] });
      expect(sent).not.toContain("later");
      await allSettled(saveFx, { scope, params: { draft: { ...change(team(dentist, WORK)).draft, title: "Keep" }, scope: "following" } });
      expect(sent.at(-1)).toBe("later");
      expect(scope.getState($deleteJournal)).toEqual([]);
    });

    describe("a deletion left before, chosen in the guest's copy, and the organizer's copy on screen now", () => {
      const host = { ...inWork("host"), recurringEventId: "s", alsoIn: [{ calendarId: dentist.calendarId, id: "guest", recurringEventId: "s", own: true as const }] };
      const guest = { ...event("guest", 9), recurringEventId: "s", alsoIn: [{ calendarId: host.calendarId, id: "host", recurringEventId: "s", own: true as const }] };
      const waiting = async (left: Change, onScreen: CalendarEvent = host) => {
        const app = await google({ events: [onScreen], left: [left], answers: [offline, offline] });
        app.sent.length = app.scopes.length = 0;
        return { ...app, chosen: (scope: Scope) => allSettled(deleteRequested, { scope: app.scope, params: { ...request(onScreen), scope } }) };
      };

      it.each([["this", "this"], ["following", "following"], ["following", "this"], ["this", "following"]] as const)("%s, then %s and Undo: nothing is deleted", async (before, now) => {
        const { scope, sent, chosen, refresh } = await waiting({ ...change(guest), scope: before });
        await chosen(now);
        await allSettled(undoClicked, { scope });
        await refresh();
        expect(sent).toEqual([]);
        expect(scope.getState($deleteJournal)).toEqual([]);
      });

      it.each([["following", "this"], ["this", "following"], ["this", "this"]] as const)("%s, then %s: only the later one is sent", async (before, now) => {
        const { scope, sent, chosen, refresh } = await waiting({ ...change(guest), scope: before });
        await chosen(now);
        expect(scope.getState($deleteJournal).map((c) => [c.draft.id, c.scope])).toEqual([["host", now]]);
        await allSettled(undoDismissed, { scope });
        await refresh();
        expect(new Set(sent)).toEqual(new Set(["host"]));
        expect(scope.getState($deleteJournal)).toEqual([]);
      });

      it.each([["this", "following"], ["following", "this"]] as const)("the organizer's account does not answer now, %s, then %s: its copy goes too, with the days chosen last, and only after the bar", async (before, now) => {
        const { scope, sent, chosen, refresh, scopes } = await waiting({ ...change(host), scope: before }, { ...guest, alsoIn: undefined });
        await chosen(now);
        expect(scope.getState($deleteJournal).map((c) => [c.draft.id, c.scope])).toEqual([["host", now], ["guest", now]]);
        await refresh();
        expect(sent).toEqual([]);
        await allSettled(undoDismissed, { scope });
        await refresh();
        expect(new Set(scopes)).toEqual(new Set([`guest ${now}`, `host ${now}`]));
        expect(scope.getState($deleteJournal)).toEqual([]);
      });

      it("a deletion that has not left the queue yet does not go after Undo, nor after another choice", async () => {
        for (const end of [undoClicked, undoDismissed]) {
          const sent: string[] = [];
          const release: (() => void)[] = [];
          const left = [change(lunch), { ...change(guest), scope: "following" as const }];
          const scope = fork({
            values: [[$leftoverDeletes, left], [$deleteJournal, left], [$events, [host]]],
            handlers: [
              [fetchStatusFx, async () => ({ clientSource: "file" as const, accounts: ["me@example.com", WORK].map((email) => ({ email, signedIn: true, features: [] })) })],
              [fetchCalendarsFx, async () => ({ calendars: [], failed: [], lost: [], temporarilyFailed: [] })],
              [fetchEventsFx, async ({ id }: { id: number }) => ({ events: [host], failed: [], lost: false, id })],
              [undoTimerFx, () => new Promise<number>(() => {})],
              [deleteFx, ({ draft, scope: days }: Change) => new Promise<void>((done) => {
                sent.push(`${draft.id} ${days}`);
                if (draft.id === "lunch") release.push(done);
                else done();
              })],
            ],
          });
          void scopeBind(fetchStatusFx, { scope })();
          await vi.waitFor(() => expect(sent).toEqual(["lunch this"]));
          scopeBind(deleteRequested, { scope })(request(host));
          scopeBind(end, { scope })();
          release[0]();
          await new Promise((done) => setTimeout(done, 20));
          expect(sent.slice(1)).toEqual(end === undoClicked ? [] : ["host this"]);
          expect(scope.getState($deleteJournal)).toEqual([]);
        }
      });

      it("after Undo a deletion Google had refused for a while hides nothing more, and another one that still waits does", async () => {
        const alone = { ...guest, alsoIn: undefined };
        const walk = event("walk", 18);
        const app = await google({ events: [host, lunch, walk], left: [change(alone), change(lunch), change(walk)], answers: [limit, limit, limit, limit] });
        expect(app.shown()).toEqual(["host"]);
        await allSettled(deleteRequested, { scope: app.scope, params: request(host) });
        await allSettled(undoClicked, { scope: app.scope });
        app.state.events = [alone, lunch, walk];
        app.state.paused = ["me@example.com", WORK];
        await app.refresh();
        expect(app.shown()).toEqual(["guest"]);
        expect(ids(app.scope.getState($deleteJournal))).toEqual(["lunch", "walk"]);
      });

      it("Undo of one example does not show another whose deletion is on its way", async () => {
        const example = (id: string): CalendarEvent => ({ ...event(id, 9), account: DEMO, calendarId: `${DEMO}\u0000demo` });
        const scope = fork({
          values: [[$events, [example("yoga"), example("tea")]]],
          handlers: [[undoTimerFx, () => new Promise<number>(() => {})], [deleteFx, () => new Promise<void>(() => {})], [fetchEventsFx, async ({ id }: { id: number }) => ({ events: [example("yoga"), example("tea")], failed: [], lost: false, id })]],
        });
        for (const id of ["yoga", "tea"]) scopeBind(deleteRequested, { scope })(request(example(id)));
        scopeBind(undoClicked, { scope })();
        await vi.waitFor(() => expect(scope.getState($events).map((e) => e.id)).toEqual(["tea"]));
        expect(scope.getState($hidden)).toHaveLength(1);
      });

      it("the organizer's account does not answer now: the same copy again takes the place of the one that waits", async () => {
        const alone = { ...guest, alsoIn: undefined };
        const sameCopy = await waiting(change(guest), alone);
        await sameCopy.chosen("this");
        expect(ids(sameCopy.scope.getState($deleteJournal))).toEqual(["guest"]);
        await allSettled(undoDismissed, { scope: sameCopy.scope });
        await sameCopy.refresh();
        expect(new Set(sameCopy.scopes)).toEqual(new Set(["guest this"]));
        expect(sameCopy.scope.getState($deleteJournal)).toEqual([]);
      });

      it("the organizer's account does not answer now: its deletion still waits, and Undo takes back both", async () => {
        const left = change(host);
        const alone = { ...guest, alsoIn: undefined };
        const again = await waiting(left, alone);
        await again.chosen("this");
        expect(ids(again.scope.getState($deleteJournal))).toEqual(["host", "guest"]);
        await allSettled(undoClicked, { scope: again.scope });
        await again.refresh();
        expect(again.scope.getState($deleteJournal)).toEqual([]);
        expect(again.sent).toEqual([]);
      });
    });

    it("a second deletion made through the other account that has the calendar, and Undo: nothing is deleted", async () => {
      const team = (account: string): CalendarEvent => ({ ...dentist, account, calendarId: `${account}\u0000team@group.calendar.google.com` });
      const { scope, sent, refresh } = await google({ events: [team(WORK)], left: [change(team("me@example.com"))], answers: [offline] });
      sent.length = 0;
      await allSettled(deleteRequested, { scope, params: request(team(WORK)) });
      await allSettled(undoClicked, { scope });
      await refresh();
      expect(sent).toEqual([]);
      expect(scope.getState($deleteJournal)).toEqual([]);
    });

    describe.each([["the guest's", "guest", "host"], ["the organizer's", "host", "guest"]])("a deletion of %s copy alone waits, as the other account was silent, and the other copy is on screen now", (_, waits, shown) => {
      const copies = {
        guest: { ...event("guest", 9), recurringEventId: "s" },
        host: { ...inWork("host"), recurringEventId: "s" },
      } as Record<string, CalendarEvent>;
      const onScreen = { ...copies[shown], alsoIn: [{ calendarId: copies[waits].calendarId, id: waits, recurringEventId: "s", own: true as const }] };
      const keep = { draft: { ...change(onScreen).draft, id: shown, title: "Keep" }, patch: { title: "Keep" } };

      it.each([
        ["a save", (scope: EffectorScope) => allSettled(saveFx, { scope, params: { draft: keep.draft, scope: "this" } })],
        ["a quick change", (scope: EffectorScope) => allSettled(patchFx, { scope, params: keep })],
        ["a drag", (scope: EffectorScope) => allSettled(moveFx, { scope, params: { event: onScreen, start: onScreen.start, end: onScreen.end } })],
        ["an answer", (scope: EffectorScope) => allSettled(rsvpFx, { scope, params: { event: onScreen, status: "accepted" } })],
      ])("%s of the meeting takes the deletion back", async (_name, act) => {
        const { scope, sent, refresh } = await google({ events: [onScreen], left: [change(copies[waits])], answers: [offline] });
        sent.length = 0;
        await act(scope);
        await refresh();
        expect(sent).toEqual([]);
        expect(scope.getState($deleteJournal)).toEqual([]);
      });

      it("a change of one day does not take back the deletion of all the following", async () => {
        const { scope, scopes, refresh } = await google({ events: [onScreen], left: [{ ...change(copies[waits]), scope: "following" }], answers: [offline, offline] });
        scopes.length = 0;
        await allSettled(saveFx, { scope, params: { draft: keep.draft, scope: "this" } });
        await refresh();
        expect(scopes).toEqual([`${waits} following`]);
        await allSettled(saveFx, { scope, params: { draft: keep.draft, scope: "following" } });
        await refresh();
        expect(scopes).toHaveLength(1);
        expect(scope.getState($deleteJournal)).toEqual([]);
      });
    });

    it("a deletion stays when an event with the same id is changed in another calendar", async () => {
      const invitation = { ...inWork("dentist"), calendarId: `${WORK}\u0000work@group.calendar.google.com` };
      const { scope, sent, refresh } = await google({ events: [invitation], left: [change(dentist)], answers: [limit] });
      expect(sent).toEqual(["dentist"]);
      await allSettled(saveFx, { scope, params: { draft: { ...change(invitation).draft, title: "Keep" }, scope: "this" } });
      expect(ids(scope.getState($deleteJournal))).toEqual(["dentist"]);
      await refresh();
      expect(sent).toEqual(["dentist", "dentist"]);
    });

    it("deletions left from before go one after another, the events are not shown meanwhile and are read again once, after the last", async () => {
      const events = [dentist, lunch, event("walk", 18), event("tea", 19)];
      const { state, sent, read, shown } = await google({ events, left: events.slice(0, 3).map(change) });
      expect(sent).toEqual(["dentist", "lunch", "walk"]);
      expect(state.most).toBe(1);
      expect(shown()).toEqual(["tea"]);
      expect(read).toHaveBeenCalledTimes(2);
    });

    it("a meeting with a copy in the account Google refused waits too", async () => {
      const report = inWork("report");
      const shared = { ...change(report), draft: { ...change(report).draft, alsoIn: [{ calendarId: CAL, id: "report-copy", own: true as const }] } };
      const { sent } = await google({ events: [dentist, report], left: [change(dentist), shared], answers: [limit] });
      expect(sent).toEqual(["dentist"]);
    });

    it("the rest of the account waits with the one Google refused, another account's go on", async () => {
      const left = [dentist, inWork("report"), lunch].map(change);
      const { state, scope, sent, shown, refresh } = await google({ events: [dentist, inWork("report"), lunch], left, answers: [limit] });
      expect(sent).toEqual(["dentist", "report"]);
      expect(ids(scope.getState($leftoverDeletes)).sort()).toEqual(["dentist", "lunch"]);
      expect(shown()).toEqual([]);
      state.paused = [];
      await refresh();
      expect(sent.slice(2).sort()).toEqual(["dentist", "lunch"]);
      expect(scope.getState($deleteJournal)).toEqual([]);
    });
  });

  it("a deletion that failed for a while and was then refused as signed out waits for a sign-in, not for the calendars", async () => {
    const deleted = vi.fn<(c: Change) => Promise<undefined>>()
      .mockRejectedValueOnce({ kind: "unavailable", message: "locked" })
      .mockRejectedValue({ kind: "not_signed_in", message: "expired" });
    const scope = fork({
      handlers: [
        [fetchStatusFx, async () => ({ clientSource: "file" as const, accounts: [{ email: "me@example.com", signedIn: true, features: [] }] })],
        [fetchCalendarsFx, async () => ({ calendars: [], failed: [], lost: [] })],
        [fetchEventsFx, async ({ id }: { id: number }) => ({ events: [], failed: [], lost: false, id })],
        [deleteFx, deleted],
      ],
    });
    await allSettled(fetchStatusFx, { scope });
    await allSettled($deleteJournal, { scope, params: [change(dentist), change(lunch)] });
    await allSettled(deleteFx, { scope, params: change(dentist) });
    await allSettled(refreshRequested, { scope });
    expect(deleted).toHaveBeenCalledTimes(2);
    await allSettled(refreshRequested, { scope });
    expect(deleted).toHaveBeenCalledTimes(2);
  });

  it("a deletion the computer did not let out goes at the next sign-in", async () => {
    const deleted = vi.fn().mockRejectedValueOnce({ kind: "unavailable", message: "Credential store: locked" }).mockResolvedValue(undefined);
    const status = async () => ({ clientSource: "file" as const, accounts: [{ email: "me@example.com", signedIn: true, features: [] }] });
    const scope = fork({
      values: [[$leftoverDeletes, [change(dentist)]], [$deleteJournal, [change(dentist)]]],
      handlers: [[deleteFx, deleted], [fetchStatusFx, status], [signInFx, async () => "me@example.com"],
        [fetchCalendarsFx, async () => ({ calendars: [], failed: ["me@example.com"], lost: [] })]],
    });
    await allSettled(fetchStatusFx, { scope });
    expect(ids(scope.getState($deleteJournal))).toEqual(["dentist"]);
    expect(ids(scope.getState($leftoverDeletes))).toEqual(["dentist"]);
    await allSettled(signInFx, { scope, params: undefined });
    expect(deleted).toHaveBeenCalledTimes(2);
    expect(scope.getState($deleteJournal)).toEqual([]);
  });

  it("Google refusing even a fresh token while the account stays signed in doesn't resend the deletion in a loop", async () => {
    let attempts = 0;
    const scope = fork({
      values: [[$leftoverDeletes, [change(dentist)]], [$deleteJournal, [change(dentist)]]],
      handlers: [[deleteFx, () => (++attempts < 5 ? Promise.reject({ kind: "not_signed_in", message: "401" }) : undefined)],
        [fetchStatusFx, async () => ({ clientSource: "file" as const, accounts: [{ email: "me@example.com", signedIn: true, features: [] }] })]],
    });
    await allSettled(fetchStatusFx, { scope });
    expect(attempts).toBe(1);
    expect(ids(scope.getState($leftoverDeletes))).toEqual(["dentist"]);
  });

  it("signing in again to the deletion's account resends it", async () => {
    const deleted: Change[] = [];
    const status = async () => ({ clientSource: "file" as const, accounts: [{ email: "me@example.com", signedIn: true, features: [] }] });
    const scope = fork({
      values: [[$leftoverDeletes, [change(dentist)]], [$deleteJournal, [change(dentist)]]],
      handlers: [[deleteFx, (c: Change) => {
          deleted.push(c);
          return Promise.reject({ kind: "not_signed_in", message: "401" });
        }],
        [fetchStatusFx, status], [signInFx, async () => "ME@example.com"]],
    });
    await allSettled(fetchStatusFx, { scope });
    await allSettled(signInFx, { scope, params: undefined });
    expect(ids(deleted)).toEqual(["dentist", "dentist"]);
  });

  it("when the deletion reached Google, the event isn't hidden anymore", async () => {
    const scope = scopeWith({}, () => Promise.reject({ kind: "google", message: "403: Forbidden", status: 403 }));
    await allSettled(deleteRequested, { scope, params: request(dentist) });
    await allSettled(deleteFx, { scope, params: change(dentist) });
    await allSettled(fetchEventsFx, { scope, params: { calendars: [], range: { start: new Date(), end: new Date() }, id: 1 } });
    expect(scope.getState($events).map((e) => e.id)).toEqual(["dentist"]);
  });

  it("an empty log that can't be written is not reported, a log with a deletion is, and the failure is logged", async () => {
    computer.fill();
    const failed = vi.fn();
    const scope = fork({
      values: [[$events, [dentist]]],
      handlers: [[undoTimerFx, () => -1], [deleteFx, () => undefined]],
    });
    createWatch({ unit: persistDeleteFx.fail, fn: ({ params }) => failed(params.length), scope });
    const reported = watch(scope, actionFailed);
    await allSettled(deleteRequested, { scope, params: request(dentist) });
    expect(scope.getState($actionError)).toBe(t.errors.deleteNotSaved);
    await allSettled(undoClicked, { scope });
    expect(failed.mock.calls.map(([n]) => n)).toEqual([1, 0]);
    expect(reported).toHaveBeenCalledTimes(1);
    expect(vi.mocked(logError)).toHaveBeenCalledWith("saving the deletion log failed", expect.any(Error));
  });
});

describe("sign-out during a deletion", () => {
  const WORK_CAL = "work@example.com\u0000primary";
  const meeting: CalendarEvent = { ...event("meeting", 10), key: `${WORK_CAL}\u0000meeting`, calendarId: WORK_CAL, account: "work@example.com" };

  it("a deletion chosen while another account signs out stays hidden with its bar, and goes once", async () => {
    let leave!: () => void;
    const timers = manualTimers();
    const deleted: Change[] = [];
    const scope = fork({
      values: [[$events, [dentist, meeting]]],
      handlers: [
        [signOutFx, () => new Promise<void>((done) => (leave = done))],
        [fetchStatusFx, () => null],
        [fetchEventsFx, async ({ id }: { id: number }) => ({ events: [meeting, { ...lunch, calendarId: WORK_CAL }], failed: [], lost: false, id })],
        [deleteFx, (c: Change) => void deleted.push(c)],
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
    expect(deleted.map((c) => c.draft.id)).toEqual(["meeting"]);
    expect(scope.getState($deleteJournal)).toEqual([]);
  });

  it("a deletion chosen in the account that is signing out waits for its next sign-in", async () => {
    let leave!: () => void;
    let accounts = [{ email: "me@example.com", signedIn: true, features: [] }];
    const deleted: Change[] = [];
    const scope = fork({
      values: [[$events, [dentist]]],
      handlers: [
        [signOutFx, () => new Promise<void>((done) => (leave = done))],
        [fetchStatusFx, async () => ({ clientSource: "file" as const, accounts })],
        [fetchCalendarsFx, async () => ({ calendars: [], failed: [], lost: [] })],
        [fetchEventsFx, async ({ id }: { id: number }) => ({ events: [], failed: [], lost: false, id })],
        [deleteFx, (c: Change) => void deleted.push(c)],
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
    expect(deleted.map((c) => c.draft.id)).toEqual(["dentist"]);
  });

  it.each([["me@example.com", null], [undefined, null], ["work@example.com", "moved"]])("the bar of a move goes with its account (signing out of %s)", async (account, bar) => {
    const scope = fork({
      values: [[$events, [dentist]]],
      handlers: [[moveFx, async () => undefined], [undoTimerFx, () => -1], [signOutFx, async () => undefined], [fetchStatusFx, () => null]],
    });
    await allSettled(eventMoved, { scope, params: { event: dentist, start: lunch.start, end: lunch.end } });
    expect(scope.getState($undo)?.kind).toBe("moved");
    await allSettled(signOutFx, { scope, params: account });
    expect(scope.getState($undo)?.kind ?? null).toBe(bar);
    expect(scope.getState($leftoverDeletes)).toEqual([]);
  });

  it.each([["me@example.com", null], [undefined, null], ["work@example.com", "moved"]])("a move confirmed after a sign-out of %s shows no bar with an event of an account that is gone", async (account, bar) => {
    let confirm!: () => void;
    const scope = fork({
      values: [[$events, [dentist]]],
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
      values: [[$events, [dentist]]],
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
    const scope = fork({
      values: [[$events, [dentist, meeting]]],
      handlers: [
        [signOutFx, signedOut],
        [fetchStatusFx, () => null],
        [deleteFx, () => new Promise<void>((done) => answers.push(done))],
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
    const scope = fork({ values: [[$events, [dentist]]], handlers: [[moveFx, async () => undefined], [undoTimerFx, () => -1], [signOutFx, signedOut]] });
    await allSettled(moveFx, { scope, params: { event: dentist, start: new Date(2026, 10, 12, 9), end: new Date(2026, 10, 12, 10) } });
    await allSettled(signOutClicked, { scope, params: "me@example.com" });
    expect(signedOut).toHaveBeenCalledWith("me@example.com");
  });

  it("resumes only after its own deletion, once, and closes the bar", async () => {
    let finish!: () => void;
    const resumed = vi.fn();
    const scope = fork({
      values: [[$events, [dentist, lunch]]],
      handlers: [
        [deleteFx, (c: Change) => (c.draft.id === "dentist" ? new Promise<void>((done) => (finish = done)) : undefined)],
        [undoTimerFx, () => -1],
        [signOutFx, async () => undefined],
      ],
    });
    createWatch({ unit: signOutResumed, fn: resumed, scope });
    await allSettled(deleteRequested, { scope, params: request(dentist) });
    const signOut = allSettled(signOutClicked, { scope, params: "me@example.com" });
    await Promise.resolve();
    expect(scope.getState($undo)).toBeNull();
    const remove = scopeBind(deleteFx, { scope });
    await remove(change(lunch));
    expect(resumed).not.toHaveBeenCalled();
    finish();
    await signOut;
    expect(resumed).toHaveBeenCalledWith("me@example.com");
    const again = remove(change(dentist));
    finish();
    await again;
    expect(resumed).toHaveBeenCalledTimes(1);
  });
});

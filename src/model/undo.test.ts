// "Undo" after move and delete: deletion goes to Google not immediately, but when the "Undo" bar has disappeared
import { allSettled, createWatch, fork, scopeBind, type Scope as AppScope } from "effector";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppError, CalendarEvent, EventDraft, Scope } from "@/shared/api/types";

type Change = { draft: EventDraft; scope: Scope };
import { toCalendarEvent } from "@/shared/api/google-events";
import type { AllCalendars } from "@/shared/api/calendar";
import { deleteClicked, deleteFx, deleteRequested, eventMoved, eventOpened, moveFx, patchFx, rsvpFx, saveFx, scopeChosen } from "./editor";
import { fromEvent } from "./event-draft";
import { $events, $actionError, actionErrorClosed, actionFailed, actionStarted, fetchEventsFx, rereadRequested } from "./events";
import { t } from "@/shared/i18n";
import { $visibility, fetchCalendarsFx } from "./calendars";
import { nextClicked } from "./view";
import { fetchStatusFx, signOutClicked, signOutFx } from "./auth";
import { $deleteJournal, $leftoverDeletes, $undo, persistDeleteFx, restoreMoveFx, undoClicked, undoDismissed, undoExpired, undoPaused, undoResumed, undoTimerFx } from "./undo";

const make = (id: string, summary: string, start: string, end: string, extra: object = {}) =>
  toCalendarEvent("me@example.com\u0000primary", {
    id,
    summary,
    start: { dateTime: start },
    end: { dateTime: end },
    organizer: { email: "me@example.com", self: true },
    ...extra,
  }) as CalendarEvent;

const dentist = make("e1", "Dentist", "2026-11-11T16:00:00+01:00", "2026-11-11T16:45:00+01:00");
const lunch = make("e2", "Lunch", "2026-11-12T13:00:00+01:00", "2026-11-12T14:00:00+01:00");
const yoga = (day: number) =>
  make(`y_2026111${day}`, "Yoga", `2026-11-1${day}T07:00:00+01:00`, `2026-11-1${day}T08:00:00+01:00`, {
    recurringEventId: "y",
    originalStartTime: { dateTime: `2026-11-1${day}T07:00:00+01:00` },
  });

type Deleted = { draft: EventDraft; scope: Scope };

const setup = (events: CalendarEvent[] = [dentist, lunch]) => {
  const deleted: Deleted[] = [];
  const moved: { start: Date; end: Date }[] = [];
  const restored: { event: CalendarEvent; start: Date; end: Date }[] = [];
  const timers: number[] = [];
  const scope = fork({
    values: [[$events, events]],
    handlers: [
      [deleteFx, (c: Deleted) => void deleted.push(c)],
      [moveFx, ({ start, end }: { start: Date; end: Date }) => void moved.push({ start, end })],
      [restoreMoveFx, (r: { event: CalendarEvent; start: Date; end: Date }) => void restored.push(r)],
      // the timer doesn't fire by itself: the test decides when "Undo" disappears
      [undoTimerFx, ({ ms }: { ms: number }) => (timers.push(ms), -1)],
      [persistDeleteFx, () => undefined],
    ],
  });
  const titles = () => scope.getState($events).map((e) => e.title);
  const expire = () => allSettled(undoExpired, { scope, params: scope.getState($undo)?.id ?? -1 });
  return { scope, deleted, moved, restored, timers, titles, expire };
};

/** delete right away, without waiting for requests already in flight */
const removeNow = (scope: AppScope, e: CalendarEvent) => {
  scopeBind(eventOpened, { scope })(e);
  scopeBind(deleteClicked, { scope })();
};

const remove = async (scope: AppScope, e: CalendarEvent) => {
  await allSettled(eventOpened, { scope, params: e });
  await allSettled(deleteClicked, { scope });
};

describe("undo delete", () => {
  it("the event disappears from the screen right away and is deleted in Google when 'Undo' has disappeared", async () => {
    const { scope, deleted, timers, titles, expire } = setup();
    await remove(scope, dentist);
    expect(titles()).toEqual(["Lunch"]);
    expect(scope.getState($undo)).toMatchObject({ kind: "deleted", title: "Dentist" });
    expect(timers).toEqual([8000]);
    expect(deleted).toEqual([]);

    await expire();
    expect(deleted).toHaveLength(1);
    expect(deleted[0]).toMatchObject({ draft: { id: "e1" }, scope: "this" });
    expect(scope.getState($undo)).toBeNull();
  });

  it("asking to delete takes the previous action error out of the bar", async () => {
    const { scope } = setup();
    await allSettled(actionFailed, { scope, params: "Couldn't save the task: Offline" });
    await remove(scope, dentist);
    expect(scope.getState($actionError)).toBeNull();
  });

  it("the deletion that goes to Google by itself keeps the error of an action made meanwhile", async () => {
    const { scope, deleted, expire } = setup();
    await remove(scope, dentist);
    await allSettled(actionFailed, { scope, params: "Couldn't save the task: Offline" });
    await expire();
    expect(deleted).toHaveLength(1);
    expect(scope.getState($actionError)).toBe("Couldn't save the task: Offline");
  });

  it("'Undo' brings the event back, and nothing goes to Google", async () => {
    const { scope, deleted, titles, expire } = setup();
    await remove(scope, dentist);
    const id = scope.getState($undo)?.id;
    await allSettled(undoClicked, { scope });
    expect(titles()).toEqual(["Lunch", "Dentist"]);
    expect(scope.getState($undo)).toBeNull();
    // the old bar's timer fired later — deletes nothing
    await allSettled(undoExpired, { scope, params: id ?? -1 });
    await expire();
    expect(deleted).toEqual([]);
  });

  it("while the mouse is over the bar it doesn't disappear; then 4 more seconds", async () => {
    const { scope, deleted, timers, expire } = setup();
    await remove(scope, dentist);
    const first = scope.getState($undo)?.id ?? -1;
    await allSettled(undoPaused, { scope });
    await allSettled(undoExpired, { scope, params: first });
    expect(deleted).toEqual([]);
    expect(scope.getState($undo)).not.toBeNull();
    await allSettled(undoResumed, { scope });
    expect(timers).toEqual([8000, 4000]);
    await expire();
    expect(deleted).toHaveLength(1);
  });

  it("× closes the bar and sends the deletion right away", async () => {
    const { scope, deleted } = setup();
    await remove(scope, dentist);
    await allSettled(undoDismissed, { scope });
    expect(deleted).toHaveLength(1);
    expect(scope.getState($undo)).toBeNull();
  });

  it("the next deletion sends the previous one right away", async () => {
    const { scope, deleted, titles } = setup();
    await remove(scope, dentist);
    await remove(scope, lunch);
    expect(deleted.map((d) => d.draft.id)).toEqual(["e1"]);
    expect(titles()).toEqual([]);
    expect(scope.getState($undo)).toMatchObject({ title: "Lunch" });
  });

  it("a refresh from Google while 'Undo' is visible doesn't bring the event back to the screen", async () => {
    // replace the load with a Google response where the event still exists
    const reloaded = fork({
      values: [[$events, [dentist, lunch]]],
      handlers: [
        [fetchEventsFx, async () => ({ events: [dentist, lunch], failed: [], lost: false, id: 0 })],
        [deleteFx, () => undefined],
        [undoTimerFx, () => -1],
      ],
    });
    await remove(reloaded, dentist);
    await allSettled(fetchEventsFx, {
      scope: reloaded,
      params: { calendars: [], range: { start: new Date(2026, 10, 9), end: new Date(2026, 10, 16) }, id: 0 },
    });
    expect(reloaded.getState($events).map((e) => e.title)).toEqual(["Lunch"]);
  });

  it("'this and following' on a series hides occurrences from this day, 'this' — only one", async () => {
    const { scope, titles, deleted, expire } = setup([yoga(1), yoga(2), yoga(3), lunch]);
    await allSettled(eventOpened, { scope, params: yoga(2) });
    await allSettled(deleteClicked, { scope });
    await allSettled(scopeChosen, { scope, params: "following" });
    expect(titles()).toEqual(["Yoga", "Lunch"]);
    await expire();
    expect(deleted[0]).toMatchObject({ draft: { id: "y_20261112" }, scope: "following" });

    const single = setup([yoga(1), yoga(2), yoga(3)]);
    await allSettled(eventOpened, { scope: single.scope, params: yoga(2) });
    await allSettled(deleteClicked, { scope: single.scope });
    await allSettled(scopeChosen, { scope: single.scope, params: "this" });
    expect(single.scope.getState($events).map((e) => e.id)).toEqual(["y_20261111", "y_20261113"]);
  });
});

describe("undo move", () => {
  const start = new Date(2026, 10, 13, 10, 0);
  const end = new Date(2026, 10, 13, 10, 45);

  it("'Undo' restores the previous time and doesn't offer to undo the undo itself", async () => {
    const { scope, moved, restored } = setup();
    await allSettled(eventMoved, { scope, params: { event: dentist, start, end } });
    expect(scope.getState($undo)).toMatchObject({ kind: "moved", title: "Dentist" });
    expect(scope.getState($events).find((e) => e.id === "e1")?.start).toEqual(start);

    await allSettled(undoClicked, { scope });
    expect(moved).toEqual([{ start, end }]);
    expect(restored.map((r) => ({ start: r.start, end: r.end }))).toEqual([{ start: dentist.start, end: dentist.end }]);
    expect(scope.getState($events).find((e) => e.id === "e1")?.start).toEqual(dentist.start);
    expect(scope.getState($undo)).toBeNull();
  });

  it("undo changes only the time: an edit made after the move stays", async () => {
    const { scope, restored } = setup();
    await allSettled(eventMoved, { scope, params: { event: dentist, start, end } });
    // while the bar is visible, the event's color was changed (Ctrl+K)
    const recolored = scope.getState($events).map((e) => (e.id === "e1" ? { ...e, colorId: "11" } : e));
    await allSettled($events, { scope, params: recolored });
    await allSettled(undoClicked, { scope });
    expect(restored[0].event).toMatchObject({ colorId: "11" });
    expect(restored[0]).toMatchObject({ start: dentist.start, end: dentist.end });
  });

  it("the bar appears only when Google confirmed the move: the undo doesn't overtake it", async () => {
    let done = () => {};
    const scope = fork({
      values: [[$events, [dentist]]],
      handlers: [
        [moveFx, () => new Promise<void>((r) => (done = r))],
        [undoTimerFx, () => -1],
      ],
    });
    const moving = allSettled(eventMoved, { scope, params: { event: dentist, start, end } });
    await Promise.resolve();
    expect(scope.getState($undo)).toBeNull();
    done();
    await moving;
    expect(scope.getState($undo)).toMatchObject({ kind: "moved" });
  });

  it("a move sends the pending deletion right away", async () => {
    const { scope, deleted } = setup();
    await remove(scope, lunch);
    await allSettled(eventMoved, { scope, params: { event: dentist, start, end } });
    expect(deleted.map((d) => d.draft.id)).toEqual(["e2"]);
    expect(scope.getState($undo)).toMatchObject({ kind: "moved" });
  });

  it("the move failed — nothing to undo", async () => {
    const scope = fork({
      values: [[$events, [dentist]]],
      handlers: [
        [moveFx, () => Promise.reject({ kind: "network", message: "нет сети" })],
        [undoTimerFx, () => -1],
      ],
    });
    await allSettled(eventMoved, { scope, params: { event: dentist, start: new Date(2026, 10, 13, 10), end: new Date(2026, 10, 13, 11) } });
    expect(scope.getState($undo)).toBeNull();
  });
});

describe("deletion is not lost", () => {
  /** the calendars do not come: their answer would send the deletions that failed for a while again */
  const noCalendars: [typeof fetchCalendarsFx, (request: { accounts: string[] }) => Promise<AllCalendars>] = [fetchCalendarsFx, async ({ accounts }: { accounts: string[] }) => ({ calendars: [], failed: accounts, lost: [] })];

  it("signing out of an account waits until the pending deletion reaches Google", async () => {
    const order: string[] = [];
    const scope = fork({
      values: [[$events, [dentist, lunch]]],
      handlers: [
        [deleteFx, async () => void order.push("delete")],
        [signOutFx, async (account: string) => void order.push(`sign out ${account}`)],
        [persistDeleteFx, () => undefined],
        [undoTimerFx, () => -1],
      ],
    });
    await remove(scope, dentist);
    await allSettled(signOutClicked, { scope, params: "work@example.com" });
    expect(order).toEqual(["delete", "sign out work@example.com"]);
    expect(scope.getState($undo)).toBeNull();
  });

  it("without a pending deletion sign-out happens right away", async () => {
    const order: string[] = [];
    const scope = fork({
      handlers: [[signOutFx, async () => void order.push("sign out")]],
    });
    await allSettled(signOutClicked, { scope, params: "work@example.com" });
    expect(order).toEqual(["sign out"]);
  });

  // deletion log on disk: a deletion is erased from it only when Google has responded
  const journal = (saved: unknown[]) => (saved.at(-1) as Change[] | undefined)?.map((c) => c.draft.id) ?? [];

  it.each(["edit", "move", "patch", "rsvp", "undone move"])("a successful %s retires only that event's failed deletion, including on disk", async (action) => {
    const saved: Change[][] = [];
    const scope = fork({
      values: [[$events, [dentist, lunch]]],
      handlers: [
        [deleteFx, () => Promise.reject({ kind: "network", message: "offline" })],
        [persistDeleteFx, (list: Change[]) => void saved.push(list)],
        [undoTimerFx, () => -1],
        [saveFx, () => undefined],
        [moveFx, () => undefined],
        [patchFx, () => undefined],
        [rsvpFx, () => undefined],
        [restoreMoveFx, () => undefined],
      ],
    });
    for (const event of [dentist, lunch]) {
      await remove(scope, event);
      await allSettled(undoDismissed, { scope });
    }
    expect(journal(saved)).toEqual(["e1", "e2"]);
    const draft = { ...fromEvent(dentist), id: dentist.id };
    if (action === "edit") {
      await allSettled(saveFx, { scope, params: { draft, scope: "this" } });
      expect(journal(saved)).toEqual(["e1", "e2"]); // unchanged form sends nothing
      await allSettled(saveFx, { scope, params: { draft: { ...draft, title: "Keep" }, scope: "this" } });
    } else if (action === "move") {
      await allSettled(eventMoved, { scope, params: { event: dentist, start: lunch.start, end: lunch.end } });
    } else if (action === "rsvp") {
      await allSettled(rsvpFx, { scope, params: { event: dentist, status: "accepted" } });
    } else if (action === "undone move") {
      await allSettled(restoreMoveFx, { scope, params: { event: dentist, start: dentist.start, end: dentist.end } });
    } else {
      await allSettled(patchFx, { scope, params: { draft: { ...draft, originalCalendarId: undefined, colorId: "2" }, patch: { colorId: "2" } } });
    }
    expect(journal(saved)).toEqual(["e2"]);
    expect(scope.getState($deleteJournal)).toEqual(saved.at(-1));
    expect(scope.getState($leftoverDeletes)).toEqual(saved.at(-1));
    await allSettled(saveFx, { scope, params: { draft: { ...fromEvent(lunch), title: "Keep" }, scope: "this" } });
    expect(journal(saved)).toEqual([]);
    expect(scope.getState($leftoverDeletes)).toEqual([]);
  });

  it.each(["edit", "move", "patch", "rsvp"])("a single-occurrence %s keeps a failed deletion of the series from that occurrence", async (action) => {
    const occurrence = yoga(2);
    const series: Change = { draft: fromEvent(occurrence), scope: "following" };
    const scope = fork({
      values: [
        [$leftoverDeletes, [series]],
        [$deleteJournal, [series]],
      ],
      handlers: [
        [persistDeleteFx, () => undefined],
        [saveFx, () => undefined],
        [moveFx, () => undefined],
        [patchFx, () => undefined],
        [rsvpFx, () => undefined],
        [undoTimerFx, () => -1],
      ],
    });
    const draft = { ...fromEvent(occurrence), id: occurrence.id };
    if (action === "edit") await allSettled(saveFx, { scope, params: { draft: { ...draft, title: "Keep" }, scope: "this" } });
    else if (action === "move") await allSettled(eventMoved, { scope, params: { event: occurrence, start: lunch.start, end: lunch.end } });
    else if (action === "patch") await allSettled(patchFx, { scope, params: { draft: { ...draft, colorId: "2" }, patch: { colorId: "2" } } });
    else await allSettled(rsvpFx, { scope, params: { event: occurrence, status: "accepted" } });
    expect(scope.getState($deleteJournal)).toEqual([series]);
    expect(scope.getState($leftoverDeletes)).toEqual([series]);

    await allSettled(saveFx, { scope, params: { draft: { ...draft, title: "Keep" }, scope: "following" } });
    expect(scope.getState($deleteJournal)).toEqual([]);
    expect(scope.getState($leftoverDeletes)).toEqual([]);
  });

  it("'this and following' that changed nothing keeps a failed deletion of that occurrence", async () => {
    const occurrence = yoga(2);
    const single: Change = { draft: fromEvent(occurrence), scope: "this" };
    const scope = fork({
      values: [
        [$leftoverDeletes, [single]],
        [$deleteJournal, [single]],
      ],
      handlers: [[persistDeleteFx, () => undefined], [saveFx, () => undefined]],
    });
    await allSettled(saveFx, { scope, params: { draft: fromEvent(occurrence, ["RRULE:FREQ=WEEKLY"]), scope: "following" } });
    expect(scope.getState($deleteJournal)).toEqual([single]);
    expect(scope.getState($leftoverDeletes)).toEqual([single]);
  });

  it("an edit of one occurrence retires that occurrence's own failed deletion", async () => {
    const occurrence = yoga(2);
    const single: Change = { draft: fromEvent(occurrence), scope: "this" };
    const scope = fork({
      values: [
        [$leftoverDeletes, [single]],
        [$deleteJournal, [single]],
      ],
      handlers: [[persistDeleteFx, () => undefined], [saveFx, () => undefined]],
    });
    await allSettled(saveFx, { scope, params: { draft: { ...fromEvent(occurrence), title: "Keep" }, scope: "this" } });
    expect(scope.getState($deleteJournal)).toEqual([]);
  });

  it("an edit finished while the journal resends the deletion retires it even if the resend fails", async () => {
    const leftover: Change = { draft: fromEvent(dentist), scope: "this" };
    let fail!: () => void;
    const scope = fork({
      values: [
        [$leftoverDeletes, [leftover]],
        [$deleteJournal, [leftover]],
      ],
      handlers: [
        [deleteFx, () => new Promise<void>((_, reject) => (fail = () => reject({ kind: "network", message: "offline" })))],
        [persistDeleteFx, () => undefined],
        [saveFx, () => undefined],
        [fetchEventsFx, () => ({ events: [], failed: [] })],
        [fetchStatusFx, () => ({ clientSource: "file", accounts: [{ email: "me@example.com", signedIn: true, features: [] }] })],
      ],
    });
    const checked = allSettled(fetchStatusFx, { scope });
    await vi.waitFor(() => expect(fail).toBeTypeOf("function"));
    await scopeBind(saveFx, { scope })({ draft: { ...fromEvent(dentist), title: "Keep" }, scope: "this" });
    fail();
    await checked;
    expect(scope.getState($deleteJournal)).toEqual([]);
    expect(scope.getState($leftoverDeletes)).toEqual([]);
  });

  it("a resend that already failed does not let a late save cancel a newer deletion of the event", async () => {
    let finish!: () => void;
    const scope = fork({
      values: [
        [$events, [dentist, lunch]],
        [$leftoverDeletes, [{ draft: fromEvent(dentist), scope: "this" }]],
        [$deleteJournal, [{ draft: fromEvent(dentist), scope: "this" }]],
      ],
      handlers: [
        [deleteFx, () => Promise.reject({ kind: "network", message: "offline" })],
        [saveFx, () => new Promise<undefined>((done) => { finish = () => done(undefined); })],
        [persistDeleteFx, () => undefined],
        [undoTimerFx, () => -1],
        [fetchEventsFx, () => ({ events: [], failed: [] })],
        [fetchStatusFx, () => ({ clientSource: "file", accounts: [{ email: "me@example.com", signedIn: true, features: [] }] })],
      ],
    });
    await allSettled(fetchStatusFx, { scope });
    const saving = allSettled(saveFx, { scope, params: { draft: { ...fromEvent(dentist), title: "Keep" }, scope: "this" } });
    scopeBind(deleteRequested, { scope })({ draft: fromEvent(dentist), event: dentist, scope: "this" });
    finish();
    await saving;
    expect(scope.getState($deleteJournal).map((c) => c.draft.id)).toEqual([dentist.id]);
  });

  it("an edit during a resend retires it after another resend of the same batch has failed", async () => {
    const fails: Record<string, () => void> = {};
    const both = [dentist, lunch].map((e): Change => ({ draft: fromEvent(e), scope: "this" }));
    const scope = fork({
      values: [
        [$leftoverDeletes, both],
        [$deleteJournal, both],
      ],
      handlers: [
        [deleteFx, ({ draft }: Change) => new Promise<void>((_, reject) => (fails[draft.id as string] = () => reject({ kind: "network", message: "offline" })))],
        [persistDeleteFx, () => undefined],
        [saveFx, () => undefined],
        [fetchEventsFx, () => ({ events: [], failed: [] })],
        noCalendars,
        [fetchStatusFx, () => ({ clientSource: "file", accounts: [{ email: "me@example.com", signedIn: true, features: [] }] })],
      ],
    });
    const checked = allSettled(fetchStatusFx, { scope });
    await vi.waitFor(() => expect(Object.keys(fails)).toEqual([dentist.id]));
    fails[dentist.id]();
    await vi.waitFor(() => expect(Object.keys(fails)).toEqual([dentist.id, lunch.id]));
    expect(scope.getState($leftoverDeletes)).toHaveLength(1);
    await scopeBind(saveFx, { scope })({ draft: { ...fromEvent(lunch), title: "Keep" }, scope: "this" });
    fails[lunch.id]();
    await checked;
    expect(scope.getState($deleteJournal).map((c) => c.draft.id)).toEqual([dentist.id]);
    expect(scope.getState($leftoverDeletes).map((c) => c.draft.id)).toEqual([dentist.id]);
  });

  it("a late save cannot cancel a more recent deletion still waiting for Undo", async () => {
    let finish!: () => void;
    const scope = fork({
      values: [[$events, [dentist, lunch]]],
      handlers: [
        [deleteFx, () => Promise.reject({ kind: "network", message: "offline" })],
        [saveFx, () => new Promise<undefined>((done) => { finish = () => done(undefined); })],
        [persistDeleteFx, () => undefined],
        [undoTimerFx, () => -1],
      ],
    });
    await remove(scope, lunch);
    await allSettled(undoDismissed, { scope });
    const draft = { ...fromEvent(dentist), title: "Keep" };
    const saving = allSettled(saveFx, { scope, params: { draft, scope: "this" } });
    scopeBind(deleteRequested, { scope })({ draft, event: dentist, scope: "this" });
    finish();
    await saving;
    expect(scope.getState($deleteJournal).map((c) => c.draft.id)).toEqual([lunch.id, dentist.id]);
  });

  const WORK = "me@example.com\u0000work";
  const followingFrom = (day: number): Change => ({ draft: fromEvent(yoga(day)), scope: "following" });

  describe("a this-and-following save that splits a series with a failed deletion", () => {
    const splitScope = (journal: Change[], saved: { newSeries: true } | undefined) => {
      const persisted: Change[][] = [];
      const scope = fork({
        values: [
          [$leftoverDeletes, journal],
          [$deleteJournal, journal],
        ],
        handlers: [[persistDeleteFx, (list: Change[]) => void persisted.push(list)], [saveFx, () => saved]],
      });
      return { scope, persisted };
    };
    const saveFollowingFrom = (scope: AppScope, day: number, draft: Partial<EventDraft> = {}) =>
      allSettled(saveFx, { scope, params: { draft: { ...fromEvent(yoga(day)), title: "Keep", ...draft }, scope: "following" } });

    it("from an earlier day drops the deletion, whose days moved to the new series, and says so", async () => {
      const kept: Change[] = [
        { draft: { ...fromEvent(yoga(6)), id: "z_20261116", recurringEventId: "z" }, scope: "following" },
        { draft: { ...fromEvent(yoga(6)), calendarId: WORK, originalCalendarId: WORK }, scope: "following" },
        { draft: fromEvent(dentist), scope: "this" },
      ];
      const { scope, persisted } = splitScope([followingFrom(4), ...kept], { newSeries: true });
      await saveFollowingFrom(scope, 2);
      expect(scope.getState($deleteJournal)).toEqual(kept);
      expect(scope.getState($leftoverDeletes)).toEqual(kept);
      expect(persisted).toEqual([kept]);
      expect(scope.getState($actionError)).toBe(t.errors.deleteDroppedBySplit("Yoga"));
    });

    it.each([
      ["following", t.errors.deleteDroppedBySplit("Yoga")],
      ["this", t.errors.occurrenceDeleteDroppedBySplit("Yoga")],
    ] as const)("also drops a %s deletion chosen during the save, closes its bar and sends nothing", async (deleted, text) => {
      const sent: Change[] = [];
      let split: () => void = () => undefined;
      const scope = fork({
        values: [[$events, [yoga(2), yoga(4), yoga(5)]]],
        handlers: [
          [deleteFx, (c: Change) => void sent.push(c)],
          [persistDeleteFx, () => undefined],
          [undoTimerFx, () => -1],
          [saveFx, () => new Promise((done) => { split = () => done({ newSeries: true }); })],
          [fetchEventsFx, async () => ({ events: [yoga(4)], failed: [], lost: false, id: 0 })],
        ],
      });
      const saving = saveFollowingFrom(scope, 2);
      const during = scopeBind(deleteRequested, { scope });
      during({ draft: fromEvent(yoga(4)), event: yoga(4), scope: deleted });
      const token = scope.getState($undo)?.id as number;
      split();
      await saving;
      expect(scope.getState($deleteJournal)).toEqual([]);
      expect(scope.getState($actionError)).toBe(text);
      expect(scope.getState($undo)).toBeNull();
      await allSettled(undoExpired, { scope, params: token });
      await allSettled(undoDismissed, { scope });
      expect(sent).toEqual([]);
      await allSettled(fetchEventsFx, { scope, params: { calendars: [], range: { start: new Date(2026, 10, 9), end: new Date(2026, 10, 16) }, id: 0 } });
      expect(scope.getState($events).map((e) => e.id)).toEqual([yoga(4).id]);
    });

    describe("with an Undo bar of another action", () => {
      afterEach(() => vi.restoreAllMocks());
      const leftover: Change = { draft: fromEvent(yoga(4)), scope: "this" };
      const barScope = (sent: Change[] = []) =>
        fork({
          values: [
            [$events, [dentist, yoga(5)]],
            [$deleteJournal, [leftover]],
            [$leftoverDeletes, [leftover]],
          ],
          handlers: [
            [deleteFx, (c: Change) => void sent.push(c)],
            [moveFx, () => undefined],
            [persistDeleteFx, () => undefined],
            [undoTimerFx, () => -1],
            [saveFx, () => ({ newSeries: true })],
          ],
        });

      it("keeps the bar of a deletion the split did not drop, which is sent when it closes", async () => {
        const sent: Change[] = [];
        const scope = barScope(sent);
        await remove(scope, dentist);
        await saveFollowingFrom(scope, 2);
        expect(scope.getState($undo)).toMatchObject({ kind: "deleted", title: "Dentist" });
        await allSettled(undoDismissed, { scope });
        expect(sent.map((c) => c.draft.id)).toEqual([dentist.id]);
      });

      it("closes the bar of a deletion dropped together with an older one", async () => {
        const sent: Change[] = [];
        const scope = barScope(sent);
        await remove(scope, yoga(5));
        await allSettled(scopeChosen, { scope, params: "this" });
        await saveFollowingFrom(scope, 2);
        expect(scope.getState($deleteJournal)).toEqual([]);
        expect(scope.getState($undo)).toBeNull();
        await allSettled(undoDismissed, { scope });
        expect(sent).toEqual([]);
      });

      it("keeps the bar of a move, without an error", async () => {
        const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
        const scope = barScope();
        await allSettled(eventMoved, { scope, params: { event: dentist, start: dentist.start, end: dentist.end } });
        await saveFollowingFrom(scope, 2);
        expect(scope.getState($deleteJournal)).toEqual([]);
        expect(scope.getState($undo)).toMatchObject({ kind: "moved", title: "Dentist" });
        expect(errors).not.toHaveBeenCalled();
      });

      it("without a bar raises no error", async () => {
        const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
        const scope = barScope();
        await saveFollowingFrom(scope, 2);
        expect(scope.getState($deleteJournal)).toEqual([]);
        expect(errors).not.toHaveBeenCalled();
      });
    });

    it("names the following events when a deletion of one occurrence is dropped with them", async () => {
      const { scope } = splitScope([{ draft: fromEvent(yoga(4)), scope: "this" }, followingFrom(6)], { newSeries: true });
      await saveFollowingFrom(scope, 2);
      expect(scope.getState($deleteJournal)).toEqual([]);
      expect(scope.getState($actionError)).toBe(t.errors.deleteDroppedBySplit("Yoga"));
    });

    it("matches the series by the calendar it is in, not the one picked in the form", async () => {
      const { scope } = splitScope([{ draft: { ...fromEvent(yoga(4)), calendarId: WORK }, scope: "following" }], { newSeries: true });
      await saveFollowingFrom(scope, 2, { calendarId: "me@example.com\u0000home" });
      expect(scope.getState($deleteJournal)).toEqual([]);
    });

    it("from a later day keeps the deletion: the days before the split are still in the old series", async () => {
      const journal = [followingFrom(4)];
      const { scope, persisted } = splitScope(journal, { newSeries: true });
      await saveFollowingFrom(scope, 6);
      expect(scope.getState($deleteJournal)).toEqual(journal);
      expect(scope.getState($leftoverDeletes)).toEqual(journal);
      expect(persisted).toEqual([]);
      expect(scope.getState($actionError)).toBeNull();
    });

    it("from the deletion's own day retires it without a note: the person edited the very days they had deleted", async () => {
      const { scope } = splitScope([followingFrom(4)], { newSeries: true });
      await saveFollowingFrom(scope, 4);
      expect(scope.getState($deleteJournal)).toEqual([]);
      expect(scope.getState($actionError)).toBeNull();
    });

    it("from the first occurrence changes the whole series and keeps the deletion", async () => {
      const journal = [followingFrom(4)];
      const { scope } = splitScope(journal, undefined);
      await saveFollowingFrom(scope, 2);
      expect(scope.getState($deleteJournal)).toEqual(journal);
      expect(scope.getState($actionError)).toBeNull();
    });

    it("keeps a deletion whose day cannot be read", async () => {
      const journal: Change[] = [{ draft: { ...fromEvent(yoga(4)), originalStart: undefined }, scope: "following" }];
      const { scope } = splitScope(journal, { newSeries: true });
      await saveFollowingFrom(scope, 2);
      expect(scope.getState($deleteJournal)).toEqual(journal);
    });

    it("from a deletion's own day retires it and drops the later ones in one save", async () => {
      const { scope } = splitScope([{ draft: fromEvent(yoga(5)), scope: "this" }, { draft: fromEvent(yoga(2)), scope: "this" }], { newSeries: true });
      await saveFollowingFrom(scope, 2);
      expect(scope.getState($deleteJournal)).toEqual([]);
      expect(scope.getState($leftoverDeletes)).toEqual([]);
    });

    it("drops a deletion of one later occurrence too: its day moved to the new series", async () => {
      const kept: Change[] = [{ draft: fromEvent(yoga(1)), scope: "this" }];
      const { scope, persisted } = splitScope([{ draft: fromEvent(yoga(4)), scope: "this" }, ...kept], { newSeries: true });
      await saveFollowingFrom(scope, 2);
      expect(scope.getState($deleteJournal)).toEqual(kept);
      expect(scope.getState($leftoverDeletes)).toEqual(kept);
      expect(persisted).toEqual([kept]);
      expect(scope.getState($actionError)).toBe(t.errors.occurrenceDeleteDroppedBySplit("Yoga"));
    });

    it("keeps a deletion of one earlier occurrence: the old series still has it", async () => {
      const journal: Change[] = [{ draft: fromEvent(yoga(1)), scope: "this" }];
      const { scope } = splitScope(journal, { newSeries: true });
      await saveFollowingFrom(scope, 2);
      expect(scope.getState($deleteJournal)).toEqual(journal);
      expect(scope.getState($actionError)).toBeNull();
    });

    it("drops the deletion the journal is resending, so a failed resend does not bring it back", async () => {
      const journal = [followingFrom(4)];
      let fail!: () => void;
      const scope = fork({
        values: [
          [$leftoverDeletes, journal],
          [$deleteJournal, journal],
        ],
        handlers: [
          [deleteFx, () => new Promise<void>((_, reject) => (fail = () => reject({ kind: "network", message: "offline" })))],
          [persistDeleteFx, () => undefined],
          [saveFx, () => ({ newSeries: true })],
          [fetchEventsFx, () => ({ events: [], failed: [] })],
          [fetchStatusFx, () => ({ clientSource: "file", accounts: [{ email: "me@example.com", signedIn: true, features: [] }] })],
        ],
      });
      const checked = allSettled(fetchStatusFx, { scope });
      await vi.waitFor(() => expect(fail).toBeTypeOf("function"));
      await scopeBind(saveFx, { scope })({ draft: { ...fromEvent(yoga(2)), title: "Keep" }, scope: "following" });
      fail();
      await checked;
      expect(scope.getState($deleteJournal)).toEqual([]);
      expect(scope.getState($leftoverDeletes)).toEqual([]);
    });
  });

  describe("a series changed elsewhere while its deletion waits", () => {
    const signedIn = () => ({ clientSource: "file", accounts: [{ email: "me@example.com", signedIn: true, features: [] }] });
    const resendScope = (journal: Change[], resend: (c: Change) => unknown) =>
      fork({
        values: [
          [$leftoverDeletes, journal],
          [$deleteJournal, journal],
        ],
        handlers: [
          [deleteFx, resend],
          [moveFx, () => undefined],
          [restoreMoveFx, () => undefined],
          [saveFx, () => undefined],
          [persistDeleteFx, () => undefined],
          [undoTimerFx, () => -1],
          [fetchEventsFx, async () => ({ events: [], failed: [], lost: false, id: 0 })],
          noCalendars,
          [fetchStatusFx, signedIn],
        ],
      });

    it("drops the resent deletion and shows Google's note as it is", async () => {
      const changed = { kind: "series_changed", message: t.errors.occurrenceDeleteDroppedBySplit("Yoga") };
      const scope = resendScope([{ draft: fromEvent(yoga(4)), scope: "this" }], () => Promise.reject(changed));
      await allSettled(fetchStatusFx, { scope });
      expect(scope.getState($deleteJournal)).toEqual([]);
      expect(scope.getState($leftoverDeletes)).toEqual([]);
      expect(scope.getState($actionError)).toBe(changed.message);
    });

    it("holds the later days of a series while its earlier this-and-following deletion waits: that one settles them", async () => {
      const sent: string[] = [];
      const journal: Change[] = [{ draft: fromEvent(yoga(5)), scope: "this" }, followingFrom(6), followingFrom(2), { draft: fromEvent(dentist), scope: "this" }];
      const scope = resendScope(journal, (c: Change) => void sent.push(c.draft.id as string));
      await allSettled(fetchStatusFx, { scope });
      expect(sent).toEqual([yoga(2).id, dentist.id]);
      expect(scope.getState($deleteJournal)).toEqual([]);
      expect(scope.getState($leftoverDeletes)).toEqual([]);
    });

    it("sends the held later days at once when the earlier deletion is refused for good", async () => {
      const sent: string[] = [];
      const later: Change = { draft: fromEvent(yoga(5)), scope: "this" };
      const scope = resendScope([later, followingFrom(2)], (c: Change) => {
        sent.push(c.draft.id as string);
        return c.scope === "following" ? Promise.reject({ kind: "other", message: "refused" }) : undefined;
      });
      await allSettled(fetchStatusFx, { scope });
      expect(sent).toEqual([yoga(2).id, yoga(5).id]);
      expect(scope.getState($deleteJournal)).toEqual([]);
    });

    it("sends the held later days at once when an edit of its own day retires the earlier deletion", async () => {
      const sent: string[] = [];
      const scope = resendScope([{ draft: fromEvent(yoga(5)), scope: "this" }, followingFrom(2)], (c: Change) => {
        sent.push(c.draft.id as string);
        return c.scope === "following" ? Promise.reject({ kind: "network", message: "offline" }) : undefined;
      });
      await allSettled(fetchStatusFx, { scope });
      expect(sent).toEqual([yoga(2).id]);
      await allSettled(saveFx, { scope, params: { draft: { ...fromEvent(yoga(2)), title: "Keep" }, scope: "following" } });
      expect(sent).toEqual([yoga(2).id, yoga(5).id]);
    });

    it("sends the held later days at once when the earlier deletion is undone", async () => {
      const sent: string[] = [];
      const scope = resendScope([{ draft: fromEvent(yoga(5)), scope: "this" }], (c: Change) => void sent.push(c.draft.id as string));
      await allSettled($events, { scope, params: [yoga(2)] });
      await allSettled(eventOpened, { scope, params: yoga(2) });
      await allSettled(deleteClicked, { scope });
      await allSettled(scopeChosen, { scope, params: "following" });
      await allSettled(fetchStatusFx, { scope });
      expect(sent).toEqual([]);
      await allSettled(undoClicked, { scope });
      expect(sent).toEqual([yoga(5).id]);
    });

    it("closes the Undo bar of a later day the earlier deletion settled, without sending it", async () => {
      const sent: string[] = [];
      const scope = resendScope([followingFrom(2)], (c: Change) => void sent.push(c.draft.id as string));
      await allSettled($events, { scope, params: [yoga(5)] });
      await allSettled(eventOpened, { scope, params: yoga(5) });
      await allSettled(deleteClicked, { scope });
      await allSettled(scopeChosen, { scope, params: "this" });
      await allSettled(fetchStatusFx, { scope });
      expect(scope.getState($undo)).toBeNull();
      expect(scope.getState($deleteJournal)).toEqual([]);
      await allSettled(undoDismissed, { scope });
      expect(sent).toEqual([yoga(2).id]);
    });

    it("keeps the Undo bar of another event when the earlier deletion settles its own later days", async () => {
      const scope = resendScope([followingFrom(2)], () => undefined);
      await allSettled($events, { scope, params: [dentist] });
      await remove(scope, dentist);
      await allSettled(fetchStatusFx, { scope });
      expect(scope.getState($undo)).toMatchObject({ kind: "deleted", title: "Dentist" });
    });

    describe("a waiting deletion that nothing holds keeps waiting for the next sign-in", () => {
      afterEach(() => vi.restoreAllMocks());
      const waiting = async () => {
        const sent: string[] = [];
        const scope = resendScope([{ draft: fromEvent(dentist), scope: "this" }], (c: Change) => {
          sent.push(c.draft.id as string);
          if (c.draft.id === dentist.id) return Promise.reject({ kind: "network", message: "offline" });
          return c.draft.id === yoga(4).id ? Promise.reject({ kind: "other", message: "refused" }) : undefined;
        });
        await allSettled($events, { scope, params: [lunch, yoga(4)] });
        await allSettled(fetchStatusFx, { scope });
        return { scope, sent };
      };

      it("after another deletion of one event is refused for good", async () => {
        const { scope, sent } = await waiting();
        await allSettled(deleteFx, { scope, params: { draft: fromEvent(yoga(4)), scope: "this" } });
        expect(sent).toEqual([dentist.id, yoga(4).id]);
      });

      it("after another deletion of one event or a move is undone", async () => {
        const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
        const { scope, sent } = await waiting();
        await remove(scope, lunch);
        await allSettled(undoClicked, { scope });
        await allSettled(eventMoved, { scope, params: { event: lunch, start: lunch.start, end: lunch.end } });
        expect(scope.getState($undo)).toMatchObject({ kind: "moved" });
        await allSettled(undoClicked, { scope });
        expect(sent).toEqual([dentist.id]);
        expect(errors).not.toHaveBeenCalled();
      });
    });

    it("a deletion of a series from an earlier day that reached Google settles the waiting deletions of its later days", async () => {
      const kept: Change[] = [
        { draft: fromEvent(yoga(1)), scope: "this" },
        { draft: { ...fromEvent(yoga(5)), calendarId: WORK, originalCalendarId: WORK }, scope: "this" },
        { draft: fromEvent(dentist), scope: "this" },
      ];
      const scope = resendScope([{ draft: fromEvent(yoga(5)), scope: "this" }, followingFrom(6), ...kept], () => undefined);
      await allSettled(deleteFx, { scope, params: followingFrom(4) });
      expect(scope.getState($deleteJournal)).toEqual(kept);
      expect(scope.getState($leftoverDeletes)).toEqual(kept);
      await allSettled(deleteFx, { scope, params: { draft: fromEvent(yoga(0)), scope: "this" } });
      expect(scope.getState($deleteJournal)).toEqual(kept);
    });
  });

  it("deletion is in the log until Google responds; undo erases it", async () => {
    const saved: unknown[] = [];
    let answer = () => {};
    const scope = fork({
      values: [[$events, [dentist, lunch]]],
      handlers: [
        [deleteFx, () => new Promise<void>((r) => (answer = r))],
        [persistDeleteFx, (c: unknown) => void saved.push(c)],
        [undoTimerFx, () => -1],
      ],
    });
    await remove(scope, dentist);
    expect(journal(saved)).toEqual(["e1"]);
    await allSettled(undoClicked, { scope });
    expect(journal(saved)).toEqual([]);

    await remove(scope, lunch);
    const sending = allSettled(undoDismissed, { scope });
    await Promise.resolve();
    // request still in flight: close the app now — the deletion goes out on the next sign-in
    expect(journal(saved)).toEqual(["e2"]);
    answer();
    await sending;
    expect(journal(saved)).toEqual([]);
  });

  it("a response to an old deletion doesn't erase a new one from the log", async () => {
    const saved: unknown[] = [];
    const answers: (() => void)[] = [];
    const scope = fork({
      values: [[$events, [dentist, lunch]]],
      handlers: [
        [deleteFx, () => new Promise<void>((r) => answers.push(r))],
        [persistDeleteFx, (c: unknown) => void saved.push(c)],
        [undoTimerFx, () => -1],
      ],
    });
    await remove(scope, dentist);
    const first = allSettled(undoDismissed, { scope });
    // while the first deletion is in flight, delete a second one (without waiting: allSettled would also wait for the first request)
    removeNow(scope, lunch);
    answers[0]();
    await first;
    expect(journal(saved)).toEqual(["e2"]);
  });

  it("a network failure keeps the deletion in the log, a Google refusal for good removes it", async () => {
    const saved: unknown[] = [];
    let error: AppError = { kind: "network", message: "нет сети" };
    const scope = fork({
      values: [[$events, [dentist, lunch]]],
      handlers: [
        [deleteFx, () => Promise.reject(error)],
        [persistDeleteFx, (c: unknown) => void saved.push(c)],
        [undoTimerFx, () => -1],
      ],
    });
    await remove(scope, dentist);
    await allSettled(undoDismissed, { scope });
    expect(journal(saved)).toEqual(["e1"]);
    error = { kind: "google", message: "403: Forbidden", status: 403 };
    await remove(scope, lunch);
    await allSettled(undoDismissed, { scope });
    expect(journal(saved)).toEqual(["e1"]);
  });

  it.each(["rateLimitExceeded", "userRateLimitExceeded"])("a 403 for a rate limit (%s) keeps the deletion in the log", async (reason) => {
    const saved: unknown[] = [];
    const scope = fork({
      values: [[$events, [dentist]]],
      handlers: [
        [deleteFx, () => Promise.reject({ kind: "google", message: "403: Rate Limit Exceeded", status: 403, reason })],
        [persistDeleteFx, (c: unknown) => void saved.push(c)],
        [undoTimerFx, () => -1],
      ],
    });
    await remove(scope, dentist);
    await allSettled(undoDismissed, { scope });
    expect(journal(saved)).toEqual(["e1"]);
  });

  it("after a restart the deletion is resent when signed in to exactly its account", async () => {
    const deleted: Deleted[] = [];
    let fail: AppError | null = { kind: "not_signed_in", message: "" };
    const leftover: Change = {
      draft: { id: "e1", originalCalendarId: "me@example.com\u0000primary" } as EventDraft,
      scope: "this",
    };
    let accounts = [{ email: "work@example.com", signedIn: true, features: [] }];
    const scope = fork({
      values: [
        [$leftoverDeletes, [leftover]],
        [$deleteJournal, [leftover]],
      ],
      handlers: [
        [deleteFx, (c: Deleted) => (deleted.push(c), fail ? Promise.reject(fail) : undefined)],
        [persistDeleteFx, () => undefined],
        [fetchStatusFx, () => ({ clientSource: "file", accounts })],
      ],
    });
    // signed in only to the work account: wait
    await allSettled(fetchStatusFx, { scope });
    expect(deleted).toHaveLength(0);
    // signed in to our own, but the sign-in isn't valid yet: the deletion is not lost
    accounts = [...accounts, { email: "me@example.com", signedIn: true, features: [] }];
    await allSettled(fetchStatusFx, { scope });
    expect(deleted).toHaveLength(1);
    expect(scope.getState($deleteJournal)).toHaveLength(1);
    // sign-in lost again and restored — try again, now successfully
    fail = null;
    accounts = [{ email: "work@example.com", signedIn: true, features: [] }];
    await allSettled(fetchStatusFx, { scope });
    accounts = [...accounts, { email: "me@example.com", signedIn: true, features: [] }];
    await allSettled(fetchStatusFx, { scope });
    expect(deleted).toHaveLength(2);
    expect(scope.getState($deleteJournal)).toEqual([]);
  });

  it("a meeting with a copy in another account is resent only while both accounts are signed in", async () => {
    const deleted: Deleted[] = [];
    const work = "work@example.com";
    const leftover: Change = {
      draft: {
        id: "e1",
        originalCalendarId: "me@example.com\u0000primary",
        alsoIn: [{ calendarId: `${work}\u0000primary`, id: "w1", own: true }],
      } as EventDraft,
      scope: "this",
    };
    let workSignedIn = false;
    const scope = fork({
      values: [
        [$leftoverDeletes, [leftover]],
        [$deleteJournal, [leftover]],
      ],
      handlers: [
        // after a few refusals Google takes it, so resending in a loop fails the check below instead of hanging
        [deleteFx, (c: Deleted) => (deleted.push(c), workSignedIn || deleted.length > 3 ? undefined : Promise.reject({ kind: "not_signed_in", message: "" }))],
        [persistDeleteFx, () => undefined],
        [fetchStatusFx, () => ({
          clientSource: "file",
          accounts: [{ email: "me@example.com", signedIn: true, features: [] }, { email: work, signedIn: workSignedIn, features: [] }],
        })],
      ],
    });
    // the copy's account is signed out: each status check would resend the deletion again and again
    await allSettled(fetchStatusFx, { scope });
    await allSettled(fetchStatusFx, { scope });
    expect(deleted).toHaveLength(0);
    workSignedIn = true;
    await allSettled(fetchStatusFx, { scope });
    expect(deleted).toHaveLength(1);
    expect(scope.getState($deleteJournal)).toEqual([]);
  });

  it("a resent deletion that goes through takes its failure out of the bar, once no other deletion failed the same way", async () => {
    const work = "work@example.com";
    const offline: AppError = { kind: "network", message: "Can't reach Google" };
    const sharedLunch = { ...lunch, alsoIn: [{ calendarId: `${work}\u0000primary`, id: "w2", own: true as const }] };
    let online = false;
    let workSignedIn = false;
    const accounts = () => [
      { email: "me@example.com", signedIn: true, features: [] },
      { email: work, signedIn: workSignedIn, features: [] },
    ];
    const scope = fork({
      values: [[$events, [dentist, sharedLunch]]],
      handlers: [
        [deleteFx, () => (online ? undefined : Promise.reject(offline))],
        [persistDeleteFx, () => undefined],
        [undoTimerFx, () => -1],
        [fetchEventsFx, () => ({ events: [], failed: [] })],
        [fetchStatusFx, () => ({ clientSource: "file", accounts: accounts() })],
      ],
    });
    await remove(scope, dentist);
    await remove(scope, sharedLunch);
    await allSettled(undoDismissed, { scope });
    const moveFailed = t.errors.moveFailed("409");
    await allSettled(actionFailed, { scope, params: moveFailed });
    const deleteFailed = t.errors.deleteFailed(offline.message);
    expect(scope.getState($actionError)).toBe(`${deleteFailed} · ${moveFailed}`);
    online = true;
    // the lunch waits for its copy's account: its deletion still failed the same way
    await allSettled(fetchStatusFx, { scope });
    expect(scope.getState($actionError)).toBe(`${deleteFailed} · ${moveFailed}`);
    workSignedIn = true;
    await allSettled(fetchStatusFx, { scope });
    expect(scope.getState($deleteJournal)).toEqual([]);
    expect(scope.getState($actionError)).toBe(moveFailed);
  });

  it("a deletion that failed twice with different words and then went through takes both out of the bar", async () => {
    const answers: (AppError | null)[] = [
      { kind: "network", message: "offline" },
      { kind: "google", message: "503", status: 503 },
      { kind: "network", message: "offline", account: "work@example.com" },
      null,
    ];
    const scope = fork({ handlers: [[deleteFx, () => { const a = answers.shift(); return a ? Promise.reject(a) : undefined; }], [persistDeleteFx, () => undefined]] });
    const change: Change = { draft: { id: "e1", originalCalendarId: "me@example.com\u0000primary" } as EventDraft, scope: "this" };
    for (let i = 0; i < 4; i++) await allSettled(deleteFx, { scope, params: change });
    expect(scope.getState($actionError)).toBeNull();
  });

  it("a failure the bar no longer shows does not keep the same words of a later one there", async () => {
    const offline: AppError = { kind: "network", message: "offline" };
    let fail = true;
    const scope = fork({
      handlers: [
        [deleteFx, () => (fail ? Promise.reject(offline) : undefined)],
        [persistDeleteFx, () => undefined],
        [signOutFx, async () => undefined],
        [fetchEventsFx, () => ({ events: [], failed: [] })],
      ],
    });
    const change = (id: string): Change => ({ draft: { id, originalCalendarId: "me@example.com\u0000primary" } as EventDraft, scope: "this" });
    const barGoes = [
      () => allSettled(actionStarted, { scope }),
      () => allSettled(actionErrorClosed, { scope }),
      () => allSettled(nextClicked, { scope }),
      () => allSettled(signOutFx, { scope, params: undefined }),
    ];
    for (const goes of barGoes) {
      fail = true;
      await allSettled(deleteFx, { scope, params: change("a") });
      await goes();
      await allSettled(deleteFx, { scope, params: change("b") });
      fail = false;
      await allSettled(deleteFx, { scope, params: change("b") });
      expect(scope.getState($actionError)).toBeNull();
    }
  });

  it("a status check with nothing to resend leaves the retry queue as it was", async () => {
    const left: Change[] = [];
    const scope = fork({
      values: [[$leftoverDeletes, left]],
      handlers: [[fetchStatusFx, () => ({ clientSource: "file", accounts: [{ email: "me@example.com", signedIn: true, features: [] }] })]],
    });
    await allSettled(fetchStatusFx, { scope });
    expect(scope.getState($leftoverDeletes)).toBe(left);
  });

  it("a deletion the journal resends that fails again says so in the bar, also after the bar was closed", async () => {
    const offline: AppError = { kind: "network", message: "offline" };
    const leftover: Change = { draft: { id: "e1", originalCalendarId: "me@example.com\u0000primary" } as EventDraft, scope: "this" };
    let signedIn = true;
    const scope = fork({
      values: [
        [$leftoverDeletes, [leftover]],
        [$deleteJournal, [leftover]],
      ],
      handlers: [
        [deleteFx, () => Promise.reject(offline)],
        [persistDeleteFx, () => undefined],
        [fetchStatusFx, () => ({ clientSource: "file", accounts: [{ email: "me@example.com", signedIn, features: [] }] })],
      ],
    });
    await allSettled(fetchStatusFx, { scope });
    expect(scope.getState($actionError)).toBe(t.errors.deleteFailed(offline.message));
    await allSettled(actionErrorClosed, { scope });
    signedIn = false;
    await allSettled(fetchStatusFx, { scope });
    signedIn = true;
    await allSettled(fetchStatusFx, { scope });
    expect(scope.getState($actionError)).toBe(t.errors.deleteFailed(offline.message));
  });

  it("a deletion Google refused for good does not wait for a retry", async () => {
    const change: Change = { draft: { id: "e1", originalCalendarId: "me@example.com\u0000primary" } as EventDraft, scope: "this" };
    const other: Change = { ...change, draft: { ...change.draft, id: "e2" } };
    const scope = fork({
      values: [[$deleteJournal, [change, other]]],
      handlers: [[deleteFx, () => Promise.reject({ kind: "google", message: "403", status: 403 })], [persistDeleteFx, () => undefined]],
    });
    await allSettled(deleteFx, { scope, params: change });
    expect(scope.getState($leftoverDeletes)).toEqual([]);
  });

  it("the deletions left from before go one after another and are not taken twice meanwhile", async () => {
    const deleted: Deleted[] = [];
    const leftover = (id: string): Change => ({ draft: { id, originalCalendarId: "me@example.com\u0000primary" } as EventDraft, scope: "this" });
    const both = [leftover("e1"), leftover("e2")];
    const answers: (() => void)[] = [];
    const scope = fork({
      values: [
        [$leftoverDeletes, both],
        [$deleteJournal, both],
      ],
      handlers: [
        [deleteFx, (c: Deleted) => new Promise<void>((done) => (answers.push(done), deleted.push(c)))],
        [persistDeleteFx, () => undefined],
        [fetchStatusFx, () => ({ clientSource: "file", accounts: [{ email: "me@example.com", signedIn: true, features: [] }] })],
      ],
    });
    const checked = allSettled(fetchStatusFx, { scope });
    await vi.waitFor(() => expect(deleted).toHaveLength(1));
    expect(scope.getState($leftoverDeletes)).toEqual([]);
    answers[0]();
    await vi.waitFor(() => expect(deleted.map((c) => c.draft.id)).toEqual(["e1", "e2"]));
    expect(scope.getState($leftoverDeletes)).toEqual([]);
    answers[1]();
    await checked;
    expect(deleted).toHaveLength(2);
  });

  it("a copy in an account removed from the app does not hold the deletion back: the rest is sent", async () => {
    const deleted: Deleted[] = [];
    const copies = [
      { calendarId: "work@example.com\u0000primary", id: "w1", own: true as const },
      { calendarId: "home@example.com\u0000primary", id: "h1", own: true as const },
    ];
    const leftover: Change = { draft: { id: "e1", originalCalendarId: "me@example.com\u0000primary", alsoIn: copies } as EventDraft, scope: "this" };
    const signedIn = (email: string) => ({ email, signedIn: true, features: [] });
    let answer = () => {};
    const scope = fork({
      values: [
        [$leftoverDeletes, [leftover]],
        [$deleteJournal, [leftover]],
      ],
      handlers: [
        [deleteFx, (c: Deleted) => new Promise<void>((done) => ((answer = done), deleted.push(c)))],
        [persistDeleteFx, () => undefined],
        [fetchStatusFx, () => ({ clientSource: "file", accounts: [signedIn("me@example.com"), signedIn("work@example.com")] })],
      ],
    });
    const checked = allSettled(fetchStatusFx, { scope });
    await vi.waitFor(() => expect(deleted).toHaveLength(1));
    expect(deleted[0].draft.alsoIn).toEqual([copies[0]]);
    // on its way to Google it no longer waits in the queue, so the next status check does not send it again
    expect(scope.getState($leftoverDeletes)).toEqual([]);
    answer();
    await checked;
  });
});

describe("moves and deletions mixed", () => {
  it("a slow move doesn't overwrite a newer deletion", async () => {
    let saved = () => {};
    const deleted: Deleted[] = [];
    const scope = fork({
      values: [[$events, [dentist, lunch]]],
      handlers: [
        [moveFx, () => new Promise<void>((r) => (saved = r))],
        [deleteFx, (c: Deleted) => void deleted.push(c)],
        [persistDeleteFx, () => undefined],
        [undoTimerFx, () => -1],
      ],
    });
    const moving = allSettled(eventMoved, {
      scope,
      params: { event: dentist, start: new Date(2026, 10, 13, 10), end: new Date(2026, 10, 13, 11) },
    });
    removeNow(scope, lunch);
    saved();
    await moving;
    expect(scope.getState($undo)).toMatchObject({ kind: "deleted", title: "Lunch" });
    await allSettled(undoExpired, { scope, params: scope.getState($undo)?.id ?? -1 });
    expect(deleted.map((d) => d.draft.id)).toEqual(["e2"]);
  });
});

describe("series deletion and undo: more precisely", () => {
  // a series occurrence moved from one day to another: originalStart is its day by the rule
  const moved = (origDay: number, day: number) =>
    make(`y_2026111${origDay}`, "Yoga", `2026-11-1${day}T07:00:00+01:00`, `2026-11-1${day}T08:00:00+01:00`, {
      recurringEventId: "y",
      originalStartTime: { dateTime: `2026-11-1${origDay}T07:00:00+01:00` },
    });

  it("'this and following' counts from the occurrence's day by the rule, not from the moved time", async () => {
    // the occurrence on the 11th moved to the 14th, the one on the 14th to the 10th; delete from the 12th
    const { scope } = setup([moved(1, 4), yoga(2), yoga(3), moved(4, 0)]);
    await allSettled(eventOpened, { scope, params: yoga(2) });
    await allSettled(deleteClicked, { scope });
    await allSettled(scopeChosen, { scope, params: "following" });
    expect(scope.getState($events).map((e) => e.id)).toEqual(["y_20261111"]);
  });

  it("'Undo' doesn't bring back events of a calendar that was hidden meanwhile, and reloads the list", async () => {
    const { scope } = setup();
    const reloads: number[] = [];
    createWatch({ unit: rereadRequested, scope, fn: () => void reloads.push(1) });
    await remove(scope, dentist);
    await allSettled($visibility, { scope, params: { [dentist.calendarId]: false } });
    await allSettled(undoClicked, { scope });
    expect(scope.getState($events).map((e) => e.title)).toEqual(["Lunch"]);
    expect(reloads.length).toBeGreaterThan(0);
  });
});

describe("deletion log: each deletion on its own", () => {
  // meeting invitation: copies in calendars of two accounts with the same event id
  const copyIn = (calendarId: string) =>
    toCalendarEvent(calendarId, {
      id: "m1",
      summary: "Sync",
      start: { dateTime: "2026-11-12T10:00:00+01:00" },
      end: { dateTime: "2026-11-12T11:00:00+01:00" },
    }) as CalendarEvent;
  const mine = copyIn("me@example.com\u0000primary");
  const work = copyIn("work@example.com\u0000primary");

  it("a response to deleting one copy doesn't touch the deletion of another", async () => {
    const answers: (() => void)[] = [];
    const scope = fork({
      values: [[$events, [mine, work]]],
      handlers: [
        [deleteFx, () => new Promise<void>((r) => answers.push(r))],
        [persistDeleteFx, () => undefined],
        [undoTimerFx, () => -1],
        [fetchEventsFx, async () => ({ events: [mine, work], failed: [], lost: false, id: 0 })],
      ],
    });
    removeNow(scope, mine);
    const first = allSettled(undoDismissed, { scope });
    removeNow(scope, work);
    answers[0]();
    await first;
    expect(scope.getState($deleteJournal).map((c) => c.draft.originalCalendarId)).toEqual([work.calendarId]);
    // the second copy is still hidden: its deletion waits for its own response
    void scopeBind(fetchEventsFx, { scope })({ calendars: [], range: { start: new Date(2026, 10, 9), end: new Date(2026, 10, 16) }, id: 0 });
    await Promise.resolve();
    await Promise.resolve();
    expect(scope.getState($events).map((e) => e.calendarId)).not.toContain(work.calendarId);
    answers[1]?.();
  });

  it("a failed attempt won't delete the event if it was later deleted again and undone", async () => {
    const deleted: Deleted[] = [];
    let fail: AppError | null = { kind: "network", message: "нет сети" };
    let accounts = [{ email: "me@example.com", signedIn: true, features: [] }];
    const scope = fork({
      values: [[$events, [dentist, lunch]]],
      handlers: [
        [deleteFx, (c: Deleted) => (deleted.push(c), fail ? Promise.reject(fail) : undefined)],
        [persistDeleteFx, () => undefined],
        [undoTimerFx, () => -1],
        [fetchStatusFx, () => ({ clientSource: "file", accounts })],
      ],
    });
    await remove(scope, dentist);
    await allSettled(undoDismissed, { scope });
    expect(scope.getState($leftoverDeletes)).toHaveLength(1);
    // the event came back to the screen (deletion didn't go through), it was deleted again and undone
    await allSettled($events, { scope, params: [dentist, lunch] });
    await remove(scope, dentist);
    await allSettled(undoClicked, { scope });
    expect(scope.getState($leftoverDeletes)).toEqual([]);
    // network is back, sign-in works — nothing to retry
    fail = null;
    accounts = [{ email: "work@example.com", signedIn: true, features: [] }];
    await allSettled(fetchStatusFx, { scope });
    accounts = [{ email: "me@example.com", signedIn: true, features: [] }];
    await allSettled(fetchStatusFx, { scope });
    expect(deleted).toHaveLength(1);
  });
});

describe("deletion log that doesn't fit on disk", () => {
  const change = { draft: { id: "e1", calendarId: "c" } as EventDraft, scope: "this" as Scope };
  /** storage that has room only after the old log is removed, or none at all */
  const stubStorage = (room: "after-remove" | "none") => {
    const data = new Map<string, string>([["calm.pendingDeletes", "[old]"]]);
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => {
        if (room === "none" || data.has(k)) throw new Error("QuotaExceededError");
        data.set(k, v);
      },
      removeItem: (k: string) => void data.delete(k),
    });
    return data;
  };
  afterEach(() => vi.unstubAllGlobals());

  it("the old copy is dropped and the log written again", async () => {
    const data = stubStorage("after-remove");
    const scope = fork();
    await allSettled(persistDeleteFx, { scope, params: [change] });
    expect(JSON.parse(data.get("calm.pendingDeletes") ?? "null")).toEqual([change]);
    expect(scope.getState($actionError)).toBeNull();
  });

  it("no room at all: the person is told, and an undone deletion doesn't stay on disk", async () => {
    const data = stubStorage("none");
    const scope = fork();
    await allSettled(persistDeleteFx, { scope, params: [change] });
    expect(scope.getState($actionError)).toBe(t.errors.deleteNotSaved);
    expect(data.has("calm.pendingDeletes")).toBe(false);
  });
});

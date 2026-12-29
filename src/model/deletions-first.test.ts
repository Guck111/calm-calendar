// A save of a series and the deletions of its days Google has not taken yet
import { allSettled, createWatch, fork, type Scope as AppScope } from "effector";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppError, EventDraft, Scope } from "@/shared/api/types";
import { calendarRef } from "@/shared/api/ref";
import { computerWith } from "@/shared/lib/storage.test-utils";
import { fetchStatusFx, signInFx } from "./auth";
import { fetchCalendarsFx } from "./calendars";
import "./deletions-first";
import { deleteFx, deleteRequested, editorClosed, saveFx, slotClicked } from "./editor";
import { $hidden, fetchEventsFx, rereadRequested } from "./events";
import { $deleteJournal, $leftoverDeletes } from "./undo";
import { $undo, undoTimerFx } from "./undo-bar";

type Change = { draft: EventDraft; scope: Scope };
const saved = vi.hoisted(() => vi.fn());
vi.mock("@/shared/api/event-save", async (original) => ({ ...(await original<object>()), saveEditedEvent: saved }));

const PRIMARY = calendarRef("me@x", "primary");
const day = (n: number, over: Partial<EventDraft> = {}): EventDraft => ({
  id: `s_${n}`, recurringEventId: "s", calendarId: PRIMARY, title: "Swimming", allDay: false, location: "", description: "", recurrence: [],
  startDate: `2026-11-${n}`, endDate: `2026-11-${n}`, startTime: "08:00", endTime: "08:30", timeZone: "UTC",
  originalStart: { dateTime: `2026-11-${n}T08:00:00Z`, timeZone: "UTC" }, ...over,
});
const OFFLINE: AppError = { kind: "network", message: "offline" };

/** what goes to Google, in its order */
let sent: string[];
beforeEach(() => {
  vi.stubGlobal("localStorage", computerWith().open());
  sent = [];
  saved.mockReset();
  saved.mockImplementation(async ({ id }: EventDraft) => void sent.push(`save ${id}`));
});
afterEach(() => vi.unstubAllGlobals());

const app = (journal: Change[], fails: (c: Change) => AppError | undefined = () => undefined) => {
  localStorage.setItem("calm.pendingDeletes", JSON.stringify(journal));
  const scope = fork({
    values: [[$deleteJournal, journal], [$leftoverDeletes, journal]],
    handlers: [
      [deleteFx, async (c: Change) => {
        sent.push(`delete ${c.draft.id}`);
        const error = fails(c);
        if (error) throw error;
      }],
      [undoTimerFx, () => -1],
      [fetchStatusFx, async () => ({ clientSource: "file" as const, accounts: [{ email: "me@x", signedIn: true, features: [] }] })],
      [signInFx, async () => "me@x"],
      [fetchCalendarsFx, async () => ({ calendars: [], failed: [], lost: [] })],
      [fetchEventsFx, async ({ id }: { id: number }) => ({ events: [], failed: [], lost: false, id })],
    ],
  });
  const save = (draft = day(10), by: Scope = "following") => allSettled(saveFx, { scope, params: { draft, scope: by } });
  return { scope, save };
};
const only = (draft: EventDraft): Change => ({ draft, scope: "this" });

describe("a save of a series with deletions of its days that still wait", () => {
  it("sends them first, one after another, the one of the later days before those it settles", async () => {
    const following = [20, 17].map((n): Change => ({ draft: day(n), scope: "following" }));
    const { save } = app([only(day(12)), ...following, only(day(13)), only(day(18))]);
    await save();
    expect(sent).toEqual(["delete s_17", "delete s_12", "delete s_13", "save s_10"]);
  });

  it("the events are read again once, after the save; when a deletion fails, after it", async () => {
    const { scope, save } = app([only(day(12)), only(day(13))]);
    const reread = vi.fn();
    createWatch({ unit: rereadRequested, scope, fn: reread });
    await save();
    expect(reread).toHaveBeenCalledTimes(1);
    const other = app([only(day(12))], () => OFFLINE);
    createWatch({ unit: rereadRequested, scope: other.scope, fn: reread });
    await other.save();
    expect(reread).toHaveBeenCalledTimes(2);
  });

  it("takes the bar with Undo away with its deletion", async () => {
    const { scope, save } = app([]);
    await allSettled(deleteRequested, { scope, params: { ...only(day(12)), event: { title: "Swimming" } as never } });
    expect(scope.getState($undo)).toMatchObject({ kind: "deleted" });
    await save();
    expect(scope.getState($undo)).toBeNull();
    expect(sent).toEqual(["delete s_12", "save s_10"]);
  });

  it("the bar of another event stays, its deletion is not sent", async () => {
    const { scope, save } = app([only(day(12))]);
    await allSettled(deleteRequested, { scope, params: { ...only(day(14, { id: "lunch", recurringEventId: undefined })), event: { title: "Lunch" } as never } });
    await save();
    expect(scope.getState($undo)).toMatchObject({ title: "Lunch" });
    expect(sent).toEqual(["delete s_12", "save s_10"]);
  });

  it("does not save when one of them cannot be sent, and says why; it still waits", async () => {
    const { scope, save } = app([only(day(12)), only(day(13))], () => OFFLINE);
    expect(await save()).toEqual({ status: "fail", value: OFFLINE });
    expect(sent).toEqual(["delete s_12"]);
    expect(scope.getState($deleteJournal)).toHaveLength(2);
  });

  const WORK = calendarRef("work@x", "work");
  it.each([
    ["saves when only the copy in another account still waits: the day itself is deleted", [WORK], true],
    ["does not save when the day itself is not deleted either", [PRIMARY, WORK], false],
  ])("%s", async (_, notDeletedIn, saves) => {
    const { save } = app([only(day(12))], () => ({ ...OFFLINE, account: "work@x", notDeletedIn }));
    await save();
    expect(sent).toEqual(["delete s_12", ...(saves ? ["save s_10"] : [])]);
  });

  describe("chosen on the copy of another account", () => {
    const theirs = (n: number): EventDraft => day(n, { id: `w_${n}`, recurringEventId: "w", calendarId: WORK, alsoIn: [{ calendarId: PRIMARY, id: `s_${n}`, recurringEventId: "s", own: true }] });

    it("goes before the save of the series it also goes to, and holds it back when that day is not deleted", async () => {
      const journal = [only(theirs(12))];
      await app(journal).save();
      expect(sent).toEqual(["delete w_12", "save s_10"]);
      sent = [];
      await app(journal, () => ({ ...OFFLINE, account: "me@x", notDeletedIn: [PRIMARY] })).save();
      expect(sent).toEqual(["delete w_12"]);
    });

    it("is not sent when it would take the day being saved", async () => {
      await app([{ draft: theirs(11), scope: "following" }]).save(day(12));
      expect(sent).toEqual(["save s_12"]);
    });
  });

  describe("sign-in works again while the save is on its way", () => {
    const taking: Change = { draft: day(10), scope: "following" };
    const others = [only(day(5, { id: "x_5", recurringEventId: "x", calendarId: calendarRef("old@x", "primary") })), only(day(25, { id: "o_25", recurringEventId: "other" }))];
    /** ends a save: with an error, or done */
    let answer: (error?: AppError) => void;
    const signedInDuringSave = async (waiting: Change[], draft?: EventDraft) => {
      saved.mockImplementation(({ id }: EventDraft) => new Promise((done, fail) => {
        sent.push(`save ${id}`);
        answer = (error) => (error ? fail(error) : done(undefined));
      }));
      const { scope, save } = app([others[0], ...waiting, others[1]]);
      await allSettled(slotClicked, { scope, params: { start: new Date(2026, 10, 10) } });
      const saving = save(draft);
      await vi.waitFor(() => expect(sent).toContainEqual(expect.stringMatching("save")));
      const signIn = allSettled(fetchStatusFx, { scope });
      await vi.waitFor(() => expect(sent).toContain("delete o_25"));
      sent = [];
      return {
        scope, save,
        end: async (error?: AppError) => {
          answer(error);
          await Promise.all([saving, signIn]);
        },
      };
    };
    const waitingIn = (scope: AppScope) => scope.getState($deleteJournal).map(({ draft }) => draft.id);

    it("the deletion the save takes back does not go, and its event stays on screen; others go", async () => {
      const { scope, end } = await signedInDuringSave([taking]);
      expect(scope.getState($hidden).map(({ key }) => key)).not.toContainEqual(expect.stringContaining("s_10"));
      await end();
      expect(sent).toEqual([]);
      expect(waitingIn(scope)).toEqual(["x_5"]);
    });

    it("an earlier one with the following days goes after the save, which would find its day gone", async () => {
      const earlier: Change = { draft: day(12), scope: "following" };
      const { scope, end } = await signedInDuringSave([earlier], day(16));
      expect(sent).toEqual([]);
      await end();
      expect(sent).toEqual(["delete s_12"]);
      expect(waitingIn(scope)).toEqual(["x_5"]);
    });

    it.each([["the network is gone", OFFLINE], ["Google refuses it", { kind: "google", message: "400", status: 400 } as AppError]])("%s, saved again from the same form: the deletion never goes", async (_, error) => {
      const { scope, save, end } = await signedInDuringSave([taking]);
      await end(error);
      await allSettled(signInFx, { scope, params: "me@x" });
      const again = save();
      await vi.waitFor(() => expect(sent).toEqual(["save s_10"]));
      answer();
      await again;
      expect(sent).toEqual(["save s_10"]);
      expect(waitingIn(scope)).toEqual(["x_5"]);
    });

    it("the save has failed: it goes once the form is closed, and nothing is held after that", async () => {
      const { scope, end } = await signedInDuringSave([taking]);
      await end(OFFLINE);
      expect(sent).toEqual([]);
      await allSettled(editorClosed, { scope });
      expect(sent).toEqual(["delete s_10"]);
    });

    it.each([["it and the following ones, the same day saved", 10, 10], ["an earlier one and the following ones", 12, 16]])("saved again as only this day, a deletion of %s goes once the form is over", async (_, from, shown) => {
      const { scope, save, end } = await signedInDuringSave([{ draft: day(from), scope: "following" }], day(shown));
      await end({ kind: "google", message: "400", status: 400 });
      const again = save(day(shown), "this");
      await vi.waitFor(() => expect(sent).toEqual([`save s_${shown}`]));
      answer();
      await again;
      expect(sent).toEqual([`save s_${shown}`, `delete s_${from}`]);
      expect(waitingIn(scope)).toEqual(["x_5"]);
    });

    it("the form is closed first, then the save fails: it goes", async () => {
      const { scope, end } = await signedInDuringSave([taking]);
      void allSettled(editorClosed, { scope });
      await new Promise((done) => setTimeout(done));
      expect(sent).toEqual([]);
      await end(OFFLINE);
      expect(sent).toEqual(["delete s_10"]);
    });
  });

  it.each([
    ["one day is saved", undefined, "this", day(12)],
    ["an event of no series", day(10, { recurringEventId: undefined }), "following", day(12, { recurringEventId: undefined })],
    ["the deletion is of another series", undefined, "following", day(12, { recurringEventId: "other" })],
    ["the deletion is in another calendar", undefined, "following", day(12, { originalCalendarId: calendarRef("me@x", "team") })],
  ] as const)("leaves them be when %s", async (_, draft, by, deleted) => {
    const { save } = app([only(deleted)]);
    await save(draft, by);
    expect(sent).toEqual(["save s_10"]);
  });

  it.each([
    ["the day itself", only(day(10))],
    ["it and the following ones", { draft: day(10), scope: "following" }],
    ["an earlier one and the following ones", { draft: day(6, { startDate: "2026-11-06", originalStart: { dateTime: "2026-11-06T08:00:00Z", timeZone: "UTC" } }), scope: "following" }],
  ] satisfies [string, Change][])("does not send the one that takes the day being saved, of %s; the others go", async (_, taking) => {
    const { save } = app([taking, only(day(12))]);
    await save();
    expect(sent).toEqual(["delete s_12", "save s_10"]);
  });

  it.each(["this", "following"] as const)("the same in a calendar two accounts have, deleted in one and saved in the other: %s", async (by) => {
    const [a, b] = ["a@x", "b@x"].map((account) => ({ originalCalendarId: calendarRef(account, "team") }));
    const { save } = app([{ draft: day(10, a), scope: by }, only(day(12, a))]);
    await save(day(by === "this" ? 10 : 11, b));
    expect(sent).toEqual(["delete s_12", `save s_${by === "this" ? 10 : 11}`]);
  });

  it("leaves them be when nothing was changed in the form", async () => {
    const { bodyBaseline } = await import("@/shared/api/google-events");
    const { save } = app([only(day(12))]);
    const draft = day(10);
    await save({ ...draft, baseline: bodyBaseline(draft) });
    expect(sent).toEqual(["save s_10"]);
  });
});

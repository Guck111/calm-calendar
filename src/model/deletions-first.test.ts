// A save of a series and the deletions of its days Google has not taken yet
import { allSettled, createWatch, fork } from "effector";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppError, EventDraft, Scope } from "@/shared/api/types";
import { calendarRef } from "@/shared/api/ref";
import { fetchStatusFx } from "./auth";
import { fetchCalendarsFx } from "./calendars";
import "./deletions-first";
import { deleteFx, deleteRequested, saveFx } from "./editor";
import { fetchEventsFx, rereadRequested } from "./events";
import { $deleteJournal, $leftoverDeletes, $undo, persistDeleteFx, undoTimerFx } from "./undo";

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
  sent = [];
  saved.mockReset();
  saved.mockImplementation(async ({ id }: EventDraft) => void sent.push(`save ${id}`));
});

const app = (journal: Change[], fails: (c: Change) => AppError | undefined = () => undefined) => {
  const scope = fork({
    values: [[$deleteJournal, journal], [$leftoverDeletes, journal]],
    handlers: [
      [deleteFx, async (c: Change) => {
        sent.push(`delete ${c.draft.id}`);
        const error = fails(c);
        if (error) throw error;
      }],
      [undoTimerFx, () => -1],
      [persistDeleteFx, () => undefined],
      [fetchStatusFx, async () => ({ clientSource: "file" as const, accounts: [{ email: "me@x", signedIn: true, features: [] }] })],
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
    const signedInDuringSave = async (error?: AppError) => {
      let answer: () => void = () => undefined;
      saved.mockImplementation(({ id }: EventDraft) => new Promise<void>((done, fail) => {
        sent.push(`save ${id}`);
        answer = () => (error ? fail(error) : done());
      }));
      const signedOut = calendarRef("old@x", "primary");
      const { scope, save } = app([only(day(5, { id: "x_5", recurringEventId: "x", calendarId: signedOut })), taking, only(day(25, { id: "o_25", recurringEventId: "other" }))]);
      const saving = save();
      await vi.waitFor(() => expect(sent).toEqual(["save s_10"]));
      const signIn = allSettled(fetchStatusFx, { scope });
      await vi.waitFor(() => expect(sent).toContain("delete o_25"));
      expect(sent).not.toContain("delete s_10");
      answer();
      await Promise.all([saving, signIn]);
      return scope;
    };

    it("the deletion the save takes back does not go, others do", async () => {
      const scope = await signedInDuringSave();
      expect(sent).toEqual(["save s_10", "delete o_25"]);
      expect(scope.getState($deleteJournal).map(({ draft }) => draft.id)).toEqual(["x_5"]);
    });

    it("another save that ends meanwhile does not let it go", async () => {
      const answers: Record<string, () => void> = {};
      saved.mockImplementation(({ id }: EventDraft) => new Promise<void>((done) => { answers[id as string] = done; }));
      const { scope, save } = app([taking, only(day(25, { id: "o_25", recurringEventId: "other" }))]);
      const saving = [save(), save(day(10, { id: "lunch", recurringEventId: undefined }), "this")];
      await vi.waitFor(() => expect(Object.keys(answers)).toHaveLength(2));
      answers.lunch();
      await new Promise((done) => setTimeout(done));
      const signIn = allSettled(fetchStatusFx, { scope });
      await vi.waitFor(() => expect(sent).toContain("delete o_25"));
      answers.s_10();
      await Promise.all([...saving, signIn]);
      expect(sent).toEqual(["delete o_25"]);
    });

    it("it goes when the save has failed", async () => {
      await signedInDuringSave(OFFLINE);
      expect(sent).toEqual(["save s_10", "delete o_25", "delete s_10"]);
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

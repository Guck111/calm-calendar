// A save of a series and the deletions of its days Google has not taken yet
import { allSettled, fork } from "effector";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppError, EventDraft, Scope } from "@/shared/api/types";
import { calendarRef } from "@/shared/api/ref";
import "./deletions-first";
import { deleteFx, deleteRequested, saveFx } from "./editor";
import { $deleteJournal, $undo, persistDeleteFx, undoTimerFx } from "./undo";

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
    values: [[$deleteJournal, journal]],
    handlers: [
      [deleteFx, async (c: Change) => {
        sent.push(`delete ${c.draft.id}`);
        const error = fails(c);
        if (error) throw error;
      }],
      [undoTimerFx, () => -1],
      [persistDeleteFx, () => undefined],
    ],
  });
  const save = (draft = day(10), by: Scope = "following") => allSettled(saveFx, { scope, params: { draft, scope: by } });
  return { scope, save };
};
const only = (draft: EventDraft): Change => ({ draft, scope: "this" });

describe("a save of a series with deletions of its days that still wait", () => {
  it("sends them first, one after another, the one of the later days before those it settles", async () => {
    const { save } = app([only(day(12)), { draft: day(17), scope: "following" }, only(day(13)), only(day(18))]);
    await save();
    expect(sent).toEqual(["delete s_17", "delete s_12", "delete s_13", "save s_10"]);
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

  it("saves when only the copy in another account still waits: the day itself is deleted", async () => {
    const { save } = app([only(day(12))], () => ({ ...OFFLINE, account: "work@x" }));
    await save();
    expect(sent).toEqual(["delete s_12", "save s_10"]);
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

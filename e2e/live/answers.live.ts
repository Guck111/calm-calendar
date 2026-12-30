import { beforeAll, describe, expect, it } from "vitest";
import { deleteNow } from "@/shared/api/deletion-send.test-utils";
import { saveEditedEvent } from "@/shared/api/event-save";
import type { RawEvent } from "@/shared/api/google-events";
import { applyChange } from "@/model/event-draft";
import { scope } from "./bridge";
import { createSeries, instances, master, masters, opened, patchOccurrence, primaryCalendar, timeline, titled, type Series } from "./kit";

let primary: string;
beforeAll(async () => {
  primary = await primaryCalendar();
});

const answerOf = (e: RawEvent, email: string) => {
  const guest = e.attendees?.find((a) => a.email.toLowerCase() === email);
  return guest && { responseStatus: guest.responseStatus, comment: guest.comment };
};
const plannedAt = (e: RawEvent): string => new Date(e.originalStartTime?.dateTime ?? "").toISOString();
const byPlannedDay = (list: RawEvent[]): RawEvent[] => [...list].sort((a, b) => plannedAt(a).localeCompare(plannedAt(b)));
const updated = async (series: Series) => (await master(series) as RawEvent & { updated?: string }).updated;
const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

describe("“This and following” from the first day gives back the answers given to that day alone, against real Google", () => {
  it("the organizer and a guest who declined the first day keep their answers there, also seconds later; the series has the organizer as going", async () => {
    const [guest] = [...scope.guests];
    expect(guest, "set CALM_LIVE_GUESTS: this check adds a guest").toBeDefined();
    const series = await createSeries(primary, {
      start: "2027-01-06T09:00",
      recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE;COUNT=3"],
      title: titled("guests edited from the first day of a series without guests, a day the organizer and a guest declined"),
    });
    const [first] = byPlannedDay(await instances(series));
    const day = await patchOccurrence(series, first, {
      attendees: [{ email: scope.account, responseStatus: "declined", comment: "away" }, { email: guest, responseStatus: "declined", comment: "not that day" }],
    });
    const draft = await opened(series, day);

    await saveEditedEvent(applyChange(draft, { guests: (draft.guests ?? []).map((a) => (a.email === guest ? { ...a, optional: true } : a)) }), "following");

    const asExpected = async () => {
      expect(answerOf(await master(series), scope.account), "the series").toEqual({ responseStatus: "accepted", comment: undefined });
      const days = byPlannedDay(await instances(series));
      expect(days.map((d) => answerOf(d, scope.account)?.responseStatus), "the organizer on each day").toEqual(["declined", "accepted", "accepted"]);
      expect(answerOf(days[0], scope.account), "the organizer on the first day").toEqual({ responseStatus: "declined", comment: "away" });
      expect(answerOf(days[0], guest), "the guest on the first day").toEqual({ responseStatus: "declined", comment: "not that day" });
    };
    await asExpected();
    await pause(10_000);
    await asExpected();
  });

  it("saving the same change again, as after a lost answer, sends the series nothing: Google keeps the guests as they were sent", async () => {
    const [guest] = [...scope.guests];
    expect(guest, "set CALM_LIVE_GUESTS: this check adds a guest").toBeDefined();
    const series = await createSeries(primary, {
      start: "2027-01-06T09:00",
      recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE;COUNT=3"],
      title: titled("the same guest change saved twice from the first day"),
    });
    const [first] = byPlannedDay(await instances(series));
    const day = await patchOccurrence(series, first, { attendees: [{ email: scope.account, responseStatus: "declined" }, { email: guest }] });
    const draft = await opened(series, day);
    const edited = applyChange(draft, { guests: (draft.guests ?? []).map((a) => (a.email === guest ? { ...a, optional: true } : a)) });
    await saveEditedEvent(edited, "following");
    const saved = await updated(series);

    await saveEditedEvent({ ...edited, answersBack: [] }, "following");

    expect(await updated(series), "the series is not written again").toBe(saved);
    expect(answerOf(byPlannedDay(await instances(series))[0], scope.account)?.responseStatus).toBe("declined");
  });

  it("saving a move to an earlier time again, as after a lost answer, starts no second series and sends the series nothing", async () => {
    const series = await createSeries(primary, {
      start: "2027-01-06T09:00",
      recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE;COUNT=3"],
      title: titled("the same move to an earlier time saved twice from the first day"),
    });
    const [first] = byPlannedDay(await instances(series));
    const edited = applyChange(await opened(series, first), { startTime: "08:00", endTime: "09:00" });
    await saveEditedEvent(edited, "following");
    const saved = await updated(series);

    await saveEditedEvent({ ...edited, answersBack: [] }, "following");

    expect(await masters(series), "one series").toHaveLength(1);
    expect(await updated(series), "the series is not written again").toBe(saved);
    expect((await timeline(series)).map((e) => e.at)).toEqual(["2027-01-06T13:00:00.000Z", "2027-01-13T13:00:00.000Z", "2027-01-20T13:00:00.000Z"]);
  });

  it("after a move of the series whose answer was lost, this event alone is saved at its new id, and not deleted by the time it had before", async () => {
    const series = await createSeries(primary, {
      start: "2027-01-06T09:00",
      recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE;COUNT=3"],
      title: titled("a series moved from the first day, then this event alone"),
    });
    const day = await patchOccurrence(series, byPlannedDay(await instances(series))[0], { location: "Room 1" });
    const edited = { ...applyChange(await opened(series, day), { startTime: "08:00", endTime: "09:00" }), answersBack: [] };
    await saveEditedEvent(edited, "following");
    const saved = await updated(series);

    await saveEditedEvent(edited, "this");
    expect(await updated(series), "the series is not written again").toBe(saved);
    await saveEditedEvent(applyChange(edited, { location: "Room 2" }), "this");
    expect(byPlannedDay(await instances(series)).map((d) => d.location), "the place of each day").toEqual(["Room 2", undefined, undefined]);

    await expect(deleteNow(edited, "this")).rejects.toMatchObject({ why: "moved" });
    expect((await timeline(series)).map((e) => e.at)).toEqual(["2027-01-06T13:00:00.000Z", "2027-01-13T13:00:00.000Z", "2027-01-20T13:00:00.000Z"]);
  });
});

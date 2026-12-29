import { beforeAll, describe, expect, it } from "vitest";
import { deleteOccurrence } from "@/shared/api/event-delete";
import { saveEditedEvent } from "@/shared/api/event-save";
import { applyChange } from "@/model/event-draft";
import type { RawEvent } from "@/shared/api/google-events";
import type { EventDraft } from "@/shared/api/types";
import { scope } from "./bridge";
import { failureUnlessLimited } from "./limits";
import {
  cancel,
  createSeries,
  instances,
  master,
  masters,
  opened,
  patchOccurrence,
  patchSeries,
  shift,
  testCalendars,
  timeline,
  titled,
  type Calendars,
  type Series,
  type Shown,
} from "./kit";

let calendars: Calendars;
beforeAll(async () => {
  calendars = await testCalendars();
});

type Layout = {
  name: string;
  start: string;
  recurrence: string[];
  cancelled?: number[];
  movedADay?: number[];
  from: number;
  calendar?: keyof Calendars;
};

const DAY = 24 * 60;

const LAYOUTS: Layout[] = [
  {
    name: "weekly, a cancelled and a moved occurrence after the split",
    start: "2027-01-06T09:00",
    recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE;UNTIL=20270224T235959Z"],
    cancelled: [3],
    movedADay: [4],
    from: 2,
  },
  {
    name: "weekly, the same in the team calendar",
    start: "2027-01-06T09:00",
    recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE;UNTIL=20270224T235959Z"],
    cancelled: [3],
    movedADay: [4],
    from: 2,
    calendar: "team",
  },
  {
    name: "weekly with COUNT, an occurrence cancelled before the split",
    start: "2027-01-06T09:00",
    recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE;COUNT=6"],
    cancelled: [1],
    from: 3,
  },
  {
    name: "weekly with COUNT and an extra date (RDATE) before the split",
    start: "2027-01-06T09:00",
    recurrence: ["RRULE:FREQ=WEEKLY;COUNT=4", "RDATE:20270108T140000Z"],
    from: 2,
  },
  {
    name: "weekly across the change of clocks",
    start: "2027-03-03T09:00",
    recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE;COUNT=5"],
    cancelled: [3],
    movedADay: [4],
    from: 1,
  },
  {
    name: "all-day, weekly with COUNT",
    start: "2027-01-06",
    recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE;COUNT=5"],
    cancelled: [3],
    from: 1,
  },
  {
    name: "monthly on the third weekday (BYSETPOS) with COUNT",
    start: "2027-01-05T09:00",
    recurrence: ["RRULE:FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=3;COUNT=4"],
    from: 1,
  },
];

const renamed = (title: string): string => `${title} (renamed)`;

const laidOut = async (
  layout: Layout,
  what: string,
): Promise<{ series: Series; title: string; occurrences: Awaited<ReturnType<typeof instances>> }> => {
  const title = titled(`${what}: ${layout.name}`);
  const series = await createSeries(calendars[layout.calendar ?? "primary"], { start: layout.start, recurrence: layout.recurrence, title });
  const occurrences = await instances(series);
  for (const i of layout.movedADay ?? []) await shift(series, occurrences[i], DAY);
  for (const i of layout.cancelled ?? []) await cancel(series, occurrences[i]);
  return { series, title, occurrences };
};

const fromPlanned = (shown: Shown[], split: string): Shown[] => shown.filter((s) => s.planned >= split);
const beforePlanned = (shown: Shown[], split: string): Shown[] => shown.filter((s) => s.planned < split);
const seen = (shown: Shown[]) => shown.map(({ at, title }) => ({ at, title }));
const answers = (e: RawEvent) => (e.attendees ?? []).map(({ email, responseStatus, comment }) => ({ email, responseStatus, comment }));
const plannedAt = (occurrence: { originalStartTime?: { dateTime?: string; date?: string } }) =>
  occurrence.originalStartTime?.date ?? new Date(occurrence.originalStartTime?.dateTime ?? "").toISOString();

describe("“This and following” against real Google", () => {
  it.each(LAYOUTS)("a new title from an occurrence keeps every occurrence where it was: $name", async (layout) => {
    const { series, title, occurrences } = await laidOut(layout, "rename from an occurrence");
    const before = await timeline(series);
    const split = plannedAt(occurrences[layout.from]);
    const draft = await opened(series, occurrences[layout.from]);

    await saveEditedEvent(applyChange(draft, { title: renamed(title) }), "following");

    const after = fromPlanned(before, split).map((s) => ({ ...s, title: renamed(title) }));
    expect(seen(await timeline(series))).toEqual(seen([...beforePlanned(before, split), ...after]));
  });

  it.each(LAYOUTS)("deleting from an occurrence leaves exactly the occurrences before it: $name", async (layout) => {
    const { series, occurrences } = await laidOut(layout, "delete from an occurrence");
    const before = await timeline(series);
    const split = plannedAt(occurrences[layout.from]);
    const draft = await opened(series, occurrences[layout.from]);

    await deleteOccurrence(draft, "following");

    expect(seen(await timeline(series))).toEqual(seen(beforePlanned(before, split)));
  });

  it("a new title from the first occurrence keeps what another device changed in the series meanwhile", async () => {
    const title = titled("rename from the first occurrence after a change on another device");
    const series = await createSeries(calendars.primary, {
      start: "2027-01-06T09:00",
      recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE;COUNT=4"],
      title,
      extra: { location: "Room 1" },
    });
    const [first] = await instances(series);
    const draft = await opened(series, first);
    const guests = [...scope.guests].slice(0, 1).map((email) => ({ email }));
    expect(guests, "set CALM_LIVE_GUESTS: this check adds a guest").not.toHaveLength(0);
    await patchSeries(series, { location: "Room 2", attendees: guests });

    await saveEditedEvent(applyChange(draft, { title: renamed(title) }), "following");

    const now = await master(series);
    expect({ title: now.summary, location: now.location, guests: (now.attendees ?? []).map((a) => a.email) }).toEqual({
      title: renamed(title),
      location: "Room 2",
      guests: guests.map((g) => g.email),
    });
  });

  it("a new title from a later occurrence starts the new series with what another device changed meanwhile", async () => {
    const title = titled("rename from a later occurrence after a change on another device");
    const series = await createSeries(calendars.primary, {
      start: "2027-01-06T09:00",
      recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE;COUNT=4"],
      title,
      extra: { location: "Room 1" },
    });
    const occurrences = await instances(series);
    const draft = await opened(series, occurrences[2]);
    await patchSeries(series, { location: "Room 2" });

    await saveEditedEvent(applyChange(draft, { title: renamed(title) }), "following");

    const [started] = (await masters(series)).filter((m) => m.id !== series.id);
    const after = await instances({ ...series, id: started.id });
    expect(after.map((o) => [o.summary, o.location])).toEqual([
      [renamed(title), "Room 2"],
      [renamed(title), "Room 2"],
    ]);
  });
});

describe("a pending deletion meets a series changed elsewhere, against real Google", () => {
  const weekly = ["RRULE:FREQ=WEEKLY;BYDAY=WE;COUNT=8"];
  const cutAfter = (lastDay: string) => ({ recurrence: [`RRULE:FREQ=WEEKLY;BYDAY=WE;UNTIL=${lastDay}T235959Z`] });

  const openedThenCut = async (index: number, lastDay: string): Promise<{ series: Series; draft: EventDraft; before: Shown[] }> => {
    const title = titled(`pending deletion of occurrence ${index + 1}, series cut after ${lastDay}`);
    const series = await createSeries(calendars.primary, { start: "2027-01-06T09:00", recurrence: weekly, title });
    const occurrences = await instances(series);
    const draft = await opened(series, occurrences[index]);
    await patchSeries(series, cutAfter(lastDay));
    return { series, draft, before: await timeline(series) };
  };

  it.each(["following", "this"] as const)(
    "deleting “%s” of an occurrence the series no longer has deletes nothing and says so",
    async (scopeOfDeletion) => {
      const { series, draft, before } = await openedThenCut(5, "20270120");

      expect(await failureUnlessLimited(deleteOccurrence(draft, scopeOfDeletion))).toMatchObject({ kind: "series_changed" });

      expect(seen(await timeline(series))).toEqual(seen(before));
    },
  );

  it("deleting from an occurrence the shorter series still has leaves the ones before it and says the series changed", async () => {
    const { series, draft, before } = await openedThenCut(5, "20270217");
    const split = draft.originalStart?.dateTime ? new Date(draft.originalStart.dateTime).toISOString() : "";

    expect(await deleteOccurrence(draft, "following")).toEqual({ seriesChanged: true });

    expect(seen(await timeline(series))).toEqual(seen(beforePlanned(before, split)));
  });
});

describe("an all-day series ended by a count, chosen while the computer was in a zone far west, against real Google", () => {
  /** Google keeps no zone for an all-day series: the form's zone is the computer's when the event was opened, and a
   *  waiting deletion keeps it after the computer moves east */
  const openedFarWest = async (series: Series, occurrence: RawEvent): Promise<EventDraft> => ({
    ...(await opened(series, occurrence)),
    timeZone: "Pacific/Pago_Pago",
  });
  const allDay = async (what: string) => {
    const title = titled(`all-day, weekly with COUNT, chosen far west: ${what}`);
    const series = await createSeries(calendars.primary, { start: "2027-01-06", recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE;COUNT=3"], title });
    const occurrences = await instances(series);
    return { series, title, last: occurrences[2], before: await timeline(series) };
  };

  it("deleting only its last day deletes that day", async () => {
    const { series, last, before } = await allDay("delete only the last day");

    await deleteOccurrence(await openedFarWest(series, last), "this");

    expect(seen(await timeline(series))).toEqual(seen(before.slice(0, 2)));
  });

  it("a new title from its last day shows that day once, renamed", async () => {
    const { series, title, last, before } = await allDay("rename from the last day");

    await saveEditedEvent(applyChange(await openedFarWest(series, last), { title: renamed(title) }), "following");

    expect(seen(await timeline(series))).toEqual(seen([...before.slice(0, 2), { ...before[2], title: renamed(title) }]));
  });
});

/** Google lists a changed occurrence after the others */
const byPlannedDay = (list: RawEvent[]): RawEvent[] => [...list].sort((a, b) => plannedAt(a).localeCompare(plannedAt(b)));

describe("“This and following” carries a field cleared on one day, against real Google", () => {
  it("a place and a description cleared on a later day stay cleared in the new series", async () => {
    const title = titled("rename after a place and a description were cleared on one day");
    const series = await createSeries(calendars.primary, {
      start: "2027-01-06T09:00",
      recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE;COUNT=4"],
      title,
      extra: { location: "Room 1", description: "Agenda" },
    });
    const occurrences = await instances(series);
    await patchOccurrence(series, occurrences[2], { location: "", description: "" });

    await saveEditedEvent(applyChange(await opened(series, occurrences[1]), { title: renamed(title) }), "following");

    const [started] = (await masters(series)).filter((m) => m.id !== series.id);
    const after = await instances({ ...series, id: started.id });
    expect(byPlannedDay(after).map((o) => [o.location ?? "", o.description ?? ""])).toEqual([["Room 1", "Agenda"], ["", ""], ["Room 1", "Agenda"]]);
  });
});

describe("“This and following” moved to another day of a series of several weekdays, against real Google", () => {
  it("a moved day stays on its own date; a cancelled one is there again, and the save names it", async () => {
    const title = titled("moved from a Monday to the Wednesday: Mondays, Wednesdays and Fridays, a Friday cancelled, a Wednesday moved");
    const series = await createSeries(calendars.primary, { start: "2027-01-04T09:00", recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR;UNTIL=20270122T235959Z"], title });
    const occurrences = await instances(series);
    await cancel(series, occurrences[5]);
    await shift(series, occurrences[7], DAY);

    const saved = await saveEditedEvent(applyChange(await opened(series, occurrences[3]), { startDate: "2027-01-13", endDate: "2027-01-13" }), "following");

    expect(saved?.mayBeBack).toEqual([new Date(occurrences[5].originalStartTime?.dateTime as string)]);
    expect((await timeline(series)).map((s) => s.at.slice(0, 10))).toEqual(["2027-01-04", "2027-01-06", "2027-01-08", "2027-01-13", "2027-01-15", "2027-01-18", "2027-01-21", "2027-01-22"]);
  });
});

describe("“This and following” asks the guests of the new series again, against real Google", () => {
  it("a guest who declined the series has not answered the new one", async () => {
    const [guest] = [...scope.guests];
    expect(guest, "set CALM_LIVE_GUESTS: this check adds a guest").toBeDefined();
    const title = titled("rename from an occurrence of a series a guest declined");
    const series = await createSeries(calendars.primary, {
      start: "2027-01-06T09:00",
      recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE;COUNT=3"],
      title,
      extra: { attendees: [{ email: guest, responseStatus: "declined", comment: "Away" }] },
    });
    expect(answers(await master(series)), "Google keeps the answer sent with the series").toEqual([{ email: guest, responseStatus: "declined", comment: "Away" }]);

    await saveEditedEvent(applyChange(await opened(series, (await instances(series))[1]), { title: renamed(title) }), "following");

    const [started] = (await masters(series)).filter((m) => m.id !== series.id);
    expect(answers(started)).toEqual([{ email: guest, responseStatus: "needsAction", comment: undefined }]);
  });

  it("the organizer, a guest of the opened day only, has accepted the new series when the guests are edited there", async () => {
    const [guest] = [...scope.guests];
    expect(guest, "set CALM_LIVE_GUESTS: this check adds a guest").toBeDefined();
    const series = await createSeries(calendars.primary, {
      start: "2027-01-06T09:00",
      recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE;COUNT=4"],
      title: titled("guests edited on the one day with guests of a series without them, where the organizer accepted"),
    });
    const occurrences = await instances(series);
    const day = await patchOccurrence(series, occurrences[1], { attendees: [{ email: scope.account, responseStatus: "accepted" }, { email: guest }] });
    expect(day.attendees?.find((a) => a.email === scope.account), "Google marks the account the day's organizer").toMatchObject({ organizer: true, responseStatus: "accepted" });
    const draft = await opened(series, day);

    await saveEditedEvent(applyChange(draft, { guests: (draft.guests ?? []).map((a) => (a.email === guest ? { ...a, optional: true } : a)) }), "following");

    const [started] = (await masters(series)).filter((m) => m.id !== series.id);
    const accountOn = (e: RawEvent) => answers(e).find((a) => a.email === scope.account)?.responseStatus;
    expect(accountOn(started)).toBe("accepted");
    expect(byPlannedDay(await instances({ ...series, id: started.id })).map(accountOn)).toEqual(["accepted", "accepted", "accepted"]);
  });
});

describe("“This and following” keeps the account's own answer in the team calendar, where the account is a guest, against real Google", () => {
  const teamSeries = async (what: string, responseStatus: string) => {
    const series = await createSeries(calendars.team, {
      start: "2027-01-06T09:00",
      recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE;COUNT=4"],
      title: titled(what),
      extra: { attendees: [{ email: scope.account, responseStatus }] },
    });
    expect(answers(await master(series)), "Google keeps the account's answer sent with the series").toEqual([
      { email: scope.account, responseStatus, comment: undefined },
    ]);
    return { series, occurrences: await instances(series) };
  };
  const renamedFrom = async (series: Series, occurrence: RawEvent) => {
    await saveEditedEvent(applyChange(await opened(series, occurrence), { title: renamed(occurrence.summary ?? "") }), "following");
    const [started] = (await masters(series)).filter((m) => m.id !== series.id);
    return started;
  };

  it("a series the account declined stays declined in the new one", async () => {
    const { series, occurrences } = await teamSeries("rename from an occurrence of a team series the account declined", "declined");

    const started = await renamedFrom(series, occurrences[1]);

    expect(answers(started)).toEqual([{ email: scope.account, responseStatus: "declined", comment: undefined }]);
  });

  it("a day the account declined stays declined in the new series", async () => {
    const { series, occurrences } = await teamSeries("rename from an occurrence of a team series, one later day declined by the account", "accepted");
    const declined = await patchOccurrence(series, occurrences[2], { attendees: [{ email: scope.account, responseStatus: "declined" }] });
    expect(answers(declined), "Google keeps the account's answer sent with the day").toEqual([
      { email: scope.account, responseStatus: "declined", comment: undefined },
    ]);

    const started = await renamedFrom(series, occurrences[1]);

    const after = byPlannedDay(await instances({ ...series, id: started.id }));
    expect(after.map((o) => answers(o)[0].responseStatus)).toEqual(["accepted", "declined", "accepted"]);
  });

  it("an account invited to the opened day only, which it declined, has not answered the new series when the guests are edited there", async () => {
    const [guest] = [...scope.guests];
    expect(guest, "set CALM_LIVE_GUESTS: this check adds a guest").toBeDefined();
    const series = await createSeries(calendars.team, {
      start: "2027-01-06T09:00",
      recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE;COUNT=4"],
      title: titled("guests edited on the one day of a team series the account was invited to and declined"),
    });
    const occurrences = await instances(series);
    const day = await patchOccurrence(series, occurrences[1], { attendees: [{ email: scope.account, responseStatus: "declined" }] });
    expect(answers(day), "Google keeps the account's answer sent with the day").toEqual([{ email: scope.account, responseStatus: "declined", comment: undefined }]);
    const draft = await opened(series, day);
    expect(draft.guests, "the form opens with the account's answer to the day").toEqual([expect.objectContaining({ email: scope.account, responseStatus: "declined" })]);

    await saveEditedEvent(applyChange(draft, { guests: [...(draft.guests ?? []), { email: guest }] }), "following");

    const [started] = (await masters(series)).filter((m) => m.id !== series.id);
    const accountOn = (e: RawEvent) => answers(e).find((a) => a.email === scope.account)?.responseStatus;
    expect(accountOn(started)).toBe("needsAction");
    expect(byPlannedDay(await instances({ ...series, id: started.id })).map(accountOn)).toEqual(["declined", "needsAction", "needsAction"]);
  });
});

describe("a pending deletion meets a counted rule the app cannot follow, cut elsewhere, against real Google", () => {
  it("deleting from an occurrence the shorter series no longer has deletes nothing and says so", async () => {
    const title = titled("pending deletion of occurrence 5 of the third weekday of a month, COUNT cut to 3 elsewhere");
    const rule = "RRULE:FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=3";
    const series = await createSeries(calendars.primary, { start: "2027-01-05T09:00", recurrence: [`${rule};COUNT=6`], title });
    const draft = await opened(series, (await instances(series))[4]);
    await patchSeries(series, { recurrence: [`${rule};COUNT=3`] });
    const before = await timeline(series);

    expect(await failureUnlessLimited(deleteOccurrence(draft, "following"))).toMatchObject({ kind: "series_changed" });

    expect(seen(await timeline(series))).toEqual(seen(before));
  });
});

import { beforeAll, describe, expect, it } from "vitest";
import { deleteOccurrence, saveEditedEvent } from "../../src/shared/api/calendar";
import { applyChange } from "../../src/model/editor";
import type { EventDraft } from "../../src/shared/api/types";
import { scope } from "./bridge";
import {
  cancel,
  createSeries,
  instances,
  master,
  masters,
  opened,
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
const plannedAt = (occurrence: { originalStartTime?: { dateTime?: string } }) =>
  new Date(occurrence.originalStartTime?.dateTime ?? "").toISOString();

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

      await expect(deleteOccurrence(draft, scopeOfDeletion)).rejects.toMatchObject({ kind: "series_changed" });

      expect(seen(await timeline(series))).toEqual(seen(before));
    },
  );

  it("deleting from an occurrence the shorter series still has leaves the ones before it and says the series changed", async () => {
    const { series, draft, before } = await openedThenCut(5, "20270217");
    const split = draft.originalStart?.dateTime ? new Date(draft.originalStart.dateTime).toISOString() : "";

    await expect(deleteOccurrence(draft, "following")).resolves.toEqual({ seriesChanged: true });

    expect(seen(await timeline(series))).toEqual(seen(beforePlanned(before, split)));
  });
});

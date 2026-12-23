// What the saved answers have of a period: which one is the newest, and parts of it when none has it whole
import { ageOrder } from "./cache";
import { eventsQuery, listEvents } from "./calendar";
import { savedOf } from "./event-requests";
import type { PageReader } from "./pages";
import { recallNewest, savedPeriods } from "./saved-events";
import type { CalendarEvent } from "./types";
import type { DateRange } from "@/shared/lib/date";

/** when Google gave the saved answer that has the events of the period */
export const savedAt = (calendarId: string, range: DateRange): number | undefined => recallNewest(savedOf(calendarId), eventsQuery(range))?.at;

/** The events the saved answers have of the range from its start, or else from the day needed; undefined: none of that day */
export const listSavedPart = async (
  calendarId: string, range: DateRange, needed: Date, read: PageReader,
): Promise<{ range: DateRange; events: CalendarEvent[] } | undefined> => {
  const partFrom = (start: Date) =>
    savedPeriods(savedOf(calendarId), eventsQuery({ ...range, start })).map(({ timeMin, timeMax, at }) => ({ start: new Date(timeMin), end: new Date(timeMax), at }));
  const parts = [range.start, needed].map(partFrom).find((periods) => periods.some(({ end }) => end > needed));
  if (!parts) return undefined;
  const newestFirst = [...parts].sort((a, b) => ageOrder(b.at) - ageOrder(a.at));
  const lists = await Promise.all(newestFirst.map((period) => listEvents(calendarId, period, read)));
  // an event over the end of one period is in the next one too: the newer answer knows its time, or that it is gone
  const isKnownNewer = (e: CalendarEvent, i: number) =>
    newestFirst.slice(0, i).some(({ start, end }, newer) => (e.start < end && e.end > start) || lists[newer].some(({ id }) => id === e.id));
  return {
    range: { start: parts[0].start, end: parts[parts.length - 1].end },
    events: lists.flatMap((list, i) => list.filter((e) => !isKnownNewer(e, i))),
  };
};

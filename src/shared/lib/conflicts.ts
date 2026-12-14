// Overlaps of events from different Google accounts: a work meeting at the same time as a personal one.
// Within one account we don't look for overlaps: such events already sit side by side in one calendar.
import { isDeclined, myAttendance, organizedByTeamCalendar, splitRef } from "../api/calendar";
import type { CalendarEvent, MeetingCopy } from "../api/types";

type MyCopy = Pick<CalendarEvent, "account" | "free" | "travelMinutes"> & Pick<MeetingCopy, "attendance"> & { organizedHere?: boolean };

const goes = (c: MyCopy): boolean => c.attendance === "possible";

const busyCopies = (e: CalendarEvent): MyCopy[] => {
  const onScreen = { ...e, attendance: myAttendance(e), organizedHere: organizedByTeamCalendar(e) };
  const copies = (e.alsoIn ?? []).map((c) => ({ ...c, account: splitRef(c.calendarId).account }));
  const withOwnCopy = new Set(copies.filter((c) => c.own).map((c) => c.account));
  const answers = new Map(copies.flatMap((c) => (c.attendance ? [[c.account, c.attendance]] : [])));
  const others = copies
    .filter((c) => c.own || (c.attendance && !withOwnCopy.has(c.account)))
    .map((c) => ({ ...c, attendance: c.attendance ?? answers.get(c.account) }));
  const mine: MyCopy[] = e.ownCopyHidden ? others : [onScreen, ...others];
  const counted = mine.some(goes) ? mine.filter((c) => goes(c) || (c.organizedHere && !c.attendance)) : mine;
  return counted.filter((c) => !c.free);
};

/** Events marked "free" and meetings we declined don't take time */
export const takesTime = (e: CalendarEvent): boolean => !e.ownCopyOnScreen && !isDeclined(e) && busyCopies(e).length > 0;

export const longestTravel = (e: CalendarEvent): Pick<CalendarEvent, "account" | "travelMinutes"> =>
  takesTime(e) ? busyCopies(e).reduce((a, b) => ((b.travelMinutes ?? 0) > (a.travelMinutes ?? 0) ? b : a)) : e;

export const travelOf = (e: CalendarEvent): number => longestTravel(e).travelMinutes ?? 0;

/** Start of busy time: including travel to the event */
export const busyStart = (e: CalendarEvent): Date => new Date(e.start.getTime() - travelOf(e) * 60_000);

const accountOfTime = (e: CalendarEvent): string => {
  const copies = busyCopies(e);
  return (copies.find(goes) ?? copies[0]).account;
};

/** event key → events of other accounts it overlaps */
export type Conflicts = Map<string, CalendarEvent[]>;

/** The same meeting both accounts were invited to (shared iCalUID) is not an overlap */
const clash = (a: CalendarEvent, b: CalendarEvent): boolean =>
  a.account !== b.account && !(a.iCalUID && a.iCalUID === b.iCalUID) && busyStart(a) < b.end && busyStart(b) < a.end;

export const findConflicts = (events: CalendarEvent[]): Conflicts => {
  const timed = events
    .filter((e) => !e.allDay && takesTime(e))
    .map((e) => ({ ...e, account: accountOfTime(e) }))
    .sort((a, b) => busyStart(a).getTime() - busyStart(b).getTime());
  const out: Conflicts = new Map();
  const add = (key: string, other: CalendarEvent) => out.set(key, [...(out.get(key) ?? []), other]);
  for (let i = 0; i < timed.length; i++) {
    // events are sorted by start: no need to look past this event's end
    for (let j = i + 1; j < timed.length && busyStart(timed[j]) < timed[i].end; j++) {
      if (!clash(timed[i], timed[j])) continue;
      add(timed[i].key, timed[j]);
      add(timed[j].key, timed[i]);
    }
  }
  return out;
};

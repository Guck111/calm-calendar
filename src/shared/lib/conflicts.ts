// Overlaps of events from different Google accounts: a work meeting at the same time as a personal one.
// Within one account we don't look for overlaps: such events already sit side by side in one calendar.
import { isDeclined, myAttendance, organizedByTeamCalendar } from "@/shared/api/attendance";
import { splitRef } from "@/shared/api/ref";
import type { CalendarEvent, MeetingCopy } from "@/shared/api/types";
import { areOtherDays } from "./shared-meetings";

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

type Taken = { event: CalendarEvent; from: Date };

/** For two events that start in this order, the second before the first ends.
 *  The same meeting both accounts were invited to (shared iCalUID) is not an overlap, unless they are known to be two days of its series */
const clash = (a: Taken, b: Taken): boolean =>
  a.event.account !== b.event.account && !(a.event.iCalUID && a.event.iCalUID === b.event.iCalUID && !areOtherDays(a.event, b.event)) && a.from < b.event.end;

export const findConflicts = (events: CalendarEvent[]): Conflicts => {
  const timed = events
    .filter((e) => !e.allDay && takesTime(e))
    .map((e): Taken => ({ event: { ...e, account: accountOfTime(e) }, from: busyStart(e) }))
    .sort((a, b) => a.from.getTime() - b.from.getTime());
  const out: Conflicts = new Map();
  const add = (key: string, other: CalendarEvent) => out.set(key, [...(out.get(key) ?? []), other]);
  for (let i = 0; i < timed.length; i++) {
    // events are sorted by start: no need to look past this event's end
    for (let j = i + 1; j < timed.length && timed[j].from < timed[i].event.end; j++) {
      if (!clash(timed[i], timed[j])) continue;
      add(timed[i].event.key, timed[j].event);
      add(timed[j].event.key, timed[i].event);
    }
  }
  return out;
};

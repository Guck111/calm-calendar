// One meeting both accounts were invited to: copies in different accounts share an iCalUID.
// Show it once; the remaining copy has the other calendars in alsoIn.
import { declinedInAccount, myAttendance, organizedByTeamCalendar } from "@/shared/api/attendance";
import { parseTime } from "@/shared/api/event-time";
import type { Attendance, CalendarEvent, MeetingCopy } from "@/shared/api/types";

/** series occurrences share an iCalUID, so they are also told apart by start */
const meetingKey = (e: CalendarEvent) => `${e.iCalUID}|${e.start.getTime()}`;

const byMeeting = (events: CalendarEvent[]): Map<string, CalendarEvent[]> => {
  const groups = new Map<string, CalendarEvent[]>();
  for (const e of events) {
    if (!e.iCalUID) continue;
    const key = meetingKey(e);
    groups.set(key, [...(groups.get(key) ?? []), e]);
  }
  return groups;
};

/** where the day stands in its series; NaN: an event of no series */
export const plannedAt = ({ originalStart, timeZone }: Pick<CalendarEvent, "originalStart" | "timeZone">): number =>
  parseTime(originalStart, timeZone)?.date.getTime() ?? NaN;

/** Two days of a series may be at one time, one moved to the time of the other: the copies of each are its own, though
 *  no calendar has both. A guest of one day only may have a copy that names no day: it is of the day the others are of */
const byDay = (copies: CalendarEvent[]): CalendarEvent[][] => {
  const days = [...new Set(copies.map(plannedAt))];
  const oncePerCalendar = new Set(copies.map((c) => c.calendarId)).size === copies.length;
  if (oncePerCalendar && days.filter((day) => !Number.isNaN(day)).length < 2) return [copies];
  return days.map((day) => copies.filter((c) => Object.is(plannedAt(c), day)));
};

/**
 * Meetings in calendars of two or more accounts: the copy that stays and the copies of other accounts it stands for.
 * The account that organizes the meeting in a calendar of its own comes before the order of the accounts.
 * Copies in the account of the one that stays (two of its calendars) stay too: Google shows them the same way,
 * and the one in the account's own calendar stands for the others
 * @param events events of all calendars in account order
 * @param writable calendars where the event can be edited: keep such a copy if there is one
 */
export const sharedCopies = (events: CalendarEvent[], writable: Set<string>, own: Set<string>): Map<CalendarEvent, CalendarEvent[]> => {
  const kept = new Map<CalendarEvent, CalendarEvent[]>();
  for (const copies of [...byMeeting(events).values()].flatMap(byDay)) {
    if (new Set(copies.map((c) => c.account)).size < 2) continue;
    // Google passes on to the guests only what is changed in the copy of the organizer
    const mine = copies.find((c) => own.has(c.calendarId) && writable.has(c.calendarId) && c.organizerSelf);
    const first = mine ?? copies.find((c) => writable.has(c.calendarId)) ?? copies[0];
    const main = copies.find((c) => c.account === first.account && own.has(c.calendarId)) ?? first;
    kept.set(main, copies.filter((c) => c.account !== main.account));
  }
  return kept;
};

/** The Do not disturb mark of a meeting: its own, or one of a copy that can be changed from here, so the form can
 *  take it off. A copy in a calendar that can only be read keeps its mark to itself */
export const markedInQuiet = (e: CalendarEvent, others: CalendarEvent[], writable: Set<string>): boolean =>
  Boolean(e.remindInQuiet) || others.some((c) => c.remindInQuiet && writable.has(c.calendarId));

const myAnswer = (e: CalendarEvent, own: Set<string>): Attendance | undefined =>
  own.has(e.calendarId) || organizedByTeamCalendar(e) ? myAttendance(e) : undefined;

const copyOf =
  (writable: Set<string>, own: Set<string>) =>
  (copy: CalendarEvent): MeetingCopy => {
    const { calendarId, id, recurringEventId, organizerSelf, attendees, free, travelMinutes } = copy;
    const attendance = myAnswer(copy, own);
    return {
      calendarId,
      id,
      ...(recurringEventId ? { recurringEventId } : {}),
      ...(writable.has(calendarId) ? {} : { readOnly: true }),
      ...(own.has(calendarId) ? { own: true } : {}),
      ...(attendance ? { attendance } : {}),
      ...(organizedByTeamCalendar(copy) ? { organizedHere: true } : {}),
      ...(free ? { free } : {}),
      ...(travelMinutes ? { travelMinutes } : {}),
      ...(organizerSelf !== false && attendees?.some((a) => !a.self) ? { notifiesGuests: true } : {}),
    };
  };

/** The copies of other accounts are left out, the one that stays names them in alsoIn and shows their mark
 *  @param own the accounts' own calendars: a copy there, or in the team calendar that organizes the meeting, decides whether it takes time;
 *  a copy there is deleted with it */
export const mergeSharedMeetings = (events: CalendarEvent[], writable: Set<string>, own = new Set<string>()): CalendarEvent[] => {
  const kept = sharedCopies(events, writable, own);
  if (!kept.size && !events.some((e) => e.iCalUID && own.has(e.calendarId))) return events;
  const copiesOf = new Map([...byMeeting(events).values()].flatMap(byDay).flatMap((copies) => copies.map((e) => [e, copies] as const)));
  const hidden = new Set([...kept.values()].flat());
  return events.flatMap((e) => {
    if (hidden.has(e)) return [];
    const others = kept.get(e);
    if (!others) {
      const copies = copiesOf.get(e);
      const answersInCopies = !organizedByTeamCalendar(e) ? undefined : copies?.map((c) => ({ calendarId: c.calendarId, attendance: myAnswer(c, own) }));
      const answered = { ...e, ...(answersInCopies ? { answersInCopies } : {}) };
      const ownCopyOnScreen = copies?.some((c) => own.has(c.calendarId)) && (!own.has(e.calendarId) || declinedInAccount(answered));
      return [{ ...answered, ...(ownCopyOnScreen ? { ownCopyOnScreen } : {}) }];
    }
    const marked = markedInQuiet(e, others, writable) ? { remindInQuiet: true } : {};
    const ownCopyHidden = !own.has(e.calendarId) && !myAnswer(e, own) && others.some((c) => own.has(c.calendarId));
    return [{ ...e, ...marked, ...(ownCopyHidden ? { ownCopyHidden } : {}), alsoIn: others.map(copyOf(writable, own)) }];
  });
};

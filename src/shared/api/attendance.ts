// Our own answer to an invitation, in this account and in the copies of the meeting in the others.
import { changeOnce } from "./change-once";
import { fromOf, inOneMessage } from "./changes";
import { api, currentCalendar } from "./event-requests";
import type { FullEvent } from "./google-events";
import { addressOf } from "./guest-lists";
import { kept } from "./kept-changes";
import { sameCalendar, splitRef } from "./ref";
import { onDayNow } from "./series/read";
import { afterEarlierWritesOf } from "./write-queue";
import type { Attendance, Attendee, CalendarEvent, CopyAnswer, MeetingCopy } from "./types";

export type ResponseStatus = NonNullable<Attendee["responseStatus"]>;

/** Own response to an invitation; undefined — the meeting is our own or the account is not in the guest list */
export const myResponse = (e: CalendarEvent): ResponseStatus | undefined => {
  if (e.organizerSelf !== false) return undefined;
  const me = e.attendees?.find((a) => a.self);
  return me ? (me.responseStatus ?? "needsAction") : undefined;
};

const attendanceOf = (response?: ResponseStatus): Attendance => (response === "declined" ? "declined" : "possible");

export const organizedByTeamCalendar = (e: CalendarEvent): boolean =>
  e.organizerSelf !== false && splitRef(e.calendarId).googleId.endsWith("@group.calendar.google.com");

export const myAttendance = (e: CalendarEvent): Attendance | undefined => {
  if (organizedByTeamCalendar(e)) {
    const me = e.attendees?.find((a) => a.email.toLowerCase() === e.account.toLowerCase());
    return me && attendanceOf(me.responseStatus);
  }
  if (e.organizerSelf !== false) return "possible";
  const response = myResponse(e);
  return response && attendanceOf(response);
};

export const copiesWith = (e: CalendarEvent, attendance: Attendance): CopyAnswer[] =>
  [...(e.answersInCopies ?? []), ...(e.alsoIn ?? [])].filter((copy) => copy.attendance === attendance);

export const isDeclined = (e: CalendarEvent): boolean => {
  const onScreen = e.ownCopyHidden ? undefined : myAttendance(e);
  const some = (a: Attendance) => onScreen === a || copiesWith(e, a).length > 0;
  return some("declined") && !some("possible");
};

export const declinedInAccount = (e: CalendarEvent): boolean =>
  myAttendance(e) === "declined" ||
  Boolean(e.answersInCopies?.some((c) => c.attendance === "declined" && splitRef(c.calendarId).account === e.account));

/** Respond to an invitation. attendeesOmitted: only our own response goes to Google, the other guests' list
 *  is left alone (Google may send it incomplete). For a series occurrence — the response to this occurrence */
export const respondToEvent = async (e: CalendarEvent, status: ResponseStatus): Promise<void> => {
  const me = e.attendees?.find((a) => a.self);
  if (!me) throw { kind: "other", message: "not invited" };
  const body = { attendeesOmitted: true, attendees: [{ email: me.email, responseStatus: status }] };
  const lacks = ({ attendees }: FullEvent) => (attendees?.some((a) => addressOf(a) === addressOf(me) && a.responseStatus === status) ? {} : body);
  const asked = { title: e.title, from: fromOf(undefined, e.start, undefined, e.allDay), calendarId: e.calendarId, eventId: e.id };
  await kept(asked, (written) => afterEarlierWritesOf(e, () => written.then(() => inOneMessage(api, (write) => onDayNow(write, e, async (day) =>
    changeOnce(write, { calendarId: await currentCalendar(day), id: day.id, queryOf: () => ({ sendUpdates: "all" }), body }, lacks))))));
};

const sameGoogleEvent = (copy: MeetingCopy, e: CalendarEvent): boolean =>
  copy.id === e.id && sameCalendar(copy.calendarId, e.calendarId);

/** the same event with our new response */
export const withResponse = (e: CalendarEvent, status: ResponseStatus): CalendarEvent => ({
  ...e,
  attendees: e.attendees?.map((a) => (a.self ? { ...a, responseStatus: status } : a)),
  alsoIn: e.alsoIn?.map((copy) => (copy.attendance && sameGoogleEvent(copy, e) ? { ...copy, attendance: attendanceOf(status) } : copy)),
});

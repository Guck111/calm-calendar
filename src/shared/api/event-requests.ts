// Requests to the events of a calendar: their paths, whom they email, and what an answer says of the event.
import { googleRequest, type HttpMethod, toAppError } from "./bridge";
import { type FullEvent, hasGuests, type RawEvent, sendsAttachments } from "./google-events";
import { splitRef } from "./ref";
import type { AppError, Attendee, EventDraft } from "./types";
import { movedAwayTo } from "./write-queue";

const enc = encodeURIComponent;

export const eventsPath = (googleId: string) => `/calendar/v3/calendars/${enc(googleId)}/events`;

/** An event as Google has it after a change; from: the calendar it was moved from */
export type WrittenEvent = { calendarId: string; raw: RawEvent; from?: string };

/** the start of the keys of a calendar's saved answers */
export const savedOf = (calendar: string): string => {
  const { account, googleId } = splitRef(calendar);
  return `${account}|${eventsPath(googleId)}`;
};

/** Calendars where something may have changed, though no event came back: the request failed and may still have gone
 *  through, or the event is gone; id: the event, or the series, if it is known; guests: the ones it was sent with */
export type TouchedCalendars = { calendarIds: string[]; id?: string; guests?: string[] };

/** Request to a calendar's events: account and Google id come from the app calendar id. A change goes with the send of
 *  its write (inOneMessage), which tells of it */
export const api = <T = unknown>(
  calendar: string,
  method: HttpMethod,
  suffix: string,
  query?: Record<string, string>,
  body?: unknown,
): Promise<T> => {
  const { account, googleId } = splitRef(calendar);
  return googleRequest<T>(account, method, `${eventsPath(googleId)}${suffix}`, query, body);
};

/** path of a single event relative to the calendar's events */
export const one = (eventId: string) => `/${enc(eventId)}`;

/** Guests get an email about a new meeting, a move or a cancellation, as in Google Calendar */
export const invite = (guests: Attendee[] | undefined): Record<string, string> | undefined =>
  hasGuests(guests) ? { sendUpdates: "all" } : undefined;

export const notify = (draft: EventDraft): Record<string, string> | undefined => invite(draft.guests);

/** a change of one's own meeting asks for the emails whoever the form shows: Google writes to the guests the meeting
 *  has then, added elsewhere too, and to the ones the change removed, and to no one when there are none. Someone
 *  else's meeting (no guest list in the form) emails no one, and neither does a change of the reminders alone: each
 *  person has their own (https://developers.google.com/workspace/calendar/api/concepts/reminders) */
export const notifyOfChange = (draft: EventDraft, body?: Record<string, unknown>): Record<string, string> | undefined =>
  draft.guests === undefined ? undefined : { sendUpdates: body && Object.keys(body).every((field) => field === "reminders") ? "none" : "all" };

/** save parameters: emails to guests and, for a new video meeting, conferenceData support */
export const saveQuery = (draft: EventDraft, emails = notify(draft)): Record<string, string> | undefined => {
  const query = {
    ...(draft.addMeet ? { conferenceDataVersion: "1" } : {}),
    // without this Google doesn't change attachments
    ...(sendsAttachments(draft) ? { supportsAttachments: "true" } : {}),
    ...emails,
  };
  return Object.keys(query).length ? query : undefined;
};

export const getEvent = (calendarId: string, eventId: string): Promise<FullEvent> =>
  api<FullEvent>(calendarId, "GET", one(eventId));

type Located = Pick<EventDraft, "id" | "calendarId" | "originalCalendarId" | "movingTo">;
const isIn = async (calendarId: string, id: string): Promise<boolean> => {
  try {
    return (await getEvent(calendarId, id)).status !== "cancelled";
  } catch (e) {
    if (alreadyGone(toAppError(e))) return false;
    throw e;
  }
};

/** Calendar the event is in now; after a move of this app, answered or not, Google is asked */
export const currentCalendar = async (event: Located): Promise<string> => {
  const id = event.id as string;
  let now = event.originalCalendarId ?? event.calendarId;
  for (let to = event.movingTo ?? movedAwayTo(now, id); to; to = movedAwayTo(to, id)) if (await isIn(to, id)) now = to;
  return now;
};

export const deletedBefore = (e: AppError): boolean => e.status === 410;
export const alreadyGone = (e: AppError): boolean => deletedBefore(e) || e.status === 404;

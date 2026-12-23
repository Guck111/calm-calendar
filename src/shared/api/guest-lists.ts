// Guest lists and the guests' answers in them: what a save sends when Google's list changed while the form was open.
import { cleanAttendee, type RawEvent } from "./google-events";
import type { Attendee, EventDraft } from "./types";

/** what guests answer is theirs, and the new series asks them again (Google keeps an answer sent with a new event):
 *  it takes none, a day that differs from the series only there keeps the series' guests, and a day carried for
 *  other reasons takes no answer of a guest along. The calendar's own guests keep their own answers: the new series
 *  takes each one's answer to the series, none for one that was a guest of the opened day only, and a day one of them
 *  answered otherwise keeps that answer. The calendar that organizes the series, a guest of the opened day only, has
 *  accepted it, as Google answers a new meeting for its organizer */
const ANSWERS = ["responseStatus", "comment", "additionalGuests"];

export type Answer = Record<string, unknown>;

export const addressOf = (a: Attendee): string => a.email.toLowerCase();

export const answerOf = (a: Attendee): Answer => Object.fromEntries(Object.entries(a).filter(([k]) => ANSWERS.includes(k)));

export const withoutAnswer = (a: Attendee): Attendee => Object.fromEntries(Object.entries(a).filter(([k]) => !ANSWERS.includes(k))) as Attendee;

export const answersOf = (guests: Attendee[]): Map<string, Answer> => new Map(guests.map((a) => [addressOf(a), answerOf(a)]));

/** the guest with the answer `answers` has for its address, or with its own when there is none */
export const answered = (a: Attendee, answers?: Map<string, Answer>): Attendee => {
  const answer = answers?.get(addressOf(a));
  return answer ? { ...withoutAnswer(a), ...answer } : a;
};

export const openedGuests = (draft: EventDraft): Attendee[] => JSON.parse(draft.baseline?.attendees ?? "[]") as Attendee[];

/** the form's guest list with the answers Google has now and the guests added elsewhere while the form was open,
 *  who are neither in the form nor were when it opened. The form holds each guest's answer as it was when the form
 *  opened: a guest Google has takes the answer it has now */
export const guestsNowIn = <T extends Record<string, unknown>>(draft: EventDraft, patch: T, now: Attendee[] = [], answers = answersOf(now)): T => {
  const guests = patch.attendees as Attendee[] | undefined;
  if (!guests) return patch;
  const known = new Set([...openedGuests(draft), ...guests].map(addressOf));
  const added = now.filter((a) => !known.has(addressOf(a)));
  return { ...patch, attendees: [...guests.map((a) => answered(a, answers)), ...added.map(cleanAttendee)] };
};

/** the form's guests without the ones removed in Google while it was open: the form had them when it opened and
 *  kept them as they were, Google has them no more. A guest removed in the form and added again there is new to it,
 *  without an answer, and is sent. Only against the opened event itself: a series lacks a guest of one day */
export const keptInGoogle = <T extends Record<string, unknown>>(draft: EventDraft, patch: T, now: Attendee[] = []): T => {
  const guests = patch.attendees as Attendee[] | undefined;
  if (!guests) return patch;
  const opened = new Set(openedGuests(draft).map((a) => JSON.stringify(a)));
  const inGoogle = new Set(now.map(addressOf));
  return { ...patch, attendees: guests.filter((a) => inGoogle.has(addressOf(a)) || !opened.has(JSON.stringify(a))) };
};

export const differs = (a: Answer | undefined, b: Answer | undefined): boolean => {
  const [x, y] = [a, b].map((answer): Answer => ({ responseStatus: "needsAction", ...answer }));
  return ANSWERS.some((k) => x[k] !== y[k]);
};

/** the guests of an event Google answered with: it may leave out those it was not asked to change */
export const guestsAfter = ({ attendees, attendeesOmitted }: Pick<RawEvent, "attendees" | "attendeesOmitted">, before?: Attendee[]): Attendee[] | undefined =>
  attendeesOmitted ? before?.map((a) => attendees?.find(({ email }) => email === a.email) ?? a) : attendees;

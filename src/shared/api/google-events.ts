// An event as Google gives it and takes it: from its answer to the app's event, from the form to the request body.
import { isColorId } from "@/shared/lib/colors";
import { addDays, fromDateKey, localTimeZone, toDateKey } from "@/shared/lib/date";
import { findMeeting, inAccount, type MeetingSource } from "@/shared/lib/meeting";
import type { FromJson } from "@/shared/lib/json";
import { fromZoned, sameZone } from "@/shared/lib/tz";
import { eventTimes, knownZone, parseTime } from "./event-time";
import { eventKey, splitRef } from "./ref";
import type { Attachment, Attendee, CalendarEvent, EventDraft, EventTime } from "./types";

/** time zone whose clock defines the date and time in the draft */
export const draftZone = (d: EventDraft): string => d.timeZone ?? localTimeZone();

/** a draft from the disk or from another window */
export const draftFromJson = ({ originalTimes: times, ...draft }: FromJson<EventDraft>): EventDraft => ({
  ...draft,
  ...(times ? { originalTimes: { zone: times.zone, start: new Date(times.start), end: new Date(times.end) } } : {}),
});

export const draftInstant = (draft: EventDraft, bound: "start" | "end"): Date => {
  const zone = draftZone(draft);
  const original = draft.originalTimes?.zone === zone ? draft.originalTimes[bound] : undefined;
  return fromZoned(draft[`${bound}Date`], draft[`${bound}Time`], zone, original);
};

export type RawReminder = { method?: string; minutes?: number };

const minutesOf = (list: RawReminder[] | undefined, method: string): number[] =>
  // Stryker disable next-line ArrayDeclaration: a text is no reminder: it has no method, so it is left out
  (list ?? []).filter((r) => r.method === method && typeof r.minutes === "number").map((r) => r.minutes as number);

// popup reminders, nearest to the start first: Google returns them in a different order after each save
export const popupMinutes = (list: RawReminder[] | undefined): number[] => minutesOf(list, "popup").sort((a, b) => a - b);

/** the event's own email reminders; with the calendar's reminders in use it has none */
const emailMinutes = (raw: RawEvent): number[] =>
  raw.reminders?.useDefault === false ? minutesOf(raw.reminders.overrides, "email") : [];

export const remindersOf = (raw: RawEvent): Pick<CalendarEvent, "reminders" | "emailReminders"> => ({
  reminders: raw.reminders?.useDefault === false ? popupMinutes(raw.reminders.overrides) : "default",
  ...(emailMinutes(raw).length ? { emailReminders: emailMinutes(raw) } : {}),
});

const AS_IN_CALENDAR = { useDefault: true, overrides: null };
const NONE_OF_ITS_OWN = JSON.stringify(AS_IN_CALENDAR);

/** "As in the calendar" also drops the event's own list: a patch would otherwise keep it next to useDefault.
 *  A new event with the calendar's reminders sends nothing */
const remindersBody = (draft: EventDraft): { reminders?: unknown } => {
  if (draft.reminders === undefined) return {};
  if (draft.reminders === "default") return draft.id ? { reminders: AS_IN_CALENDAR } : {};
  const overrides = [
    ...[...new Set(draft.reminders)].map((minutes) => ({ method: "popup", minutes })),
    ...(draft.emailReminders ?? []).map((minutes) => ({ method: "email", minutes })),
  ];
  return { reminders: { useDefault: false, overrides } };
};

type RawTime = EventTime;

export type RawEvent = {
  id: string;
  status?: string;
  summary?: string;
  location?: string;
  description?: string;
  htmlLink?: string;
  hangoutLink?: string;
  conferenceData?: MeetingSource["conferenceData"];
  start?: RawTime;
  end?: RawTime;
  recurringEventId?: string;
  originalStartTime?: RawTime;
  recurrence?: string[];
  attendeesOmitted?: boolean;
  /** when Google changed it last; not for the reminders */
  updated?: string;
  reminders?: { useDefault?: boolean; overrides?: RawReminder[] };
  iCalUID?: string;
  transparency?: string;
  attendees?: Attendee[];
  organizer?: { email?: string; self?: boolean };
  extendedProperties?: { private?: Record<string, string>; shared?: Record<string, string> };
  colorId?: string;
  attachments?: (Attachment & { iconLink?: string })[];
};

/** attachment without extra fields: the UI doesn't load the icon image (iconLink), it has its own icon */
export const cleanAttachment = (a: Attachment): Attachment => ({
  fileUrl: a.fileUrl,
  title: a.title || a.fileUrl,
  ...(a.mimeType ? { mimeType: a.mimeType } : {}),
  ...(a.fileId ? { fileId: a.fileId } : {}),
});

/** travel time key in the event's hidden fields: only our app sees them */
export const TRAVEL_KEY = "calmTravelMinutes";

/** key of the mark "remind even while Windows keeps notifications quiet" in the event's hidden fields */
export const REMIND_IN_QUIET_KEY = "calmRemindInQuiet";

const parseTravel = (raw: RawEvent): number | undefined => {
  const n = Number(raw.extendedProperties?.private?.[TRAVEL_KEY]);
  return Number.isFinite(n) && n > 0 && n <= 24 * 60 ? Math.round(n) : undefined;
};

/** meeting guests without extra fields: that's how we send them back to Google */
export const cleanAttendee = (a: Attendee): Attendee => ({
  email: a.email,
  ...(a.displayName ? { displayName: a.displayName } : {}),
  ...(a.responseStatus ? { responseStatus: a.responseStatus } : {}),
  ...(a.optional ? { optional: true } : {}),
  ...(a.comment ? { comment: a.comment } : {}),
  ...(a.additionalGuests ? { additionalGuests: a.additionalGuests } : {}),
});

/** whether there is anyone to send invitations to: someone other than the account itself */
export const hasGuests = (list: Attendee[] | undefined): boolean => Boolean(list?.some((a) => !a.self));

/** the event after a move to another calendar of its account */
export const movedTo = (e: CalendarEvent, calendarId: string): CalendarEvent =>
  e.calendarId === calendarId ? e : { ...e, calendarId, key: eventKey(calendarId, e.id) };

const otherZone = (end: string | undefined, start: string | undefined) => (start && sameZone(end ?? start, start) ? undefined : end);

/** Google doesn't send self: false; an event without an organizer is our own */
export const organizesIt = ({ organizer }: RawEvent): boolean => !organizer || organizer.self === true;

export const toCalendarEvent = (calendarId: string, raw: RawEvent, calendarZone?: string): CalendarEvent | null => {
  if (raw.status === "cancelled") return null;
  const times = eventTimes(raw, calendarZone);
  if (!times) return null;
  const timeZone = times.allDay ? undefined : (knownZone((raw.start as EventTime).timeZone) ?? knownZone(calendarZone));
  const endTimeZone = otherZone(knownZone(raw.end?.timeZone), timeZone);
  return {
    key: eventKey(calendarId, raw.id),
    id: raw.id,
    calendarId,
    account: splitRef(calendarId).account,
    iCalUID: raw.iCalUID,
    free: raw.transparency === "transparent",
    title: raw.summary?.trim() ?? "",
    ...times,
    ...(timeZone ? { timeZone } : {}),
    ...(endTimeZone && !times.allDay ? { endTimeZone } : {}),
    location: raw.location,
    description: raw.description,
    htmlLink: raw.htmlLink,
    meeting: inAccount(findMeeting(raw), splitRef(calendarId).account),
    recurring: Boolean(raw.recurringEventId),
    recurringEventId: raw.recurringEventId,
    originalStart: raw.originalStartTime,
    ...remindersOf(raw),
    ...(parseTravel(raw) ? { travelMinutes: parseTravel(raw) } : {}),
    ...(raw.extendedProperties?.private?.[REMIND_IN_QUIET_KEY] === "1" ? { remindInQuiet: true } : {}),
    ...(raw.attendees?.length ? { attendees: raw.attendees } : {}),
    organizerSelf: organizesIt(raw),
    ...(isColorId(raw.colorId) ? { colorId: raw.colorId } : {}),
    ...(raw.attachments?.length ? { attachments: raw.attachments.filter((a) => a.fileUrl).map(cleanAttachment) } : {}),
    ...(raw.updated ? { updated: raw.updated } : {}),
  };
};

/** The app's own hidden fields of the event: only the ones the form holds */
const hiddenFields = (draft: EventDraft) => {
  const own = {
    ...(draft.travelMinutes !== undefined ? { [TRAVEL_KEY]: String(draft.travelMinutes) } : {}),
    ...(draft.remindInQuiet !== undefined ? { [REMIND_IN_QUIET_KEY]: draft.remindInQuiet ? "1" : "0" } : {}),
  };
  return Object.keys(own).length ? { extendedProperties: { private: own } } : {};
};

/** Request body for events.insert / events.patch. The unused field is cleared explicitly,
 *  so the event switches correctly between "all day" and timed. */
export const draftToBody = (draft: EventDraft) => {
  // date and time in the form follow the event's time zone clock; for an existing event it's its time zone from Google
  const zone = draftZone(draft);
  // in Google the end of an all-day event is exclusive
  const endDate = draft.allDay ? toDateKey(addDays(fromDateKey(draft.endDate), 1)) : draft.endDate;
  const time = (bound: "start" | "end", label: string): RawTime | Record<string, string | null> =>
    draft.allDay
      ? { date: bound === "start" ? draft.startDate : endDate, dateTime: null, timeZone: null }
      : { dateTime: draftInstant(draft, bound).toISOString(), timeZone: label, date: null };

  return {
    summary: draft.title.trim(),
    location: draft.location.trim(),
    description: draft.description.trim(),
    start: time("start", zone),
    end: time("end", draft.endTimeZone ?? zone),
    // patch merges objects: the event's other hidden fields stay
    ...hiddenFields(draft),
    ...(draft.guests !== undefined ? { attendees: draft.guests.map(cleanAttendee) } : {}),
    // Stryker disable next-line ArrayDeclaration: sendsAttachments is true only for a draft with a list
    ...(sendsAttachments(draft) ? { attachments: (draft.attachments ?? []).map(cleanAttachment) } : {}),
    // own color; for an existing event "calendar color" means resetting colorId
    ...(draft.colorId ? { colorId: draft.colorId } : draft.colorId === "" && draft.id ? { colorId: null } : {}),
    // Google creates the meeting itself and sends the link; requestId must not repeat
    ...(draft.addMeet
      ? { conferenceData: { createRequest: { requestId: requestId(), conferenceSolutionKey: { type: "hangoutsMeet" } } } }
      : {}),
    ...remindersBody(draft),
  };
};

const requestId = (): string =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

/** attachments go to Google only if the list was changed: editing and dragging don't touch them */
export const sendsAttachments = (draft: EventDraft): boolean => Boolean(draft.attachmentsChanged && draft.attachments);

/** The whole event as Google returns it: when splitting a series, also copy fields that are not in the form */
export type FullEvent = RawEvent & Record<string, unknown>;

export const instant = (time: EventTime | undefined, zone?: string): Date | null => parseTime(time, zone)?.date ?? null;

export const sameTime = (sent: EventTime, now: EventTime | undefined): boolean =>
  sent.date || now?.date ? sent.date === now?.date : sent.timeZone === now?.timeZone && Number(instant(sent)) === Number(instant(now));

/** Body of a single event save */
export const eventBody = (draft: EventDraft): Record<string, unknown> => ({
  ...draftToBody(draft),
  // a series occurrence has no rule of its own; for a regular event the rule turns it into a series
  ...(!draft.recurringEventId && draft.recurrence.length ? { recurrence: draft.recurrence } : {}),
});

/** Body fields as they were when the form opened (JSON): on save only the changed ones go to Google */
export const bodyBaseline = (draft: EventDraft): Record<string, string> =>
  Object.fromEntries(Object.entries(eventBody(draft)).map(([k, v]) => [k, JSON.stringify(v)]));

/** Only fields changed in the form: a change made in Google meanwhile (another field) isn't overwritten
 *  with the old value. Start and end go together, Google checks them as a pair */
export const changedFields = <T extends Record<string, unknown>>(body: T, baseline?: Record<string, string>): Partial<T> => {
  if (!baseline) return body;
  const out = Object.fromEntries(Object.entries(body).filter(([k, v]) => baseline[k] !== JSON.stringify(v))) as Partial<T>;
  if ("start" in out || "end" in out) Object.assign(out, { start: body.start, end: body.end });
  return out;
};

const remindersText = (draft: EventDraft): string => JSON.stringify(remindersBody(draft).reminders);
const hasChosenReminders = (draft: EventDraft): boolean => remindersText(draft) !== draft.baseline?.reminders;

/** The event has other reminders in Google than its form was opened with: the form takes them, unless others were chosen in it */
export const withRemindersOf = (draft: EventDraft, raw: RawEvent): EventDraft => {
  const now = { ...draft, emailReminders: undefined, ...remindersOf(raw) };
  return { ...(hasChosenReminders(draft) ? draft : now), baseline: draft.baseline && { ...draft.baseline, reminders: remindersText(now) } };
};

/** What a failed save left for its form. Reminders chosen in it while the save was on its way are newer */
export const withLeft = (draft: EventDraft, left: Partial<EventDraft>): EventDraft => {
  const { reminders, emailReminders } = hasChosenReminders(draft) ? draft : { ...draft, ...left };
  return { ...draft, ...left, reminders, emailReminders };
};

/** The fields of an event that is no more in the calendar its form was opened in. At the move Google gives it the
 *  reminders of the new calendar (seen live). After a move of an earlier save it is not known whether the event's own
 *  were sent since, so they go again, whatever they are now. An event that had none of its own has lost nothing */
export const baselineAfterMove = (baseline: EventDraft["baseline"], justMoved: boolean): EventDraft["baseline"] =>
  baseline && { ...baseline, reminders: justMoved || baseline.reminders === NONE_OF_ITS_OWN ? NONE_OF_ITS_OWN : "" };

/** the event was opened with the Do not disturb mark */
export const savedInQuiet = (draft: EventDraft): boolean =>
  draft.baseline?.extendedProperties?.includes(`"${REMIND_IN_QUIET_KEY}":"1"`) ?? false;

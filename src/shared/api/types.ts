import type { Meeting } from "@/shared/lib/meeting";

export type AccessRole = "owner" | "writer" | "reader" | "freeBusyReader";

export type Calendar = {
  /** id inside the app: account and Google calendar id together, see calendarRef */
  id: string;
  /** calendar id in Google; may match across accounts (shared calendars, holidays) */
  googleId: string;
  /** email of the Google account through which the calendar is visible */
  account: string;
  name: string;
  color: string;
  textColor: string;
  accessRole: AccessRole;
  primary: boolean;
  /** whether the calendar is enabled in Google itself */
  selected: boolean;
  /** default reminders, minutes before start */
  defaultReminders: number[];
  /** calendar time zone in Google: events without their own time zone live in it */
  timeZone?: string;
  /** holidays of the country chosen in app settings: they are not in the Google calendar list */
  holiday?: boolean;
  /** what "shown or hidden" is remembered by when the id changes: a holiday calendar has another id in each language */
  visibilityId?: string;
  /** subscription to an .ics calendar by link from settings: read-only, Google doesn't know about it */
  feed?: boolean;
  /** the account's own calendar: its primary one or one whose data it owns, not someone else's shared with it */
  owned?: true;
};

/** event time in Google: date for all-day events, dateTime for the rest */
export type EventTime = { date?: string; dateTime?: string; timeZone?: string };

export type Attendance = "declined" | "possible";

/** the same meeting in a calendar of another account: its own event there, its series for a series occurrence,
 *  whether that calendar can only be read, whether the account owns it (its invitation or its own meeting, so deleting
 *  the meeting deletes this copy too) and whether deleting it emails the guests, whoever they are by then */
export type MeetingCopy = {
  calendarId: string;
  id: string;
  recurringEventId?: string;
  readOnly?: true;
  own?: true;
  attendance?: Attendance;
  /** it is in the team calendar that organizes the meeting */
  organizedHere?: true;
  free?: true;
  travelMinutes?: number;
  /** the account organizes the meeting; undefined only in the log of deletions of an older version, which wrote it with the
   *  guests the app knew of, and left it out for a meeting of someone else too */
  notifiesGuests?: boolean;
};

export type CopyAnswer = Pick<MeetingCopy, "calendarId" | "attendance">;

export type CalendarEvent = {
  /** unique across all calendars */
  key: string;
  /** when Google changed it last */
  updated?: string;
  id: string;
  /** calendar inside the app (Calendar.id) */
  calendarId: string;
  /** Google account email */
  account: string;
  /** shared meeting id across all calendars: one meeting in two accounts is not an overlap */
  iCalUID?: string;
  /** the same meeting (shared iCalUID) in calendars of other accounts: it's one on screen, here are the other copies */
  alsoIn?: MeetingCopy[];
  ownCopyHidden?: true;
  ownCopyOnScreen?: true;
  answersInCopies?: CopyAnswer[];
  /** marked "free" in Google: such an event overlaps nothing */
  free?: boolean;
  /** empty for an event without a title: shown with titleOf */
  title: string;
  start: Date;
  /** exclusive: for an all-day event it's midnight of the next day */
  end: Date;
  allDay: boolean;
  /** event time zone in Google (start.timeZone), without it — the calendar's time zone; all-day events have none */
  timeZone?: string;
  /** end time zone, only if in Google it differs from the start's */
  endTimeZone?: string;
  location?: string;
  description?: string;
  htmlLink?: string;
  /** video meeting: Meet, Zoom, Teams… */
  meeting?: Meeting;
  recurring: boolean;
  /** for a series occurrence: master event id and the original time of this occurrence */
  recurringEventId?: string;
  originalStart?: EventTime;
  /** minutes before start; "default" — as set on the calendar */
  reminders?: number[] | "default";
  /** email reminders of the event, minutes before start: not shown, sent back to Google on save */
  emailReminders?: number[];
  /** travel time to the event, minutes; stored in the event's hidden fields in Google */
  travelMinutes?: number;
  /** remind even while Windows keeps notifications quiet; stored in the event's hidden fields in Google */
  remindInQuiet?: boolean;
  /** meeting attendees; none — a meeting without guests */
  attendees?: Attendee[];
  /** the organizer is this account: only it can change the guest list */
  organizerSelf?: boolean;
  /** the event's own color in Google (1–11); none — the calendar color */
  colorId?: string;
  /** attached Google Drive files */
  attachments?: Attachment[];
};

/** event attachment: a Google Drive file */
export type Attachment = {
  fileUrl: string;
  title: string;
  mimeType?: string;
  fileId?: string;
  /** the file was uploaded from this computer in the form on screen, to the Drive of this account.
   *  Only the app knows it: the mark never goes to Google */
  uploadedBy?: string;
};

/** meeting attendee as Google returns it */
export type Attendee = {
  email: string;
  displayName?: string;
  responseStatus?: "needsAction" | "declined" | "tentative" | "accepted";
  /** this is the account itself */
  self?: boolean;
  organizer?: boolean;
  optional?: boolean;
  comment?: string;
  additionalGuests?: number;
};

/** Draft for the event create and edit form */
export type EventDraft = {
  /** absent on create */
  id?: string;
  /** the calendar the event is in now */
  originalCalendarId?: string;
  calendarId: string;
  title: string;
  allDay: boolean;
  startDate: string;
  startTime: string;
  endDate: string;
  endTime: string;
  /** time zone whose clock defines the date and time in the form; none — the system time zone */
  timeZone?: string;
  /** the end has its own time zone in Google: keep it as long as the time zone in the form wasn't changed */
  endTimeZone?: string;
  /** Original instants for picking the right offset in a repeated autumn hour. */
  originalTimes?: { zone: string; start: Date; end: Date };
  location: string;
  description: string;
  /** recurrence rule (RRULE, EXDATE… lines); empty — doesn't repeat */
  recurrence: string[];
  /** rule before editing; undefined — the series rule isn't loaded yet */
  originalRecurrence?: string[];
  /** the rule was chosen in the form, even when its lines are those of the series again */
  recurrenceChosen?: boolean;
  /** series occurrence: master event id and the original time of the occurrence */
  recurringEventId?: string;
  originalStart?: EventTime;
  htmlLink?: string;
  /** travel time, minutes; 0 — none; undefined — leave the field alone */
  travelMinutes?: number;
  /** remind even while Windows keeps notifications quiet; undefined — leave the field alone */
  remindInQuiet?: boolean;
  /** guests; undefined — leave the list alone (someone else's event, only the organizer can change it) */
  guests?: Attendee[];
  /** create a Google Meet video meeting on save; undefined — the event already has one */
  addMeet?: boolean;
  /** the event's own color; "" — calendar color; undefined — leave alone */
  colorId?: string;
  /** attachments; undefined — leave alone (for someone else's meeting the organizer changes them) */
  attachments?: Attachment[];
  /** the attachment list was changed: only then it goes to Google */
  attachmentsChanged?: boolean;
  /** popup reminders, minutes before start; "default" — as set on the calendar; undefined — leave alone */
  reminders?: number[] | "default";
  /** the event's email reminders: the form doesn't show them, a save keeps them */
  emailReminders?: number[];
  /** request body fields (JSON) when the existing event was opened; on save only changed fields are sent */
  baseline?: Record<string, string>;
  /** the same meeting in calendars of other accounts: a changed Do not disturb mark goes to them too */
  alsoIn?: MeetingCopy[];
  /** an earlier save asked Google for the new event and got no answer: it may be there */
  creation?: Creation;
  /** rule of the old series before "This and following" tried to shorten it, when nobody knows whether it did */
  splitSeries?: string[];
  /** Google was asked to move the event to this calendar and did not answer: it is there or still where it was */
  movingTo?: string;
  /** days of the series whose guests' answers Google changed with a change of the series, and an earlier save did not
   *  give back. Set, even empty, once a save changed the whole series or may have: the opened day was its first one,
   *  wherever the series starts now */
  answersBack?: DayAnswers[];
  /** days deleted from the series that an earlier save, whose end is not known, may have brought back */
  mayBeBack?: EventTime[];
  /** recurrences of the whole series sent by saves whose answers were lost: Google may have any of them */
  sentRecurrences?: string[][];
};

/** a day of a series, the guests whose answer to it a change of the series replaced, with that answer, and the same
 *  guests with the answer the series gave them */
export type DayAnswers = { id: string; guests: Attendee[]; series: Attendee[] };

/** A new event on its way to Google: every save of the draft asks for the same id */
export type Creation = {
  id: string;
  calendarId: string;
  /** body fields (JSON) of each request that may have reached Google */
  tried: Record<string, string>[];
};

/** which series occurrences to affect */
export type Scope = "this" | "following";

/** What an account may do beyond the calendar: each needs its own Google permission, which the person
 *  may leave unticked at sign-in */
export type Feature = "tasks" | "drive" | "freebusy";

/** Google account; signedIn false — Google revoked access, need to sign in again */
export type Account = { email: string; signedIn: boolean; features: Feature[] };

export type AuthStatus = {
  clientSource: "build" | "file" | "none";
  /** in sign-in order */
  accounts: Account[];
};

type AppErrorKind =
  | "not_configured"
  | "not_signed_in"
  | "denied"
  | "timeout"
  | "cancelled"
  | "missing_scope"
  | "no_access"
  | "file_too_large"
  | "unsupported_file"
  | "google"
  | "network"
  | "unavailable"
  | "paused"
  | "not_saved"
  | "series_changed"
  | "other";

/** status: Google response code for errors of kind "google"; account: the other account whose copy of a meeting failed;
 *  draft: what the failed save has already done or may have done, the next save of the draft starts from it;
 *  retry: another part of the same load failed only for a while, so trying again may load it;
 *  retryIn: Google refused the account for too many requests, its calendars are read again in this many ms;
 *  splitHere: a deletion found its days gone because this app split the series before it, and said so then;
 *  otherKind: a deletion found a series where a single event was, or the other way round;
 *  internal: the app itself broke, Google has not answered;
 *  field: the field of the event form to fill in again before the next save */
export type AppError = {
  field?: "repeat";
  kind: AppErrorKind; message: string; status?: number; reason?: string; account?: string; draft?: Partial<EventDraft>; retry?: boolean;
  splitHere?: true; otherKind?: true; retryIn?: number; internal?: true;
  /** a deletion in several calendars: the ones that still have the event */
  notDeletedIn?: string[];
};

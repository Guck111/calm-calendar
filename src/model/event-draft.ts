// The draft of the event form: from an event or a time, how it follows a change, and what is wrong with it.
import { bodyBaseline, draftInstant, draftZone, savedInQuiet } from "@/shared/api/google-events";
import { draftRule, recurrenceEdited, withChosenRecurrence } from "@/shared/api/series/plan";
import type { CalendarEvent, EventDraft } from "@/shared/api/types";
import { t } from "@/shared/i18n";
import { addDays, addMinutes, combineDateTime, daysBetween, fromDateKey, localTimeZone, toDateKey, toTimeKey } from "@/shared/lib/date";
import { buildRecurrence, followStart, parseRecurrence } from "@/shared/lib/rrule";
import { wallClock } from "@/shared/lib/tz";

/** Draft from an event. Time in the form follows the event's time zone clock, so that on save
 *  and drag the time zone from Google isn't replaced with the system one */
export const fromEvent = (e: CalendarEvent, series?: string[] | null): EventDraft => {
  const draft = eventDraft(e, series);
  return { ...draft, baseline: bodyBaseline(draft) };
};

/** only the organizer changes the guest list and the attachments; for someone else's meeting leave them alone */
const organizedFields = (e: CalendarEvent): Pick<EventDraft, "guests" | "attachments" | "organizedBy"> => {
  if (e.organizerSelf !== false) return { guests: e.attendees ?? [], attachments: e.attachments ?? [] };
  return e.organizer && e.iCalUID ? { organizedBy: { email: e.organizer, iCalUID: e.iCalUID } } : {};
};

const eventDraft = (e: CalendarEvent, series?: string[] | null): EventDraft => {
  const zone = e.timeZone ?? localTimeZone();
  // all-day event — just dates, it needs no time zone
  const start = e.allDay ? e.start : wallClock(e.start, zone);
  const end = e.allDay ? addDays(e.end, -1) : wallClock(e.end, zone);
  return {
    id: e.id,
    originalCalendarId: e.calendarId,
    calendarId: e.calendarId,
    title: e.title,
    allDay: e.allDay,
    startDate: toDateKey(start),
    startTime: toTimeKey(start),
    // in the form the last day of an all-day event is shown inclusive
    endDate: toDateKey(end),
    endTime: toTimeKey(end),
    timeZone: zone,
    ...(e.allDay ? {} : { originalTimes: { zone, start: e.start, end: e.end } }),
    ...(e.endTimeZone ? { endTimeZone: e.endTimeZone } : {}),
    location: e.location ?? "",
    description: e.description ?? "",
    recurrence: e.recurringEventId ? (series ?? []) : [],
    originalRecurrence: e.recurringEventId ? (series ?? undefined) : [],
    recurringEventId: e.recurringEventId,
    originalStart: e.originalStart,
    htmlLink: e.htmlLink,
    // write the field to Google only if travel time exists or was changed
    ...(e.travelMinutes ? { travelMinutes: e.travelMinutes } : {}),
    ...(e.remindInQuiet ? { remindInQuiet: true } : {}),
    ...(e.alsoIn ? { alsoIn: e.alsoIn } : {}),
    ...organizedFields(e),
    colorId: e.colorId ?? "",
    // a video meeting can be added only if there isn't one yet
    ...(e.meeting ? {} : { addMeet: false }),
    reminders: e.reminders ?? "default",
    ...(e.emailReminders?.length ? { emailReminders: e.emailReminders } : {}),
  };
};

/** Event copy is a new event with the same fields. A series occurrence is copied as one event,
 *  the old video meeting and guest responses are not carried over: the account itself becomes the organizer of the copy.
 *  An event from a read-only calendar is copied into the first writable calendar */
export const duplicateDraft = (e: CalendarEvent, writable: string[]): EventDraft => {
  const draft: EventDraft = { ...fromEvent(e) };
  delete draft.id;
  delete draft.originalCalendarId;
  delete draft.recurringEventId;
  delete draft.originalStart;
  delete draft.originalRecurrence;
  delete draft.htmlLink;
  delete draft.baseline;
  delete draft.alsoIn;
  delete draft.organizedBy;
  return {
    ...draft,
    calendarId: writable.includes(e.calendarId) ? e.calendarId : (writable[0] ?? e.calendarId),
    recurrence: [],
    guests: (e.attendees ?? [])
      .filter((a) => !a.self)
      .map((a) => ({ email: a.email, ...(a.displayName ? { displayName: a.displayName } : {}) })),
    addMeet: false,
    // the copy has the same attachments; they must be sent along with the new event
    attachmentsChanged: Boolean(e.attachments?.length),
    attachments: e.attachments ?? [],
  };
};

export const newDraft = (calendarId: string, start: Date, allDay: boolean): EventDraft => {
  const end = addMinutes(start, 60);
  return {
    calendarId,
    title: "",
    allDay,
    startDate: toDateKey(start),
    startTime: toTimeKey(start),
    endDate: toDateKey(allDay ? start : end),
    endTime: toTimeKey(end),
    timeZone: localTimeZone(),
    location: "",
    description: "",
    recurrence: [],
    guests: [],
    addMeet: false,
    attachments: [],
    reminders: "default",
  };
};

/** the nearest half hour from now */
export const nextHalfHour = (): Date => {
  const d = new Date();
  // Stryker disable next-line MethodExpression,CallExpression: the form shows hours and minutes only, so seconds left in are never seen
  d.setSeconds(0, 0);
  d.setMinutes(d.getMinutes() < 30 ? 30 : 60);
  return d;
};

export const draftStart = (d: EventDraft): Date =>
  d.allDay ? fromDateKey(d.startDate) : combineDateTime(d.startDate, d.startTime);

/** A regular event's rule follows its start: "every Wednesday" → "every Thursday".
 *  An unedited rule of a series occurrence is left alone: moving one occurrence doesn't change it */
const followRule = (prev: EventDraft, next: EventDraft): EventDraft => {
  if (next.recurringEventId && !recurrenceEdited(prev)) return next;
  const { rule, extra } = parseRecurrence(next.recurrence, draftStart(prev), draftZone(prev));
  if (!rule) return next;
  const start = draftStart(next);
  return withChosenRecurrence({
    ...next,
    recurrence: buildRecurrence(followStart(rule, draftStart(prev), start), extra, start, next.allDay, draftZone(next)),
  });
};

/** Unmarking writes "off" only for an event saved with the mark: otherwise Google has nothing to change */
export const remindInQuietChange = (draft: EventDraft, on: boolean): Pick<EventDraft, "remindInQuiet"> => ({
  remindInQuiet: on ? true : savedInQuiet(draft) ? false : undefined,
});

/** If the start is moved past the end, the end follows, keeping the duration.
 *  Changing the time zone keeps the clock in the form as is (as in Google), and the separate end time zone is dropped */
export const applyChange = (draft: EventDraft, patch: Partial<EventDraft>): EventDraft => {
  // minutes before a timed start and before the midnight of an all-day event are different times of day
  // (no reminder and the calendar's reminders mean the same for both kinds and stay)
  const ownTimes = Array.isArray(draft.reminders) && draft.reminders.length > 0;
  const otherKind = "allDay" in patch && patch.allDay !== draft.allDay && ownTimes && !("reminders" in patch);
  const next: EventDraft = {
    ...draft,
    ...patch,
    ...("attachments" in patch ? { attachmentsChanged: true } : {}),
    ...(otherKind ? { reminders: "default" } : {}),
  };
  if ("timeZone" in patch && patch.timeZone !== draft.timeZone) {
    delete next.endTimeZone;
    return followRule(draft, next);
  }
  if ("recurrence" in patch) return withChosenRecurrence(next);
  const startChanged = "startDate" in patch || "startTime" in patch;
  if (!startChanged) return "allDay" in patch ? followRule(draft, next) : next;

  if (next.allDay) {
    if (!validDate(next.startDate)) return next;
    const span = daysBetween(fromDateKey(draft.startDate), fromDateKey(draft.endDate));
    const start = fromDateKey(next.startDate);
    return followRule(draft, { ...next, endDate: toDateKey(addDays(start, Math.max(0, span))) });
  }
  // the start is being typed or was cleared: the end stays as is, validate() will show the error
  if (!validDate(next.startDate) || (!next.allDay && !validTime(next.startTime))) return next;
  const oldStart = combineDateTime(draft.startDate, draft.startTime);
  const oldEnd = combineDateTime(draft.endDate, draft.endTime);
  const span = (oldEnd.getTime() - oldStart.getTime()) / 60_000;
  const duration = Number.isFinite(span) ? Math.max(15, span) : 60;
  const end = addMinutes(combineDateTime(next.startDate, next.startTime), duration);
  return followRule(draft, { ...next, endDate: toDateKey(end), endTime: toTimeKey(end) });
};

/** "2026-02-30" is not a date: Date would quietly turn it into March 2. A day that does not exist always lands in another month */
const validDate = (key: string): boolean => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1;
};

const validTime = (key: string): boolean => {
  const m = /^(\d{2}):(\d{2})$/.exec(key);
  return Boolean(m && +m[1] <= 23 && +m[2] <= 59);
};

/** the time zone clock never shows this time (the hour skipped when switching to summer time) */
const skippedTime = (d: EventDraft, bound: "start" | "end"): boolean => {
  // the form shows both start and end by the clock of the draft time zone
  const wall = wallClock(draftInstant(d, bound), draftZone(d));
  return toDateKey(wall) !== d[`${bound}Date`] || toTimeKey(wall) !== d[`${bound}Time`];
};

export const seriesEndsBeforeStart = (d: EventDraft): boolean => {
  const { rule } = draftRule(d);
  return rule?.end.kind === "until" && rule.end.date < d.startDate;
};

export const validate = (d: EventDraft): string | null => {
  if (!d.calendarId) return t.errors.noWritableCalendar;
  if (!validDate(d.startDate) || !validDate(d.endDate)) return t.errors.checkDateTime;
  if (!d.allDay && (!validTime(d.startTime) || !validTime(d.endTime))) return t.errors.checkDateTime;
  if (!d.allDay && (skippedTime(d, "start") || skippedTime(d, "end"))) return t.errors.checkDateTime;
  const start = d.allDay ? fromDateKey(d.startDate) : draftInstant(d, "start");
  const end = d.allDay ? fromDateKey(d.endDate) : draftInstant(d, "end");
  if (d.allDay ? end < start : end <= start) return t.errors.endBeforeStart;
  if ((!d.recurringEventId || recurrenceEdited(d)) && seriesEndsBeforeStart(d)) return t.errors.repeatEndsBeforeStart;
  return null;
};

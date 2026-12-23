import { findMeeting, inAccount, type MeetingSource } from "@/shared/lib/meeting";
// Google Calendar API v3: calendars and events
import { isRemoved } from "./active-account";
import { DEMO } from "./demo";
import { firstFailure, pauseOf, googleRequest, isAppError, isTransient, toAppError, triedAgainLater, type HttpMethod } from "./bridge";
import { answerLost, createOnce, newCreation, removeCreated, triedOnce, withProgress, type Send } from "./create-once";
import { cacheKey, markOnline, rememberResponse, savedAnswerShown } from "./cache";
import { readJoined } from "./joined-reads";
import { fromOf, inOneMessage, type Write } from "./changes";
import { recallNewest } from "./saved-events";
import { listFeedEvents, searchFeedEvents } from "./feeds";
import { eventTimes, knownZone, parseTime } from "./event-time";
import { FEED_ACCOUNT } from "@/shared/lib/feeds";
import { locale, t } from "@/shared/i18n";
import type {
  AccessRole,
  AppError,
  Attachment,
  Attendance,
  CopyAnswer,
  Attendee,
  Calendar,
  CalendarEvent,
  Creation,
  DayAnswers,
  EventDraft,
  EventTime,
  MeetingCopy,
  Scope,
} from "./types";
import { addCalendarDays, addDays, combineDateTime, daysBetween, fromDateKey, localTimeZone, toDateKey, toTimeKey, type DateRange } from "@/shared/lib/date";
import { fromZoned, fromZonedParts, wallClock } from "@/shared/lib/tz";
import { isColorId } from "@/shared/lib/colors";
import { logError } from "@/shared/lib/log";

/** time zone whose clock defines the date and time in the draft */
export const draftZone = (d: EventDraft): string => d.timeZone ?? localTimeZone();
import { buildRecurrence, countBeyondRule, filterRDates, followStart, keepsDays, lowerCount, nthOccurrence, occurrenceOn, occurrencePlace, parseRecurrence, rdateInstants, truncateBefore, withWeekStart, type Recurrence, type Rule } from "@/shared/lib/rrule";

export const draftInstant = (draft: EventDraft, bound: "start" | "end"): Date => {
  const zone = draftZone(draft);
  const original = draft.originalTimes?.zone === zone ? draft.originalTimes[bound] : undefined;
  return fromZoned(draft[`${bound}Date`], draft[`${bound}Time`], zone, original);
};

/** Google also gives the calendar time zone with the event list */
export type Page<T> = { items?: T[]; nextPageToken?: string; timeZone?: string };

type RawCalendar = {
  id: string;
  summary?: string;
  summaryOverride?: string;
  backgroundColor?: string;
  foregroundColor?: string;
  accessRole: AccessRole;
  primary?: boolean;
  dataOwner?: string;
  selected?: boolean;
  hidden?: boolean;
  defaultReminders?: RawReminder[];
  timeZone?: string;
};

type RawReminder = { method?: string; minutes?: number };

const minutesOf = (list: RawReminder[] | undefined, method: string): number[] =>
  // Stryker disable next-line ArrayDeclaration: a text is no reminder: it has no method, so it is left out
  (list ?? []).filter((r) => r.method === method && typeof r.minutes === "number").map((r) => r.minutes as number);

// popup reminders, nearest to the start first: Google returns them in a different order after each save
const popupMinutes = (list: RawReminder[] | undefined): number[] => minutesOf(list, "popup").sort((a, b) => a - b);

/** the event's own email reminders; with the calendar's reminders in use it has none */
const emailMinutes = (raw: RawEvent): number[] =>
  raw.reminders?.useDefault === false ? minutesOf(raw.reminders.overrides, "email") : [];

/** "As in the calendar" also drops the event's own list: a patch would otherwise keep it next to useDefault.
 *  A new event with the calendar's reminders sends nothing */
const remindersBody = (draft: EventDraft): { reminders?: unknown } => {
  if (draft.reminders === undefined) return {};
  if (draft.reminders === "default") return draft.id ? { reminders: { useDefault: true, overrides: null } } : {};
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
const cleanAttachment = (a: Attachment): Attachment => ({
  fileUrl: a.fileUrl,
  title: a.title || a.fileUrl,
  ...(a.mimeType ? { mimeType: a.mimeType } : {}),
  ...(a.fileId ? { fileId: a.fileId } : {}),
});

/** travel time key in the event's hidden fields: only our app sees them */
export const TRAVEL_KEY = "calmTravelMinutes";

/** key of the mark "remind even while Windows keeps notifications quiet" in the event's hidden fields */
const REMIND_IN_QUIET_KEY = "calmRemindInQuiet";

const parseTravel = (raw: RawEvent): number | undefined => {
  const n = Number(raw.extendedProperties?.private?.[TRAVEL_KEY]);
  return Number.isFinite(n) && n > 0 && n <= 24 * 60 ? Math.round(n) : undefined;
};

/** meeting guests without extra fields: that's how we send them back to Google */
const cleanAttendee = (a: Attendee): Attendee => ({
  email: a.email,
  ...(a.displayName ? { displayName: a.displayName } : {}),
  ...(a.responseStatus ? { responseStatus: a.responseStatus } : {}),
  ...(a.optional ? { optional: true } : {}),
  ...(a.comment ? { comment: a.comment } : {}),
  ...(a.additionalGuests ? { additionalGuests: a.additionalGuests } : {}),
});

/** whether there is anyone to send invitations to: someone other than the account itself */
export const hasGuests = (list: Attendee[] | undefined): boolean => Boolean(list?.some((a) => !a.self));

const enc = encodeURIComponent;

const SEP = "\u0000";

/** calendar id inside the app: two accounts may have the same Google calendar */
export const calendarRef = (account: string, googleId: string): string => `${account}${SEP}${googleId}`;

export const splitRef = (ref: string): { account: string; googleId: string } => {
  const at = ref.indexOf(SEP);
  return at < 0 ? { account: "", googleId: ref } : { account: ref.slice(0, at), googleId: ref.slice(at + 1) };
};

/** a calendar shared between two accounts of the app has an id in each of them, but its events are the same ones */
export const sameCalendar = (a: string, b: string): boolean => splitRef(a).googleId === splitRef(b).googleId;

/** reads one page of an answer */
export type PageReader = <T>(account: string, path: string, query: Record<string, string>) => Promise<T>;

/** asks Google and remembers the response */
export const readAndRemember: PageReader = async (account, path, query) => {
  if (account === DEMO) return googleRequest(account, "GET", path, query);
  const body = await rememberResponse(`${account}|${cacheKey(path, query)}`, () => readJoined(account, path, query));
  markOnline();
  return body as never;
};

/** Read with a fallback: remember the response, and without network, or while the computer does not give out the saved
 *  sign-in, return the last saved one.
 *  onSaved: the caller takes the saved answer's time and tells of it itself once it shows the answer */
export const readWithCache = async <T>(
  account: string, path: string, query: Record<string, string>, onSaved?: (at: number, offline: boolean) => void,
): Promise<T> => {
  try {
    return await readAndRemember<T>(account, path, query);
  } catch (e) {
    return savedAnswer(e, account, path, query, onSaved);
  }
};

/** a failure after which the last saved answer is shown */
export const savedAnswerHelps = (e: unknown): boolean => isAppError(e) && (e.kind === "network" || e.kind === "unavailable");

const savedAnswer = <T>(
  failure: unknown, account: string, path: string, query: Record<string, string>, onSaved?: (at: number, offline: boolean) => void,
): T => {
  const saved = savedAnswerHelps(failure) ? recallNewest(`${account}|${path}`, query) : undefined;
  if (!saved) throw failure;
  const offline = (failure as AppError).kind === "network";
  if (onSaved) onSaved(saved.at, offline);
  else savedAnswerShown(account, saved.at, offline);
  return saved.body as T;
};

export const readFresh: PageReader = (account, path, query) => readJoined(account, path, query);

export const pageBatch = () => {
  const oldestByAccount: Record<string, number> = {};
  /** something this old stands in for Google's answer */
  const shown = (account: string, at: number, offline: boolean): void => {
    oldestByAccount[account] = Math.min(oldestByAccount[account] ?? at, at);
    savedAnswerShown(account, at, offline);
  };
  /** one read page by page: the age of its saved pages counts only when every page came, as only then it is shown
   *  @param failure why Google was not reached a moment ago: only the saved pages are looked at, without a request */
  const whole = async <T>(load: (read: PageReader) => Promise<T>, failure?: AppError): Promise<T> => {
    const saved: [string, number, boolean][] = [];
    const read: PageReader = async (account, path, query) => {
      const note = (at: number, offline: boolean) => void saved.push([account, at, offline]);
      return failure ? savedAnswer(failure, account, path, query, note) : readWithCache(account, path, query, note);
    };
    const result = await load(read);
    saved.forEach((age) => shown(...age));
    return result;
  };
  return {
    whole,
    shown,
    ageByAccount: () => Object.keys(oldestByAccount).length ? { cachedAt: { ...oldestByAccount } } : {},
  };
};

const fetchPages = async <T>(
  account: string,
  path: string,
  query: Record<string, string>,
  read: PageReader = readWithCache,
): Promise<{ items: T[]; timeZone?: string }> => {
  const items: T[] = [];
  let timeZone: string | undefined;
  let pageToken: string | undefined;
  do {
    const page = await read<Page<T>>(account, path, pageToken ? { ...query, pageToken } : query);
    items.push(...(page.items ?? []));
    timeZone ??= page.timeZone;
    pageToken = page.nextPageToken;
  } while (pageToken);
  return { items, timeZone };
};

export const fetchAllPages = async <T>(account: string, path: string, query: Record<string, string>, read?: PageReader): Promise<T[]> =>
  (await fetchPages<T>(account, path, query, read)).items;

const toCalendar = (account: string, raw: RawCalendar): Calendar => ({
  id: calendarRef(account, raw.id),
  googleId: raw.id,
  account,
  name: raw.summaryOverride ?? raw.summary ?? raw.id,
  color: raw.backgroundColor ?? "#8ab4f8",
  textColor: raw.foregroundColor ?? "#000000",
  accessRole: raw.accessRole,
  primary: Boolean(raw.primary),
  ...(raw.primary || raw.dataOwner === account ? { owned: true } : {}),
  selected: Boolean(raw.selected),
  defaultReminders: popupMinutes(raw.defaultReminders),
  timeZone: raw.timeZone,
});

const roleOrder = (c: Calendar): number => (c.primary ? 0 : c.accessRole === "owner" ? 1 : 2);

export const listCalendars = (account: string): Promise<Calendar[]> => readCalendars(account, readWithCache);

const readCalendars = async (account: string, read: PageReader): Promise<Calendar[]> => {
  const raw = await fetchAllPages<RawCalendar>(account, "/calendar/v3/users/me/calendarList", {
    minAccessRole: "reader",
  }, read);
  return raw
    .filter((c) => !c.hidden)
    .map((c) => toCalendar(account, c))
    .sort((a, b) => roleOrder(a) - roleOrder(b) || a.name.localeCompare(b.name, locale));
};

/** manual on/off toggles of calendars: written by the main window, read by the small ones */
export const VISIBILITY_KEY = "calm.calendarVisibility";

export const visibilityId = (c: Calendar): string => c.visibilityId ?? c.id;

/** Whether a calendar is enabled: manual setting, then the setting from the pre-multi-account version (by Google id),
 *  then the choice in Google itself */
export const calendarVisible = (c: Calendar, visibility: Record<string, boolean>): boolean =>
  visibility[visibilityId(c)] ?? visibility[c.id] ?? visibility[c.googleId] ?? c.selected;

export type AllCalendars = {
  /** time of the oldest saved copy read, by account */
  cachedAt?: Record<string, number>;
  /** by account in sign-in order */
  calendars: Calendar[];
  /** accounts whose calendars failed to load */
  failed: string[];
  temporarilyFailed?: string[];
  /** those of temporarilyFailed only wait for the end of a pause: the first ends in this many ms */
  retryIn?: number;
  /** accounts where Google no longer accepts the sign-in */
  lost: string[];
};

/** Calendars of all accounts. An error only if no account responded */
export const listAllCalendars = async (accounts: string[]): Promise<AllCalendars> => {
  const pages = pageBatch();
  const results = await Promise.allSettled(accounts.map((a) => pages.whole((read) => readCalendars(a, read))));
  const rejected = (i: number) => results[i].status === "rejected";
  const reason = (i: number) => (results[i] as PromiseRejectedResult).reason as unknown;
  if (accounts.length && accounts.every((_, i) => rejected(i))) {
    throw firstFailure(accounts.map((_, i) => toAppError(reason(i))));
  }
  const temporarilyFailed = accounts.filter((_, i) => rejected(i) && isTransient(toAppError(reason(i))));
  return {
    calendars: results.flatMap((r) => (r.status === "fulfilled" ? r.value : [])),
    ...pages.ageByAccount(),
    ...(temporarilyFailed.length ? { temporarilyFailed, retryIn: pauseOf(temporarilyFailed.map((a) => toAppError(reason(accounts.indexOf(a))))) } : {}),
    failed: accounts.filter((_, i) => rejected(i)),
    lost: accounts.filter((_, i) => rejected(i) && isAppError(reason(i)) && (reason(i) as AppError).kind === "not_signed_in"),
  };
};

const eventKey = (calendarId: string, id: string): string => `${calendarId}\u0000${id}`;

/** the event after a move to another calendar of its account */
export const movedTo = (e: CalendarEvent, calendarId: string): CalendarEvent =>
  e.calendarId === calendarId ? e : { ...e, calendarId, key: eventKey(calendarId, e.id) };

export const toCalendarEvent = (calendarId: string, raw: RawEvent, calendarZone?: string): CalendarEvent | null => {
  if (raw.status === "cancelled") return null;
  const times = eventTimes(raw, calendarZone);
  if (!times) return null;
  const timeZone = times.allDay ? undefined : (knownZone((raw.start as EventTime).timeZone) ?? knownZone(calendarZone));
  const endZone = knownZone(raw.end?.timeZone);
  const endTimeZone = endZone && endZone !== timeZone ? endZone : undefined;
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
    reminders: raw.reminders?.useDefault === false ? popupMinutes(raw.reminders.overrides) : "default",
    ...(emailMinutes(raw).length ? { emailReminders: emailMinutes(raw) } : {}),
    ...(parseTravel(raw) ? { travelMinutes: parseTravel(raw) } : {}),
    ...(raw.extendedProperties?.private?.[REMIND_IN_QUIET_KEY] === "1" ? { remindInQuiet: true } : {}),
    ...(raw.attendees?.length ? { attendees: raw.attendees } : {}),
    // Google doesn't send self: false; an event without an organizer is our own
    organizerSelf: raw.organizer ? raw.organizer.self === true : true,
    ...(isColorId(raw.colorId) ? { colorId: raw.colorId } : {}),
    ...(raw.attachments?.length ? { attachments: raw.attachments.filter((a) => a.fileUrl).map(cleanAttachment) } : {}),
    ...(raw.updated ? { updated: raw.updated } : {}),
  };
};

const eventsPath = (googleId: string) => `/calendar/v3/calendars/${enc(googleId)}/events`;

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
const api = <T = unknown>(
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
const one = (eventId: string) => `/${enc(eventId)}`;

export const eventsQuery = ({ start, end }: DateRange): Record<string, string> => ({
  singleEvents: "true",
  orderBy: "startTime",
  timeMin: start.toISOString(),
  timeMax: end.toISOString(),
  maxResults: "2500",
});

export const listEvents = async (calendarId: string, range: DateRange, read?: PageReader): Promise<CalendarEvent[]> => {
  const { account, googleId } = splitRef(calendarId);
  // .ics subscription: a file by link, Google is not involved
  if (account === FEED_ACCOUNT) return listFeedEvents(calendarId, range);
  const { items, timeZone } = await fetchPages<RawEvent>(account, eventsPath(googleId), eventsQuery(range), read);
  // an event moved between two pages comes with both, the later one has its new time
  const once = [...new Map(items.map((e) => [e.id, e])).values()];
  return once.flatMap((e) => toCalendarEvent(calendarId, e, timeZone) ?? []);
};

const SEARCH_SPAN_DAYS = 730;
const SEARCH_LIMIT = 2500;
const SEARCH_PAGES = 10;

/** completeBefore: the search stopped with more matches at Google, the ones from this start on may be missing */
export type Found = { events: CalendarEvent[]; completeBefore?: Date };

const searchCompleteBefore = (last: CalendarEvent, calendarZone?: string): Date => {
  const zone = knownZone(calendarZone) ?? localTimeZone();
  const s = last.start;
  const ordered = last.allDay ? fromZonedParts(s.getFullYear(), s.getMonth() + 1, s.getDate(), 0, 0, 0, zone) : s;
  const day = wallClock(ordered, zone);
  const dayStart = fromZonedParts(day.getFullYear(), day.getMonth() + 1, day.getDate(), 0, 0, 0, zone);
  const firstAllDayLeftOut = new Date(day.getFullYear(), day.getMonth(), day.getDate() + (dayStart < ordered ? 1 : 0));
  return new Date(Math.min(firstAllDayLeftOut.getTime(), ordered.getTime()));
};

/** Search by title, description and location — done by Google, two years in both directions */
export const searchEvents = async (calendarId: string, query: string, now: Date): Promise<Found> => {
  const range = { start: addDays(now, -SEARCH_SPAN_DAYS), end: addDays(now, SEARCH_SPAN_DAYS) };
  if (splitRef(calendarId).account === FEED_ACCOUNT) return searchFeedEvents(calendarId, query, range, SEARCH_LIMIT);
  const asked = {
    q: query,
    singleEvents: "true",
    orderBy: "startTime",
    timeMin: range.start.toISOString(),
    timeMax: range.end.toISOString(),
    maxResults: String(SEARCH_LIMIT),
  };
  const events: CalendarEvent[] = [];
  let pageToken: string | undefined;
  let calendarZone: string | undefined;
  for (let pages = 0; pages < SEARCH_PAGES && events.length < SEARCH_LIMIT; pages++) {
    const page = await api<Page<RawEvent>>(calendarId, "GET", "", pageToken ? { ...asked, pageToken } : asked);
    events.push(...(page.items ?? []).flatMap((e) => toCalendarEvent(calendarId, e, page.timeZone) ?? []));
    pageToken = page.nextPageToken;
    calendarZone = page.timeZone;
    if (!pageToken) return { events };
  }
  const last = events.at(-1);
  return { events, completeBefore: last ? searchCompleteBefore(last, calendarZone) : range.start };
};

/** Nearest upcoming first, then past ones from newest to oldest */
export const sortByRelevance = (events: CalendarEvent[], now: Date): CalendarEvent[] => {
  const future = events.filter((e) => e.end >= now).sort((a, b) => a.start.getTime() - b.start.getTime());
  const past = events.filter((e) => e.end < now).sort((a, b) => b.start.getTime() - a.start.getTime());
  return [...future, ...past];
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
const sendsAttachments = (draft: EventDraft): boolean => Boolean(draft.attachmentsChanged && draft.attachments);

/** Guests get an email about a new meeting, a move or a cancellation, as in Google Calendar */
const invite = (guests: Attendee[] | undefined): Record<string, string> | undefined =>
  hasGuests(guests) ? { sendUpdates: "all" } : undefined;

const notify = (draft: EventDraft): Record<string, string> | undefined => invite(draft.guests);

/** a change of one's own meeting asks for the emails whoever the form shows: Google writes to the guests the meeting
 *  has then, added elsewhere too, and to the ones the change removed, and to no one when there are none. Someone
 *  else's meeting (no guest list in the form) emails no one */
const notifyOfChange = (draft: EventDraft): Record<string, string> | undefined =>
  draft.guests === undefined ? undefined : { sendUpdates: "all" };

/** save parameters: emails to guests and, for a new video meeting, conferenceData support */
const saveQuery = (draft: EventDraft, emails = notify(draft)): Record<string, string> | undefined => {
  const query = {
    ...(draft.addMeet ? { conferenceDataVersion: "1" } : {}),
    // without this Google doesn't change attachments
    ...(sendsAttachments(draft) ? { supportsAttachments: "true" } : {}),
    ...emails,
  };
  return Object.keys(query).length ? query : undefined;
};

/** The whole event as Google returns it: when splitting a series, also copy fields that are not in the form */
type FullEvent = RawEvent & Record<string, unknown>;

const getEvent = (calendarId: string, eventId: string): Promise<FullEvent> =>
  api<FullEvent>(calendarId, "GET", one(eventId));

const instant = (time: EventTime | undefined, zone?: string): Date | null => parseTime(time, zone)?.date ?? null;

/** series recurrence rule and when the series starts: both are stored on the master event, occurrences don't have them */
export type SeriesInfo = { recurrence: string[]; start: EventTime | null };

export const loadSeries = async (calendarId: string, recurringEventId: string): Promise<SeriesInfo> => {
  const master = await getEvent(calendarId, recurringEventId);
  return { recurrence: master.recurrence ?? [], start: master.start ?? null };
};

/** When a series occurrence is scheduled by the rule (originalStart), even if it was moved to another time;
 *  for a regular event — its start. "This and following" is counted from it, as when deleting in Google */
export const occurrenceStart = (e: Pick<CalendarEvent, "start" | "originalStart" | "timeZone">): Date =>
  instant(e.originalStart, e.timeZone) ?? e.start;

/** the same time in the event's time zone clock: the recurrence rule counts weekdays and dates by it */
const wallInstant = (time: EventTime | undefined, zone: string): Date | null => {
  const date = instant(time, zone);
  // Stryker disable next-line OptionalChaining: there is a date only when there is a time it was read from
  return date && time?.dateTime ? wallClock(date, zone) : date;
};

export const readableWallInstant = (time: EventTime | undefined, zone: string): Date | null =>
  Number.isNaN(instant(time, zone)?.getTime()) ? null : wallInstant(time, zone);

/** event start by its time zone clock (not an instant) */
const draftStart = (d: EventDraft): Date =>
  d.allDay ? fromDateKey(d.startDate) : combineDateTime(d.startDate, d.startTime);

const sameLines = (a: string[], b: string[]) => a.join("\n") === b.join("\n");

/** the rule in the form was changed (if the series rule didn't load, editing is impossible) */
export const recurrenceEdited = (d: EventDraft): boolean =>
  d.originalRecurrence !== undefined && (d.recurrenceChosen || !sameLines(d.recurrence, d.originalRecurrence));

// Stryker disable next-line Regex: no other line of a recurrence holds "RRULE:" inside it
const ruleLines = (lines: string[]) => lines.filter((line) => /^RRULE:/i.test(line));

const hasCount = (lines: string[]) => {
  const rules = ruleLines(lines);
  return rules.length === 1 && /(?:^RRULE:|;)COUNT=\d+(?:;|$)/i.test(rules[0]);
};

const seriesZone = (draft: EventDraft, master: Pick<RawEvent, "start">): string =>
  knownZone(master.start?.timeZone) ?? knownZone(draft.originalStart?.timeZone) ?? draft.originalTimes?.zone ?? draftZone(draft);

/** Where "This and following" from this occurrence splits the series; null — it is the first one, so the whole series
 *  changes. A date that is missing or cannot be read stops the change: the split would leave both series or erase the wrong part */
const splitPoint = (draft: EventDraft, master: Pick<RawEvent, "start">, zone: string): Date | null => {
  const at = instant(draft.originalStart, zone);
  const first = instant(master.start, zone);
  if (!at || !first || Number.isNaN(at.getTime()) || Number.isNaN(first.getTime())) {
    throw { kind: "other", message: t.scope.unreadableDate } satisfies AppError;
  }
  return at > first && !draft.answersBack ? at : null;
};

/** The occurrence comes after the series' first one by its place in the series, wherever it was moved, as
 *  planFollowing tells them: "This and following" from it starts a new series */
export const laterOccurrence = (draft: EventDraft, seriesStart: EventTime | null): boolean => {
  const zone = seriesZone(draft, { start: seriesStart ?? undefined });
  const at = instant(draft.originalStart, zone);
  const first = instant(seriesStart ?? undefined, zone);
  return Boolean(at && first && at > first && !draft.answersBack);
};

export const seriesRule = (d: EventDraft): Recurrence & { start: Date } => {
  const zone = seriesZone(d, {});
  const start = recurrenceEdited(d) ? null : readableWallInstant(d.originalStart, zone);
  return start
    ? { ...parseRecurrence(d.recurrence, start, zone), start }
    : { ...parseRecurrence(d.recurrence, draftStart(d), draftZone(d)), start: draftStart(d) };
};

export const draftRule = (d: EventDraft): ReturnType<typeof seriesRule> => {
  const { rule, extra, start: from } = seriesRule(d);
  const start = draftStart(d);
  return { rule: rule && followStart(rule, from, start), extra, start };
};

/** The rule chosen in the form. An untouched rule of a moved occurrence is shown on its new day ("every Tuesday" of a
 *  Wednesday series): choosing what is shown leaves it untouched, choosing Wednesday does not */
export const withChosenRecurrence = (d: EventDraft): EventDraft => {
  if (!d.originalRecurrence) return d;
  const untouched = { ...d, recurrence: d.originalRecurrence, recurrenceChosen: false };
  const { rule, extra, start } = draftRule(untouched);
  if (!rule) return d;
  const isShown = (r: Rule) => sameLines(d.recurrence, buildRecurrence(r, extra, start, d.allDay, draftZone(d)));
  return isShown(rule) || isShown(withWeekStart(rule)) ? untouched : { ...d, recurrenceChosen: true };
};

/** Rule for occurrences "from this one on". If the rule wasn't edited, it follows the new start
 *  ("every Wednesday" → "every Thursday"), and the occurrence count is reduced by those already passed */
export const followingRecurrence = (draft: EventDraft, master: RawEvent, countBefore: number): string[] => {
  const original = master.recurrence ?? [];
  if (recurrenceEdited(draft)) return draft.recurrence;
  const zone = draftZone(draft);
  const originalZone = seriesZone(draft, master);
  // a save that changed the whole series may have moved its first day, the opened one
  const from = wallInstant(draft.answersBack ? master.start : draft.originalStart, originalZone) ?? draftStart(draft);
  const to = draftStart(draft);
  const { rule, extra } = parseRecurrence(original, from, originalZone);
  if (!rule) return lowerCount(original, countBefore);
  let next = followStart(rule, from, to);
  if (next.end.kind === "count") next = { ...next, end: { kind: "count", count: Math.max(1, next.end.count - countBefore) } };
  return buildRecurrence(next, extra, to, draft.allDay, zone);
};

/** master event fields that carry over to the new series: attendees, video meeting, reminders… */
const COPIED = [
  "summary",
  "description",
  "location",
  "colorId",
  "attachments",
  "attendees",
  "reminders",
  "conferenceData",
  "visibility",
  "transparency",
  "guestsCanInviteOthers",
  "guestsCanModify",
  "guestsCanSeeOtherGuests",
  "anyoneCanAddSelf",
  "source",
  "extendedProperties",
];

export type FollowingPlan =
  /** editing from the first occurrence means editing the whole series */
  | { kind: "series"; patch: Record<string, unknown>; days: DayAnswers[] }
  /** otherwise a new series from this occurrence, and the old one ends before it */
  | { kind: "split"; create: Record<string, unknown>; truncate: { recurrence: string[] }; days: CarriedDay[] };

/** original: its place in the new series; id: the day in the old one */
type CarriedDay = { original: EventTime; patch?: Record<string, unknown>; id?: string };

/** what a copied field is when Google leaves it out of an event: empty or its default */
const LEFT_OUT: Record<string, unknown> = {
  summary: "",
  description: "",
  location: "",
  colorId: null,
  attachments: [],
  attendees: [],
  conferenceData: null,
  visibility: "default",
  transparency: "opaque",
  guestsCanInviteOthers: true,
  guestsCanModify: false,
  guestsCanSeeOtherGuests: true,
  anyoneCanAddSelf: false,
  source: null,
};

const fieldOf = (e: FullEvent, key: string): unknown => (key in e ? e[key] : LEFT_OUT[key]);

/** what guests answer is theirs, and the new series asks them again (Google keeps an answer sent with a new event):
 *  it takes none, a day that differs from the series only there keeps the series' guests, and a day carried for
 *  other reasons takes no answer of a guest along. The calendar's own guests keep their own answers: the new series
 *  takes each one's answer to the series, none for one that was a guest of the opened day only, and a day one of them
 *  answered otherwise keeps that answer. The calendar that organizes the series, a guest of the opened day only, has
 *  accepted it, as Google answers a new meeting for its organizer */
const ANSWERS = ["responseStatus", "comment", "additionalGuests"];

type Answer = Record<string, unknown>;
type Mine = (a: Attendee) => boolean;

const addressOf = (a: Attendee): string => a.email.toLowerCase();

const organizerIn = (master: FullEvent): string | undefined => (master.organizer?.self ? master.organizer.email : undefined);

/** the calendar's own guests, by address in any case: the one Google marks in the series, as the form sends guests
 *  without the mark, the calendar when it organizes the series, and the account, which in a team calendar or another
 *  person's calendar is a guest Google does not mark */
const mineIn = (calendarId: string, master: FullEvent): Mine => {
  const emails = [splitRef(calendarId).account, master.attendees?.find((a) => a.self)?.email, organizerIn(master)].map((email) => email?.toLowerCase());
  return (a) => emails.includes(addressOf(a));
};

const answerOf = (a: Attendee): Answer => Object.fromEntries(Object.entries(a).filter(([k]) => ANSWERS.includes(k)));

const withoutAnswer = (a: Attendee): Attendee => Object.fromEntries(Object.entries(a).filter(([k]) => !ANSWERS.includes(k))) as Attendee;

const answersOf = (guests: Attendee[]): Map<string, Answer> => new Map(guests.map((a) => [addressOf(a), answerOf(a)]));

/** the guest with the answer `answers` has for its address, or with its own when there is none */
const answered = (a: Attendee, answers?: Map<string, Answer>): Attendee => {
  const answer = answers?.get(addressOf(a));
  return answer ? { ...withoutAnswer(a), ...answer } : a;
};

const openedGuests = (draft: EventDraft): Attendee[] => JSON.parse(draft.baseline?.attendees ?? "[]") as Attendee[];

/** the form's guest list with the answers Google has now and the guests added elsewhere while the form was open,
 *  who are neither in the form nor were when it opened. The form holds each guest's answer as it was when the form
 *  opened: a guest Google has takes the answer it has now */
const guestsNowIn = <T extends Record<string, unknown>>(draft: EventDraft, patch: T, now: Attendee[] = [], answers = answersOf(now)): T => {
  const guests = patch.attendees as Attendee[] | undefined;
  if (!guests) return patch;
  const known = new Set([...openedGuests(draft), ...guests].map(addressOf));
  const added = now.filter((a) => !known.has(addressOf(a)));
  return { ...patch, attendees: [...guests.map((a) => answered(a, answers)), ...added.map(cleanAttendee)] };
};

/** the form's guests without the ones removed in Google while it was open: the form had them when it opened and
 *  kept them as they were, Google has them no more. A guest removed in the form and added again there is new to it,
 *  without an answer, and is sent. Only against the opened event itself: a series lacks a guest of one day */
const keptInGoogle = <T extends Record<string, unknown>>(draft: EventDraft, patch: T, now: Attendee[] = []): T => {
  const guests = patch.attendees as Attendee[] | undefined;
  if (!guests) return patch;
  const opened = new Set(openedGuests(draft).map((a) => JSON.stringify(a)));
  const inGoogle = new Set(now.map(addressOf));
  return { ...patch, attendees: guests.filter((a) => inGoogle.has(addressOf(a)) || !opened.has(JSON.stringify(a))) };
};

/** the answers of the calendar's own guests to an event, by address */
const ownAnswers = (e: FullEvent, mine: Mine): Map<string, Answer> =>
  new Map((e.attendees ?? []).filter(mine).map((a) => [addressOf(a), answerOf(a)]));

/** the guests without their answers; an own guest keeps its answer, or takes the one `answers` has for its address */
const withoutGuestAnswers = (attendees: Attendee[], mine: Mine, answers?: Map<string, Answer>): Attendee[] =>
  attendees.map((a) => (mine(a) ? answered(a, answers) : withoutAnswer(a)));

const organizerSide = (key: string, value: unknown, mine: Mine): unknown => (key === "attendees" ? withoutGuestAnswers(value as Attendee[], mine) : value);

/** a guest of the opened day only has no answer to the series, which asks it, but the series' organizer has accepted it */
const newToSeries = (master: FullEvent, opened: Attendee[]): [string, Answer][] => {
  const organizer = organizerIn(master)?.toLowerCase();
  return opened.map((a) => [addressOf(a), addressOf(a) === organizer ? { responseStatus: "accepted" } : {}]);
};

const askedAgain = (fields: Record<string, unknown>, mine: Mine): Record<string, unknown> =>
  fields.attendees ? { ...fields, attendees: withoutGuestAnswers(fields.attendees as Attendee[], mine) } : fields;

const ownOnDay = (day: FullEvent, master: FullEvent, key: string, mine: Mine): boolean =>
  JSON.stringify(organizerSide(key, fieldOf(day, key), mine)) !== JSON.stringify(organizerSide(key, fieldOf(master, key), mine));

/** the new series' guests: who among them are the calendar's own and, when the guests were edited in the form, the
 *  form's list and the new series' one */
type NewGuests = { mine: Mine; edited?: { form: Attendee[]; newSeries: Attendee[] } };

const addresses = (guests: Attendee[]): string => JSON.stringify(guests.map(addressOf));

const differs = (a: Answer | undefined, b: Answer | undefined): boolean => {
  const [x, y] = [a, b].map((answer): Answer => ({ responseStatus: "needsAction", ...answer }));
  return ANSWERS.some((k) => x[k] !== y[k]);
};

const answeredOtherwise = (own: Map<string, Answer>, onDay: Attendee[], newSeries: Attendee[]): boolean => {
  const inNewSeries = answersOf(newSeries);
  return onDay.some((a) => {
    const answer = own.get(addressOf(a));
    return answer && differs(answer, inNewSeries.get(addressOf(a)));
  });
};

/** with the guests edited in the form a day gets its guest list, with the answers of the calendar's own guests to that
 *  day, when the list differs from the new series' one or one of the calendar's own guests answered the day otherwise */
const guestsOnDay = (day: FullEvent, mine: Mine, onDay: Attendee[], newSeries: Attendee[]): Record<string, unknown> => {
  const own = ownAnswers(day, mine);
  const otherGuests = addresses(onDay) !== addresses(newSeries);
  return answeredOtherwise(own, onDay, newSeries) || otherGuests ? { attendees: withoutGuestAnswers(onDay, mine, own) } : {};
};

/** Google gives every day of a series a guest added to the series or changed there, with its answer: a day such a
 *  guest answered otherwise is read again after the change and gets that guest's answer back */
const answeredOtherDays = (days: FullEvent[], master: FullEvent, sent?: Attendee[]): DayAnswers[] => {
  if (!sent) return [];
  const before = answersOf(master.attendees ?? []);
  const given = sent.filter((a) => !before.has(addressOf(a)) || differs(before.get(addressOf(a)), answerOf(a)));
  return days.flatMap((d) => {
    const onDay = answersOf(d.attendees ?? []);
    const replaced = given.filter((a) => onDay.has(addressOf(a)) && differs(onDay.get(addressOf(a)), answerOf(a)));
    if (d.status === "cancelled" || !replaced.length) return [];
    const guests = replaced.map((a) => ({ email: a.email, ...onDay.get(addressOf(a)) }));
    return [{ id: d.id, guests, series: replaced.map((a) => ({ email: a.email, ...answerOf(a) })) }];
  });
};

/** the opened day's list is the one a save of that day alone gives it, as the form showed that day's guests; a later
 *  day takes the new series' list */
const splitDayGuests = (draft: EventDraft, form: Attendee[], day: FullEvent): Attendee[] =>
  guestsNowIn(draft, keptInGoogle(draft, { attendees: form }, day.attendees), day.attendees).attendees;

const A_DAY = 24 * 60 * 60 * 1000;

/** an all-day day is counted by the calendar, not the clock: a day the clocks change is no shorter than the others.
 *  Without its end an all-day event lasts a day, and a timed one has no length to compare */
const lengthOf = (e: Pick<RawEvent, "start" | "end">, zone: string): number | undefined => {
  // Stryker disable next-line OptionalChaining: Google gives an event with an end a start too, and both are read only then
  const at = (time: EventTime | undefined) => (time?.date ? Date.parse(time.date) : Number(instant(time, zone)));
  if (e.end) return at(e.end) - at(e.start);
  // Stryker disable next-line OptionalChaining: a split is refused before it gets here when the series has no start
  return e.start?.date ? A_DAY : undefined;
};

/** The rules of the old series and of the new one. A rule that keeps its days keeps a changed day on its date; one
 *  whose days move with the start takes it to the occurrence at its place in the new series. Without them, an edited
 *  rule or one this app cannot follow, it moves as many days as the start did */
type Rules = { old: Rule; oldStart: Date; next: Rule; keepsDays: boolean };

const seriesRules = (draft: EventDraft, master: FullEvent, recurrence: string[], to: Date, zone: string): Rules | undefined => {
  if (recurrenceEdited(draft)) return undefined;
  const oldStart = wallInstant(master.start, zone) as Date;
  // Stryker disable next-line ArrayDeclaration: a line that is no rule parses as no rule, like no lines
  const old = parseRecurrence(master.recurrence ?? [], oldStart, zone).rule;
  const next = parseRecurrence(recurrence, to, draftZone(draft)).rule;
  return old && next ? { old, oldStart, next, keepsDays: keepsDays(old, oldStart, next, to) } : undefined;
};

const carriedDays = (
  draft: EventDraft,
  timed: EventDraft,
  master: FullEvent,
  changed: Record<string, unknown>,
  days: FullEvent[],
  split: Date,
  zone: string,
  recurrence: string[],
  guests: NewGuests,
): CarriedDay[] => {
  const from = wallInstant(draft.originalStart, zone) as Date;
  const to = draftStart(timed);
  const rules = seriesRules(timed, master, recurrence, to, zone);
  const onNewSeries = (original: EventTime): EventTime | null => {
    const day = wallInstant(original, zone) as Date;
    const place = rules && occurrencePlace(rules.old, rules.oldStart, from, day);
    const addedDate = place === null;
    if (addedDate) return original;
    const onItsDate = rules?.keepsDays && place !== 0;
    const at = !rules ? addCalendarDays(day, daysBetween(from, to)) : onItsDate ? occurrenceOn(rules.next, to, day) : nthOccurrence(rules.next, to, place as number);
    if (!at) return null;
    const date = toDateKey(at);
    return timed.allDay ? { date } : { dateTime: fromZoned(date, timed.startTime, draftZone(timed)).toISOString() };
  };
  return days.flatMap((d): CarriedDay[] => {
    const original = d.originalStartTime as EventTime;
    const onNew = onNewSeries(original);
    if (!onNew) return [];
    if (d.status === "cancelled") return [{ original: onNew }];
    const splitDay = Number(instant(original, zone)) === split.getTime();
    const own = COPIED.filter(
      (k) => (k in d || k in LEFT_OUT) && !(k in changed) && ownOnDay(d, master, k, guests.mine),
    );
    const ownTime =
      !(splitDay && "start" in changed) &&
      (Number(instant(d.start, zone)) !== Number(instant(original, zone)) || lengthOf(d, zone) !== (lengthOf(master, zone) ?? lengthOf(d, zone)));
    const patch = {
      ...Object.fromEntries(own.map((k) => [k, organizerSide(k, fieldOf(d, k), guests.mine)])),
      ...(guests.edited
        ? guestsOnDay(d, guests.mine, splitDay ? splitDayGuests(draft, guests.edited.form, d) : guests.edited.newSeries, guests.edited.newSeries)
        : {}),
      ...(ownTime ? { start: d.start, end: d.end } : {}),
    };
    return Object.keys(patch).length ? [{ original: onNew, patch, id: d.id }] : [];
  });
};

const atSeriesTime = (draft: EventDraft, master: FullEvent, zone: string): EventDraft => {
  const day = wallInstant(draft.originalStart, zone) as Date;
  const start = parseTime(master.start, zone) as NonNullable<ReturnType<typeof parseTime>>;
  const end = instant(master.end, zone);
  if (!end) return draft;
  const startDate = toDateKey(day);
  const length = end.getTime() - start.date.getTime();
  if (start.allDay) return { ...draft, allDay: true, startDate, endDate: toDateKey(addCalendarDays(day, daysBetween(start.date, end) - 1)) };
  const startTime = toTimeKey(wallClock(start.date, zone));
  const ends = wallClock(new Date(fromZoned(startDate, startTime, zone).getTime() + length), zone);
  return {
    ...draft,
    allDay: false,
    timeZone: zone,
    endTimeZone: knownZone((master.end as EventTime).timeZone) ?? zone,
    originalTimes: undefined,
    startDate,
    startTime,
    endDate: toDateKey(ends),
    endTime: toTimeKey(ends),
  };
};

/** last — the start of the series' last occurrence by Google, for a counted rule this app cannot follow */
export const planFollowing = (
  draft: EventDraft, master: FullEvent, countBefore: number, changedDays: FullEvent[] = [], last?: Date,
): FollowingPlan => {
  const zone = seriesZone(draft, master);
  const split = splitPoint(draft, master, zone);
  const changed = changedFields(draftToBody(draft), draft.baseline);
  const timed = "start" in changed ? draft : atSeriesTime(draft, master, zone);
  const recurrence = followingRecurrence(timed, master, countBefore);
  const answers = new Map([...newToSeries(master, openedGuests(draft)), ...answersOf(master.attendees ?? [])]);
  const now = guestsNowIn(draft, changed, master.attendees, answers);
  const mine = mineIn(draft.calendarId, master);
  if (!split) {
    const patch = { ...now, ...(recurrenceEdited(draft) || "start" in changed ? { recurrence } : {}) };
    return { kind: "series", patch, days: answeredOtherDays(changedDays, master, now.attendees) };
  }
  const { start, end } = draftToBody(timed);
  const body = { ...now, start, end, recurrence };
  // Stryker disable next-line MethodExpression: a field the series lacks would be undefined, which a request leaves out
  const copied = Object.fromEntries(COPIED.filter((k) => k in master).map((k) => [k, master[k]]));
  // the new series also keeps the master event's foreign hidden fields, not only travel time
  const props = body.extendedProperties
    ? {
        extendedProperties: {
          ...master.extendedProperties,
          private: { ...master.extendedProperties?.private, ...body.extendedProperties.private },
        },
      }
    : {};
  const create = askedAgain(
    // Stryker disable next-line StringLiteral: filterRDates takes any part but "before" as the following one
    { ...copied, ...body, ...props, recurrence: filterRDates(body.recurrence, split, "following", zone) },
    mine,
  );
  const edited = changed.attendees && { form: changed.attendees, newSeries: create.attendees as Attendee[] };
  const guests = { mine, edited };
  return {
    kind: "split",
    create,
    truncate: { recurrence: trimBefore(master, split, zone, last) },
    days: carriedDays(draft, timed, master, changed, changedDays, split, zone, recurrence, guests),
  };
};

/** Where the occurrences of the series' rule were planned, deleted ones too: they count in COUNT. Dates added to the
 *  series (RDATE) do not */
const ruleOccurrences = async (calendarId: string, master: FullEvent, zone: string): Promise<Date[]> => {
  const added = new Set(rdateInstants(master.recurrence as string[], zone).map((at) => at.getTime()));
  const starts: Date[] = [];
  let pageToken: string | undefined;
  do {
    const page = await api<Page<RawEvent>>(calendarId, "GET", `${one(master.id)}/instances`, {
      showDeleted: "true",
      maxResults: "2500",
      ...(pageToken ? { pageToken } : {}),
    });
    page.items?.forEach((e) => {
      // Stryker disable next-line OptionalChaining: occurrences are asked for only of a series whose start was read
      const at = instant(e.originalStartTime ?? e.start, master.start?.timeZone ?? page.timeZone ?? zone);
      if (at && !added.has(at.getTime())) starts.push(at);
    });
    pageToken = page.nextPageToken;
  } while (pageToken);
  return starts;
};

/** a rule Google gives no occurrence of, every day of it excluded, ends before any day */
const NO_OCCURRENCE = new Date(-8.64e15);

const lastOf = (starts: Date[]): Date => (starts.length ? new Date(Math.max(...starts.map(Number))) : NO_OCCURRENCE);

const countFromGoogle = (master: FullEvent, zone: string): boolean => {
  const start = instant(master.start, zone);
  // Stryker disable next-line ArrayDeclaration: a line that is no rule has no count, like no lines
  return Boolean(start) && countBeyondRule(master.recurrence ?? [], start as Date, Boolean((master.start as EventTime).date), zone);
};

/** The last occurrence of a counted rule this app cannot follow, by Google; undefined for any other series */
const lastFromGoogle = async (calendarId: string, master: FullEvent, zone: string): Promise<Date | undefined> =>
  countFromGoogle(master, zone) ? lastOf(await ruleOccurrences(calendarId, master, zone)) : undefined;

const changedDaysFrom = async (calendarId: string, master: FullEvent, split: Date, zone: string): Promise<FullEvent[]> => {
  if (!master.iCalUID) return [];
  const { account, googleId } = splitRef(calendarId);
  const items = await fetchAllPages<FullEvent>(account, eventsPath(googleId), { iCalUID: master.iCalUID, showDeleted: "true" }, readFresh);
  return items.filter((e) => e.recurringEventId === master.id && Number(instant(e.originalStartTime, zone)) >= split.getTime());
};

const PAUSES_BEFORE_RETRY = [1000, 2000, 4000, 8000];

const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

const withRetries = async <T>(attempt: () => Promise<T>, pauses = PAUSES_BEFORE_RETRY): Promise<T> => {
  try {
    return await attempt();
  } catch (e) {
    if (!pauses.length || !isTransient(toAppError(e))) throw e;
    await pause(pauses[0]);
    return withRetries(attempt, pauses.slice(1));
  }
};

/** guests with a Google account see a change in their calendar; others only by email */
const emailOutsideGoogle = { sendUpdates: "externalOnly" };

const occurrenceAt = async (calendarId: string, seriesId: string, at: Date, query?: Record<string, string>): Promise<FullEvent | undefined> => {
  const near = (days: number) => addDays(at, days).toISOString();
  const page = await api<Page<FullEvent>>(calendarId, "GET", `${one(seriesId)}/instances`, { timeMin: near(-2), timeMax: near(2), ...query });
  return page.items?.find((e) => Number(instant(e.originalStartTime, page.timeZone)) === at.getTime());
};

/** undefined: the series is gone, or the account was invited to one occurrence alone and does not see the series */
const seriesIfSeen = (calendarId: string, seriesId: string): Promise<FullEvent | undefined> =>
  getEvent(calendarId, seriesId).catch((e: unknown) => {
    if (alreadyGone(toAppError(e))) return undefined;
    throw e;
  });

/** The opened day after a save that changed the whole series or may have. It is the day the series starts with; Google
 *  gives the days of a series moved to another time new ids, and refuses a change or a deletion by the old one */
const openedDayNow = async (draft: EventDraft): Promise<FullEvent | undefined> => {
  if (!draft.answersBack || !draft.recurringEventId) return undefined;
  const calendarId = draft.originalCalendarId ?? draft.calendarId;
  const series = await seriesIfSeen(calendarId, draft.recurringEventId);
  return series && occurrenceAt(calendarId, series.id, instant(series.start) as Date, { showDeleted: "true" });
};

/** @returns whether the new series has the changed day now */
const carryDay = async (send: Send, calendarId: string, seriesId: string, { original, patch }: CarriedDay): Promise<boolean> => {
  const day = await occurrenceAt(calendarId, seriesId, instant(original) as Date);
  if (!day) return false;
  if (patch) await send(calendarId, "PATCH", one(day.id), { ...emailOutsideGoogle, conferenceDataVersion: "1", supportsAttachments: "true" }, patch);
  else await send(calendarId, "DELETE", one(day.id), emailOutsideGoogle);
  return Boolean(patch);
};

/** only the answers go back, of the guests the day still shows with the series' answer: the day's guests stay as
 *  Google has them, a guest who answered again keeps that answer, and no one gets an email */
const answerAgain = async (send: Send, calendarId: string, { id, guests, series }: DayAnswers): Promise<void> => {
  const day = await getEvent(calendarId, id);
  if (day.status === "cancelled") return;
  const now = (day.attendees ?? []).map(cleanAttendee);
  const answers = answersOf(guests);
  const toSeries = answersOf(series);
  const back = now.map((a) => (toSeries.has(addressOf(a)) && !differs(answerOf(a), toSeries.get(addressOf(a))) ? answered(a, answers) : a));
  if (JSON.stringify(back) !== JSON.stringify(now)) await send(calendarId, "PATCH", one(id), { sendUpdates: "none" }, { attendees: back });
};

/** the days an earlier save did not give back go first: Google already shows them answered as the series. A day Google
 *  no longer has, or cancelled with the series' change (as when the series' time changes), has nothing to give back. A
 *  day that fails otherwise is left to the next save, with the ones after it and what this save already sent */
const giveAnswersBack = async (send: Send, calendarId: string, draft: EventDraft, days: DayAnswers[], sent: Partial<EventDraft>): Promise<void> => {
  const all = [...(draft.answersBack ?? []), ...days];
  for (const [i, day] of all.entries()) {
    await withRetries(() => answerAgain(send, calendarId, day)).catch((e: unknown) => {
      if (alreadyGone(toAppError(e))) return;
      throw withProgress(e, { answersBack: all.slice(i), ...sent }, t.errors.answersNotBack);
    });
  }
};

/** the form as the series has it after a change: the next save sends only what changed since. The hidden fields stay as
 *  opened: the copies of the meeting in other accounts still wait for a changed Do not disturb mark */
const seriesSaved = (draft: EventDraft, patch: Record<string, unknown>): Partial<EventDraft> => {
  const rule = patch.recurrence as string[] | undefined;
  return {
    // Stryker disable next-line StringLiteral: any text without the mark reads as not marked
    baseline: { ...bodyBaseline(draft), extendedProperties: draft.baseline?.extendedProperties ?? "" },
    ...(rule ? { recurrence: rule, originalRecurrence: rule, recurrenceChosen: false } : {}),
    ...(draft.addMeet ? { addMeet: undefined } : {}),
  };
};

/** the guests sent to a series take its answers, so the same addresses, each optional or not, are the same guests */
const sameGuests = (sent: Attendee[], now: Attendee[]): boolean => {
  const optional = new Map(now.map((a) => [addressOf(a), Boolean(a.optional)]));
  return sent.length === now.length && sent.every((a) => optional.get(addressOf(a)) === Boolean(a.optional));
};

const sameTime = (sent: EventTime, now: EventTime | undefined): boolean =>
  sent.date ? sent.date === now?.date : sent.timeZone === now?.timeZone && Number(instant(sent)) === Number(instant(now));

/** Google keeps the lines of a recurrence, the parts of a line and the values of a part in its own order */
const sameRecurrence = (sent: string[], now: string[]): boolean => {
  const values = (part: string) => part.split(/[=,]/).sort().join();
  const parts = (lines: string[]) => lines.map((line) => line.split(/[:;]/).map(values).sort().join()).sort();
  return sameLines(parts(sent), parts(now));
};

/** Google leaves out what is empty, adds fields of its own and keeps a list, of reminders or files, in its own order */
const holds = (now: unknown, sent: unknown): boolean => {
  if (!sent || typeof sent !== "object") return (now || null) === (sent || null);
  if (Array.isArray(sent)) {
    const list = (now ?? []) as unknown[];
    return list.length === sent.length && sent.every((v) => list.some((kept) => holds(kept, v)));
  }
  return Object.entries(sent).every(([k, v]) => holds((now as Record<string, unknown> | undefined)?.[k], v));
};

/** a field the series or the day already has, as after a change Google applied while its answer was lost, is not sent
 *  again. Only for a repeated save: on a first one the opened day may differ from the series in that field. Start
 *  and end go together; a video meeting is asked for by a new id every time, so any Google has is the one */
const notInGoogle = <T extends Record<string, unknown>>(event: FullEvent, patch: T): Partial<T> => {
  const { start, end } = patch as unknown as { start: EventTime; end: EventTime };
  const has = (k: string, v: unknown): boolean => {
    if (k === "attendees") return sameGuests(v as Attendee[], event.attendees ?? []);
    if (k === "recurrence") return sameRecurrence(v as string[], event.recurrence ?? []);
    if (k === "start" || k === "end") return sameTime(start, event.start) && sameTime(end, event.end);
    if (k === "conferenceData") return Boolean(event.conferenceData);
    return holds(event[k], v);
  };
  return Object.fromEntries(Object.entries(patch).filter(([k, v]) => !has(k, v))) as Partial<T>;
};

/** true when a new series was started: from the first occurrence the whole series is changed instead */
const saveFollowing = async (write: Write, draft: EventDraft): Promise<boolean> => {
  const { send, goes, split: tellSplit, leaveOut } = write;
  const calendarId = draft.originalCalendarId ?? draft.calendarId;
  // Stryker disable next-line StringLiteral: the only caller comes here with the id of the series
  const read = await getEvent(calendarId, draft.recurringEventId ?? "");
  const master = draft.splitSeries ? { ...read, recurrence: draft.splitSeries } : read;
  const zone = seriesZone(draft, master);
  const split = splitPoint(draft, master, zone);
  // Stryker disable next-line ArrayDeclaration: a line that is no rule has no count, like no lines
  const needCount = split && !recurrenceEdited(draft) && hasCount(master.recurrence ?? []);
  // Stryker disable next-line ArrayDeclaration: lines with no rule differ from a counted rule saved before either way
  const googleShowsThisRule = sameLines(ruleLines(read.recurrence ?? []), ruleLines(master.recurrence ?? []));
  const needLast = split && countFromGoogle(master, zone) && googleShowsThisRule;
  const carriedBefore = Boolean(draft.splitSeries);
  const guestsEdited = "attendees" in changedFields(draftToBody(draft), draft.baseline);
  const from = split ?? (guestsEdited ? NO_OCCURRENCE : undefined);
  const days = from && !carriedBefore ? await changedDaysFrom(calendarId, master, from, zone) : undefined;
  const starts = needCount || needLast ? await ruleOccurrences(calendarId, master, zone) : undefined;
  const countBefore = needCount ? (starts as Date[]).filter((at) => at < (split as Date)).length : 0;
  const last = needLast ? lastOf(starts as Date[]) : undefined;
  const plan = planFollowing(draft, master, countBefore, days, last);
  if (plan.kind === "series") {
    const patch = draft.answersBack ? notInGoogle(master, plan.patch) : plan.patch;
    if (Object.keys(patch).length) {
      await send(calendarId, "PATCH", one(master.id), { conferenceDataVersion: "1", supportsAttachments: "true", ...notifyOfChange(draft) }, patch).catch(
        (e: unknown) => {
          throw answerLost(toAppError(e)) ? withProgress(e, { answersBack: [...(draft.answersBack ?? []), ...plan.days] }) : e;
        },
      );
    }
    await giveAnswersBack(send, calendarId, draft, plan.days, seriesSaved(draft, plan.patch));
    return false;
  }
  // the master event's attachments carry over to the new series; its guests are the series' ones, wherever added
  const query = { conferenceDataVersion: "1", supportsAttachments: "true", ...invite(plan.create.attendees as Attendee[] | undefined) };
  const old = { calendarId, series: master.id, from: fromOf(draft.originalStart, split as Date, zone) };
  const created = await createFromDraft(write, draft, calendarId, plan.create, query);
  const into = created.now.id;
  const repeats = (plan.create.recurrence as string[]).length > 0;
  // Stryker disable next-line ArrayDeclaration: the text Stryker puts in is no event
  const carried: string[] = [];
  const splitDone = (): true => {
    splitInQueue.set(eventKey(calendarId, master.id), (split as Date).getTime());
    if (repeats) tellSplit({ ...old, into });
    else goes(old);
    carried.forEach((id) => goes({ calendarId, id }));
    return true;
  };
  try {
    // an event that does not repeat has no days
    for (const day of repeats ? plan.days : []) {
      if (await withRetries(() => carryDay(send, calendarId, into, day))) carried.push(day.id as string);
    }
  } catch (e) {
    throw await removeCreated(send, created.now).then(
      () => withProgress(e, { creation: undefined, splitSeries: undefined }),
      () => {
        leaveOut(calendarId, into);
        return withProgress(e, { creation: created.creation }, t.errors.seriesNotTakenBack);
      },
    );
  }
  try {
    await send(calendarId, "PATCH", one(master.id), emailOutsideGoogle, plan.truncate);
  } catch (e) {
    const shortened = await endsBeforeSplit(calendarId, master.id, split as Date, zone, last);
    if (shortened) return splitDone();
    // the old series goes on: without the new one no occurrence shows twice
    const removed = shortened === false && (await removeCreated(send, created.now).then(
      () => true,
      // Stryker disable next-line ArrowFunction: no answer is as false as false, the new series counts as left either way
      () => false,
    ));
    if (removed) throw withProgress(e, { creation: undefined, splitSeries: undefined });
    leaveOut(calendarId, into);
    // an occurrence shown twice is seen, a lost one is not: the new series stays
    throw withProgress(e, { creation: created.creation, splitSeries: master.recurrence }, t.errors.seriesNotConfirmed);
  }
  return splitDone();
};

/** Whether the old series ends before the split; null when Google does not tell */
const endsBeforeSplit = async (calendarId: string, id: string, split: Date, zone: string, last?: Date): Promise<boolean | null> => {
  try {
    const series = await getEvent(calendarId, id);
    // Stryker disable next-line ArrayDeclaration: a line that is no rule is never cut, so it reads as ended, like no lines
    return series.status === "cancelled" || sameLines(trimBefore(series, split, zone, last), series.recurrence ?? []);
  } catch (e) {
    return alreadyGone(toAppError(e)) || null;
  }
};

/** Body of a single event save */
const eventBody = (draft: EventDraft): Record<string, unknown> => ({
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

/** Fields of the request body that a form field writes */
const BODY_FIELDS: Partial<Record<keyof EventDraft, string[]>> = {
  title: ["summary"],
  location: ["location"],
  description: ["description"],
  allDay: ["start", "end"],
  startDate: ["start", "end"],
  startTime: ["start", "end"],
  endDate: ["start", "end"],
  endTime: ["start", "end"],
  timeZone: ["start", "end"],
  endTimeZone: ["start", "end"],
  travelMinutes: ["extendedProperties"],
  remindInQuiet: ["extendedProperties"],
  guests: ["attendees"],
  attachments: ["attachments"],
  colorId: ["colorId"],
  addMeet: ["conferenceData"],
};

/** Quick change of an existing event without the form (drag, Ctrl+K): only the changed fields go to Google.
 *  Two quick changes in a row each carry a copy of the event from before the other one; a full body would put
 *  the other change back (a new color, then a drag that sends the old color) */
export const patchEvent = (draft: EventDraft & { id: string }, changed: (keyof EventDraft)[]): Promise<void> => {
  const full: Record<string, unknown> = draftToBody(draft);
  // Stryker disable next-line ArrayDeclaration: no field of the request has the name Stryker puts in
  const keys = new Set(changed.flatMap((k) => BODY_FIELDS[k] ?? []));
  const body = Object.fromEntries(Object.entries(full).filter(([k]) => keys.has(k)));
  return inOneMessage(api, ({ send }) => send(draft.originalCalendarId ?? draft.calendarId, "PATCH", one(draft.id), saveQuery(draft), body));
};

const lastWriteByEvent = new Map<string, Promise<unknown>>();
/** where this app's own deletion cut a series, known to the writes queued behind it */
const cutInQueue = new Map<string, number>();
/** where this app's own "this and following" save split a series, known to the deletions queued behind it */
const splitInQueue = new Map<string, number>();
const afterEarlierWrites = <T>(calendarId: string, id: string, write: () => Promise<T>): Promise<T> => {
  const key = eventKey(calendarId, id);
  const previous = lastWriteByEvent.get(key);
  const current = previous ? previous.then(write, write) : write();
  lastWriteByEvent.set(key, current);
  return current.finally(() => {
    if (lastWriteByEvent.get(key) !== current) return;
    lastWriteByEvent.delete(key);
    cutInQueue.delete(key);
    splitInQueue.delete(key);
  });
};

/** a move without the form: only start and end */
export const moveEvent = (draft: EventDraft & { id: string }): Promise<void> =>
  afterEarlierWrites(draft.originalCalendarId ?? draft.calendarId, draft.id, () => patchEvent(draft, ["startDate"]));

/** the event was opened with the Do not disturb mark */
export const savedInQuiet = (draft: EventDraft): boolean =>
  draft.baseline?.extendedProperties?.includes(`"${REMIND_IN_QUIET_KEY}":"1"`) ?? false;

/** copies of a meeting the changed Do not disturb mark did not reach: their accounts and the error of each copy */
export type CopyNotMarked = { account: string; error: AppError };

export type SaveOutcome = { newSeries?: true; notMarked?: CopyNotMarked[] };

/** A changed Do not disturb mark goes to the copies of the meeting in other accounts too, the ones that can be
 *  changed: any marked copy reminds. "This and following" from the first occurrence marks the whole series of a
 *  copy. The mark is private: guests get no email. A copy that fails does not stop the others */
const markCopies = async (send: Send, draft: EventDraft, scope: Scope): Promise<CopyNotMarked[] | undefined> => {
  if (draft.remindInQuiet === undefined || draft.remindInQuiet === savedInQuiet(draft)) return undefined;
  const body = { extendedProperties: { private: { [REMIND_IN_QUIET_KEY]: draft.remindInQuiet ? "1" : "0" } } };
  const copies = (draft.alsoIn ?? []).filter((c) => !c.readOnly);
  const settled = await Promise.allSettled(
    copies.map(async (c) => {
      const id = scope === "following" ? (c.recurringEventId ?? c.id) : ((await openedDayNow(copyDraft(draft, c)))?.id ?? c.id);
      return send(c.calendarId, "PATCH", one(id), { sendUpdates: "none" }, body);
    }),
  );
  const failed = copies.flatMap((c, i) => {
    const r = settled[i];
    return r.status === "rejected" ? [{ account: splitRef(c.calendarId).account, error: r.reason as AppError }] : [];
  });
  return failed.length ? failed : undefined;
};

// Stryker disable next-line StringLiteral: only "following" changes what a save does, every other scope saves one event
export const saveEvent = async (draft: EventDraft, scope: Scope = "this"): Promise<void> => {
  await inOneMessage(api, (write) => saveAndTell(write, draft, scope));
};

/** a save that failed after Google was only asked found something else there than on screen */
const saveAndTell = (write: Write, draft: EventDraft, scope: Scope): Promise<boolean> =>
  saveShown(write, draft, scope).catch((e: unknown) => {
    write.touch(draft.originalCalendarId ?? draft.calendarId);
    throw e;
  });

/** The form's save: the event, then its changed mark goes to the other copies of the meeting. A copy that could not be
 *  marked does not undo the save: it is returned, not thrown. A new series started by "This and following" is
 *  no longer the meeting of the other copies, so they are left alone */
// Stryker disable next-line StringLiteral: only "following" changes what a save does, every other scope saves one event
export const saveEditedEvent = (draft: EventDraft, scope: Scope = "this"): Promise<SaveOutcome | undefined> =>
  inOneMessage(api, async (write) => {
    if (await saveAndTell(write, draft, scope)) return { newSeries: true };
    const notMarked = await markCopies(write.send, draft, scope);
    return notMarked && { notMarked };
  });

/** The event the earlier try may have made cannot be taken back once its account is signed out. With an expired sign-in
 *  it waits for the new one: otherwise there would be two */
const takeBack = async (send: Send, earlier: Creation, query?: Record<string, string>): Promise<void> => {
  const { account } = splitRef(earlier.calendarId);
  try {
    await removeCreated(send, earlier, query);
  } catch (e) {
    if (isRemoved(account)) return;
    const { kind, message } = toAppError(e);
    // the calendar chosen now may be of an account that is signed in
    throw kind === "not_signed_in" ? withProgress(e, {}, t.errors.copySeriesChanged(account, message)) : e;
  }
};

/** @returns the event as it is now and what the next save has to know about it */
const createFromDraft = async (
  { send, look }: Write,
  draft: EventDraft,
  calendarId: string,
  body: Record<string, unknown>,
  query?: Record<string, string>,
): Promise<{ now: Creation; creation: Creation }> => {
  const earlier = draft.creation;
  const creation = earlier?.calendarId === calendarId ? earlier : newCreation(calendarId);
  if (earlier && earlier !== creation) await takeBack(send, earlier, notify(draft));
  const after = triedOnce(creation, body);
  try {
    return { now: { ...after, id: await createOnce(send, creation, body, query, () => look(calendarId)) }, creation: after };
  } catch (e) {
    throw answerLost(toAppError(e)) ? withProgress(e, { creation: after }) : e;
  }
};

/** Calendar the event is in now; after an unanswered move Google is asked */
const currentCalendar = async (draft: EventDraft): Promise<string> => {
  const before = draft.originalCalendarId ?? draft.calendarId;
  if (!draft.movingTo) return before;
  try {
    const { status } = await getEvent(draft.movingTo, draft.id as string);
    return status === "cancelled" ? before : draft.movingTo;
  } catch (e) {
    if (alreadyGone(toAppError(e))) return before;
    throw e;
  }
};

const saveShown = async (write: Write, draft: EventDraft, scope: Scope): Promise<boolean> => {
  const { send } = write;
  const seriesId = draft.recurringEventId;
  if (seriesId && scope === "following") {
    return !sendsNothing(draft, scope) && afterEarlierWrites(draft.originalCalendarId ?? draft.calendarId, seriesId, () => saveFollowing(write, draft));
  }
  await giveAnswersBack(send, draft.originalCalendarId ?? draft.calendarId, draft, [], {});
  const body = eventBody(draft);
  if (!draft.id) {
    await createFromDraft(write, draft, draft.calendarId, body, saveQuery(draft));
    return false;
  }
  // "This and following" was tried first: without its answer the new series may be there, next to the whole old one
  if (draft.creation && !draft.splitSeries) await removeCreated(send, draft.creation, notify(draft));
  let calendarId = await currentCalendar(draft);
  if (calendarId !== draft.calendarId) {
    const from = splitRef(calendarId);
    const to = splitRef(draft.calendarId);
    // Google moves an event only between calendars of one account; the form doesn't offer others
    if (from.account !== to.account) throw { kind: "other", message: t.errors.otherAccount };
    const originalCalendarId = calendarId;
    await send(calendarId, "POST", `${one(draft.id)}/move`, { destination: to.googleId }).catch((e: unknown) => {
      throw withProgress(e, { originalCalendarId, movingTo: answerLost(toAppError(e)) ? draft.calendarId : undefined });
    });
    calendarId = draft.calendarId;
  }
  const changed = changedFields(body, draft.baseline);
  // nothing changed: no request, so guests don't get an empty update
  if (!Object.keys(changed).length) return false;
  const day = await openedDayNow(draft);
  const id = day?.id ?? draft.id;
  const sendChanged = async () => {
    const attendees = changed.attendees ? (await getEvent(calendarId, id)).attendees : undefined;
    const now = guestsNowIn(draft, keptInGoogle(draft, changed, attendees), attendees);
    const patch = day ? notInGoogle({ ...day, attendees }, now) : now;
    if (Object.keys(patch).length) await send(calendarId, "PATCH", one(id), saveQuery(draft, notifyOfChange(draft)), patch);
  };
  await sendChanged().catch((e: unknown) => {
    throw calendarId === draft.originalCalendarId ? e : withProgress(e, { originalCalendarId: calendarId, movingTo: undefined });
  });
  return false;
};

const fieldsChanged = (draft: EventDraft): boolean => Object.keys(changedFields(eventBody(draft), draft.baseline)).length > 0;

/** a save of an opened event that changed nothing in it: no request goes to Google. "This and following" keeps the
 *  series' calendar, so only its fields and its rule count, unless a split it began earlier is to be finished. Answers
 *  an earlier save did not give back go to Google with any save */
export const sendsNothing = (draft: EventDraft, scope: Scope): boolean =>
  !draft.answersBack &&
  !fieldsChanged(draft) &&
  (draft.recurringEventId && scope === "following"
    ? !draft.creation && !recurrenceEdited(draft)
    : (draft.originalCalendarId ?? draft.calendarId) === draft.calendarId);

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
  await inOneMessage(api, ({ send }) => send(e.calendarId, "PATCH", one(e.id), { sendUpdates: "all" }, {
    attendeesOmitted: true,
    attendees: [{ email: me.email, responseStatus: status }],
  }));
};

const sameGoogleEvent = (copy: MeetingCopy, e: CalendarEvent): boolean =>
  copy.id === e.id && sameCalendar(copy.calendarId, e.calendarId);

/** the same event with our new response */
export const withResponse = (e: CalendarEvent, status: ResponseStatus): CalendarEvent => ({
  ...e,
  attendees: e.attendees?.map((a) => (a.self ? { ...a, responseStatus: status } : a)),
  alsoIn: e.alsoIn?.map((copy) => (copy.attendance && sameGoogleEvent(copy, e) ? { ...copy, attendance: attendanceOf(status) } : copy)),
});

const deleteEvent = (send: Send, calendarId: string, eventId: string, query?: Record<string, string>): Promise<undefined> =>
  send(calendarId, "DELETE", one(eventId), query).then(() => undefined);

export const deletedBefore = (e: AppError): boolean => e.status === 410;
export const alreadyGone = (e: AppError): boolean => deletedBefore(e) || e.status === 404;

/** copies of a meeting deleted together with it: those in the other accounts' own calendars */
export const deletedCopies = (draft: EventDraft): MeetingCopy[] => draft.alsoIn?.filter((c) => c.own) ?? [];

const copyDraft = (draft: EventDraft, { calendarId, id, recurringEventId }: MeetingCopy): EventDraft => ({
  ...draft,
  calendarId,
  originalCalendarId: calendarId,
  movingTo: undefined,
  id,
  recurringEventId,
});

type DeletedCopy = { draft: EventDraft; query?: Record<string, string>; account?: string };

/** Delete an occurrence: only it or it and all following (from the first: the whole series).
 *  A meeting of several accounts is deleted in every copy in their own calendars, so no copy shows it again: the
 *  organizer's copy cancels it for everyone and emails its guests, an invited copy leaves that calendar. An event or
 *  copy Google has already removed, or a copy in an account signed out meanwhile, counts as deleted, so a retry whose
 *  first answer was lost ends well and still reaches the rest; a copy that fails does not stop the others. Of several
 *  failures the one worth trying again comes back, so the deletion stays in the log */
export type DeleteResult = { seriesChanged?: true };

export const deleteOccurrence = (draft: EventDraft, scope: Scope): Promise<DeleteResult | undefined> =>
  inOneMessage(api, (write) => deleteEverywhere(write, draft, scope));

const deleteEverywhere = async (write: Write, draft: EventDraft, scope: Scope): Promise<DeleteResult | undefined> => {
  const copies = deletedCopies(draft);
  const targets: DeletedCopy[] = [
    { draft, query: notify(draft) },
    ...copies.map((c) => ({
      draft: copyDraft(draft, c),
      query: c.notifiesGuests ? { sendUpdates: "all" } : undefined,
      account: splitRef(c.calendarId).account,
    })),
  ];
  const attempts = targets.map((c) => deleteCopy(write, c.draft, scope, c.query));
  const settled = await Promise.allSettled(attempts);
  const failed = targets.flatMap(({ account, draft }, i) => {
    const result = settled[i];
    if (result.status === "fulfilled") return [];
    const error = toAppError(result.reason);
    if (account && alreadyGone(error)) {
      write.goes({ calendarId: draft.calendarId, id: draft.id as string });
      return [];
    }
    if (account ? isRemoved(account) : deletedBefore(error)) return [];
    return [account ? { ...error, account } : error];
  });
  const thrown = failed.find(triedAgainLater) ?? failed[0];
  for (const e of failed) if (e !== thrown && e.kind === "other") logError("delete of a meeting copy failed", e);
  if (thrown) throw thrown;
  return attempts[0].catch(() => undefined);
};

/** The deletion removed the event itself and failed for good only in a copy of the meeting: it will not be tried
 *  again. deleteOccurrence throws the event's own error before a copy's unless the copy's will be tried again */
export const onlyCopiesFailed = (e: AppError): boolean => Boolean(e.account) && !triedAgainLater(e);

const deleteCopy = async (write: Write, draft: EventDraft, scope: Scope, query?: Record<string, string>): Promise<DeleteResult | undefined> => {
  const calendarId = await currentCalendar(draft);
  const seriesId = draft.recurringEventId;
  if (!seriesId) return deleteEvent(write.send, calendarId, draft.id as string, query);
  // told also when Google had nothing left to delete, or has the day by another id now
  const deleted = scope === "following"
    ? { calendarId, series: seriesId, from: fromOf(draft.originalStart, draftInstant(draft, "start"), draft.timeZone) }
    : { calendarId, id: draft.id as string };
  try {
    const result = await afterEarlierWrites(calendarId, seriesId, () => deleteInSeries(write.send, calendarId, seriesId, draft, scope, query));
    write.goes(deleted);
    return result;
  } finally {
    // Google was asked what the series is now, and it may be another one than on screen
    write.touch(calendarId);
  }
};

const cutElsewhere = (draft: EventDraft, scope: Scope, splitHere: boolean): AppError => ({
  kind: "series_changed",
  message: (scope === "following" ? t.errors.deleteDroppedBySplit : t.errors.occurrenceDeleteDroppedBySplit)(draft.title),
  ...(splitHere ? { splitHere: true } : {}),
});

const trimBefore = (master: FullEvent, at: Date, zone: string, last?: Date): string[] =>
  truncateBefore(master.recurrence ?? [], at, Boolean((master.start as EventTime).date), zone, instant(master.start, zone) ?? undefined, last);

const noOccurrenceFrom = (master: FullEvent, at: Date, zone: string, last?: Date): boolean => {
  // Stryker disable next-line ArrayDeclaration: a series without lines is never cut: a line that is no rule differs from the cut one, so the answer is no either way
  const lines = master.recurrence ?? [];
  return lines.length > 0 && sameLines(trimBefore(master, at, zone, last), lines);
};

const ownTrimEnd = (master: FullEvent, at: Date): Date =>
  (master.start as EventTime).date ? addDays(at, -1) : new Date(at.getTime() - 1000);

const changedSinceChosen = (draft: EventDraft, master: FullEvent): DeleteResult | undefined =>
  draft.originalRecurrence && !sameLines(draft.originalRecurrence, master.recurrence ?? []) ? { seriesChanged: true } : undefined;

const deleteInSeries = async (
  send: Send, calendarId: string, seriesId: string, draft: EventDraft, scope: Scope, query?: Record<string, string>,
): Promise<DeleteResult | undefined> => {
  const master = await seriesIfSeen(calendarId, seriesId);
  if (!master) return deleteEvent(send, calendarId, draft.id as string, query);
  const zone = seriesZone(draft, master);
  const by = (queue: Map<string, number>) => (at: Date) => (queue.get(eventKey(calendarId, seriesId)) ?? Infinity) <= at.getTime();
  const cutHereBy = by(cutInQueue);
  const splitHereBy = by(splitInQueue);
  if (scope === "this") {
    const day = await openedDayNow(draft);
    const at = instant(day?.originalStartTime ?? draft.originalStart, zone);
    if (at && !Number.isNaN(at.getTime()) && noOccurrenceFrom(master, at, zone, await lastFromGoogle(calendarId, master, zone))) {
      if (cutHereBy(at)) return;
      throw cutElsewhere(draft, scope, splitHereBy(at));
    }
    return deleteEvent(send, calendarId, day?.id ?? (draft.id as string), query);
  }
  const split = splitPoint(draft, master, zone);
  if (!split) return deleteEvent(send, calendarId, master.id, query).then(() => changedSinceChosen(draft, master));
  if (!master.recurrence) return;
  const last = await lastFromGoogle(calendarId, master, zone);
  if (noOccurrenceFrom(master, ownTrimEnd(master, split), zone, last)) {
    if (cutHereBy(split)) return;
    throw cutElsewhere(draft, scope, splitHereBy(split));
  }
  const recurrence = trimBefore(master, split, zone, last);
  if (JSON.stringify(recurrence) === JSON.stringify(master.recurrence)) return;
  await send(calendarId, "PATCH", one(master.id), query, { recurrence });
  cutInQueue.set(eventKey(calendarId, seriesId), split.getTime());
  return changedSinceChosen(draft, master);
};

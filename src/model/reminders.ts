// Reminder schedule: events two days ahead → show times → Rust.
import { invoke } from "@/shared/api/invoke";
import { t } from "@/shared/i18n";
import { combine, createEffect, createStore, merge, sample, type StoreValue } from "effector";
import { inTauri } from "@/shared/api/bus";
import { listEvents } from "@/shared/api/calendar";
import { readFresh } from "@/shared/api/pages";
import { canWrite } from "@/shared/api/load";
import { inEach } from "@/shared/api/written";
import { eventKey } from "@/shared/api/ref";
import type { Calendar, CalendarEvent } from "@/shared/api/types";
import { eventColor } from "@/shared/lib/colors";
import { daysBetween, formatTimeRange, toDateKey } from "@/shared/lib/date";
import { markedInQuiet, meetingKey, sharedCopies } from "@/shared/lib/shared-meetings";
import { titleOf } from "@/shared/lib/title";
import { DEMO } from "@/shared/api/demo";
import { $accounts, $signedIn, signOutFx } from "./auth";
import { $calendarById, $visibleCalendars, accountsListed } from "./calendars";
import { $reminderEvents, affected, affectedDuring, changeSaved, changesDuring, daysKept, reloadRequested, rereadRequested, savedElsewhere } from "./events";
import type { Deletion } from "./deletion";
import { $deletions, withoutDeleted } from "./deletions";
import { localeChanged } from "./locale";

const WINDOW_MS = 48 * 60 * 60_000;

export type Reminder = {
  key: string;
  title: string;
  body: string;
  privateTitle: string;
  privateBody: string;
  /** body and privateBody without how soon the event starts: a snoozed copy is shown when that is out of date */
  detail: string;
  privateDetail: string;
  at: number;
  /** video meeting link: the notification gets a "Join" button */
  url?: string;
  joinLabel?: string;
  /** video meeting service, for the reminder window: Google Meet, Zoom… */
  provider?: string;
  /** event start and end: the reminder window, when it opens instead of the notification, counts down to the start */
  start: number;
  end: number;
  day: string;
  /** remind even while Windows keeps notifications quiet: then the reminder window opens */
  remindInQuiet?: boolean;
  /** accounts whose calendars have the event: after a sign-out of all of them Rust forgets its snoozed and open reminders */
  accounts: string[];
  /** calendars of all its copies, and of the ones that ask for a reminder at this time: Rust keeps the reminder while a
   *  new page has not read them */
  calendars: string[];
  askedBy: string[];
};

/** an event to remind of; remindedFor, remindedIn — the accounts and the calendars of all its copies; askedBy — the
 *  calendars of the copies with a reminder so many minutes before */
type RemindedEvent = CalendarEvent & { remindedFor?: string[]; remindedIn?: string[]; askedBy?: Map<number, string[]> };

const before = (minutes: number): string => {
  if (minutes === 0) return t.reminders.startsNow;
  if (minutes < 24 * 60) return t.reminders.in(t.time.span(Math.floor(minutes / 60), minutes % 60));
  return t.reminders.inDays(Math.round(minutes / 1440));
};

const dayOfEvent = (days: number): string =>
  days <= 0 ? t.common.today : days === 1 ? t.common.tomorrow : t.reminders.inDays(days);

/** Pure function: from events and calendar settings to a list of reminders */
export const buildReminders = (
  events: RemindedEvent[],
  calendars: Pick<Calendar, "id" | "defaultReminders">[],
  now: Date,
): Reminder[] => {
  const defaults = new Map(calendars.map((c) => [c.id, c.defaultReminders]));
  return events.flatMap((e) => {
    if (e.account === DEMO) return [];
    return [...new Set(minutesOf(e, defaults))].flatMap((m) => {
      const at = e.start.getTime() - m * 60_000;
      if (at < now.getTime() - 60_000 || at > now.getTime() + WINDOW_MS) return [];
      return [reminder(e, m, `${e.key}\u0000${e.start.getTime()}\u0000${m}`)];
    });
  });
};

// all-day events have their own defaults that the API doesn't return — take only explicit ones
const minutesOf = (e: CalendarEvent, defaults: Map<string, number[]>): number[] =>
  e.reminders === "default" || e.reminders === undefined ? (e.allDay ? [] : (defaults.get(e.calendarId) ?? [])) : e.reminders;

/** by the copy of a meeting: the key it has, the account it is of and when it starts */
type GivenKeys = Map<string, { key: string; account: string; start: number }>;

/** One meeting two accounts were invited to comes as a copy per account: remind of it once, as the copy the calendar
 *  shows, at every time any copy asks for, and while Windows is quiet if it is marked so (markedInQuiet)
 *  @param given the keys given before: Rust knows by the key what it has shown. A meeting has one key of its own, and the
 *  copy on screen has it, whichever account it is of. Only one calendar of an account ever has it; another one, shown
 *  next to it or in its place, is reminded of by the key of its copy */
export const remindedOnce = (
  events: CalendarEvent[],
  calendars: Pick<Calendar, "id" | "defaultReminders" | "accessRole" | "owned">[],
  given: GivenKeys = new Map(),
): RemindedEvent[] => {
  const defaults = new Map(calendars.map((c) => [c.id, c.defaultReminders]));
  const writable = new Set(calendars.filter(canWrite).map((c) => c.id));
  const own = new Set(calendars.filter((c) => c.owned).map((c) => c.id));
  const kept = sharedCopies(events, writable, own);
  const hidden = new Set([...kept.values()].flat());
  const shown = events.filter((e) => !hidden.has(e));
  const copyOf = (e: CalendarEvent) => `${e.key}\u0000${e.start.getTime()}`;
  const onScreen = new Set(events.map(copyOf));
  const keyOf = (e: CalendarEvent, others: CalendarEvent[]): string => {
    if (!e.iCalUID) return e.key;
    const meeting = meetingKey(e);
    // the copy that stands for the other accounts has the key of the meeting from them
    const isHeld = ([copy, { key, account }]: [string, { key: string; account: string }]) =>
      key === meeting && (account === e.account || (!others.length && onScreen.has(copy)));
    const key = given.get(copyOf(e))?.key ?? ([...given].some(isHeld) ? e.key : meeting);
    given.set(copyOf(e), { key, account: e.account, start: e.start.getTime() });
    return key;
  };
  return shown.map((e) => {
    const others = kept.get(e) ?? [];
    const reminders = [e, ...others].flatMap((c) => minutesOf(c, defaults));
    const remindedFor = [e, ...others].map((c) => c.account);
    const remindedIn = [e, ...others].map((c) => c.calendarId);
    const askedBy = new Map(reminders.map((m) => [m, [e, ...others].filter((c) => minutesOf(c, defaults).includes(m)).map((c) => c.calendarId)]));
    return { ...e, key: keyOf(e, others), reminders, remindInQuiet: markedInQuiet(e, others, writable), remindedFor, remindedIn, askedBy };
  });
};

const reminder = (e: RemindedEvent, minutes: number, key: string): Reminder => {
  const at = e.start.getTime() - minutes * 60_000;
  const when = e.allDay ? t.common.allDay : formatTimeRange(e.start, e.end);
  const lead = e.allDay ? dayOfEvent(daysBetween(new Date(at), e.start)) : before(minutes);
  const detail = `${when}${e.location ? ` · ${e.location}` : ""}`;
  return {
    key,
    title: titleOf(e),
    body: `${lead} · ${detail}`,
    privateTitle: t.reminders.privateTitle,
    privateBody: `${lead} · ${when}`,
    detail,
    privateDetail: when,
    at,
    start: e.start.getTime(),
    end: e.end.getTime(),
    day: toDateKey(e.start),
    accounts: e.remindedFor ?? [e.account],
    calendars: e.remindedIn ?? [e.calendarId],
    askedBy: e.askedBy?.get(minutes) ?? e.remindedIn ?? [e.calendarId],
    ...(e.meeting ? { url: e.meeting.url, joinLabel: t.meeting.join, provider: e.meeting.provider } : {}),
    ...(e.remindInQuiet && !e.allDay ? { remindInQuiet: true } : {}),
  };
};

/** Prominent reminders: a window on top of all windows a minute before the start. Whether to show it is decided
 *  by Rust from a setting (off, video meetings only, all events), so build them for all */
const ALERT_BEFORE_MS = 60_000;

/** The text is for the notification it becomes while Windows keeps notifications quiet;
 *  the event's color lights the window's entry, as it lights the event card */
export type Alert = Omit<Reminder, "joinLabel"> & { color: string };

export const buildAlerts = (events: RemindedEvent[], calendars: Calendar[], now: Date): Alert[] => {
  const byId = new Map(calendars.map((c) => [c.id, c]));
  return events.flatMap((e) => {
    if (e.account === DEMO) return [];
    const at = e.start.getTime() - ALERT_BEFORE_MS;
    if (e.allDay || at < now.getTime() - 60_000 || at > now.getTime() + WINDOW_MS) return [];
    const { joinLabel: _, ...alert } = reminder(e, ALERT_BEFORE_MS / 60_000, `${e.key}\u0000${e.start.getTime()}\u0000alert`);
    return [{ ...alert, color: eventColor(e, byId.get(e.calendarId)) }];
  });
};

/** in Rust the fields are named differently (snake_case) */
const forRust = ({ privateTitle, privateBody, privateDetail, joinLabel, remindInQuiet, askedBy, ...r }: Reminder) => ({
  ...r,
  asked_by: askedBy,
  private_title: privateTitle,
  private_body: privateBody,
  private_detail: privateDetail,
  join_label: joinLabel,
  remind_in_quiet: remindInQuiet,
});

/** ids: the calendars to read, all of them if absent; the others keep the events of their last answer */
type ReminderRequest = { calendars: Calendar[]; id: number; ids?: string[] };
/** events of each calendar that answered; failed — calendars that didn't */
type ReminderLoad = { byCalendar: Record<string, CalendarEvent[]>; failed: string[] };

export const loadReminderEventsFx = createEffect<ReminderRequest, ReminderLoad>(async ({ calendars: shown, ids }) => {
  const calendars = ids ? shown.filter((c) => ids.includes(c.id)) : shown;
  const now = Date.now();
  const range = { start: new Date(now - 60_000), end: new Date(now + WINDOW_MS) };
  const results = await Promise.allSettled(calendars.map((c) => listEvents(c.id, range, readFresh)));
  const byCalendar: Record<string, CalendarEvent[]> = {};
  const failed: string[] = [];
  results.forEach((r, i) => (r.status === "fulfilled" ? (byCalendar[calendars[i].id] = r.value) : failed.push(calendars[i].id)));
  return { byCalendar, failed };
});

/** of the meetings still to come, for as long as the account is signed in */
const givenKeys: GivenKeys = new Map();
signOutFx.done.watch(({ params: account }) => {
  for (const [copy, given] of givenKeys) if (!account || given.account === account) givenKeys.delete(copy);
});

/** an event moved to another calendar, and with a series its days (the id and the date after it), keeps the reminder it had there */
savedElsewhere.watch(({ was, calendarId, id }) => {
  for (const [copy, given] of [...givenKeys]) {
    const rest = copy.slice(was.length);
    if (!copy.startsWith(was) || !/^(\u0000|_\d)/.test(rest)) continue;
    givenKeys.delete(copy);
    givenKeys.set(`${eventKey(calendarId, id)}${rest}`, given);
  }
});

/** unread: calendars that have not answered since the page started, and accounts that have not said what calendars they
 *  have. Rust keeps what it has for them: a page brought back after a crash may have no network */
type Schedule = { events: CalendarEvent[]; calendars: Calendar[]; unread: string[] };
/** the schedule goes to Rust as a whole and replaces the previous one but for the calendars not read */
export const sendRemindersFx = createEffect(async ({ events, calendars, unread }: Schedule) => {
  const now = new Date();
  // nothing is reminded of after its start, but for the minute buildReminders allows
  for (const [copy, { start }] of givenKeys) if (start < now.getTime() - 60_000) givenKeys.delete(copy);
  const once = remindedOnce(events, calendars, givenKeys);
  const items = buildReminders(once, calendars, now);
  const payload = items.map(forRust);
  const alerts = buildAlerts(once, calendars, now).map((a) => ({ ...forRust({ ...a, joinLabel: t.meeting.join }), alert: true }));
  if (inTauri) await invoke("schedule_reminders", { items: [...payload, ...alerts], unread });
  return items.length;
});

/** number of the latest load: a late answer of an older one doesn't replace a newer schedule */
const $requestId = createStore(0).on(loadReminderEventsFx, (_, r) => r.id);

/** the calendars these events are reminded of with */
// Stryker disable next-line ArrayDeclaration: the text Stryker puts in is a calendar of no account
const $remindedCalendars = createStore<Calendar[]>([]);

/** accounts whose calendars came in the latest load */
// Stryker disable next-line ArrayDeclaration: the text Stryker puts in is no account
const $listedAccounts = createStore<string[]>([]).on(accountsListed, (_, listed) => listed);
/** An account still added that does not say what calendars it has: its sign-in expired, Google refused the list, or
 *  the list has not come yet after a new sign-in. Its events are reminded of as they were */
const $silentAccounts = combine($accounts, $listedAccounts, (accounts, listed) =>
  accounts.filter((a) => !listed.includes(a.email)).map((a) => a.email),
);

/** Not the account's own any more: its events may be out of date, so a copy of an account that answers stands for the meeting */
const asKnownBefore = ({ owned: _, ...calendar }: Calendar): Calendar => calendar;

const eventsOf = (calendars: Calendar[], known: Record<string, CalendarEvent[]>) => ({
  calendars,
  known: Object.fromEntries(calendars.flatMap((c) => (known[c.id] ? [[c.id, known[c.id]] as const] : []))),
});

const loaded = sample({
  clock: loadReminderEventsFx.done,
  source: { latest: $requestId, affected: affectedDuring(loadReminderEventsFx), known: $reminderEvents, reminded: $remindedCalendars, silent: $silentAccounts, listed: $calendarById, changes: changesDuring(loadReminderEventsFx, $reminderEvents) },
  filter: ({ latest }, { params }) => params.id === latest,
  // calendars no longer shown are dropped; one that failed now (no network, Google busy) keeps its earlier events, so
  // its reminders are not dropped from the schedule
  fn: ({ known, reminded, silent, listed, changes, affected }, { params, result }) => ({
    ...eventsOf(
      [...params.calendars, ...reminded.filter((c) => silent.includes(c.account) && !listed.has(c.id)).map(asKnownBefore)],
      changes.reduce((events, change) => change(events), { ...known, ...result.byCalendar }),
    ),
    answered: Object.keys(result.byCalendar).filter((id) => !affected.includes(id)),
  }),
});

// Stryker disable next-line ArrayDeclaration: the text Stryker puts in is no account
const $listedAtRead = createStore<string[]>([]);
sample({ clock: loadReminderEventsFx, source: $listedAccounts, target: $listedAtRead });
/** Accounts whose calendars no read of the events has had since the page started: the list alone tells nothing of the
 *  events yet. Not told from the calendars: the holidays are a calendar of the first account before its own ones come */
// Stryker disable next-line ArrayDeclaration: the text Stryker puts in is no account
const $everRead = createStore<string[]>([]);
sample({ clock: loaded, source: { ever: $everRead, listed: $listedAtRead }, fn: ({ ever, listed }) => [...new Set([...ever, ...listed])], target: $everRead });
const $neverRead = combine($accounts, $everRead, (accounts, ever) => accounts.map((a) => a.email).filter((email) => !ever.includes(email)));

const $reminded = combine({ calendars: $remindedCalendars, known: $reminderEvents, neverRead: $neverRead }, ({ calendars, known, neverRead }) => ({
  calendars,
  known,
  unread: [...calendars.filter((c) => !known[c.id]).map((c) => c.id), ...neverRead],
}));

/** calendars to read again after the next change: something may have changed there, or they have not answered yet */
// Stryker disable next-line ArrayDeclaration: the text Stryker puts in is no calendar
const $unread = createStore<string[]>([])
  .on(affected, (unread, ids) => [...new Set([...unread, ...ids])])
  .on(loadReminderEventsFx, (unread, { calendars, ids }) => (ids ? unread : calendars.map((c) => c.id)))
  .on(loaded, (unread, { answered }) => unread.filter((id) => !answered.includes(id)));

/** Only the events of that account go, at once: the others may have no one to ask now */
const signedOut = sample({
  clock: signOutFx.done,
  source: { known: $reminderEvents, reminded: $remindedCalendars },
  fn: ({ known, reminded }, { params: account }) => eventsOf(account ? reminded.filter((c) => c.account !== account) : [], known),
});

const changed = merge<ReturnType<typeof eventsOf>>([loaded, signedOut]);
$reminderEvents
  .on(changed, (_, r) => r.known)
  .on(changeSaved, (known, change) => change(known))
  .on(daysKept, inEach);
$remindedCalendars.on(changed, (_, r) => r.calendars);

const scheduleOf = ({ reminded: { calendars, known, unread }, deletions }: { reminded: StoreValue<typeof $reminded>; deletions: Deletion[] }) => ({
  calendars, unread, events: withoutDeleted(Object.values(known).flat(), deletions),
});

// an event whose deletion still waits for Google is not on screen: no reminder of it either
sample({
  clock: changed,
  source: { reminded: $reminded, deletions: $deletions },
  fn: scheduleOf,
  target: sendRemindersFx,
});

// Rust keeps the texts ready to show; "Undo" of a deletion brings the reminder back
sample({
  clock: [localeChanged, $deletions.updates],
  source: { reminded: $reminded, deletions: $deletions },
  filter: ({ reminded }) => Object.keys(reminded.known).length > 0,
  fn: scheduleOf,
  target: sendRemindersFx,
});

// calendars are reloaded on start, by the "refresh" button and every 5 minutes
sample({
  clock: [$visibleCalendars.updates, reloadRequested],
  source: { signedIn: $signedIn, calendars: $visibleCalendars, id: $requestId },
  filter: ({ signedIn }) => signedIn,
  fn: ({ calendars, id }) => ({ calendars, id: id + 1 }),
  target: loadReminderEventsFx,
});
sample({
  clock: rereadRequested,
  source: { signedIn: $signedIn, calendars: $visibleCalendars, id: $requestId, ids: $unread },
  filter: ({ signedIn }) => signedIn,
  fn: ({ calendars, id, ids }) => ({ calendars, id: id + 1, ids }),
  target: loadReminderEventsFx,
});

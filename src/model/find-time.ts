// Guests' availability in the event form: whether each guest is busy at the time of the event, and the nearest
// times when everyone is free. Google tells only the busy stretches, never what the events are.
import { combine, createEffect, createEvent, createStore, sample } from "effector";
import { draftInstant, draftZone, hasGuests } from "@/shared/api/google-events";
import { splitRef } from "@/shared/api/ref";
import { queryBusy } from "@/shared/api/freebusy";
import type { Account, AppError, EventDraft } from "@/shared/api/types";
import { t } from "@/shared/i18n";
import { addCalendarDays, startOfDay, toDateKey, toTimeKey, type DateRange } from "@/shared/lib/date";
import {
  SEARCH_DAYS,
  commonSlots,
  guestState,
  withoutSlot,
  type Busy,
  type GuestState,
} from "@/shared/lib/find-time";
import { readFreeOptions, type Slot } from "@/shared/lib/free";
import { wallClock } from "@/shared/lib/tz";
import { $accounts, hasFeature } from "./auth";
import { $draft, $mode, draftChanged } from "./editor";
import { languageChanged } from "./locale";
import { $now } from "./view";

/** the pause after the last change in the form before Google is asked */
const WAIT_MS = 400;
/** an event further back than this is not checked: the guests' time then is of no use */
const PAST_DAYS = 60;

/** a suggested time was chosen: it becomes the time of the event */
export const slotPicked = createEvent<Slot>();

type Query = {
  /** what the answer depends on: the same key needs no new request */
  key: string;
  account: string;
  guests: string[];
  /** my accounts that allow it: my own busy time comes from each */
  own: string[];
  range: DateRange;
};
type Request = Query & { id: number };
type Answer = { guests: Record<string, Busy>; own: Slot[] };

/** the form has guests whose time can be checked: a timed event of my own */
const checkable = (draft: EventDraft | null, mode: string): draft is EventDraft =>
  draft !== null && mode === "edit" && !draft.allDay && hasGuests(draft.guests);

const queryOf = (draft: EventDraft | null, mode: string, accounts: Account[], now: Date): Query | null => {
  if (!checkable(draft, mode)) return null;
  const account = splitRef(draft.calendarId).account;
  if (!hasFeature(accounts, account, "freebusy")) return null;
  const start = draftInstant(draft, "start");
  if (Number.isNaN(start.getTime())) return null;
  const day = startOfDay(start);
  const today = startOfDay(now);
  if (day < addCalendarDays(today, -PAST_DAYS)) return null;
  const guests = (draft.guests ?? []).filter((g) => !g.self).map((g) => g.email);
  const own = accounts.filter((a) => a.signedIn && a.features.includes("freebusy")).map((a) => a.email);
  return {
    key: [account, toDateKey(day), toDateKey(today), own.join(","), [...guests].sort().join(",")].join("|"),
    account,
    guests,
    own,
    // the day of the event, and a week to look for another time from it (or from today, for a past event)
    range: { start: day, end: addCalendarDays(day > today ? day : today, SEARCH_DAYS + 1) },
  };
};

const $query = combine($draft, $mode, $accounts, $now, queryOf);
const $queryKey = $query.map((q) => q?.key ?? "");

export const waitFx = createEffect<string, string>(
  (key) => new Promise<string>((done) => setTimeout(() => done(key), WAIT_MS)),
);

export const fetchBusyFx = createEffect<Request, Answer, AppError>(async ({ account, guests, own, range }) => {
  const [guestBusy, ...ownBusy] = await Promise.all([
    queryBusy(account, guests, range),
    // one of my accounts not answering must not hide the guests
    ...own.map((email) => queryBusy(email, [email], range).then((b) => b[email], () => "unknown" as const)),
  ]);
  return { guests: guestBusy, own: ownBusy.flatMap((b) => (b === "unknown" ? [] : b)) };
});

/** Number of the latest request: an answer to an older one (the guests changed since) is dropped */
const $requestId = createStore(0).on(fetchBusyFx, (_, r) => r.id);

sample({ clock: $queryKey.updates, filter: Boolean, target: waitFx });

sample({
  clock: waitFx.doneData,
  source: { query: $query, id: $requestId },
  filter: ({ query }, key) => query?.key === key,
  fn: ({ query, id }) => ({ ...(query as Query), id: id + 1 }),
  target: fetchBusyFx,
});

const answered = sample({
  clock: fetchBusyFx.done,
  source: { id: $requestId, key: $queryKey },
  filter: ({ id, key }, { params }) => params.id === id && params.key === key,
  fn: (_, { result }) => result,
});

/** nothing to check any more: the form closed, the guests are gone, the event became all-day */
const cleared = sample({ clock: $queryKey.updates, filter: (key) => key === "" });

const $answer = createStore<Answer | null>(null)
  .on(answered, (_, a) => a)
  .reset(cleared);

export const $findTimeError = createStore<string | null>(null)
  .on(
    sample({
      clock: fetchBusyFx.fail,
      source: $requestId,
      filter: (id, { params, error }) => params.id === id && error.kind !== "no_access",
      fn: (_, { error }) => t.findTime.failed(error.message),
    }),
    (_, message) => message,
  )
  .reset([fetchBusyFx, cleared]);

// asking again takes the error in the old language off
sample({
  clock: languageChanged,
  source: { key: $queryKey, error: $findTimeError },
  filter: ({ key, error }) => Boolean(key && error),
  fn: ({ key }) => key,
  target: waitFx,
});

export const $findTimeLoading = combine(waitFx.pending, fetchBusyFx.pending, (a, b) => a || b);

/** the form has a place for "Find a time" */
export const $canFindTime = combine($draft, $mode, checkable);
/** the account of the event allowed checking availability; otherwise the form offers "Give access" */
export const $findTimeAllowed = combine($draft, $accounts, (draft, accounts) =>
  draft ? hasFeature(accounts, splitRef(draft.calendarId).account, "freebusy") : false,
);

/** the time the event has in Google now: its guests are "busy" with it, and so am I */
const ownSlot = (draft: EventDraft): Slot | null =>
  draft.id && draft.originalTimes ? { start: draft.originalTimes.start, end: draft.originalTimes.end } : null;

const times = (draft: EventDraft): { start: Date; end: Date } | null => {
  const start = draftInstant(draft, "start");
  const end = draftInstant(draft, "end");
  return Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end <= start ? null : { start, end };
};

/** each guest at the time in the form: follows the form without asking Google again */
export const $guestStates = combine($draft, $mode, $answer, (draft, mode, answer): Record<string, GuestState> => {
  if (!answer || !checkable(draft, mode)) return {};
  const at = times(draft);
  if (!at) return {};
  const cut = ownSlot(draft);
  return Object.fromEntries(
    Object.entries(answer.guests).map(([email, busy]) => [email, guestState(withoutSlot(busy, cut), at.start, at.end)]),
  );
});

/** guests Google does not tell about: they do not narrow the suggested times */
export const $unknownGuests = $answer.map((a) =>
  a ? Object.entries(a.guests).flatMap(([email, busy]) => (busy === "unknown" ? [email] : [])) : [],
);

/** the nearest times when I and every guest with known time are free, as long as the event */
export const $suggestions = combine($draft, $mode, $answer, $now, (draft, mode, answer, now): Slot[] => {
  if (!answer || !checkable(draft, mode)) return [];
  const at = times(draft);
  if (!at) return [];
  const cut = ownSlot(draft);
  const known = Object.values(answer.guests).flatMap((b) => (b === "unknown" ? [] : [withoutSlot(b, cut)]));
  const minutes = Math.round((at.end.getTime() - at.start.getTime()) / 60_000);
  return commonSlots([withoutSlot(answer.own, cut), ...known], at.start, minutes, readFreeOptions(), now);
});

// the time of the event is kept on the clock of its own time zone
sample({
  clock: slotPicked,
  source: $draft,
  filter: Boolean,
  fn: (draft, slot) => {
    const zone = draftZone(draft);
    const [start, end] = [wallClock(slot.start, zone), wallClock(slot.end, zone)];
    return { startDate: toDateKey(start), startTime: toTimeKey(start), endDate: toDateKey(end), endTime: toTimeKey(end) };
  },
  target: draftChanged,
});

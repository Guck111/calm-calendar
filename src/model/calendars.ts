import { combine, createEffect, createEvent, createStore, sample } from "effector";
import { VISIBILITY_KEY, calendarVisible, listAllCalendars, visibilityId, type AllCalendars } from "../shared/api/calendar";
import { NOTHING_LISTED, composeCalendars, keepTemporarilyFailed, withoutAccount } from "../shared/api/load";
import type { AppError } from "../shared/api/types";
import { holidayCalendar, withHolidayChoice } from "../shared/lib/holidays";
import { readJson, writeJson } from "../shared/lib/storage";
import { $demo, $activeAccounts, sessionLost, signedInAgain, signOutFx } from "./auth";
import { $cachedCalendarsAt, oldest } from "./connection";
import { $feeds, $holidayRegion } from "./display";
import { $lang } from "./locale";


export const calendarToggled = createEvent<string>();
export const calendarsRequested = createEvent();

type CalendarsRequest = { accounts: string[]; id: number };

/** calendars of all accounts with valid sign-in */
export const fetchCalendarsFx = createEffect<CalendarsRequest, AllCalendars, AppError>(({ accounts }) =>
  listAllCalendars(accounts),
);

/** Number of the latest calendar request. A response to an older one is dropped: the account list changed since,
 *  or the person signed out while it was on the way */
export const $calendarsRequestId = createStore(0)
  .on(fetchCalendarsFx, (_, r) => r.id)
  .on(signOutFx, (id) => id + 1);

/** response to the latest request (stale ones are dropped) */
const calendarsLoaded = sample({
  clock: fetchCalendarsFx.done,
  source: $calendarsRequestId,
  filter: (id, { params }) => params.id === id,
  fn: (_, { params, result }) => ({ ...result, accounts: params.accounts }),
});

/** failure of the latest request */
export const calendarsFailed = sample({
  clock: fetchCalendarsFx.fail,
  source: $calendarsRequestId,
  filter: (id, { params }) => params.id === id,
  fn: (_, { error }) => error,
});

/** accounts whose calendars came in the latest load, the saved ones included */
export const accountsListed = calendarsLoaded.map(({ accounts, failed }) => accounts.filter((a) => !failed.includes(a)));
/** accounts Google itself answered for in the latest load */
export const accountsAnswered = calendarsLoaded.map(({ accounts, failed, cachedAt }) =>
  accounts.filter((a) => !failed.includes(a) && cachedAt?.[a] === undefined),
);

const $listed = createStore(NOTHING_LISTED)
  .on(calendarsLoaded, (previous, loaded) => keepTemporarilyFailed(previous, loaded.accounts, loaded))
  .on(signOutFx.done, (listed, { params: account }) => (account ? withoutAccount(listed, account) : NOTHING_LISTED));

/** accounts that did not answer for a while and have no earlier calendars to show */
export const $missingAccounts = $listed.map(({ missing = [] }) => missing);

const $googleCalendars = $listed.map((listed) => listed.calendars);

sample({ source: $listed, fn: (listed) => oldest(...Object.values(listed.cachedAt)), target: $cachedCalendarsAt });

const $holidayCalendar = combine($holidayRegion, $activeAccounts, $googleCalendars, $lang, (region, accounts, google) =>
  holidayCalendar(region, accounts, google),
);

export const $calendars = combine($googleCalendars, $holidayCalendar, $feeds, $demo, (google, holiday, feeds, demo) =>
  demo ? google : composeCalendars(google, holiday, feeds),
);

/** accounts whose calendars failed to load right now */
export const $failedAccounts = createStore<string[]>([])
  .on(calendarsLoaded, (_, r) => r.failed)
  .on(signOutFx.done, (failed, { params: account }) => (account ? failed.filter((a) => a !== account) : []));

/** the calendar list of some account waits for Google; retryIn: only for the end of a pause, in this many ms */
export const $retryCalendarList = createStore<{ retryIn?: number } | null>(null)
  .on(calendarsLoaded, (_, { temporarilyFailed, retryIn }) => (temporarilyFailed?.length ? { retryIn } : null))
  .reset([calendarsFailed, signOutFx.done]);

const savedVisibility = (): Record<string, boolean> => {
  const saved = readJson<Record<string, boolean>>(VISIBILITY_KEY, {});
  const kept = withHolidayChoice(saved);
  if (Object.keys(kept).length > Object.keys(saved).length) writeJson(VISIBILITY_KEY, kept);
  return kept;
};

/** manual on/off toggles on top of Google settings */
export const $visibility = createStore<Record<string, boolean>>(savedVisibility());

sample({
  clock: calendarToggled,
  source: { visibility: $visibility, calendars: $calendars },
  fn: ({ visibility, calendars }, id) => {
    const calendar = calendars.find((c) => c.id === id);
    const current = calendar ? calendarVisible(calendar, visibility) : true;
    return { ...visibility, [calendar ? visibilityId(calendar) : id]: !current };
  },
  target: $visibility,
});

$visibility.updates.watch((v) => writeJson(VISIBILITY_KEY, v));

export const $calendarsWithVisibility = combine($calendars, $visibility, (calendars, visibility) =>
  calendars.map((c) => ({ ...c, visible: calendarVisible(c, visibility) })),
);

export const $visibleCalendars = $calendarsWithVisibility.map((list) => list.filter((c) => c.visible));

/** calendars where events can be written */
export const $writableCalendars = $calendars.map((list) =>
  list.filter((c) => c.accessRole === "owner" || c.accessRole === "writer"),
);

export const $calendarById = $calendars.map(
  (list) => new Map(list.map((c) => [c.id, c] as const)),
);

// a new account, sign-out or expired sign-in changes the account list — reload calendars
sample({
  clock: [$activeAccounts.updates, signedInAgain, calendarsRequested],
  source: { accounts: $activeAccounts, id: $calendarsRequestId },
  filter: ({ accounts }) => accounts.length > 0,
  fn: ({ accounts, id }) => ({ accounts, id: id + 1 }),
  target: fetchCalendarsFx,
});

// A sign-out drops the answer on its way. An account in use that leaves changes the list above, which asks again;
// one whose sign-in expired changes nothing there
const $loadDropped = createStore(false)
  .on(sample({ clock: signOutFx, source: fetchCalendarsFx.pending, filter: Boolean }), () => true)
  .reset(fetchCalendarsFx);
sample({
  clock: signOutFx.done,
  source: { accounts: $activeAccounts, dropped: $loadDropped },
  filter: ({ accounts, dropped }, { params: account }) => dropped && Boolean(account) && !accounts.includes(account as string),
  fn: () => undefined,
  target: calendarsRequested,
});

// Google stopped accepting sign-in for one of the accounts: ask Rust which one and show it
sample({
  clock: calendarsLoaded,
  filter: (r) => r.lost.length > 0,
  target: sessionLost,
});

// Last Google responses to read requests. Without network the calendar and widget show them,
// and the UI says how old this data is.
// Stored in localStorage by the main window, which reads for all of them; a sign-out in any window erases those of its account.

const KEY = "calm.cache.v1";
const CLEARED_KEY = "calm.cache.cleared";
/** how many recent requests we remember: views over several weeks and months for all calendars */
const MAX_ENTRIES = 80;

export type CacheEntry = { at: number; body: unknown };
type Stored = Record<string, CacheEntry>;

const storage = (): Storage | null => {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
};

// in-memory copy: storage may be unavailable, and parsing JSON every time is expensive
let memory: Stored | null = null;
/** what the storage held when it was parsed or written last */
let text: string | null = null;

const load = (): Stored => {
  if (memory) return memory;
  try {
    // Stryker disable next-line OptionalChaining: without storage the call throws inside this try, which ends the same way
    text = storage()?.getItem(KEY) ?? null;
    memory = JSON.parse(text ?? "{}") as Stored;
  } catch {
    memory = {};
  }
  return memory;
};

const save = (data: Stored): void => {
  memory = data;
  const store = storage();
  if (!store) return;
  // until it is written, the storage has something else
  text = null;
  let entries = Object.entries(data);
  // didn't fit — drop the older half and try again
  while (entries.length) {
    try {
      const written = JSON.stringify(Object.fromEntries(entries));
      store.setItem(KEY, written);
      text = written;
      return;
    } catch {
      entries = entries.sort(([, a], [, b]) => ageOrder(b.at) - ageOrder(a.at)).slice(0, Math.floor(entries.length / 2));
      memory = Object.fromEntries(entries);
    }
  }
};

export const cacheKey = (path: string, query?: Record<string, string>): string =>
  query ? `${path}?${new URLSearchParams(query).toString()}` : path;

/** Storage as it is now. Every window keeps its own copy in memory, and another window may have written fresh
 *  responses or cleared the cache since: a write on top of an old copy would erase them or bring data back */
const current = (): Stored => {
  const store = storage();
  if (store && store.getItem(KEY) !== text) memory = null;
  return load();
};

/** The age of a saved answer to compare it by. One from the future was saved before the computer's clock was set back: how
 *  old it is nobody knows, so every other one counts as newer */
export const ageOrder = (at: number): number => (at <= Date.now() ? at : 0);

const isLater = (at: number, requestedAt: number): boolean => at > requestedAt && at <= Date.now();

const savedByLaterRequest = (saved: CacheEntry | undefined, requestedAt: number): boolean =>
  saved !== undefined && isLater(saved.at, requestedAt);

const clearedAt = (): number => Number(storage()?.getItem(CLEARED_KEY) ?? 0);

const forgetClear = (): void => {
  try {
    // Stryker disable next-line OptionalChaining: a clear time to forget comes only from storage
    storage()?.removeItem(CLEARED_KEY);
  } catch {}
};

export const remember = (key: string, body: unknown, now = Date.now()): void => {
  const previous = current();
  const cleared = clearedAt();
  // a sign-out erased every answer of its account, so one that still has some was not signed out of
  const erased = isLater(cleared, now) && !Object.keys(previous).some(savedFor(key.split("|")[0]));
  if (savedByLaterRequest(previous[key], now) || erased) return;
  if (cleared > Date.now()) forgetClear();
  const data = { ...previous, [key]: { at: now, body } };
  const keys = Object.keys(data);
  if (keys.length > MAX_ENTRIES) {
    keys
      .sort((a, b) => ageOrder(data[a].at) - ageOrder(data[b].at))
      .slice(0, keys.length - MAX_ENTRIES)
      .forEach((k) => delete data[k]);
  }
  save(data);
};

export const recall = (key: string): CacheEntry | undefined => current()[key];

/** but for the empty ones, which have nothing to show */
export const savedAnswers = (): [key: string, saved: CacheEntry][] => Object.entries(current()).filter(([, { body }]) => body);

/** the answers saved for one path of an account, with what was asked, newest first */
export const recallAll = (pathKey: string): { asked: URLSearchParams; saved: CacheEntry }[] =>
  savedAnswers()
    .filter(([key]) => key.startsWith(`${pathKey}?`))
    .map(([key, saved]) => ({ asked: new URLSearchParams(key.split("?")[1]), saved }));

type Amend = (key: string, body: unknown) => unknown;
/** the changes made while each read is on its way: its answer may be from before them */
const amendedMeanwhile = new Set<Amend[]>();

/** Changes the saved answers, and those on their way to be saved. They keep their age */
export const amendSaved = (amend: Amend): void => {
  amendedMeanwhile.forEach((changes) => changes.push(amend));
  save(Object.fromEntries(savedAnswers().map(([key, saved]) => [key, { ...saved, body: amend(key, saved.body) }])));
};

const overlappingReads = new Map<string, { nextVersion: number; oldestWritable: number; inFlight: number }>();

export const rememberResponse = async <T>(key: string, read: () => Promise<T>): Promise<T> => {
  const page = overlappingReads.get(key) ?? { nextVersion: 0, oldestWritable: 0, inFlight: 0 };
  overlappingReads.set(key, page);
  const version = page.nextVersion++;
  page.inFlight++;
  const at = Date.now();
  const changes: Amend[] = [];
  amendedMeanwhile.add(changes);
  try {
    const body = await read();
    if (overlappingReads.get(key) === page && version >= page.oldestWritable) {
      remember(key, changes.reduce((changed, amend) => amend(key, changed), body as unknown), at);
      page.oldestWritable = version + 1;
    }
    return body;
  } finally {
    // Stryker disable next-line CallExpression: the changes of a finished read are of no use, they only take memory
    amendedMeanwhile.delete(changes);
    if (--page.inFlight === 0 && overlappingReads.get(key) === page) overlappingReads.delete(key);
  }
};

/** the keys of the answers saved for an account */
const savedFor = (account: string) => (key: string) => key.toLowerCase().startsWith(`${account.toLowerCase()}|`);

/** Forgets the answers saved for the account, without one those of every account */
export const clearCache = (account?: string): void => forget(account === undefined ? () => true : savedFor(account));

/** Forgets the answers of accounts not on the list: the app may have quit or started over before a sign-out did */
export const forgetOthers = (accounts: string[]): void => {
  const goes = (key: string) => !accounts.some((a) => savedFor(a)(key));
  if (Object.keys(current()).some(goes)) forget(goes);
};

const forget = (goes: (key: string) => boolean): void => {
  for (const key of [...overlappingReads.keys()]) if (goes(key)) overlappingReads.delete(key);
  const kept = Object.fromEntries(Object.entries(current()).filter(([key]) => !goes(key)));
  memory = kept;
  try {
    storage()?.removeItem(KEY);
    save(kept);
    // Stryker disable next-line OptionalChaining: without storage the call throws inside this try, which ends the same way
    storage()?.setItem(CLEARED_KEY, String(Date.now()));
  } catch {
    // storage is unavailable — memory is already empty
  }
};

/** Whether we are working on saved data now: time of the oldest shown data or null */
type Listener = (offlineSince: number | null) => void;
const listeners = new Set<Listener>();
let offlineSince: number | null = null;
const offlineByAccount = new Map<string, number>();

export const onConnectionChange = (listener: Listener): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

const tellOldest = () => {
  const value = offlineByAccount.size ? Math.min(...offlineByAccount.values()) : null;
  if (value === offlineSince) return;
  offlineSince = value;
  listeners.forEach((l) => l(value));
};

/** how many saved answers were shown instead of Google's: a read can tell whether it got one */
let savedShown = 0;
export const savedAnswersShown = (): number => savedShown;

export const markOnline = (): void => {
  offlineByAccount.clear();
  tellOldest();
};
const markOffline = (account: string, at: number): void => {
  if (isLater(clearedAt(), at) && !Object.keys(current()).some(savedFor(account))) return;
  offlineByAccount.set(account, Math.min(offlineByAccount.get(account) ?? at, at));
  tellOldest();
};
/** A saved answer stands in for Google's. Offline: there is no network, rather than this account alone not answering */
export const savedAnswerShown = (account: string, at: number, offline: boolean): void => {
  // Stryker disable next-line UpdateOperator: a read only compares it with what it was, and any step tells a saved answer came
  savedShown++;
  if (offline) markOffline(account, at);
};
export const keepOfflineOf = (signedIn: (account: string) => boolean): void => {
  for (const account of [...offlineByAccount.keys()]) if (!signedIn(account)) offlineByAccount.delete(account);
  tellOldest();
};

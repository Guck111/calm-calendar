// Reads from Google page by page. Every answer is remembered; without a network the last saved one stands in for it.
import { googleRequest, isAppError } from "./bridge";
import { cacheKey, markOnline, rememberResponse, savedAnswerShown } from "./cache";
import { DEMO } from "./demo";
import { readJoined } from "./joined-reads";
import { recallNewest } from "./saved-events";
import type { AppError } from "./types";

/** Google also gives the calendar time zone with the event list */
export type Page<T> = { items?: T[]; nextPageToken?: string; timeZone?: string };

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

export const fetchPages = async <T>(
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

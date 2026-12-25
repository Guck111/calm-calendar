// Loading .ics subscriptions: Rust downloads the file (fetch_feed), lib/ics parses it.
// The file is kept in memory for 10 minutes, its events laid out on their days (feed-layout.ts): views and the reminders
// ask for events often, and the file changes rarely.
// The last downloaded text is kept in localStorage — without network the subscription shows it.
import { t } from "@/shared/i18n";
import { toEvents } from "@/shared/lib/ics/expand";
import { parseIcs, type IcsCalendar, type IcsEvent } from "@/shared/lib/ics/parse";
import { FEED_ACCOUNT, FEEDS_KEY, parseFeeds, type Feed } from "@/shared/lib/feeds";
import type { DateRange } from "@/shared/lib/date";
import { readText } from "@/shared/lib/page-storage";
import { readJson } from "@/shared/lib/storage";
import { fetchFeed } from "./bridge";
import { feedLayout, type FeedLayout } from "./feed-layout";
import { splitRef } from "./ref";
import type { CalendarEvent } from "./types";

const FRESH_MS = 10 * 60_000;
/** don't save text larger than this: localStorage for the whole app is about 5 MB */
const SAVE_LIMIT = 1_500_000;
const SAVED_PREFIX = "calm.feedCache.";
const savedKey = (id: string) => `${SAVED_PREFIX}${id}`;

const storedFeeds = (): Feed[] => parseFeeds(readJson<unknown>(FEEDS_KEY, null));
const isSubscribed = (id: string): boolean => storedFeeds().some((f) => f.id === id);

/** content: the text without the times it was written at */
type Loaded = { at: number; url: string; content: string; layout: FeedLayout };
const memory = new Map<string, Loaded>();
/** by link: the screen and the reminders ask at the same time */
const loading = new Map<string, Promise<Loaded>>();

/** "Refresh" button: the next request re-downloads subscriptions. What is laid out stays for a file that has not changed */
export const forgetFeeds = (): void => memory.forEach((loaded) => (loaded.at = -Infinity));

/** remove saved data of a deleted subscription */
export const dropFeedCache = (id: string): void => {
  memory.delete(id);
  try {
    localStorage.removeItem(savedKey(id));
  } catch {
    // storage is unavailable — nothing to remove
  }
};

export const dropRemovedFeeds = (): void => {
  try {
    const subscribed = new Set(storedFeeds().map((f) => savedKey(f.id)));
    Object.keys(localStorage)
      .filter((key) => key.startsWith(SAVED_PREFIX) && !subscribed.has(key))
      .forEach((key) => localStorage.removeItem(key));
  } catch {
    // storage is unavailable — nothing to clean up
  }
};

/** the file contains a calendar: an empty calendar is still a calendar, but a website page is not */
export const isCalendarText = (text: string): boolean => /BEGIN:VCALENDAR/i.test(text);

/** Download and parse the file by link; not a calendar — an error with a clear text */
export const downloadFeed = async (url: string): Promise<IcsCalendar> => {
  const text = await fetchFeed(url);
  if (!isCalendarText(text)) throw { kind: "other", message: t.settings.feedNotIcs };
  return parseIcs(text);
};

/** Some servers write the time of the download into every event. The app does not read it
 *  https://datatracker.ietf.org/doc/html/rfc5545#section-3.8.7.2 */
// Stryker disable next-line StringLiteral: any other text in place of a stamp is the same in both files
const withoutStamps = (text: string): string => text.replace(/^DTSTAMP[;:].*/gim, "");

/** The same file again keeps its days laid out */
const keepInMemory = ({ id, url }: Feed, text: string): Loaded => {
  const known = memory.get(id);
  const content = withoutStamps(text);
  if (known?.content === content) return Object.assign(known, { url, at: Date.now() });
  const cal = parseIcs(text);
  const loaded: Loaded = { at: Date.now(), url, content, layout: feedLayout(cal, () => memory.get(id) === loaded && isSubscribed(id)) };
  memory.set(id, loaded);
  return loaded;
};

const download = async (feed: Feed): Promise<Loaded> => {
  try {
    const text = await fetchFeed(feed.url);
    if (!isCalendarText(text)) throw { kind: "other", message: t.settings.feedNotIcs };
    const loaded = keepInMemory(feed, text);
    try {
      if (text.length <= SAVE_LIMIT && isSubscribed(feed.id)) localStorage.setItem(savedKey(feed.id), text);
    } catch {
      // no space — without network the subscription just won't be visible
    }
    return loaded;
  } catch (e) {
    const saved = readText(savedKey(feed.id));
    if (saved === null) throw e;
    return keepInMemory(feed, saved);
  }
};

const loadFeed = (feed: Feed): Promise<Loaded> => {
  const known = memory.get(feed.id);
  if (known && known.url === feed.url && Date.now() - known.at < FRESH_MS) return Promise.resolve(known);
  const key = `${feed.id} ${feed.url}`;
  const loaded = loading.get(key) ?? download(feed).finally(() => loading.delete(key));
  loading.set(key, loaded);
  return loaded;
};

const feedOf = (calendarId: string): Feed | undefined => {
  const { googleId } = splitRef(calendarId);
  return storedFeeds().find((f) => f.id === googleId);
};

/** Asks the file of the subscription; asks again when a newer one has taken its place meanwhile. none: the subscription was
 *  removed */
const askFeed = async <T>(calendarId: string, ask: (layout: FeedLayout) => Promise<T | undefined>): Promise<T | undefined> => {
  for (;;) {
    const feed = feedOf(calendarId);
    if (!feed) return undefined;
    const answer = await ask((await loadFeed(feed)).layout);
    if (answer !== undefined) return answer;
  }
};

/** subscription events in a range */
export const listFeedEvents = async (calendarId: string, range: DateRange): Promise<CalendarEvent[]> =>
  toEvents(calendarId, FEED_ACCOUNT, (await askFeed(calendarId, (layout) => layout.occurrencesIn(range))) ?? []);

/** subscription search: in title, location and description, over the same period Google searches, the earliest
 *  first; completeBefore: the start of the first match left out */
export const searchFeedEvents = async (
  calendarId: string,
  query: string,
  range: DateRange,
  limit: number,
): Promise<{ events: CalendarEvent[]; completeBefore?: Date }> => {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return { events: [] };
  const matches = ({ summary, location, description }: IcsEvent) =>
    [summary, location, description].some((v) => v?.toLocaleLowerCase().includes(needle));
  const found = (await askFeed(calendarId, (layout) => layout.search(range, matches))) ?? [];
  const events = toEvents(calendarId, FEED_ACCOUNT, found.slice(0, limit));
  const leftOut = found.at(limit);
  return leftOut ? { events, completeBefore: new Date(leftOut.begin) } : { events };
};

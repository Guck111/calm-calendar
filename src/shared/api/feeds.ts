// Loading .ics subscriptions: Rust downloads the file (fetch_feed), lib/ics parses it.
// The parsed file is kept in memory for 10 minutes: views and the widget ask for events often, and the file changes rarely.
// The last downloaded text is kept in localStorage — without network the subscription shows it.
import { t } from "@/shared/i18n";
import { expandIcs } from "@/shared/lib/ics/expand";
import { parseIcs, type IcsCalendar } from "@/shared/lib/ics/parse";
import { FEED_ACCOUNT, FEEDS_KEY, parseFeeds, type Feed } from "@/shared/lib/feeds";
import type { DateRange } from "@/shared/lib/date";
import { readJson } from "@/shared/lib/storage";
import { fetchFeed } from "./bridge";
import { splitRef } from "./ref";
import type { CalendarEvent } from "./types";

const FRESH_MS = 10 * 60_000;
/** don't save text larger than this: localStorage for the whole app is about 5 MB */
const SAVE_LIMIT = 1_500_000;
const SAVED_PREFIX = "calm.feedCache.";
const savedKey = (id: string) => `${SAVED_PREFIX}${id}`;

const storedFeeds = (): Feed[] => parseFeeds(readJson<unknown>(FEEDS_KEY, null));
const isSubscribed = (id: string): boolean => storedFeeds().some((f) => f.id === id);

const memory = new Map<string, { at: number; url: string; cal: IcsCalendar }>();

/** "Refresh" button: the next request re-downloads subscriptions */
export const forgetFeeds = (): void => memory.clear();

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

const loadFeed = async (feed: Feed): Promise<IcsCalendar> => {
  const cached = memory.get(feed.id);
  if (cached && cached.url === feed.url && Date.now() - cached.at < FRESH_MS) return cached.cal;
  try {
    const text = await fetchFeed(feed.url);
    if (!isCalendarText(text)) throw { kind: "other", message: t.settings.feedNotIcs };
    const cal = parseIcs(text);
    memory.set(feed.id, { at: Date.now(), url: feed.url, cal });
    try {
      if (text.length <= SAVE_LIMIT && isSubscribed(feed.id)) localStorage.setItem(savedKey(feed.id), text);
    } catch {
      // no space — without network the subscription just won't be visible
    }
    return cal;
  } catch (e) {
    let saved: string | null = null;
    try {
      saved = localStorage.getItem(savedKey(feed.id));
    } catch {
      saved = null;
    }
    if (saved === null) throw e;
    const cal = parseIcs(saved);
    memory.set(feed.id, { at: Date.now(), url: feed.url, cal });
    return cal;
  }
};

const feedOf = (calendarId: string): Feed | undefined => {
  const { googleId } = splitRef(calendarId);
  return storedFeeds().find((f) => f.id === googleId);
};

/** subscription events in a range */
export const listFeedEvents = async (calendarId: string, range: DateRange): Promise<CalendarEvent[]> => {
  const feed = feedOf(calendarId);
  if (!feed) return [];
  return expandIcs(await loadFeed(feed), range, calendarId, FEED_ACCOUNT);
};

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
  const matches = (await listFeedEvents(calendarId, range))
    .filter((e) => [e.title, e.location, e.description].some((v) => v?.toLocaleLowerCase().includes(needle)));
  const leftOut = matches.at(limit);
  return leftOut ? { events: matches.slice(0, limit), completeBefore: leftOut.start } : { events: matches };
};

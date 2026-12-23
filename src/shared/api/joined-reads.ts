// One request for the reads of one calendar made at the same moment. On a refresh and after a change the screen, the
// reminders and the small windows each ask for their own days, and these mostly overlap
import { googleRequest } from "./bridge";
import { cacheKey } from "./cache";
import type { Page } from "./pages";
import type { RawEvent } from "./google-events";
import { partOf } from "./saved-events";

type Query = Record<string, string>;
type Read = { query: Query; answer: (body: unknown) => void };

const waiting = new Map<string, Read[]>();
/** calendars whose joined answer filled its page and did not end there. Their reads go one by one: the 48 hours of the reminders do
 *  not wait for all the pages of a longer period */
const tooLong = new Set<string>();

/** the reads whose periods overlap or touch, together: nothing is asked for that nobody needs */
const joined = (reads: Read[]): Read[][] =>
  [...reads].sort((a, b) => a.query.timeMin.localeCompare(b.query.timeMin)).reduce<Read[][]>((groups, read) => {
    const last = groups.at(-1);
    if (last?.some(({ query }) => query.timeMax >= read.query.timeMin)) last.push(read);
    else groups.push([read]);
    return groups;
  }, []);

/** each read gets the events of its own days, as if it had asked alone, and saves them under its own period */
const send = (account: string, path: string, reads: Read[]): void => {
  const ask = (query: Query) => googleRequest<Page<RawEvent>>(account, "GET", path, query);
  const [{ query }] = reads;
  if (reads.length === 1) return reads[0].answer(ask(query));
  const whole = ask({ ...query, timeMax: reads.map((read) => read.query.timeMax).sort().at(-1) as string });
  reads.forEach((read) => read.answer(whole.then((body) => {
    if (!body.nextPageToken) return partOf(body, read.query);
    // Google may also end a page early, with any number of events: the next answer may be whole again
    if ((body.items?.length ?? 0) >= Number(query.maxResults)) tooLong.add(`${account}|${path}`);
    return ask(read.query);
  })));
};

export const readJoined = <T>(account: string, path: string, query: Query): Promise<T> => {
  if (!query.timeMin || tooLong.has(`${account}|${path}`)) return googleRequest<T>(account, "GET", path, query);
  const { timeMin: _, timeMax: __, ...rest } = query;
  const key = `${account}|${cacheKey(path, rest)}`;
  return new Promise<T>((answer) => {
    const reads = waiting.get(key) ?? [];
    reads.push({ query, answer: answer as Read["answer"] });
    if (reads.length > 1) return;
    waiting.set(key, reads);
    queueMicrotask(() => {
      waiting.delete(key);
      joined(reads).forEach((group) => send(account, path, group));
    });
  });
};

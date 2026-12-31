export type GoogleCall = { account: string; method: string; path: string; query?: [string, string][]; body?: unknown };

export type Scope = {
  account: string;
  calendars: Set<string>;
  guests: Set<string>;
  events: Set<string>;
  /** other test accounts of a check of two accounts, each with its own calendars */
  others?: Map<string, Set<string>>;
  /** calendars Google itself says the account may only read: a deletion there is asked for to be refused */
  readOnly?: Set<string>;
};

export const calendarOf = (path: string): string | undefined => {
  const found = /^\/calendar\/v3\/calendars\/([^/]+)\/events(?:\/|$)/.exec(path);
  return found ? decodeURIComponent(found[1]) : undefined;
};

/** the public holidays: nobody but Google can change them */
const HOLIDAYS = /#holiday@group\.v\.calendar\.google\.com$/;
const BASE = "https://fence.invalid";

/** event: the whole id; series: without the day of an occurrence */
type Write = { calendar: string; event?: string; series?: string; move: boolean };
const ID = /^\w+$/;
const isToBeRefused = (method: string, { calendar, event, move }: Write, { readOnly }: Scope): boolean =>
  method === "DELETE" && event !== undefined && !move && HOLIDAYS.test(calendar) && readOnly?.has(calendar) === true;

export const writeOf = (path: string): Write | undefined => {
  if (/[?#\\]/.test(path)) return undefined;
  const url = new URL(path, BASE);
  const found = url.origin === BASE && /^\/calendar\/v3\/calendars\/([^/]+)\/events(?:\/([^/]+)(\/move)?)?$/.exec(url.pathname);
  if (!found) return undefined;
  const [calendar, event] = [found[1], found[2] as string | undefined].map((part) => part && decodeURIComponent(part));
  if (event !== undefined && !ID.test(event)) return undefined;
  return { calendar: calendar as string, event, series: event?.split("_")[0], move: Boolean(found[3]) };
};

const strangers = (body: unknown, scope: Scope): string[] =>
  ((body as { attendees?: { email?: string }[] } | undefined)?.attendees ?? [])
    .map((a) => (a.email ?? "").toLowerCase())
    .filter((email) => email !== scope.account && !scope.guests.has(email));

const calendarsOf = (asked: string, { account, calendars, others = new Map<string, Set<string>>() }: Scope): Set<string> => {
  const own = asked.toLowerCase() === account ? calendars : others.get(asked.toLowerCase());
  if (!own) throw new Error(`live checks act only as ${[account, ...others.keys()].join(", ")}, not ${asked}`);
  return own;
};

export const fenced = (asked: GoogleCall, scope: Scope): GoogleCall => {
  const call = { ...asked, method: asked.method.toUpperCase() };
  const calendars = calendarsOf(call.account, scope);
  if (call.method === "GET") return call;
  const write = writeOf(call.path);
  const quiet = [...(call.query ?? []).filter(([key]) => key !== "sendUpdates"), ["sendUpdates", "none"] as [string, string]];
  if (write && isToBeRefused(call.method, write, scope)) return { ...call, query: quiet };
  if (!write || !calendars.has(write.calendar)) {
    throw new Error(`live checks write only to the test calendars: ${call.method} ${call.path}`);
  }
  // only a new event has no id yet
  const isNew = call.method === "POST" && write.event === undefined;
  if (!isNew && !scope.events.has(write.series ?? "")) {
    throw new Error(`live checks change only events this run created: ${call.method} ${call.path}`);
  }
  const destinations = (call.query ?? []).filter(([key]) => key === "destination").map(([, value]) => value);
  if (write.move && !(destinations.length === 1 && calendars.has(destinations[0]))) {
    throw new Error(`live checks move events only to the test calendars: ${destinations.join(", ") || "no destination"}`);
  }
  const outside = strangers(call.body, scope);
  if (outside.length) throw new Error(`live checks invite only allowed guests, not ${outside.join(", ")}`);
  return { ...call, query: quiet };
};

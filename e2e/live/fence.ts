export type GoogleCall = { account: string; method: string; path: string; query?: [string, string][]; body?: unknown };

export type Scope = { account: string; calendars: Set<string>; guests: Set<string>; events: Set<string> };

export const calendarOf = (path: string): string | undefined => {
  const found = /^\/calendar\/v3\/calendars\/([^/]+)\/events(?:\/|$)/.exec(path);
  return found ? decodeURIComponent(found[1]) : undefined;
};

const BASE = "https://fence.invalid";

const writeOf = (path: string): { calendar: string; event?: string; move: boolean } | undefined => {
  const url = new URL(path, BASE);
  const found = url.origin === BASE && /^\/calendar\/v3\/calendars\/([^/]+)\/events(?:\/([^/]+)(\/move)?)?$/.exec(url.pathname);
  if (!found) return undefined;
  const [, calendar, event, move] = found;
  return { calendar: decodeURIComponent(calendar), event: event === undefined ? undefined : decodeURIComponent(event).split("_")[0], move: Boolean(move) };
};

const strangers = (body: unknown, scope: Scope): string[] =>
  ((body as { attendees?: { email?: string }[] } | undefined)?.attendees ?? [])
    .map((a) => (a.email ?? "").toLowerCase())
    .filter((email) => email !== scope.account && !scope.guests.has(email));

export const fenced = (asked: GoogleCall, scope: Scope): GoogleCall => {
  const call = { ...asked, method: asked.method.toUpperCase() };
  if (call.account.toLowerCase() !== scope.account) throw new Error(`live checks act only as ${scope.account}, not ${call.account}`);
  if (call.method === "GET") return call;
  const write = writeOf(call.path);
  if (!write || !scope.calendars.has(write.calendar)) {
    throw new Error(`live checks write only to the test calendars: ${call.method} ${call.path}`);
  }
  if (write.event !== undefined && !scope.events.has(write.event)) {
    throw new Error(`live checks change only events this run created: ${call.method} ${call.path}`);
  }
  const destinations = (call.query ?? []).filter(([key]) => key === "destination").map(([, value]) => value);
  if (write.move && !(destinations.length === 1 && scope.calendars.has(destinations[0]))) {
    throw new Error(`live checks move events only to the test calendars: ${destinations.join(", ") || "no destination"}`);
  }
  const outside = strangers(call.body, scope);
  if (outside.length) throw new Error(`live checks invite only allowed guests, not ${outside.join(", ")}`);
  const query = (call.query ?? []).filter(([key]) => key !== "sendUpdates");
  return { ...call, query: [...query, ["sendUpdates", "none"]] };
};

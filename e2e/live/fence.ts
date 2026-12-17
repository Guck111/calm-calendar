export type GoogleCall = { account: string; method: string; path: string; query?: [string, string][]; body?: unknown };

export type Scope = { account: string; calendars: Set<string>; guests: Set<string>; events: Set<string> };

export const calendarOf = (path: string): string | undefined => {
  const found = /^\/calendar\/v3\/calendars\/([^/]+)\/events(?:\/|$)/.exec(path);
  return found ? decodeURIComponent(found[1]) : undefined;
};

const eventOf = (path: string): string | undefined => {
  const found = /^\/calendar\/v3\/calendars\/[^/]+\/events\/([^/]+)/.exec(path);
  return found ? decodeURIComponent(found[1]).split("_")[0] : undefined;
};

const strangers = (body: unknown, scope: Scope): string[] =>
  ((body as { attendees?: { email?: string }[] } | undefined)?.attendees ?? [])
    .map((a) => (a.email ?? "").toLowerCase())
    .filter((email) => email !== scope.account && !scope.guests.has(email));

export const fenced = (asked: GoogleCall, scope: Scope): GoogleCall => {
  const call = { ...asked, method: asked.method.toUpperCase() };
  if (call.account.toLowerCase() !== scope.account) throw new Error(`live checks act only as ${scope.account}, not ${call.account}`);
  if (call.method === "GET") return call;
  const path = new URL(call.path, "https://fence.invalid").pathname;
  const calendar = calendarOf(path);
  if (!calendar || !scope.calendars.has(calendar)) {
    throw new Error(`live checks write only to the test calendars: ${call.method} ${call.path}`);
  }
  const event = eventOf(path);
  if (event !== undefined && !scope.events.has(event)) {
    throw new Error(`live checks change only events this run created: ${call.method} ${call.path}`);
  }
  const destination = call.query?.find(([key]) => key === "destination")?.[1];
  if (/\/move$/.test(path) && !(destination && scope.calendars.has(destination))) {
    throw new Error(`live checks move events only to the test calendars: ${destination ?? "no destination"}`);
  }
  const outside = strangers(call.body, scope);
  if (outside.length) throw new Error(`live checks invite only allowed guests, not ${outside.join(", ")}`);
  const query = (call.query ?? []).filter(([key]) => key !== "sendUpdates");
  return { ...call, query: [...query, ["sendUpdates", "none"]] };
};

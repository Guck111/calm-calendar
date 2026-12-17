export type GoogleCall = { account: string; method: string; path: string; query?: [string, string][]; body?: unknown };

export type Scope = { account: string; calendars: Set<string>; guests: Set<string> };

export const calendarOf = (path: string): string | undefined => {
  const found = /^\/calendar\/v3\/calendars\/([^/]+)\/events(?:\/|$)/.exec(path);
  return found ? decodeURIComponent(found[1]) : undefined;
};

const strangers = (body: unknown, scope: Scope): string[] =>
  ((body as { attendees?: { email?: string }[] } | undefined)?.attendees ?? [])
    .map((a) => (a.email ?? "").toLowerCase())
    .filter((email) => email !== scope.account && !scope.guests.has(email));

export const fenced = (call: GoogleCall, scope: Scope): GoogleCall => {
  if (call.account.toLowerCase() !== scope.account) throw new Error(`live checks act only as ${scope.account}, not ${call.account}`);
  if (call.method === "GET") return call;
  const calendar = calendarOf(call.path);
  if (!calendar || !scope.calendars.has(calendar)) {
    throw new Error(`live checks write only to the test calendars: ${call.method} ${call.path}`);
  }
  const outside = strangers(call.body, scope);
  if (outside.length) throw new Error(`live checks invite only allowed guests, not ${outside.join(", ")}`);
  const query = (call.query ?? []).filter(([key]) => key !== "sendUpdates");
  return { ...call, query: [...query, ["sendUpdates", "none"]] };
};

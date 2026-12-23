// When people are busy, as Google Calendar tells it: only the stretches of time, never what the events are.
// Needs the optional "freebusy" feature of the account (calendar.events.freebusy).
import { googleRequest } from "./bridge";
import type { DateRange } from "@/shared/lib/date";
import type { Busy } from "@/shared/lib/find-time";

type RawBusy = { start: string; end: string };
type Response = { calendars?: Record<string, { busy?: RawBusy[]; errors?: unknown[] }> };

/** Busy time of each address in the range, asked as the given account. A person Google does not tell about
 *  is "unknown": never the same as free */
export const queryBusy = async (account: string, emails: string[], range: DateRange): Promise<Record<string, Busy>> => {
  if (!emails.length) return {};
  const response = await googleRequest<Response>(account, "POST", "/calendar/v3/freeBusy", undefined, {
    timeMin: range.start.toISOString(),
    timeMax: range.end.toISOString(),
    items: emails.map((id) => ({ id })),
  });
  // Google may answer with the address in another letter case
  const answers = new Map(Object.entries(response.calendars ?? {}).map(([id, c]) => [id.toLowerCase(), c] as const));
  return Object.fromEntries(
    emails.map((email): [string, Busy] => {
      const answer = answers.get(email.toLowerCase());
      if (!answer || answer.errors?.length) return [email, "unknown"];
      return [email, (answer.busy ?? []).map((b) => ({ start: new Date(b.start), end: new Date(b.end) }))];
    }),
  );
};

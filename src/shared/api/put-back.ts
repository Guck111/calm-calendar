// A save got no answer, and the person put a field it had sent back as it was. Whether Google has the sent value, the old
// one or one of somebody else is seen only there, and whose it is cannot be told: in doubt nothing is sent, and the person
// looks at the event anew.
import { unlessCancelled } from "./change-once";
import type { Write } from "./changes";
import { currentCalendar, getEvent } from "./event-requests";
import { changedFields, eventBody, type FullEvent, REMIND_IN_QUIET_KEY, TRAVEL_KEY } from "./google-events";
import { addressOf, guestsNowIn, keptInGoogle, openedGuests } from "./guest-lists";
import { notInGoogle } from "./repeated-save";
import { dayAlive } from "./series/opened-day";
import type { AppError, Attendee, EventDraft } from "./types";
import { t } from "@/shared/i18n";

type Body = Record<string, unknown>;
const GUESTS = "attendees";
const HIDDEN = "extendedProperties";

const parsed = (fields: Record<string, string> = {}): Body => Object.fromEntries(Object.entries(fields).map(([field, value]) => [field, JSON.parse(value) as unknown]));

/** the app's own hidden fields: one that is not there is the same as none or off */
const hiddenIn = (fields: Body, key: string): number =>
  Number((fields[HIDDEN] as FullEvent["extendedProperties"])?.private?.[key] ?? 0);

/** the guests the lost save added or took out: Google has each of them as the form has */
const hasGuestsOf = (event: FullEvent, draft: EventDraft, { sent, asked }: { sent: Body; asked: Body }): boolean => {
  const addresses = (guests: unknown) => new Set((guests as Attendee[] | undefined ?? []).map(addressOf));
  const [before, then, now] = [openedGuests(draft), sent[GUESTS], asked[GUESTS]].map(addresses);
  const merged = addresses(guestsNowIn(draft, keptInGoogle(draft, asked, event.attendees), event.attendees)[GUESTS]);
  return [...before, ...then].every((address) => before.has(address) === then.has(address) || merged.has(address) === now.has(address));
};

/** Google gives a text as it was typed, the form has it without the spaces around */
const trimmed = (event: FullEvent): FullEvent => ({
  ...event, summary: event.summary?.trim(), location: event.location?.trim(), description: event.description?.trim(),
});

/** @throws when a field put back since a save without an answer is not in Google as the form was opened */
export const unlessPutBack = async ({ look }: Write, draft: EventDraft): Promise<void> => {
  if (!draft.id || !draft.unanswered) return;
  const sent = parsed(draft.unanswered);
  const asked = eventBody(draft);
  const changed = changedFields(asked, draft.baseline);
  const opened: Body = { recurrence: [], ...parsed(draft.baseline) };
  const guestsDiffer = GUESTS in sent && JSON.stringify(asked[GUESTS]) !== draft.unanswered[GUESTS];
  const hidden = [TRAVEL_KEY, REMIND_IN_QUIET_KEY].filter((key) => hiddenIn(sent, key) !== hiddenIn(opened, key) && hiddenIn(asked, key) === hiddenIn(opened, key));
  const back = Object.keys(sent).filter((field) => field !== GUESTS && field !== HIDDEN && !(field in changed));
  if (!guestsDiffer && !hidden.length && !back.length) return;

  const calendarId = await currentCalendar(draft);
  const found = look(calendarId);
  const read = getEvent(calendarId, draft.id);
  const event = unlessCancelled(await (draft.recurringEventId ? dayAlive(read) : read));
  const isAsOpened =
    Object.keys(notInGoogle(trimmed(event), Object.fromEntries(back.map((field) => [field, opened[field] ?? null])))).length === 0 &&
    hidden.every((key) => hiddenIn(event, key) === hiddenIn(opened, key)) &&
    (!guestsDiffer || hasGuestsOf(event, draft, { sent, asked }));
  if (isAsOpened) return;
  // the next form is to open with what Google has
  found(event);
  throw { kind: "series_changed", message: t.errors.putBackUnsure } satisfies AppError;
};

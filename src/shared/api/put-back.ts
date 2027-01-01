// A save got no answer, and the person put a field it had sent back as it was. Whether Google has the sent value, the old
// one or one of somebody else is seen only there, and whose it is cannot be told: in doubt nothing is sent, and the person
// looks at the event anew.
import { unlessCancelled } from "./change-once";
import type { Write } from "./changes";
import { currentCalendar, getEvent } from "./event-requests";
import { changedFields, cleanAttachment, eventBody, type FullEvent, REMIND_IN_QUIET_KEY, TRAVEL_KEY } from "./google-events";
import { addressOf, guestsNowIn, keptInGoogle, openedGuests } from "./guest-lists";
import { notInGoogle } from "./repeated-save";
import { dayAlive } from "./series/opened-day";
import { openedDayNow } from "./series/read";
import type { AppError, Attendee, EventDraft, EventTime } from "./types";
import { t } from "@/shared/i18n";

type Body = Record<string, unknown>;
const GUESTS = "attendees";
const HIDDEN = "extendedProperties";

/** an empty text: the form has sent the field, and the event had none of it */
const parsed = (fields: Record<string, string> = {}): Body => Object.fromEntries(Object.entries(fields).map(([field, value]) => [field, JSON.parse(value || "null") as unknown]));

/** the app's own hidden fields: one that is not there is the same as none or off */
const hiddenIn = (fields: Body, key: string): number =>
  Number((fields[HIDDEN] as FullEvent["extendedProperties"])?.private?.[key] ?? 0);

/** the guests the lost save added or took out: Google has each of them as the form has */
const hasGuestsOf = (event: FullEvent, draft: EventDraft, { sent, asked }: { sent: Body; asked: Body }): boolean => {
  const addresses = (guests: unknown) => new Set((guests as Attendee[]).map(addressOf));
  const [before, then, now] = [openedGuests(draft), sent[GUESTS], asked[GUESTS]].map(addresses);
  const merged = addresses(guestsNowIn(draft, keptInGoogle(draft, asked, event.attendees), event.attendees)[GUESTS]);
  return [...before, ...then].every((address) => before.has(address) === then.has(address) || merged.has(address) === now.has(address));
};

/** The event as the form has it: texts without the spaces around, a time without a zone in the one the form took for it */
const asInForm = (event: FullEvent, opened: Body): FullEvent => {
  const inZone = (bound: "start" | "end"): EventTime => ({ timeZone: (opened[bound] as EventTime | undefined)?.timeZone, ...event[bound] });
  return { ...event, summary: event.summary?.trim(), location: event.location?.trim(), description: event.description?.trim(), start: inZone("start"), end: inZone("end") };
};

/** @throws when a field put back since a save without an answer is not in Google as the form was opened */
export const unlessPutBack = async (write: Write, draft: EventDraft): Promise<void> => {
  const sent = parsed(draft.unanswered);
  const asked = eventBody(draft);
  const changed = changedFields(asked, draft.baseline);
  // files that are not among the changed fields are the ones the form was opened with
  const opened: Body = { recurrence: [], attachments: draft.attachments?.map(cleanAttachment), ...parsed(draft.baseline) };
  const guestsDiffer = GUESTS in sent && JSON.stringify(asked[GUESTS]) !== JSON.stringify(sent[GUESTS]);
  const hidden = [TRAVEL_KEY, REMIND_IN_QUIET_KEY].filter((key) => HIDDEN in sent && hiddenIn(sent, key) !== hiddenIn(opened, key) && hiddenIn(asked, key) === hiddenIn(opened, key));
  const back = Object.keys(sent).filter((field) => field !== GUESTS && field !== HIDDEN && !(field in changed));
  if (!guestsDiffer && !hidden.length && !back.length) return;

  const calendarId = await currentCalendar(draft);
  const found = write.look(calendarId);
  const read = getEvent(calendarId, (await openedDayNow(draft))?.id ?? (draft.id as string));
  const event = unlessCancelled(write, calendarId, await (draft.recurringEventId ? dayAlive(read) : read));
  const isAsOpened =
    Object.keys(notInGoogle(asInForm(event, opened), Object.fromEntries(back.map((field) => [field, opened[field] ?? null])))).length === 0 &&
    hidden.every((key) => hiddenIn(event, key) === hiddenIn(opened, key)) &&
    (!guestsDiffer || hasGuestsOf(event, draft, { sent, asked }));
  if (isAsOpened) return;
  // the next form is to open with what Google has
  found(event);
  throw { kind: "series_changed", message: t.errors.putBackUnsure } satisfies AppError;
};

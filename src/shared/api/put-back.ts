// A save got no answer, and the person put a field it had sent back as it was. Whether Google has the sent value, the old
// one or one of somebody else is seen only there, and whose it is cannot be told: in doubt nothing is sent, and the person
// looks at the event anew.
import { unlessCancelled } from "./change-once";
import type { Write } from "./changes";
import { currentCalendar, getEvent } from "./event-requests";
import { changedFields, cleanAttachment, eventBody, type FullEvent, REMIND_IN_QUIET_KEY, TRAVEL_KEY } from "./google-events";
import { addressOf, openedGuests } from "./guest-lists";
import { isSameTime, notInGoogle } from "./repeated-save";
import { openedDayNow } from "./series/read";
import type { AppError, Attendee, EventDraft, EventTime } from "./types";
import { t } from "@/shared/i18n";

type Body = Record<string, unknown>;
const GUESTS = "attendees";
const HIDDEN = "extendedProperties";

/** an empty text: the form has sent the field, and the event had none of it */
const parsed = (fields: Record<string, string> = {}): Body => Object.fromEntries(Object.entries(fields).map(([field, value]) => [field, JSON.parse(value || "null") as unknown]));

const isSame = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** the app's own hidden fields: one that is not there is the same as none or off */
const hiddenIn = (fields: Body, key: string): number =>
  Number((fields[HIDDEN] as FullEvent["extendedProperties"])?.private?.[key] ?? 0);

/** The guests the lost save added, took out or made optional, and the form has again as it was opened */
const guestsBack = (opened: Attendee[], sent: Attendee[], asked: Attendee[]): Attendee[] =>
  [...opened, ...sent].filter((a) => isOptionalIn(opened, a) !== isOptionalIn(sent, a) && isOptionalIn(opened, a) === isOptionalIn(asked, a));
/** undefined: not among the guests */
const isOptionalIn = (guests: Attendee[], guest: Attendee): boolean | undefined => {
  const found = guests.find((a) => addressOf(a) === addressOf(guest));
  return found && Boolean(found.optional);
};

const BOUNDS = ["start", "end"] as const;
/** The event as the form has it: texts without the spaces around, a time without a zone in the one the form took for it */
const asInForm = (event: FullEvent, opened: Body): FullEvent => {
  const inZone = (bound: (typeof BOUNDS)[number]): EventTime => ({ timeZone: (opened[bound] as EventTime).timeZone, ...event[bound] });
  return { ...event, summary: event.summary?.trim(), location: event.location?.trim(), description: event.description?.trim(), start: inZone("start"), end: inZone("end") };
};

/** @throws when a field put back since a save without an answer is not in Google as the form was opened */
export const unlessPutBack = async (write: Write, draft: EventDraft): Promise<void> => {
  const sent = parsed(draft.unanswered);
  const asked = eventBody(draft);
  const changed = changedFields(asked, draft.baseline);
  // files that are not among the changed fields are the ones the form was opened with
  const opened: Body = { recurrence: [], attachments: draft.attachments?.map(cleanAttachment), ...parsed(draft.baseline) };
  const guests = GUESTS in sent ? guestsBack(openedGuests(draft), sent[GUESTS] as Attendee[], asked[GUESTS] as Attendee[]) : [];
  const hidden = [TRAVEL_KEY, REMIND_IN_QUIET_KEY].filter((key) => HIDDEN in sent && hiddenIn(sent, key) !== hiddenIn(opened, key) && hiddenIn(asked, key) === hiddenIn(opened, key));
  // sent as a pair, but one of them may be put back alone
  const bounds = BOUNDS.filter((bound) => bound in sent && !isSame(sent[bound], opened[bound]) && isSame(asked[bound], opened[bound]));
  const back = Object.keys(sent).filter((field) => ![GUESTS, HIDDEN, ...BOUNDS].includes(field) && !(field in changed));
  if (!guests.length && !hidden.length && !bounds.length && !back.length) return;

  const calendarId = await currentCalendar(draft);
  const found = write.look(calendarId);
  const read = unlessCancelled(write, calendarId, await getEvent(calendarId, (await openedDayNow(draft))?.id ?? (draft.id as string)));
  const event = asInForm(read, opened);
  const isAsOpened =
    Object.keys(notInGoogle(event, Object.fromEntries(back.map((field) => [field, opened[field] ?? null])))).length === 0 &&
    bounds.every((bound) => isSameTime(opened[bound] as EventTime, event[bound])) &&
    hidden.every((key) => hiddenIn(event, key) === hiddenIn(opened, key)) &&
    guests.every((guest) => isOptionalIn(event.attendees ?? [], guest) === isOptionalIn(openedGuests(draft), guest));
  if (isAsOpened) return;
  // the next form is to open with what Google has
  found(read);
  throw { kind: "series_changed", message: t.errors.putBackUnsure } satisfies AppError;
};

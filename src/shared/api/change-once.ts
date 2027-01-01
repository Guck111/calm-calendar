// A change of one event, however many times it is asked for. Its answer may be lost after Google applied it: the next change
// of that event, from the form, by a drag or an answer to an invitation, reads it first and sends only what it lacks.
import { toAppError } from "./bridge";
import type { Write } from "./changes";
import { answerLost } from "./create-once";
import { getEvent, one } from "./event-requests";
import type { FullEvent } from "./google-events";
import { notInGoogle } from "./repeated-save";
import { seriesChanged } from "./series/opened-day";
import type { AppError } from "./types";
import { isUnanswered, noteUnanswered } from "./write-queue";
import { t } from "@/shared/i18n";

type Body = Record<string, unknown>;
/** known: the event, when it has just been read */
type Change = { calendarId: string; id: string; query?: Record<string, string>; body: Body; known?: FullEvent };

/** A cancelled one goes from the screen. It may be deleted, moved to another calendar, or a day whose series was moved */
export const unlessCancelled = ({ goes }: Write, calendarId: string, event: FullEvent): FullEvent => {
  if (event.status !== "cancelled") return event;
  goes({ calendarId, id: event.id });
  throw event.recurringEventId ? seriesChanged() : { kind: "deleted", message: t.errors.notInCalendar } satisfies AppError;
};

/** @param lacks the part of the body the event does not have */
export const changeOnce = async (write: Write, { calendarId, id, query, body, known }: Change, lacks: (event: FullEvent, body: Body) => Body = notInGoogle): Promise<FullEvent> => {
  const { send, look } = write;
  let left = body;
  if (isUnanswered(id)) {
    const found = look(calendarId);
    const event = unlessCancelled(write, calendarId, known ?? await getEvent(calendarId, id));
    left = lacks(event, body);
    if (!Object.keys(left).length) {
      found(event);
      return event;
    }
  }
  try {
    return await send<FullEvent>(calendarId, "PATCH", one(id), query, left);
  } catch (e) {
    if (answerLost(toAppError(e))) noteUnanswered(calendarId, id);
    throw e;
  }
};

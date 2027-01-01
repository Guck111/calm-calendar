// A change of one event, however many times it is asked for. Its answer may be lost after Google applied it: the next change
// of that event, from the form, by a drag or an answer to an invitation, reads it first and sends only what it lacks.
import { toAppError } from "./bridge";
import type { Write } from "./changes";
import { answerLost, CLEARED } from "./create-once";
import { getEvent, one } from "./event-requests";
import type { FullEvent } from "./google-events";
import { notInGoogle } from "./repeated-save";
import { isUnanswered, noteUnanswered } from "./write-queue";

type Body = Record<string, unknown>;
type Change = { calendarId: string; id: string; query?: Record<string, string>; body: Body };

/** @param lacks the part of the body the event does not have */
export const changeOnce = async ({ send, look }: Write, { calendarId, id, query, body }: Change, lacks: (event: FullEvent, body: Body) => Body = notInGoogle): Promise<FullEvent> => {
  let left = body;
  if (isUnanswered(calendarId, id)) {
    const found = look(calendarId);
    const event = await getEvent(calendarId, id);
    // Google is to refuse the change of a cancelled one
    if (event.status !== "cancelled") left = lacks(event, body);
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

/** What the form asks for: the fields changed in it and those a save without an answer sent, also when they are again as
 *  they were. A call and a repeat taken back are not in the body */
// Stryker disable next-line ArrayDeclaration: no field of the request has the name Stryker puts in
export const withUnanswered = (body: Body, changed: Body, fields: string[] = []): Body => ({
  ...Object.fromEntries(fields.flatMap((field) => {
    if (field in body) return [[field, body[field]]];
    if (field === "conferenceData") return [[field, null]];
    return field in CLEARED ? [[field, CLEARED[field]]] : [];
  })),
  ...changed,
});

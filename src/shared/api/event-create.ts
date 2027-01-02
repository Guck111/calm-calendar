// A new event from the form. The one an earlier try may have made is continued or taken back, so there are never two.
import { t } from "@/shared/i18n";
import { isRemoved } from "./active-account";
import { overLimit, toAppError } from "./bridge";
import type { Write } from "./changes";
import { answerLost, createOnce, newCreation, removeCreated, type Send, triedOnce, withProgress } from "./create-once";
import { notify } from "./event-requests";
import type { FullEvent } from "./google-events";
import { splitRef } from "./ref";
import { notInGoogle } from "./repeated-save";
import type { Creation, EventDraft } from "./types";

/** The event the earlier try may have made cannot be taken back once its account is signed out. With an expired sign-in
 *  it waits for the new one: otherwise there would be two */
const takeBack = async (send: Send, earlier: Creation, query?: Record<string, string>): Promise<void> => {
  const { account } = splitRef(earlier.calendarId);
  try {
    await removeCreated(send, earlier, query);
  } catch (e) {
    if (isRemoved(account)) return;
    const { kind, message } = toAppError(e);
    // the calendar chosen now may be of an account that is signed in
    throw kind === "not_signed_in" ? withProgress(e, {}, t.errors.copySeriesChanged(account, message)) : e;
  }
};

/** @returns the event as it is now and what the next save has to know about it */
export const createFromDraft = async (
  { send, look }: Write,
  draft: EventDraft,
  calendarId: string,
  body: Record<string, unknown>,
  query?: Record<string, string>,
): Promise<{ now: Creation; creation: Creation }> => {
  const earlier = draft.creation;
  const creation = earlier?.calendarId === calendarId ? earlier : newCreation(calendarId);
  if (earlier && earlier !== creation) await takeBack(send, earlier, notify(draft));
  const after = triedOnce(creation, body);
  // a new series out of an old one takes answers, a call and the guests' rights along, and these are to be as they are now
  const lacks = draft.recurringEventId ? (_: FullEvent, correction: Record<string, unknown>) => correction : notInGoogle;
  try {
    return { now: { ...after, id: await createOnce(send, creation, body, query, { look: () => look(calendarId), lacks }) }, creation: after };
  } catch (e) {
    const error = toAppError(e);
    // too many requests is a refusal: nothing was made
    throw answerLost(error) && !overLimit(error) ? withProgress(e, { creation: { ...after, ...error.draft?.creation, tried: after.tried } }) : e;
  }
};

import { toAppError } from "./bridge";
import { saveEvent } from "./event-save";
import type { EventDraft } from "./types";

/** show: the calendars are read again, also when the answer is lost and the event may be in Google */
export const createAndShow = async (draft: EventDraft, show: () => void): Promise<void> => {
  try {
    await saveEvent(draft);
  } catch (e) {
    if (toAppError(e).draft) show();
    throw e;
  }
  show();
};

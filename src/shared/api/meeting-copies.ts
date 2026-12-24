// The copies of a meeting in the calendars of the other accounts, changed and deleted together with it.
import type { Send } from "./create-once";
import { currentCalendar, one } from "./event-requests";
import { REMIND_IN_QUIET_KEY, savedInQuiet } from "./google-events";
import { splitRef } from "./ref";
import { openedDayNow } from "./series/read";
import type { AppError, EventDraft, MeetingCopy, Scope } from "./types";
import { afterEarlierWritesOf } from "./write-queue";

/** copies of a meeting the changed Do not disturb mark did not reach: their accounts and the error of each copy */
export type CopyNotMarked = { account: string; error: AppError };

/** A changed Do not disturb mark goes to the copies of the meeting in other accounts too, the ones that can be
 *  changed: any marked copy reminds. "This and following" from the first occurrence marks the whole series of a
 *  copy. The mark is private: guests get no email. A copy that fails does not stop the others */
export const markCopies = async (send: Send, draft: EventDraft, scope: Scope): Promise<CopyNotMarked[] | undefined> => {
  if (draft.remindInQuiet === undefined || draft.remindInQuiet === savedInQuiet(draft)) return undefined;
  const body = { extendedProperties: { private: { [REMIND_IN_QUIET_KEY]: draft.remindInQuiet ? "1" : "0" } } };
  const copies = (draft.alsoIn ?? []).filter((c) => !c.readOnly);
  const settled = await Promise.allSettled(
    copies.map((c) => afterEarlierWritesOf(c, async () => {
      const id = scope === "following" ? (c.recurringEventId ?? c.id) : ((await openedDayNow(copyDraft(draft, c)))?.id ?? c.id);
      return send(await currentCalendar(c), "PATCH", one(id), { sendUpdates: "none" }, body);
    })),
  );
  const failed = copies.flatMap((c, i) => {
    const r = settled[i];
    return r.status === "rejected" ? [{ account: splitRef(c.calendarId).account, error: r.reason as AppError }] : [];
  });
  return failed.length ? failed : undefined;
};

/** copies of a meeting deleted together with it: those in the other accounts' own calendars */
export const deletedCopies = (draft: EventDraft): MeetingCopy[] => draft.alsoIn?.filter((c) => c.own) ?? [];

export const copyDraft = (draft: EventDraft, { calendarId, id, recurringEventId }: MeetingCopy): EventDraft => ({
  ...draft,
  calendarId,
  originalCalendarId: calendarId,
  movingTo: undefined,
  id,
  recurringEventId,
});

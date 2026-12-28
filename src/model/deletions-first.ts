// A save of a series sends the deletions of its days that still wait first. Google gives the days of a series moved to
// another time new ids, so a deletion that comes later finds nothing to delete, and the day is back.
import { attach } from "effector";
import { instant } from "@/shared/api/google-events";
import { saveEditedEvent, sendsNothing } from "@/shared/api/event-save";
import { sameCalendar } from "@/shared/api/ref";
import type { AppError, EventDraft, Scope } from "@/shared/api/types";
import { deleteFx, deletionKey, saveFx } from "./editor";
import { $waitingDeletions, deletesFrom, takesAlong } from "./undo";

type Change = { draft: EventDraft; scope: Scope };
type Asked = { series: EventDraft; sent: string[] };
/** The earliest "this and following" goes first: it settles the later days. One that would take the day being saved is
 *  not sent */
const nextDeletionFx = attach({
  source: $waitingDeletions,
  effect: (waiting, { series, sent }: Asked): Change | undefined => {
    const ofSeries = waiting.filter((c) => deletesFrom(c, series) && !sent.includes(deletionKey(c)) && !takesAlong(c, series));
    const from = ({ draft }: Change) => Number(instant(draft.originalStart, draft.timeZone));
    return ofSeries.filter(({ scope }) => scope === "following").sort((a, b) => from(a) - from(b))[0] ?? ofSeries[0];
  },
});

const sendDeletionsOf = async (series: EventDraft): Promise<void> => {
  const calendarId = series.originalCalendarId ?? series.calendarId;
  // Stryker disable next-line ArrayDeclaration: the text Stryker puts in is the key of no deletion
  const sent: string[] = [];
  for (let next = await nextDeletionFx({ series, sent }); next; next = await nextDeletionFx({ series, sent })) {
    sent.push(deletionKey(next));
    try {
      await deleteFx({ ...next, beforeSave: true });
    } catch (e) {
      // only a copy of the meeting in another calendar still waits: it does not hold this series back
      const { notDeletedIn } = e as AppError;
      if (!notDeletedIn || notDeletedIn.some((failed) => sameCalendar(failed, calendarId))) throw e;
    }
  }
};

saveFx.use(async ({ draft, scope }) => {
  if (draft.recurringEventId && scope === "following" && !sendsNothing(draft, scope)) await sendDeletionsOf(draft);
  return saveEditedEvent(draft, scope);
});

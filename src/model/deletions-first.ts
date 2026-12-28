// A save of a series sends the deletions of its days that still wait first. Google gives the days of a series moved to
// another time new ids, so a deletion that comes later finds nothing to delete, and the day is back.
import { attach } from "effector";
import { saveEditedEvent, sendsNothing } from "@/shared/api/event-save";
import { sameCalendar } from "@/shared/api/ref";
import type { AppError, EventDraft } from "@/shared/api/types";
import { deleteFx, deletionKey, saveFx } from "./editor";
import { $waitingDeletions, takesAlong } from "./undo";

const calendarOf = (draft: EventDraft): string => draft.originalCalendarId ?? draft.calendarId;

type Asked = { series: EventDraft; sent: string[] };
/** "this and following" goes first: it settles the later days. One that would take the day being saved is not sent */
const nextDeletionFx = attach({
  source: $waitingDeletions,
  effect: (waiting, { series, sent }: Asked) => {
    const ofSeries = waiting.filter((c) =>
      c.draft.recurringEventId === series.recurringEventId && sameCalendar(calendarOf(c.draft), calendarOf(series)) && !sent.includes(deletionKey(c)) && !takesAlong(c, series));
    return ofSeries.find(({ scope }) => scope === "following") ?? ofSeries[0];
  },
});

const sendDeletionsOf = async (series: EventDraft): Promise<void> => {
  // Stryker disable next-line ArrayDeclaration: the text Stryker puts in is the key of no deletion
  const sent: string[] = [];
  for (let next = await nextDeletionFx({ series, sent }); next; next = await nextDeletionFx({ series, sent })) {
    sent.push(deletionKey(next));
    try {
      await deleteFx(next);
    } catch (e) {
      // the day itself is deleted: only its copy in another account still waits, which does not hold the series back
      if (!(e as AppError).account) throw e;
    }
  }
};

saveFx.use(async ({ draft, scope }) => {
  if (draft.recurringEventId && scope === "following" && !sendsNothing(draft, scope)) await sendDeletionsOf(draft);
  return saveEditedEvent(draft, scope);
});

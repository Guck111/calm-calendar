// How a deletion ended, in words
import type { From } from "@/shared/api/changes";
import { splitRef } from "@/shared/api/ref";
import { t } from "@/shared/i18n";
import { formatTime, formatWeekdayAndDateShort, fromDateKey } from "@/shared/lib/date";
import { titleOf } from "@/shared/lib/title";
import type { Deletion } from "./deletion";

const inWords = (from: From): string =>
  ("day" in from ? `${formatWeekdayAndDateShort(fromDateKey(from.day))}, ${t.common.allDay}` : `${formatWeekdayAndDateShort(new Date(from.at))}, ${formatTime(new Date(from.at))}`);

export type Ended = Deletion & { over: NonNullable<Deletion["over"]> };
export const overText = ({ before, copies, over }: Ended): string => {
  const title = titleOf(before);
  const accountsOf = (state: "done" | "needs_you") => copies.filter((copy) => copy.state === state).map(({ calendarId }) => splitRef(calendarId).account).join(", ");
  const when = inWords(over.to ?? before.from);
  const texts: Record<typeof over.why, () => string> = {
    series: () => t.errors.deleteDroppedAsSeries(title),
    single: () => t.errors.deleteDroppedAsSingle(title),
    changed: () => t.errors.deleteDroppedAsChanged(title),
    calendar: () => t.errors.deleteDroppedToCalendar(title),
    moved: () => t.errors.deleteDroppedAsMoved(title, when),
    partly: () => t.errors.deletedInPart(title, accountsOf("done"), accountsOf("needs_you")),
    rescheduled: () => t.errors.deletedThoughMoved(title, when),
  };
  return texts[over.why]();
};

// How a deletion ended, in words
import type { From } from "@/shared/api/changes";
import { splitRef } from "@/shared/api/ref";
import { t } from "@/shared/i18n";
import { formatTime, formatWeekdayAndDateShort, fromDateKey } from "@/shared/lib/date";
import { titleOf } from "@/shared/lib/title";
import type { Deletion } from "./deletion";

export const inWords = (from: From): string =>
  ("day" in from ? `${formatWeekdayAndDateShort(fromDateKey(from.day))}, ${t.common.allDay}` : `${formatWeekdayAndDateShort(new Date(from.at))}, ${formatTime(new Date(from.at))}`);

export type Ended = Deletion & { over: NonNullable<Deletion["over"]> };
export const overText = ({ before, copies, over }: Ended): string => {
  const title = titleOf(before);
  const accountsOf = (isDone: boolean) => copies.filter(({ state }) => (state === "done") === isDone).map(({ calendarId }) => splitRef(calendarId).account).join(", ");
  const when = inWords(over.to ?? before.from);
  const texts: Record<typeof over.why, () => string> = {
    series: () => t.errors.deleteDroppedAsSeries(title),
    single: () => t.errors.deleteDroppedAsSingle(title),
    changed: () => t.errors.deleteDroppedAsChanged(title),
    calendar: () => t.errors.deleteDroppedToCalendar(title),
    moved: () => t.errors.deleteDroppedAsMoved(title, when),
    partly: () => t.errors.deletedInPart(title, accountsOf(true), accountsOf(false)),
    rescheduled: () => t.errors.deletedThoughMoved(title, when),
  };
  const isAnother = over.why !== "partly" && over.why !== "rescheduled";
  return isAnother && copies.some(({ state }) => state === "done") ? t.errors.deletedNotEverywhere(title, accountsOf(true), accountsOf(false)) : texts[over.why]();
};

// The opened day of a series, changed or deleted in Google while its form was open.
import { toAppError } from "@/shared/api/bridge";
import { deletedBefore, getEvent } from "@/shared/api/event-requests";
import type { FullEvent } from "@/shared/api/google-events";
import type { AppError } from "@/shared/api/types";
import { t } from "@/shared/i18n";

export const seriesChanged = (): AppError => ({ kind: "series_changed", message: t.errors.seriesChanged });

/** What Google answers of a day of a series.
 *  @throws seriesChanged when the day is deleted or cancelled. 404 does not tell it: the calendar may be not seen any more */
export const dayAlive = async <E extends { status?: string } | null | undefined>(answer: Promise<E>): Promise<E> => {
  const day = await answer.catch((e: unknown) => {
    throw deletedBefore(toAppError(e)) ? seriesChanged() : e;
  });
  if (day?.status === "cancelled") throw seriesChanged();
  return day;
};

/** Google refuses a change by the old id of a day whose series was moved: 400, seen live, not documented. Such a day reads
 *  as cancelled; when it does not, or cannot be read, the refusal stays as it is */
export const changeDay = (calendarId: string, id: string, change: Promise<FullEvent>): Promise<FullEvent> =>
  dayAlive(change).catch(async (refusal: unknown) => {
    if (![400, 404].includes(toAppError(refusal).status ?? 0)) throw refusal;
    const failure = await dayAlive(getEvent(calendarId, id)).then(() => undefined, toAppError);
    throw failure?.kind === "series_changed" ? failure : refusal;
  });

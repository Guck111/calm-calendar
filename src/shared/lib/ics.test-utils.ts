// The events of an .ics file in a range, all the work at once: the app does it in portions (src/shared/api/feed-layout.ts)
import type { CalendarEvent } from "@/shared/api/types";
import type { DateRange } from "./date";
import { layOut, toEvents } from "./ics/expand";
import type { IcsCalendar } from "./ics/parse";
import type { Steps } from "./ics/rule-days";

export const expandIcs = (cal: IcsCalendar, range: DateRange, calendarId: string, account: string, steps?: Steps): CalendarEvent[] => {
  const work = layOut(cal, range, { steps });
  let portion = work.next();
  while (!portion.done) portion = work.next();
  return toEvents(calendarId, account, portion.value ?? []);
};

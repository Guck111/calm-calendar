// An event a save took to another calendar while its card, opened again before the answer came, still names the old one.
import { movedTo, type RawEvent, remindersOf, withRemindersOf } from "@/shared/api/google-events";
import type { CalendarEvent, EventDraft } from "@/shared/api/types";
import { $draft, $opened } from "./editor";
import { deleteKey, savedElsewhere } from "./events";

type Moved = { was: string; calendarId: string; raw: RawEvent };

const isOf = ({ was }: Moved, draft: EventDraft): boolean => deleteKey(draft.originalCalendarId as string, draft.id as string) === was;

/** its own reminders are gone with the move, unless the save could bring them again */
const arrived = ({ emailReminders: _, ...event }: CalendarEvent, calendarId: string, raw: RawEvent): CalendarEvent => ({ ...movedTo(event, calendarId), ...remindersOf(raw) });
$opened.on(savedElsewhere, (event, { was, calendarId, raw }) => (event?.key === was ? arrived(event, calendarId, raw) : event));

/** The form goes over to the new calendar. One with another calendar chosen in it keeps that: it is the form of this save,
 *  which hears of its reminders from the save itself, or one that is going to move the event again */
const inNewCalendar = (draft: EventDraft | null, moved: Moved) => {
  if (!draft || !isOf(moved, draft)) return draft;
  const { calendarId, raw } = moved;
  return draft.calendarId === draft.originalCalendarId
    ? { ...withRemindersOf(draft, raw), calendarId, originalCalendarId: calendarId }
    : { ...draft, originalCalendarId: calendarId };
};
$draft.on(savedElsewhere, inNewCalendar);

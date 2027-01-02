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

/** the form goes over to the new calendar, unless another one was chosen in it meanwhile */
const inNewCalendar = (draft: EventDraft | null, moved: Moved) =>
  draft && isOf(moved, draft)
    ? { ...withRemindersOf(draft, moved.raw), ...(draft.calendarId === draft.originalCalendarId ? { calendarId: moved.calendarId } : {}), originalCalendarId: moved.calendarId }
    : draft;
$draft.on(savedElsewhere, inNewCalendar);

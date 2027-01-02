// An event a save took to another calendar while its card, opened again before the answer came, still names the old one.
import { sample } from "effector";
import { movedTo, type RawEvent, remindersOf, withRemindersOf } from "@/shared/api/google-events";
import type { CalendarEvent, EventDraft } from "@/shared/api/types";
import { $draft, $isOfLastSave, $opened } from "./editor";
import { deleteKey, savedElsewhere } from "./events";

type Moved = { was: string; calendarId: string; raw: RawEvent };

const isOf = ({ was }: Moved, draft: EventDraft): boolean => deleteKey(draft.originalCalendarId as string, draft.id as string) === was;

/** its own reminders are gone with the move, unless the save could bring them again */
const arrived = ({ emailReminders: _, ...event }: CalendarEvent, calendarId: string, raw: RawEvent): CalendarEvent => ({ ...movedTo(event, calendarId), ...remindersOf(raw) });
$opened.on(savedElsewhere, (event, { was, calendarId, raw }) => (event?.key === was ? arrived(event, calendarId, raw) : event));

/** The form goes over to the new calendar, unless another one was chosen in it meanwhile. The form that is being saved hears
 *  of its reminders from the save itself */
const inNewCalendar = (draft: EventDraft | null, { moved, isOfLastSave }: { moved: Moved; isOfLastSave: boolean }) => {
  if (!draft || !isOf(moved, draft)) return draft;
  const { calendarId, raw } = moved;
  const form = isOfLastSave ? draft : withRemindersOf(draft, raw);
  return { ...form, ...(draft.calendarId === draft.originalCalendarId ? { calendarId } : {}), originalCalendarId: calendarId };
};
$draft.on(sample({ clock: savedElsewhere, source: $isOfLastSave, fn: (isOfLastSave, moved) => ({ moved, isOfLastSave }) }), inNewCalendar);

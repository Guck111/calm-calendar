// An event a save took to another calendar while its card, opened again before the answer came, still names the old one.
import { movedTo } from "@/shared/api/google-events";
import type { EventDraft } from "@/shared/api/types";
import { $draft, $opened } from "./editor";
import { deleteKey, savedElsewhere } from "./events";

type Moved = { was: string; calendarId: string };

const isOf = ({ was }: Moved, draft: EventDraft): boolean => deleteKey(draft.originalCalendarId as string, draft.id as string) === was;

$opened.on(savedElsewhere, (event, { was, calendarId }) => (event?.key === was ? movedTo(event, calendarId) : event));

/** the form goes over to the new calendar, unless another one was chosen in it meanwhile */
const inNewCalendar = (draft: EventDraft | null, moved: Moved) =>
  draft && isOf(moved, draft)
    ? { ...draft, ...(draft.calendarId === draft.originalCalendarId ? { calendarId: moved.calendarId } : {}), originalCalendarId: moved.calendarId }
    : draft;
$draft.on(savedElsewhere, inNewCalendar);

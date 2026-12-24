// An event a save took to another calendar while something else still names the old one: a deletion that waits for Google,
// or the card opened again before the answer came.
import { movedTo } from "@/shared/api/google-events";
import type { EventDraft } from "@/shared/api/types";
import { $draft, $opened, deletionKey, saveFx } from "./editor";
import { deleteKey, savedElsewhere } from "./events";

type Moved = { was: string; calendarId: string };

/** no answer to the move came: Google is asked for the event in both calendars */
export const maybeMoved = saveFx.fail.filterMap(({ params, error: { draft } }): Moved | undefined =>
  draft?.movingTo ? { was: deletionKey(params), calendarId: draft.movingTo } : undefined);

const calendarOf = (draft: EventDraft): string => draft.originalCalendarId ?? draft.calendarId;
const isOf = ({ was }: Moved, draft: EventDraft): boolean => deleteKey(calendarOf(draft), draft.id as string) === was;

$opened.on(savedElsewhere, (event, { was, calendarId }) => (event?.key === was ? movedTo(event, calendarId) : event));

/** the form goes over to the new calendar, unless another one was chosen in it meanwhile */
const inNewCalendar = (known: (calendarId: string) => Partial<EventDraft>) => (draft: EventDraft | null, moved: Moved) =>
  draft && isOf(moved, draft)
    ? { ...draft, ...(draft.calendarId === calendarOf(draft) ? { calendarId: moved.calendarId } : {}), ...known(moved.calendarId) }
    : draft;
$draft
  .on(savedElsewhere, inNewCalendar((originalCalendarId) => ({ originalCalendarId })))
  .on(maybeMoved, inNewCalendar((movingTo) => ({ movingTo })));

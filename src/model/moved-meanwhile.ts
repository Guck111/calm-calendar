// An event a save took to another calendar while the card opened again before the answer came
// still names the old one.
import { movedTo } from "@/shared/api/google-events";
import type { EventDraft } from "@/shared/api/types";
import { $draft, $opened, saveFx } from "./editor";
import { deleteKey, savedElsewhere } from "./events";

type Moved = { was: string; calendarId: string };

/** no answer to the move came: Google is asked for the event in both calendars */
const maybeMoved = saveFx.fail.filterMap(({ params, error: { draft } }): Moved | undefined =>
  draft?.movingTo ? { was: deleteKey(params.draft.originalCalendarId ?? params.draft.calendarId, params.draft.id as string), calendarId: draft.movingTo } : undefined);

const isOf = ({ was }: Moved, draft: EventDraft): boolean => deleteKey(draft.originalCalendarId as string, draft.id as string) === was;

$opened.on(savedElsewhere, (event, { was, calendarId }) => (event?.key === was ? movedTo(event, calendarId) : event));

/** the form goes over to the new calendar, unless another one was chosen in it meanwhile */
const inNewCalendar = (known: (calendarId: string) => Partial<EventDraft>) => (draft: EventDraft | null, moved: Moved) =>
  draft && isOf(moved, draft)
    ? { ...draft, ...(draft.calendarId === draft.originalCalendarId ? { calendarId: moved.calendarId } : {}), ...known(moved.calendarId) }
    : draft;
$draft
  .on(savedElsewhere, inNewCalendar((originalCalendarId) => ({ originalCalendarId })))
  .on(maybeMoved, inNewCalendar((movingTo) => ({ movingTo })));

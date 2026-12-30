import type { CalendarEvent, Scope } from "@/shared/api/types";
import { type Deletion, deletionOf } from "./deletion";
import { fromEvent } from "./event-draft";

/** the deletion of an event as the person chooses it on the screen */
export const deletionFor = (event: CalendarEvent, scope: Scope = "this", id = event.key): Deletion => deletionOf({ draft: fromEvent(event), scope }, id);

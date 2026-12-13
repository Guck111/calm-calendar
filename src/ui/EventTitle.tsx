import { isDeclined } from "../shared/api/calendar";
import type { CalendarEvent } from "../shared/api/types";

export const EventTitle = ({ event }: { event: CalendarEvent }) => (isDeclined(event) ? <s>{event.title}</s> : event.title);

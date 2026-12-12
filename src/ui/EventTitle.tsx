import { myResponse } from "../shared/api/calendar";
import type { CalendarEvent } from "../shared/api/types";

/** The title of an event in the calendar views: a meeting we declined is struck through */
export const EventTitle = ({ event }: { event: CalendarEvent }) =>
  myResponse(event) === "declined" ? <s>{event.title}</s> : event.title;

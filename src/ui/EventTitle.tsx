import { isDeclined } from "../shared/api/calendar";
import type { CalendarEvent } from "../shared/api/types";
import { t } from "../shared/i18n";

export const spokenTitle = (event: CalendarEvent) =>
  isDeclined(event) ? `${t.accounts.declined} ${event.title}` : event.title;

export const EventTitle = ({ event }: { event: CalendarEvent }) =>
  isDeclined(event) ? (
    <s>
      <span role="img" aria-label={t.accounts.declined} /> {event.title}
    </s>
  ) : (
    event.title
  );

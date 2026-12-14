import { isDeclined } from "../shared/api/calendar";
import type { CalendarEvent } from "../shared/api/types";
import { t } from "../shared/i18n";
import { titleOf } from "../shared/lib/title";

export const spokenTitle = (event: CalendarEvent) =>
  isDeclined(event) ? `${t.accounts.declined} ${titleOf(event)}` : titleOf(event);

export const EventTitle = ({ event }: { event: CalendarEvent }) =>
  isDeclined(event) ? (
    <s>
      <span role="img" aria-label={t.accounts.declined} /> {titleOf(event)}
    </s>
  ) : (
    titleOf(event)
  );

// The card of an event: what, when, where, with whom, and our answer to an invitation.
import { useUnit } from "effector-react";
import { $accounts } from "@/model/auth";
import { $calendarById, $writableCalendars } from "@/model/calendars";
import {
  $askScope,
  $busy,
  $deleteArmed,
  deleteClicked,
  duplicateClicked,
  editClicked,
  editorClosed,
  $editorError,
  rsvpClicked,
  sameSeries,
  $series,
} from "@/model/editor";
import { $conflicts } from "@/model/events";
import { copiesWith, declinedInAccount, isDeclined, myResponse, type ResponseStatus } from "@/shared/api/attendance";
import { knownZone } from "@/shared/api/event-time";
import { openExternal } from "@/shared/api/open";
import { readableWallInstant } from "@/shared/api/series/plan";
import type { Attendee, CalendarEvent, MeetingCopy } from "@/shared/api/types";
import { t } from "@/shared/i18n";
import { longestTravel } from "@/shared/lib/conflicts";
import { addDays, formatFullDate, formatSpan as travelSpan, formatTime, formatTimeRange, isSameDay, localTimeZone } from "@/shared/lib/date";
import { placeLink } from "@/shared/lib/maps";
import { eventPageInAccount, fileInAccount } from "@/shared/lib/meeting";
import { plainText } from "@/shared/lib/plain-text";
import { describeRule, parseRecurrence } from "@/shared/lib/rrule";
import { titleOf } from "@/shared/lib/title";
import { sameZone, wallClock, zoneLabel, zoneMoment } from "@/shared/lib/tz";
import { Button, cx } from "./Button";
import { CardKey } from "./CardKey";
import s from "./EventEditor.module.css";
import { Close, External, MapPin, Paperclip, Video, Warning } from "./icons";
import k from "./Key.module.css";
import { DeleteButton, ScopePrompt } from "./ScopePrompt";

const formatWhen = (e: CalendarEvent): string => {
  if (e.allDay) {
    const last = addDays(e.end, -1);
    return isSameDay(e.start, last)
      ? t.editor.allDayDate(formatFullDate(e.start))
      : `${formatFullDate(e.start)} — ${formatFullDate(last)}`;
  }
  return isSameDay(e.start, e.end)
    ? `${formatFullDate(e.start)}, ${formatTimeRange(e.start, e.end)}`
    : `${formatFullDate(e.start)}, ${formatTime(e.start)} — ${formatFullDate(e.end)}, ${formatTime(e.end)}`;
};

const GoogleLink = ({ event: { htmlLink, account } }: { event: CalendarEvent }) =>
  htmlLink ? (
    <Button variant="ghost" onClick={() => void openExternal(eventPageInAccount(htmlLink, account))} title={t.editor.openInGoogle}>
      <External /> {t.editor.inGoogle}
    </Button>
  ) : null;

/** "Every week, on Mon and Wed" for a series occurrence; while the rule is loading — just "recurring" */
const SeriesNote = ({ event }: { event: CalendarEvent }) => {
  const series = useUnit($series);
  const own = series && event.recurringEventId && sameSeries(series, { calendarId: event.calendarId, id: event.recurringEventId });
  const lines = own ? series.lines : null;
  // weekdays in the rule follow the event's time zone clock
  const zone = knownZone(event.originalStart?.timeZone) ?? (event.allDay ? undefined : event.timeZone);
  const start = readableWallInstant(event.originalStart, zone ?? localTimeZone()) ?? (zone ? wallClock(event.start, zone) : event.start);
  const text = lines?.length ? describeRule(parseRecurrence(lines, start, zone).rule, start) : t.editor.recurring;
  return <p className={s.note}>{text}</p>;
};

/** meeting location: on click — Google Maps in the browser (or the link itself, if the field is a link) */
const PlaceLink = ({ location }: { location: string }) => {
  const href = placeLink(location);
  if (!href) return <>{location}</>;
  return (
    <button type="button" className={s.file} onClick={() => void openExternal(href)} title={t.editor.openMap}>
      <MapPin /> {location}
    </button>
  );
};

/** "Overlaps with: Call 14:00–15:00 (work@company.com)" — an event from another account at the same time */
const ConflictNote = ({ event }: { event: CalendarEvent }) => {
  const conflicts = useUnit($conflicts).get(event.key);
  if (!conflicts?.length) return null;
  const list = conflicts
    .map((c) => `${titleOf(c)} ${formatTimeRange(c.start, c.end)} (${c.account})`)
    .join(", ");
  return (
    <p className={s.conflict}>
      <Warning /> {t.accounts.conflict(list)}
    </p>
  );
};

/** "9:00–10:00 (GMT−05:00) Eastern Time — New York" for an event in another time zone. One that ends in another zone than
 *  it starts, as a flight does, has a line for each end */
const ZoneNote = ({ event }: { event: CalendarEvent }) => {
  const zone = event.timeZone;
  if (event.allDay || !zone) return null;
  if (event.endTimeZone)
    return (
      <div className={s.note}>
        <div>{zoneMoment(event.start, zone)}</div>
        <div>{zoneMoment(event.end, event.endTimeZone)}</div>
      </div>
    );
  if (sameZone(zone, localTimeZone())) return null;
  const range = formatTimeRange(wallClock(event.start, zone), wallClock(event.end, zone));
  return (
    <p className={s.note}>
      {range} {zoneLabel(zone, event.start)}
    </p>
  );
};

const ANSWERS = ["accepted", "declined", "tentative"] as const;

/** "Going? Yes · No · Maybe" for someone else's meeting this account was invited to */
const RsvpButtons = ({
  response,
  busy,
  onAnswer,
}: {
  response: ResponseStatus;
  busy: boolean;
  onAnswer: (status: ResponseStatus) => void;
}) => {
  const label = { accepted: t.editor.rsvpYes, declined: t.editor.rsvpNo, tentative: t.editor.rsvpMaybe };
  return (
    <div className={s.rsvp} role="group" aria-label={t.editor.rsvpQuestion}>
      <span className={s.rsvpQuestion}>{t.editor.rsvpQuestion}</span>
      <div className={s.rsvpAnswers}>
        {ANSWERS.map((status) => (
          <button
            key={status}
            type="button"
            aria-pressed={response === status}
            className={cx(s.rsvpOption, response === status && cx(k.key, k.accentGlass, s.rsvpOn))}
            disabled={busy}
            onClick={() => response !== status && onAnswer(status)}
          >
            {label[status]}
          </button>
        ))}
      </div>
    </div>
  );
};

/** Event card: view only, edit by button */
export const EventDetails = ({ event, editable }: { event: CalendarEvent; editable: boolean }) => {
  const response = myResponse(event);
  const [byId, accounts, busy, error, ask, close, edit, remove, duplicate, writable, rsvp, armed] = useUnit([
    $calendarById,
    $accounts,
    $busy,
    $editorError,
    $askScope,
    editorClosed,
    editClicked,
    deleteClicked,
    duplicateClicked,
    $writableCalendars,
    rsvpClicked,
    $deleteArmed,
  ]);
  const calendar = byId.get(event.calendarId);
  const travel = longestTravel(event);
  const accountsOf = (copies: Pick<MeetingCopy, "calendarId">[]) =>
    [...new Set(copies.map(({ calendarId }) => byId.get(calendarId)?.account ?? calendarId))].join(", ");
  const declinedHere = declinedInAccount(event);
  const notDeclined = declinedHere ? copiesWith(event, "possible") : [];
  const declined =
    response !== "declined" && isDeclined(event) ? [...(declinedHere ? [event] : []), ...copiesWith(event, "declined")] : [];
  return (
    <>
      <div className={s.head}>
        <h2 id="event-title" className={s.viewTitle}>{titleOf(event)}</h2>
        <Button variant="ghost" icon onClick={() => close()} aria-label={t.common.close}>
          <Close />
        </Button>
      </div>
      <p id="event-when" className={s.when}>{formatWhen(event)}</p>
      <ZoneNote event={event} />
      {event.meeting && (
        <CardKey
          main
          join
          className={s.join}
          onClick={() => event.meeting && void openExternal(event.meeting.url)}
          title={t.meeting.joinTitle(event.meeting.provider)}
          autoFocus={!armed}
        >
          <Video /> {t.meeting.join}
          <span className={s.provider}>{event.meeting.provider}</span>
        </CardKey>
      )}
      {response && <RsvpButtons response={response} busy={busy} onAnswer={rsvp} />}
      <dl className={s.details}>
        <dt>{t.common.calendar}</dt>
        <dd>
          <i className={s.swatch} />
          {calendar?.name ?? event.calendarId}
          {accounts.length > 1 && !calendar?.feed && <span className={s.accountName}>{event.account}</span>}
        </dd>
        {event.alsoIn?.length ? (
          <dd className={s.alsoIn}>{t.accounts.alsoIn(accountsOf(event.alsoIn))}</dd>
        ) : null}
        {notDeclined.length > 0 && <dd className={s.alsoIn}>{t.accounts.notDeclinedIn(accountsOf(notDeclined))}</dd>}
        {declined.length > 0 && (
          <>
            <dt>{t.accounts.declined}</dt>
            <dd>
              <span className={s.accountName}>{accountsOf(declined)}</span>
            </dd>
          </>
        )}
        {travel.travelMinutes && !event.allDay ? (
          <>
            <dt>{t.editor.travel}</dt>
            <dd>
              <span className={s.travelTime}>{travelSpan(travel.travelMinutes)}</span>
              {travel.account !== event.account && <span className={s.accountName}>{travel.account}</span>}
            </dd>
          </>
        ) : null}
        {event.remindInQuiet && !event.allDay && (
          <>
            <dt>{t.remind.label}</dt>
            <dd>{t.remind.inQuiet}</dd>
          </>
        )}
        {event.location && (
          <>
            <dt>{t.common.location}</dt>
            <dd>
              <PlaceLink location={event.location} />
            </dd>
          </>
        )}
        {event.attendees?.length ? (
          <>
            <dt>{t.editor.guests}</dt>
            <dd>
              <GuestList guests={event.attendees} />
            </dd>
          </>
        ) : null}
        {event.attachments?.length ? (
          <>
            <dt>{t.editor.attachments}</dt>
            <dd>
              <ul className={s.files}>
                {event.attachments.map((a) => (
                  <li key={a.fileUrl}>
                    <button type="button" className={s.file} onClick={() => void openExternal(fileInAccount(a.fileUrl, event.account))} title={a.fileUrl}>
                      <Paperclip /> {a.title}
                    </button>
                  </li>
                ))}
              </ul>
            </dd>
          </>
        ) : null}
        {event.description && (
          <>
            <dt>{t.common.description}</dt>
            <dd className={s.description}>{plainText(event.description)}</dd>
          </>
        )}
      </dl>
      <ConflictNote event={event} />
      {event.recurring && <SeriesNote event={event} />}
      {!editable && <p className={s.note}>{t.editor.readOnly}</p>}
      {error && <p className={s.error} role="alert">{error}</p>}
      {ask === "delete" ? (
        <ScopePrompt kind="delete" />
      ) : calendar?.holiday ? null : (
        <div className={s.actions}>
          <GoogleLink event={event} />
          <div className={s.spacer} />
          {/* a copy can be made from someone else's calendar too: it goes into our own */}
          {writable.length > 0 && (
            <Button variant="ghost" onClick={() => duplicate()} disabled={busy}>
              {t.editor.duplicate}
            </Button>
          )}
          {editable && (
            <DeleteButton busy={busy} onConfirm={() => remove()} armed={armed} />
          )}
          {editable && (
            <CardKey main={!event.meeting} onClick={() => edit()} autoFocus={!event.meeting && !armed}>
              {t.editor.edit}
            </CardKey>
          )}
        </div>
      )}
    </>
  );
};

/** Guests in the card: "Anna — going", the organizer is marked */
const GuestList = ({ guests }: { guests: Attendee[] }) => (
  <ul className={s.guests} aria-label={t.editor.guests}>
    {guests.map((g) => (
      <li key={g.email} className={cx(s.guest, g.responseStatus === "declined" && s.declined)}>
        <span className={s.guestName} title={g.email}>
          {g.displayName || g.email}
        </span>
        <small>{g.organizer ? t.editor.organizer : g.responseStatus && t.editor.guestStatus[g.responseStatus]}</small>
      </li>
    ))}
  </ul>
);

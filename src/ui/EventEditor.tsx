import { useUnit } from "effector-react";
import { t } from "../shared/i18n";
import { titleOf } from "../shared/lib/title";
import { useEffect, useState, type CSSProperties, type SubmitEvent, type MouseEvent, type ReactNode } from "react";
import { $calendarById, $writableCalendars } from "../model/calendars";
import { $conflicts } from "../model/events";
import {
  $askScope,
  $busy,
  $deleteArmed,
  $draft,
  $editorError,
  $mode,
  $onlyThisOccurrence,
  $opened,
  $recurrenceEdited,
  $series,
  $sharedOccurrence,
  deleteClicked,
  draftChanged,
  duplicateClicked,
  editCancelled,
  rsvpClicked,
  editClicked,
  editorClosed,
  scopeCancelled,
  remindInQuietChange,
  sameSeries,
  scopeChosen,
} from "../model/editor";
import { openExternal } from "../shared/api/open";
import { longestTravel } from "../shared/lib/conflicts";
import { placeLink } from "../shared/lib/maps";
import { copiesWith, declinedInAccount, draftZone, hasGuests, isDeclined, myResponse, readableWallInstant, type ResponseStatus } from "../shared/api/calendar";
import { knownZone } from "../shared/api/event-time";
import { DEMO } from "../shared/api/demo";
import type { Attachment, Attendee, Calendar, CalendarEvent, EventDraft, MeetingCopy } from "../shared/api/types";
import { addDays, formatSpan as travelSpan, formatFullDate, formatShortDate, formatTime, isSameDay, localTimeZone } from "../shared/lib/date";
import { fromZoned, wallClock, zoneLabel } from "../shared/lib/tz";
import { TimeZoneSelect } from "./TimeZoneSelect";
import { describeRule, parseRecurrence } from "../shared/lib/rrule";
import { RepeatField } from "./RepeatField";
import { ReminderField } from "./ReminderField";
import { MAX_REMINDERS } from "../shared/lib/reminder-options";
import { Button, cx } from "./Button";
import { CardKey } from "./CardKey";
import { ChevronRight, Close, External, MapPin, Paperclip, Video, Warning } from "./icons";
import { MAX_ATTACHMENTS, parseDriveLink } from "../shared/lib/attachments";
import { eventPageInAccount, fileInAccount } from "../shared/lib/meeting";
import { $accounts, $demo, hasFeature } from "../model/auth";
import {
  $askShare,
  $uploadError,
  $uploading,
  attachmentRemoved,
  saveRequested,
  shareAnswered,
  shareCancelled,
  uploadClicked,
} from "../model/upload";
import { splitRef } from "../shared/api/calendar";
import { GiveAccess } from "./GiveAccess";
import { FindTime, GuestBusy } from "./FindTime";
import { COLOR_IDS, EVENT_COLORS, eventColor } from "../shared/lib/colors";
import c from "./Check.module.css";
import k from "./Key.module.css";
import s from "./EventEditor.module.css";
import { plainText } from "../shared/lib/plain-text";
import { useBeside } from "./useBeside";
import { DateField } from "./DateField";
import { TimeField } from "./TimeField";

const formatWhen = (e: CalendarEvent): string => {
  if (e.allDay) {
    const last = addDays(e.end, -1);
    return isSameDay(e.start, last)
      ? t.editor.allDayDate(formatFullDate(e.start))
      : `${formatFullDate(e.start)} — ${formatFullDate(last)}`;
  }
  return isSameDay(e.start, e.end)
    ? `${formatFullDate(e.start)}, ${formatTime(e.start)}–${formatTime(e.end)}`
    : `${formatFullDate(e.start)}, ${formatTime(e.start)} — ${formatFullDate(e.end)}, ${formatTime(e.end)}`;
};


type DeleteProps = {
  busy: boolean;
  onConfirm: () => void;
  /** opened with the Delete key: the button is focused, Enter deletes */
  armed?: boolean;
};

/** Deletes with one press: instead of "Really delete?" there is "Undo" after deletion (model/undo.ts).
 *  For a series occurrence, first the question "only this or this and following" */
const DeleteButton = ({ busy, onConfirm, armed = false }: DeleteProps) => (
  <Button danger variant="ghost" disabled={busy} autoFocus={armed} onClick={onConfirm}>
    {t.editor.delete}
  </Button>
);

const GoogleLink = ({ event: { htmlLink, account } }: { event: CalendarEvent }) =>
  htmlLink ? (
    <Button variant="ghost" onClick={() => void openExternal(eventPageInAccount(htmlLink, account))} title={t.editor.openInGoogle}>
      <External /> {t.editor.inGoogle}
    </Button>
  ) : null;

const fieldsAreValid = (e: MouseEvent<HTMLButtonElement>) => (e.currentTarget.form as HTMLFormElement).reportValidity();

/** Question before saving or deleting a series occurrence */
const ScopePrompt = ({ kind }: { kind: "save" | "delete" }) => {
  const [busy, edited, onlyThisShared, shared, choose, cancel] = useUnit([
    $busy,
    $recurrenceEdited,
    $onlyThisOccurrence,
    $sharedOccurrence,
    scopeChosen,
    scopeCancelled,
  ]);
  const onlyThis = kind === "save" && onlyThisShared;
  // a new rule can only start from this occurrence
  const onlyFollowing = kind === "save" && edited && !onlyThis;
  const title = kind === "save" ? t.scope.saveTitle : t.scope.deleteTitle;
  return (
    <div className={s.scope} role="group" aria-label={title}>
      <p className={s.scopeTitle}>{title}</p>
      {onlyFollowing && <p className={s.note}>{t.scope.ruleChanged}</p>}
      {onlyThis && shared === "later" && <p className={s.note}>{t.scope.sharedSeries}</p>}
      <div className={s.actions}>
        <div className={s.spacer} />
        <Button variant="ghost" onClick={() => cancel()} disabled={busy}>
          {t.common.cancel}
        </Button>
        {kind === "delete" ? (
          // both choices of a deletion are red, without fill: red text on a colored key is unreadable
          <>
            <Button danger onClick={() => choose("this")} disabled={busy} autoFocus>
              {t.scope.this}
            </Button>
            <Button danger onClick={() => choose("following")} disabled={busy}>
              {t.scope.following}
            </Button>
          </>
        ) : (
          <>
            {!onlyFollowing && (
              <CardKey main onClick={(e) => fieldsAreValid(e) && choose("this")} disabled={busy} autoFocus>
                {t.scope.this}
              </CardKey>
            )}
            {!onlyThis && (
              <CardKey
                main={onlyFollowing}
                onClick={(e) => fieldsAreValid(e) && choose("following")}
                disabled={busy}
                autoFocus={onlyFollowing}
              >
                {t.scope.following}
              </CardKey>
            )}
          </>
        )}
      </div>
    </div>
  );
};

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
    .map((c) => `${titleOf(c)} ${formatTime(c.start)}–${formatTime(c.end)} (${c.account})`)
    .join(", ");
  return (
    <p className={s.conflict}>
      <Warning /> {t.accounts.conflict(list)}
    </p>
  );
};

/** "9:00–10:00 (GMT−05:00) Eastern Time — New York" for an event in another time zone */
const ZoneNote = ({ event }: { event: CalendarEvent }) => {
  const zone = event.timeZone;
  if (event.allDay || !zone || zone === localTimeZone()) return null;
  const range = `${formatTime(wallClock(event.start, zone))}–${formatTime(wallClock(event.end, event.endTimeZone ?? zone))}`;
  return (
    <p className={s.note}>
      {range} {zoneLabel(zone, event.start)}
      {event.endTimeZone && ` → ${zoneLabel(event.endTimeZone, event.end)}`}
    </p>
  );
};

/** "In your time: Thu, Nov 5, 0:30–1:30" in the form, if the event time zone isn't the system one */
const LocalTimeNote = ({ draft }: { draft: EventDraft }) => {
  const zone = draftZone(draft);
  if (zone === localTimeZone()) return null;
  const start = fromZoned(draft.startDate, draft.startTime, zone);
  const end = fromZoned(draft.endDate, draft.endTime, draft.endTimeZone ?? zone);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return null;
  const text = isSameDay(start, end)
    ? `${formatShortDate(start)}, ${formatTime(start)}–${formatTime(end)}`
    : `${formatShortDate(start)}, ${formatTime(start)} — ${formatShortDate(end)}, ${formatTime(end)}`;
  return <p className={s.note}>{t.editor.yourTime(text)}</p>;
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
const EventDetails = ({ event, editable }: { event: CalendarEvent; editable: boolean }) => {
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
        <h2 className={s.viewTitle}>{titleOf(event)}</h2>
        <Button variant="ghost" icon onClick={() => close()} aria-label={t.common.close}>
          <Close />
        </Button>
      </div>
      <p className={s.when}>{formatWhen(event)}</p>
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
      {error && <p className={s.error}>{error}</p>}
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

const Field = ({ label, children }: { label: string; children: ReactNode }) => (
  <label className={s.field}>
    <span>{label}</span>
    {children}
  </label>
);

/** Writable calendars. With several accounts the calendars are grouped by account.
 *  For an existing event the list has only its account's calendars: Google doesn't move events between accounts */
const CalendarSelect = ({
  value,
  calendars,
  onChange,
}: {
  value: string;
  calendars: Calendar[];
  onChange: (id: string) => void;
}) => {
  const accounts = [...new Set(calendars.map((c) => c.account))];
  const option = (c: Calendar) => (
    <option key={c.id} value={c.id}>
      {c.name}
    </option>
  );
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)}>
      {accounts.length > 1
        ? accounts.map((a) => (
            <optgroup key={a} label={a}>
              {calendars.filter((c) => c.account === a).map(option)}
            </optgroup>
          ))
        : calendars.map(option)}
    </select>
  );
};

/** Event color: calendar color or one of 11 Google colors */
const ColorField = ({
  value,
  calendarColor,
  onChange,
}: {
  value: string;
  calendarColor: string;
  onChange: (colorId: string) => void;
}) => {
  const names = t.editor.colorNames as Record<string, string>;
  return (
    <div className={s.field}>
      <span>{t.editor.color}</span>
      <div className={s.colors} role="radiogroup" aria-label={t.editor.color}>
        {["", ...COLOR_IDS].map((id) => {
          const name = id ? names[id] : t.editor.calendarColor;
          return (
            <button
              // Stryker disable next-line StringLiteral: the calendar color is the only swatch without an id, so an empty key is its own too
              key={id || "calendar"}
              type="button"
              role="radio"
              aria-checked={value === id}
              aria-label={name}
              title={name}
              className={cx(s.color, !id && s.calendarColor, value === id && s.colorOn)}
              style={{ "--swatch": id ? EVENT_COLORS[id] : calendarColor } as CSSProperties}
              onClick={() => onChange(id)}
            />
          );
        })}
      </div>
    </div>
  );
};

const TRAVEL_OPTIONS = [0, 5, 10, 15, 30, 45, 60, 90, 120];

/** Travel time: Google Calendar has no such field, we store it in the event's hidden fields */
const TravelField = ({ value, onChange }: { value: number; onChange: (minutes: number) => void }) => {
  const options = TRAVEL_OPTIONS.includes(value) ? TRAVEL_OPTIONS : [...TRAVEL_OPTIONS, value].sort((a, b) => a - b);
  return (
    <Field label={t.editor.travel}>
      <select value={value} onChange={(e) => onChange(Number(e.target.value))}>
        {options.map((m) => (
          <option key={m} value={m}>
            {m ? travelSpan(m) : t.editor.travelNone}
          </option>
        ))}
      </select>
    </Field>
  );
};

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Guests: email via Enter, comma or space; each one shows their invitation response */
const GuestsField = ({ guests, onChange }: { guests: Attendee[]; onChange: (guests: Attendee[]) => void }) => {
  const demo = useUnit($demo);
  const [text, setText] = useState("");
  const [bad, setBad] = useState(false);
  const add = () => {
    const emails = text.split(/[\s,;]+/).filter(Boolean);
    if (!emails.length) return;
    if (!emails.every((e) => EMAIL.test(e))) return setBad(true);
    const known = new Set(guests.map((g) => g.email.toLowerCase()));
    const fresh = emails.filter((e) => !known.has(e.toLowerCase())).map((email) => ({ email }));
    onChange([...guests, ...fresh]);
    setText("");
  };
  return (
    <div className={s.field}>
      <span>{t.editor.guests}</span>
      {guests.length > 0 && (
        <ul className={cx(s.guests, s.chips)}>
          {guests.map((g) => (
            <li key={g.email} className={s.guest}>
              <span className={s.guestName} title={g.email}>
                {g.displayName || g.email}
              </span>
              {g.organizer ? (
                <small>{t.editor.organizer}</small>
              ) : (
                g.responseStatus && <small>{t.editor.guestStatus[g.responseStatus]}</small>
              )}
              {!g.self && <GuestBusy email={g.email} />}
              {!g.organizer && !g.self && (
                <button
                  type="button"
                  className={s.removeGuest}
                  onClick={() => onChange(guests.filter((x) => x !== g))}
                  aria-label={t.editor.removeGuest(g.email)}
                  title={t.editor.removeGuest(g.email)}
                >
                  <Close size={12} />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      <input
        type="email"
        multiple
        value={text}
        placeholder={t.editor.addGuest}
        aria-label={t.editor.addGuest}
        aria-invalid={bad}
        onChange={(e) => {
          setText(e.target.value);
          setBad(false);
        }}
        onKeyDown={(e) => {
          // Enter with text in the field adds a guest instead of saving the form
          // Stryker disable next-line MethodExpression: the browser gives the value of an email field without spaces around it
          if ((e.key === "Enter" || e.key === ",") && text.trim()) {
            e.preventDefault();
            add();
          }
        }}
        onBlur={() => add()}
      />
      {bad && <small className={s.error}>{t.editor.badEmail}</small>}
      {hasGuests(guests) && !demo && <small className={s.hintText}>{t.editor.invitesNote}</small>}
      <FindTime />
    </div>
  );
};

/** "Upload from computer": the file goes to the Google Drive of the event's account. An account that has not
 *  allowed it is asked for the permission when the button is pressed, not before */
const UploadButton = ({ account }: { account: string }) => {
  const [upload, uploading, error, accounts] = useUnit([uploadClicked, $uploading, $uploadError, $accounts]);
  const [asked, setAsked] = useState(false);
  const allowed = hasFeature(accounts, account, "drive");
  if (!allowed && asked) return <GiveAccess account={account} feature="drive" />;
  return (
    <>
      <button
        type="button"
        className={s.upload}
        onClick={() => (allowed ? upload() : setAsked(true))}
        disabled={uploading}
      >
        <Paperclip /> {uploading ? t.editor.uploading : t.editor.upload}
      </button>
      {error && <small className={s.error}>{error}</small>}
    </>
  );
};

/** Question before saving an event with guests and files uploaded in this form */
const SharePrompt = () => {
  const [answer, cancel] = useUnit([shareAnswered, shareCancelled]);
  return (
    <div className={s.scope} role="group" aria-label={t.editor.shareTitle}>
      <p className={s.scopeTitle}>{t.editor.shareTitle}</p>
      <div className={s.actions}>
        <div className={s.spacer} />
        <Button variant="ghost" onClick={() => cancel()}>
          {t.common.cancel}
        </Button>
        <Button onClick={(e) => fieldsAreValid(e) && answer(false)}>{t.editor.noShare}</Button>
        <CardKey main onClick={(e) => fieldsAreValid(e) && answer(true)} autoFocus>
          {t.editor.share}
        </CardKey>
      </div>
    </div>
  );
};

/** Attachments in the form: Google Drive files; a new one by link (Enter or leaving the field)
 *  or uploaded from the computer */
const AttachmentsField = ({
  files,
  account,
  onChange,
}: {
  files: Attachment[];
  /** whose Google Drive an uploaded file goes to */
  account: string;
  onChange: (files: Attachment[]) => void;
}) => {
  const remove = useUnit(attachmentRemoved);
  const [text, setText] = useState("");
  const [bad, setBad] = useState(false);
  const add = () => {
    // Stryker disable next-line MethodExpression: the browser gives the value of a link field without spaces around it
    if (!text.trim()) return;
    const file = parseDriveLink(text);
    if (!file) {
      setBad(true);
      return;
    }
    if (!files.some((f) => f.fileUrl === file.fileUrl)) onChange([...files, file]);
    setText("");
  };
  return (
    <div className={s.field}>
      <span>{t.editor.attachments}</span>
      {files.length > 0 && (
        <ul className={s.files}>
          {files.map((f) => (
            <li key={f.fileUrl} className={s.guest}>
              <span className={s.guestName} title={f.fileUrl}>
                <Paperclip /> {f.title}
              </span>
              <button
                type="button"
                className={s.removeGuest}
                onClick={() => remove(f)}
                aria-label={t.editor.removeAttachment(f.title)}
                title={t.editor.removeAttachment(f.title)}
              >
                <Close size={12} />
              </button>
            </li>
          ))}
        </ul>
      )}
      {files.length < MAX_ATTACHMENTS && (
        <input
          type="url"
          value={text}
          placeholder={t.editor.addAttachment}
          aria-label={t.editor.addAttachment}
          aria-invalid={bad}
          onChange={(e) => {
            setText(e.target.value);
            setBad(false);
          }}
          onKeyDown={(e) => {
            // Enter with a link in the field attaches the file instead of saving the form
            // Stryker disable next-line MethodExpression: the browser gives the value of a link field without spaces around it
            if (e.key === "Enter" && text.trim()) {
              e.preventDefault();
              add();
            }
          }}
          onBlur={() => add()}
        />
      )}
      {bad && <small className={s.error}>{t.editor.badAttachment}</small>}
      {files.length < MAX_ATTACHMENTS && <UploadButton account={account} />}
    </div>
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

/** The event has one of the rare fields filled — "More" is open right away so the value isn't hidden */
const usesMore = (d: EventDraft): boolean =>
  (!d.allDay && (draftZone(d) !== localTimeZone() || Boolean(d.endTimeZone) || Boolean(d.travelMinutes))) ||
  Boolean(d.colorId) ||
  Boolean(d.attachments?.length);

/** Create and edit form. Frequent fields on top, description (notes) right after location; time zone, travel time,
 *  color and attachments — under "More". The bottom buttons are always visible, even in a short window */
const EventForm = () => {
  // "More" was expanded or collapsed manually: remember it for this event while the form is open
  const [toggled, setToggled] = useState<{ key: string; open: boolean } | null>(null);
  const [draft, error, busy, writable, byId, ask, series, askShare, uploading, onlyThis, shared] = useUnit([
    $draft,
    $editorError,
    $busy,
    $writableCalendars,
    $calendarById,
    $askScope,
    $series,
    $askShare,
    $uploading,
    $onlyThisOccurrence,
    $sharedOccurrence,
  ]);
  const [change, close, save, cancel, remove] = useUnit([
    draftChanged,
    editorClosed,
    // asks about the guests' access to uploaded files first, then saves
    saveRequested,
    editCancelled,
    deleteClicked,
  ]);
  if (!draft) return null;

  const isNew = !draft.id;
  // Stryker disable next-line LogicalOperator: only an existing event uses it, which has both, and both are of one account
  const calendar = byId.get(draft.originalCalendarId ?? draft.calendarId);
  // Google doesn't allow moving a single occurrence to another calendar
  const calendarLocked = !isNew && Boolean(draft.recurringEventId);
  // the series rule is still loading; if it didn't load, the field isn't shown: editing one occurrence works without it
  const seriesFailed = Boolean(
    series?.failed &&
      draft.recurringEventId &&
      sameSeries(series, { calendarId: draft.originalCalendarId ?? draft.calendarId, id: draft.recurringEventId }),
  );
  const seriesLoading = Boolean(draft.recurringEventId) && draft.originalRecurrence === undefined && !seriesFailed;
  // Stryker disable next-line StringLiteral: an empty key is no event's id either
  const formKey = draft.id ?? "new";
  const more = toggled?.key === formKey ? toggled.open : usesMore(draft);
  const moreList = [
    ...(draft.allDay ? [] : [t.editor.timeZone, t.editor.travel]),
    t.editor.color,
    ...(draft.attachments ? [t.editor.attachments] : []),
  ].join(", ");

  const onSubmit = (e: SubmitEvent) => {
    e.preventDefault();
    save();
  };

  return (
    <form className={s.form} onSubmit={onSubmit}>
      <div className={s.head}>
        <input
          className={s.title}
          value={draft.title}
          onChange={(e) => change({ title: e.target.value })}
          placeholder={t.editor.titlePlaceholder}
          autoFocus
        />
        <Button variant="ghost" icon onClick={() => close()} aria-label={t.common.close}>
          <Close />
        </Button>
      </div>

      <label className={s.check}>
        <input type="checkbox" className={c.box} checked={draft.allDay} onChange={(e) => change({ allDay: e.target.checked })} />
        {t.common.allDay}
      </label>

      <div className={cx(s.times, draft.allDay && s.datesOnly)}>
        <span className={s.timeLabel}>{t.editor.start}</span>
        <DateField
          className={s.dateInput}
          value={draft.startDate}
          onChange={(startDate) => change({ startDate })}
          aria-label={t.editor.startDate}
        />
        {!draft.allDay && (
          <TimeField
            className={s.timeInput}
            value={draft.startTime}
            step={5}
            onChange={(startTime) => change({ startTime })}
            aria-label={t.editor.startTime}
          />
        )}
        <span className={s.timeLabel}>{t.editor.end}</span>
        <DateField
          className={s.dateInput}
          value={draft.endDate}
          onChange={(endDate) => change({ endDate })}
          aria-label={t.editor.endDate}
        />
        {!draft.allDay && (
          <TimeField
            className={s.timeInput}
            value={draft.endTime}
            step={5}
            onChange={(endTime) => change({ endTime })}
            aria-label={t.editor.endTime}
          />
        )}
      </div>

      {!seriesFailed && (
        <RepeatField
          draft={draft}
          loading={seriesLoading}
          locked={onlyThis}
          note={shared === "later" ? t.scope.sharedSeries : undefined}
          onChange={(recurrence) => change({ recurrence })}
        />
      )}

      <Field label={t.common.calendar}>
        {calendarLocked ? (
          <div className={s.static}>
            <i className={s.swatch} />
            {calendar?.name ?? draft.calendarId}
          </div>
        ) : (
          <CalendarSelect
            value={draft.calendarId}
            calendars={isNew ? writable : writable.filter((c) => c.account === calendar?.account)}
            onChange={(calendarId) => change({ calendarId })}
          />
        )}
      </Field>

      <ReminderField
        value={draft.reminders ?? "default"}
        allDay={draft.allDay}
        calendarDefaults={byId.get(draft.calendarId)?.defaultReminders ?? []}
        max={MAX_REMINDERS - (draft.emailReminders?.length ?? 0)}
        emailCount={draft.emailReminders?.length ?? 0}
        saved={!isNew}
        onChange={(reminders) => change({ reminders })}
      />
      {!draft.allDay && (
        <label className={s.check}>
          <input
            type="checkbox"
            className={c.box}
            checked={draft.remindInQuiet ?? false}
            onChange={(e) => change(remindInQuietChange(draft, e.target.checked))}
          />
          {t.remind.inQuiet}
        </label>
      )}

      <Field label={t.common.location}>
        <input value={draft.location} onChange={(e) => change({ location: e.target.value })} />
      </Field>

      <Field label={t.common.description}>
        <textarea
          rows={3}
          value={draft.description}
          placeholder={t.editor.descriptionHint}
          onChange={(e) => change({ description: e.target.value })}
        />
      </Field>

      {draft.addMeet !== undefined && splitRef(draft.calendarId).account !== DEMO && (
        <label className={s.check}>
          <input type="checkbox" className={c.box} checked={draft.addMeet} onChange={(e) => change({ addMeet: e.target.checked })} />
          {t.editor.addMeet}
        </label>
      )}

      {draft.guests && <GuestsField guests={draft.guests} onChange={(guests) => change({ guests })} />}

      <button
        type="button"
        className={s.more}
        aria-expanded={more}
        aria-controls="event-more"
        onClick={() => setToggled({ key: formKey, open: !more })}
      >
        <span className={cx(s.moreArrow, more && s.moreOpen)} aria-hidden>
          <ChevronRight size={14} />
        </span>
        <span>{t.editor.more}</span>
        {!more && <span className={s.moreList}>{moreList}</span>}
      </button>

      {more && (
        <div id="event-more" className={s.moreFields}>
          {!draft.allDay && (
            <>
              <Field label={t.editor.timeZone}>
                <TimeZoneSelect value={draftZone(draft)} onChange={(timeZone) => change({ timeZone })} />
              </Field>
              <LocalTimeNote draft={draft} />
              <TravelField value={draft.travelMinutes ?? 0} onChange={(travelMinutes) => change({ travelMinutes })} />
            </>
          )}
          <ColorField
            value={draft.colorId ?? ""}
            calendarColor={eventColor(undefined, byId.get(draft.calendarId))}
            onChange={(colorId) => change({ colorId })}
          />
          {draft.attachments && (
            <AttachmentsField
              files={draft.attachments}
              account={splitRef(draft.calendarId).account}
              onChange={(attachments) => change({ attachments })}
            />
          )}
        </div>
      )}

      {/* pinned to the bottom of the form window: "Save" is visible no matter how many fields are open */}
      <div className={s.footer}>
        {error && <p className={s.error}>{error}</p>}
        {askShare ? (
          <SharePrompt />
        ) : ask ? (
          <ScopePrompt kind={ask} />
        ) : (
          <div className={s.actions}>
            {!isNew && <DeleteButton busy={busy} onConfirm={() => remove()} />}
            <div className={s.spacer} />
            {!isNew && (
              <Button variant="ghost" onClick={() => cancel()} disabled={busy}>
                {t.common.cancel}
              </Button>
            )}
            <CardKey main wide type="submit" disabled={busy || uploading}>
              {busy ? t.common.saving : t.common.save}
            </CardKey>
          </div>
        )}
      </div>
    </form>
  );
};

export const EventEditor = () => {
  const [draft, opened, mode, writable, byId, ask, close, cancel, cancelScope, askShare, cancelShare] = useUnit([
    $draft,
    $opened,
    $mode,
    $writableCalendars,
    $calendarById,
    $askScope,
    editorClosed,
    editCancelled,
    scopeCancelled,
    $askShare,
    shareCancelled,
  ]);

  // the listener depends on whether the form is open, not on the draft: typing doesn't re-subscribe it
  const open = Boolean(draft);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // a question in the form closes first
      if (askShare) return cancelShare();
      if (ask) return cancelScope();
      // from editing an existing event Esc returns to the view
      if (mode === "edit" && opened) cancel();
      else close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, mode, opened, ask, askShare, close, cancel, cancelScope, cancelShare]);

  const viewed = mode === "view" ? opened : null;
  const { card, place } = useBeside(draft && viewed ? viewed.key : null);

  if (!draft) return null;

  const calendar = byId.get(draft.calendarId);
  const editable = !opened || writable.some((c) => c.id === opened.calendarId);

  return (
    <div className={cx(s.backdrop, place !== null && s.clear)} onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div
        ref={card}
        className={cx(s.dialog, place !== null && s.beside)}
        role="dialog"
        aria-modal="true"
        data-event-card
        aria-label={draft.id ? t.common.event : t.common.newEvent}
        style={{ "--c": eventColor(viewed ?? draft, calendar), ...place } as CSSProperties}
      >
        {viewed ? <EventDetails event={viewed} editable={editable} /> : <EventForm />}
      </div>
    </div>
  );
};

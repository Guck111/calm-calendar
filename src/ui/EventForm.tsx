// The form of a new or an opened event.
import { useUnit } from "effector-react";
import { type CSSProperties, type ReactNode, type SubmitEvent, useState } from "react";
import { $calendarById, $writableCalendars } from "@/model/calendars";
import {
  $askScope,
  $busy,
  deleteClicked,
  $draft,
  draftChanged,
  editCancelled,
  editorClosed,
  $editorError,
  $onlyThisOccurrence,
  sameSeries,
  $series,
  $sharedOccurrence,
} from "@/model/editor";
import { remindInQuietChange } from "@/model/event-draft";
import { $askShare, saveRequested, $uploadError, $uploading } from "@/model/upload";
import { DEMO } from "@/shared/api/demo";
import { draftInstant, draftZone } from "@/shared/api/google-events";
import { splitRef } from "@/shared/api/ref";
import type { Calendar, EventDraft } from "@/shared/api/types";
import { t } from "@/shared/i18n";
import { COLOR_IDS, EVENT_COLORS, eventColor } from "@/shared/lib/colors";
import { formatShortDate, formatSpan as travelSpan, formatTime, formatTimeRange, isSameDay, localTimeZone } from "@/shared/lib/date";
import { MAX_REMINDERS } from "@/shared/lib/reminder-options";
import { zoneMoment } from "@/shared/lib/tz";
import { choice, ChoiceGroup } from "./ChoiceGroup";
import { TimeZoneSelect } from "./TimeZoneSelect";
import { RepeatField } from "./RepeatField";
import { ReminderField } from "./ReminderField";
import { Button, cx } from "./Button";
import { CardKey } from "./CardKey";
import { AttachmentsField, SharePrompt } from "./AttachmentsField";
import { GuestsField } from "./GuestsField";
import c from "./Check.module.css";
import s from "./EventEditor.module.css";
import { firstClick } from "./firstClick";
import { useTitleKeys } from "./titleKeys";
import { WaitingDrafts } from "./WaitingDrafts";
import { DateField } from "./DateField";
import { ChevronRight, Close } from "./icons";
import { DeleteButton, ScopePrompt } from "./ScopePrompt";
import { TimeField } from "./TimeField";

/** "Your time: Thu, Nov 5, 0:30–1:30" in the form, if the event time zone isn't the system one: the instants a save sends */
const LocalTimeNote = ({ draft }: { draft: EventDraft }) => {
  const zone = draftZone(draft);
  if (zone === localTimeZone()) return null;
  const [start, end] = [draftInstant(draft, "start"), draftInstant(draft, "end")];
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return null;
  const text = isSameDay(start, end)
    ? `${formatShortDate(start)}, ${formatTimeRange(start, end)}`
    : `${formatShortDate(start)}, ${formatTime(start)} — ${formatShortDate(end)}, ${formatTime(end)}`;
  return <p className={s.note}>{t.editor.yourTime(text)}</p>;
};

const END_ZONE_ID = "event-end-zone";

/** "London: Thu, Nov 12, 18:05": the end by the clock of its own zone, as long as a save keeps that zone. The fields show
 *  both ends by the clock of the event's zone */
const endInItsZone = (draft: EventDraft): string | null => {
  if (draft.allDay || !draft.endTimeZone) return null;
  const end = draftInstant(draft, "end");
  return Number.isNaN(end.getTime()) ? null : zoneMoment(end, draft.endTimeZone);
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
      <ChoiceGroup className={s.colors} role="radiogroup" aria-label={t.editor.color}>
        {["", ...COLOR_IDS].map((id) => {
          const name = id ? names[id] : t.editor.calendarColor;
          return (
            <button
              // Stryker disable next-line StringLiteral: the calendar color is the only swatch without an id, so an empty key is its own too
              key={id || "calendar"}
              type="button"
              {...choice("radio", value === id)}
              aria-label={name}
              title={name}
              className={cx(s.color, !id && s.calendarColor, value === id && s.colorOn)}
              style={{ "--swatch": id ? EVENT_COLORS[id] : calendarColor } as CSSProperties}
              onClick={() => onChange(id)}
            />
          );
        })}
      </ChoiceGroup>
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

/** the days and times of both ends */
const Times = ({ draft }: { draft: EventDraft }) => {
  const change = useUnit(draftChanged);
  const endZone = endInItsZone(draft);
  const endNote = endZone ? END_ZONE_ID : undefined;
  return (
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
        aria-describedby={endNote}
      />
      {!draft.allDay && (
        <TimeField
          className={s.timeInput}
          value={draft.endTime}
          step={5}
          onChange={(endTime) => change({ endTime })}
          aria-label={t.editor.endTime}
          aria-describedby={endNote}
        />
      )}
      {endZone && (
        <p id={END_ZONE_ID} className={cx(s.note, s.endZone)}>
          {endZone}
        </p>
      )}
    </div>
  );
};

/** The event has one of the rare fields filled — "More" is open right away so the value isn't hidden */
const usesMore = (d: EventDraft): boolean =>
  (!d.allDay && (draftZone(d) !== localTimeZone() || Boolean(d.endTimeZone) || Boolean(d.travelMinutes))) ||
  Boolean(d.colorId) ||
  Boolean(d.attachments?.length);

/** Create and edit form. Frequent fields on top, description (notes) right after location; time zone, travel time,
 *  color and attachments — under "More". The bottom buttons are always visible, even in a short window */
export const EventForm = () => {
  // "More" was expanded or collapsed manually: remember it for this event while the form is open
  const [toggled, setToggled] = useState<{ key: string; open: boolean } | null>(null);
  const [draft, error, busy, writable, byId, ask, series, askShare, uploading, uploadError, onlyThis, shared] = useUnit([
    $draft,
    $editorError,
    $busy,
    $writableCalendars,
    $calendarById,
    $askScope,
    $series,
    $askShare,
    $uploading,
    $uploadError,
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
  const titleKeys = useTitleKeys();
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
          onKeyDown={titleKeys}
          autoFocus
        />
        <Button variant="ghost" icon {...firstClick(close)} data-close="" aria-label={t.common.close}>
          <Close />
        </Button>
      </div>

      <label className={s.check}>
        <input type="checkbox" className={c.box} checked={draft.allDay} onChange={(e) => change({ allDay: e.target.checked })} />
        {t.common.allDay}
      </label>

      <Times draft={draft} />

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

      {/* pinned to the bottom of the form window: "Save" and the errors are visible no matter how many fields are open */}
      <div className={s.footer}>
        <WaitingDrafts />
        {[...new Set([error, uploadError])].map((text) => text && <p key={text} className={s.error} role="alert">{text}</p>)}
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
            <CardKey main wide type="submit" {...firstClick()} disabled={busy || uploading}>
              {busy ? t.common.saving : t.common.save}
            </CardKey>
          </div>
        )}
      </div>
    </form>
  );
};

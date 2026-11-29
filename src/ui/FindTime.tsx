// Guests' availability in the event form: a note next to each guest and "Find a time".
import { useUnit } from "effector-react";
import { useState } from "react";
import { $draft } from "../model/editor";
import {
  $canFindTime,
  $findTimeAllowed,
  $findTimeError,
  $findTimeLoading,
  $guestStates,
  $suggestions,
  $unknownGuests,
  slotPicked,
} from "../model/find-time";
import { splitRef } from "../shared/api/calendar";
import { t } from "../shared/i18n";
import { formatTime, formatWeekdayDayMonth } from "../shared/lib/date";
import { GiveAccess } from "./GiveAccess";
import s from "./FindTime.module.css";

/** "busy 14:00–15:00", "free" or "no data" for a guest at the time in the form; nothing until Google answered */
export const GuestBusy = ({ email }: { email: string }) => {
  const state = useUnit($guestStates)[email];
  if (!state) return null;
  const text =
    state.kind === "busy"
      ? t.findTime.busy(`${formatTime(state.slot.start)}–${formatTime(state.slot.end)}`)
      : state.kind === "free"
        ? t.findTime.free
        : t.findTime.noData;
  return (
    <small className={s[state.kind]} data-guest-busy={state.kind}>
      {text}
    </small>
  );
};

/** "Find a time" under the guests: the nearest times when everyone is free; a click sets the time of the event.
 *  An account that has not allowed checking availability is asked for it when the button is pressed */
export const FindTime = () => {
  const [can, allowed, draft, slots, unknown, loading, error, pick] = useUnit([
    $canFindTime,
    $findTimeAllowed,
    $draft,
    $suggestions,
    $unknownGuests,
    $findTimeLoading,
    $findTimeError,
    slotPicked,
  ]);
  const [open, setOpen] = useState(false);
  if (!can || !draft) return null;
  if (!allowed && open) return <GiveAccess account={splitRef(draft.calendarId).account} feature="freebusy" />;
  return (
    <div className={s.findTime} data-find-time="">
      <button type="button" className={s.toggle} aria-expanded={open && allowed} onClick={() => setOpen(!open)}>
        {t.findTime.find}
      </button>
      {open &&
        (error ? (
          <small className={s.error}>{error}</small>
        ) : slots.length ? (
          <ul className={s.slots}>
            {slots.map((slot) => (
              <li key={slot.start.getTime()}>
                <button type="button" className={s.slot} onClick={() => pick(slot)}>
                  {formatWeekdayDayMonth(slot.start)}, {formatTime(slot.start)}–{formatTime(slot.end)}
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <small className={s.note}>{loading ? t.common.loading : t.findTime.none}</small>
        ))}
      {open && !error && unknown.length > 0 && <small className={s.note}>{t.findTime.unknown(unknown.join(", "))}</small>}
    </div>
  );
};

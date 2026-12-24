// Guests' availability in the event form: a note next to each guest and "Find a time".
import { useUnit } from "effector-react";
import { useState } from "react";
import { $draft } from "@/model/editor";
import {
  $canFindTime,
  $findTimeAllowed,
  $findTimeError,
  $findTimeLoading,
  $guestStates,
  $suggestions,
  $unknownGuests,
  slotPicked,
} from "@/model/find-time";
import type { GuestState } from "@/shared/lib/find-time";
import { splitRef } from "@/shared/api/ref";
import { t } from "@/shared/i18n";
import { formatTime, formatWeekdayDayMonth } from "@/shared/lib/date";
import { GiveAccess } from "./GiveAccess";
import s from "./FindTime.module.css";
import { Told } from "./Told";

/** "busy 14:00–15:00", "free" or "no data" */
const busyText = (state: GuestState): string => {
  if (state.kind === "busy") return t.findTime.busy(`${formatTime(state.slot.start)}–${formatTime(state.slot.end)}`);
  return state.kind === "free" ? t.findTime.free : t.findTime.noData;
};

/** the note of a guest at the time in the form; nothing until Google answered */
export const GuestBusy = ({ email }: { email: string }) => {
  const state = useUnit($guestStates)[email];
  if (!state) return null;
  return (
    <small className={s[state.kind]} data-guest-busy={state.kind}>
      {busyText(state)}
    </small>
  );
};

/** the notes of all the guests, for a screen reader: they come after Google's answer and change with the time */
export const GuestsTold = () => {
  const states = useUnit($guestStates);
  return <Told text={Object.entries(states).map(([email, state]) => `${email}: ${busyText(state)}`).join(", ")} />;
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
  const answer = (): string => {
    if (!open || error) return "";
    if (slots.length > 0) return t.search.found(slots.length);
    return loading ? t.common.loading : t.findTime.none;
  };
  if (!allowed && open) return <GiveAccess account={splitRef(draft.calendarId).account} feature="freebusy" />;
  return (
    <div className={s.findTime} data-find-time="">
      <button type="button" className={s.toggle} aria-expanded={open && allowed} onClick={() => setOpen(!open)}>
        {t.findTime.find}
      </button>
      <Told text={answer()} />
      {open &&
        (error ? (
          <small className={s.error} role="alert">{error}</small>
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
          <small className={s.note} aria-hidden="true">{loading ? t.common.loading : t.findTime.none}</small>
        ))}
      {open && !error && unknown.length > 0 && <small className={s.note}>{t.findTime.unknown(unknown.join(", "))}</small>}
    </div>
  );
};
